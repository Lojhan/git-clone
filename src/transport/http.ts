/**
 * Git Smart HTTP Transport (RFC 9264 / git-http-backend spec).
 *
 * Implements the client side of the Git Smart HTTP protocol, both v1 and v2:
 *
 *   • Discovery:  GET  <url>/info/refs?service=git-upload-pack
 *   • Fetch:      POST <url>/git-upload-pack
 *   • Push:       POST <url>/git-receive-pack
 *
 * References:
 *   https://git-scm.com/docs/http-protocol
 *   https://git-scm.com/docs/protocol-v2
 */

import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { ClientRequest, IncomingMessage } from 'node:http';
import { decodePktLines, encodePktLine, FLUSH_BUF } from '../network/pktline.js';
import type { ObjectId } from '../hash/index.js';

// ─── Types ───────────────────────────────────────────────────────────────────

export interface DiscoveredRef {
  oid: ObjectId;
  refName: string;
  /** HEAD symbolic target (e.g. "refs/heads/main"). */
  symref?: string;
}

export interface FetchNegotiation {
  wants:  ObjectId[];
  haves:  ObjectId[];
  done:   boolean;
  /** depth for --depth <n> shallow clones */
  depth?: number;
}

export interface PushUpdate {
  oldOid:  ObjectId;
  newOid:  ObjectId;
  refName: string;
}

export interface PushResult {
  unpackOk: boolean;
  refs: Array<{ refName: string; ok: boolean; message?: string }>;
}

export interface HttpTransportOptions {
  /** Extra HTTP headers, e.g. Authorization. */
  headers?: Record<string, string>;
  /** Protocol version to prefer (1 or 2). Defaults to 2 with v1 fallback. */
  protocolVersion?: 1 | 2;
}

// ─── Discovery (GET /info/refs) ──────────────────────────────────────────────

/**
 * Discover advertised refs from a Git HTTP server.
 *
 * Sends `GET <url>/info/refs?service=git-upload-pack` and parses the
 * pkt-line encoded response.
 */
export async function discoverRefs(
  url: string,
  opts: HttpTransportOptions = {},
): Promise<{ refs: DiscoveredRef[]; capabilities: string[]; serverVersion: 1 | 2 }> {
  const discoverUrl = appendPath(url, '/info/refs') + '?service=git-upload-pack';

  const headers: Record<string, string> = {
    'User-Agent':    'git/git-clone-ts',
    // Request v1 by default; full v2 (ls-refs + command=fetch) can be
    // enabled explicitly via opts.protocolVersion = 2.
    'Git-Protocol':  `version=${opts.protocolVersion ?? 1}`,
    ...opts.headers,
  };

  const body = await httpGet(discoverUrl, headers);

  // v1 response: starts with "# service=git-upload-pack\n" pkt-line
  // v2 response: starts with "version 2\n" pkt-line
  const { packets } = decodePktLines(body);

  const dataLines = packets
    .filter(p => p.kind === 'data')
    .map(p => (p as { kind: 'data'; data: Buffer }).data.toString('utf8').trimEnd());

  // Detect protocol version
  let serverVersion: 1 | 2 = 1;
  let lineIdx = 0;

  if (dataLines[0]?.startsWith('# service=')) {
    lineIdx = 1;  // skip the service line; flush is between packets but filtered out of dataLines
  } else if (dataLines[0] === 'version 2') {
    serverVersion = 2;
    lineIdx = 1;
  } else if (dataLines[0]?.startsWith('version ')) {
    // Server sent a "version N" banner (e.g. "version 1" when Git-Protocol header used).
    lineIdx = 1;
    if (dataLines[1]?.startsWith('# service=')) {
      lineIdx = 2;  // also skip the service advertisement line
    }
  }

  const refs: DiscoveredRef[] = [];
  const capabilities: string[] = [];

  if (serverVersion === 1) {
    // v1: "<oid> <refname>[\0<caps...>]\n" per ref
    let firstRef = true;
    for (let i = lineIdx; i < dataLines.length; i++) {
      const line = dataLines[i];
      if (!line) continue;
      const [oidRef, capStr] = firstRef ? line.split('\0') : [line];
      const [oid, refName] = (oidRef ?? '').split(' ');
      if (!oid || !refName) continue;
      refs.push({ oid, refName });
      if (firstRef && capStr) {
        capabilities.push(...capStr.trim().split(' '));
        firstRef = false;
      }
    }
  } else {
    // v2: capability advertisement followed by ls-refs result
    for (let i = lineIdx; i < dataLines.length; i++) {
      const line = dataLines[i] ?? '';
      if (line === '' || line === 'version 2') continue;
      // Capability lines: "name[=value]"
      capabilities.push(line);
    }
    // We'll need a separate ls-refs call for actual refs in v2
  }

  return { refs, capabilities, serverVersion };
}

// ─── Fetch  (POST /git-upload-pack) ─────────────────────────────────────────

/**
 * Negotiate and download a pack from the server.
 *
 * Returns the raw pack data (starting with `PACK`).
 */
export async function fetchPack(
  url:  string,
  neg:  FetchNegotiation,
  opts: HttpTransportOptions = {},
): Promise<Buffer> {
  const endpoint = appendPath(url, '/git-upload-pack');

  // Build the request body (pkt-line encoded).
  // Protocol v1: first "want" line must carry capability tokens.
  // We advertise side-band-64k so the pack arrives in sideband framing,
  // and ofs-delta to allow ref-delta compression.
  const wantLines: Buffer[] = [];
  let firstWant = true;
  for (const oid of neg.wants) {
    const caps = firstWant ? ' side-band-64k ofs-delta' : '';
    wantLines.push(encodePktLine(`want ${oid}${caps}\n`));
    firstWant = false;
  }

  const depthLines: Buffer[] = [];
  if (neg.depth !== undefined) depthLines.push(encodePktLine(`deepen ${neg.depth}\n`));

  const haveLines: Buffer[] = [];
  for (const oid of neg.haves) haveLines.push(encodePktLine(`have ${oid}\n`));

  const body = Buffer.concat([
    ...wantLines,
    ...depthLines,
    FLUSH_BUF,
    ...haveLines,
    encodePktLine('done\n'),  // "done" terminates the negotiation
  ]);

  const respBuf = await httpPost(endpoint, body, 'application/x-git-upload-pack-request', {
    'User-Agent':   'git/git-clone-ts',
    'Git-Protocol': `version=${opts.protocolVersion ?? 1}`,
    ...opts.headers,
  });

  return extractPackData(respBuf);
}

// ─── Push  (POST /git-receive-pack) ─────────────────────────────────────────

/**
 * Push ref updates and a packfile to the server.
 */
export async function pushPack(
  url:     string,
  updates: PushUpdate[],
  pack:    Buffer,
  opts:    HttpTransportOptions = {},
): Promise<PushResult> {
  const endpoint = appendPath(url, '/git-receive-pack');

  // Build the command section (pkt-line encoded)
  const cmdLines: Buffer[] = [];
  let first = true;
  for (const u of updates) {
    const line = `${u.oldOid} ${u.newOid} ${u.refName}`;
    if (first) {
      cmdLines.push(encodePktLine(`${line}\0report-status side-band-64k\n`));
      first = false;
    } else {
      cmdLines.push(encodePktLine(`${line}\n`));
    }
  }
  cmdLines.push(FLUSH_BUF);

  const body = Buffer.concat([...cmdLines, pack]);

  const respBuf = await httpPost(endpoint, body, 'application/x-git-receive-pack-request', {
    'User-Agent': 'git/git-clone-ts',
    ...opts.headers,
  });

  return parsePushResponse(respBuf);
}

// ─── ls-refs (Protocol v2) ───────────────────────────────────────────────────

/**
 * Execute a v2 `ls-refs` command to list advertised references.
 */
export async function lsRefs(
  url:      string,
  prefixes: string[] = [],
  opts:     HttpTransportOptions = {},
): Promise<DiscoveredRef[]> {
  const endpoint = appendPath(url, '/git-upload-pack');

  const args: Buffer[] = [
    encodePktLine('command=ls-refs\n'),
  ];
  // No capability header needed for a simple ls-refs
  args.push(Buffer.from('0001', 'ascii'));  // delim
  args.push(encodePktLine('symrefs\n'));
  args.push(encodePktLine('peel\n'));
  for (const p of prefixes) args.push(encodePktLine(`ref-prefix ${p}\n`));
  args.push(FLUSH_BUF);

  const body = Buffer.concat(args);

  const respBuf = await httpPost(endpoint, body, 'application/x-git-upload-pack-request', {
    'User-Agent':   'git/git-clone-ts',
    'Git-Protocol': 'version=2',
    ...opts.headers,
  });

  const { packets } = decodePktLines(respBuf);
  const refs: DiscoveredRef[] = [];

  for (const pkt of packets) {
    if (pkt.kind !== 'data') continue;
    const line = pkt.data.toString('utf8').trimEnd();
    const parts = line.split(' ');
    const oid     = parts[0];
    const refName = parts[1];
    if (!oid || !refName) continue;
    const ref: DiscoveredRef = { oid, refName };
    for (const attr of parts.slice(2)) {
      if (attr.startsWith('symref-target:')) ref.symref = attr.slice(14);
    }
    refs.push(ref);
  }

  return refs;
}

// ─── HTTP helpers ─────────────────────────────────────────────────────────────

async function httpGet(url: string, headers: Record<string, string>): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    const parsed = new URL(url);
    const requester = parsed.protocol === 'https:' ? httpsRequest : httpRequest;

    const req: ClientRequest = requester(
      url,
      { method: 'GET', headers },
      (res: IncomingMessage) => {
        if ((res.statusCode ?? 0) >= 400) {
          reject(new Error(`HTTP ${res.statusCode} for GET ${url}`));
          res.resume();
          return;
        }
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => resolve(Buffer.concat(chunks)));
        res.on('error', reject);
      },
    );
    req.on('error', reject);
    req.end();
  });
}

async function httpPost(
  url:         string,
  body:        Buffer,
  contentType: string,
  extraHeaders: Record<string, string>,
): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    const parsed = new URL(url);
    const requester = parsed.protocol === 'https:' ? httpsRequest : httpRequest;

    const headers: Record<string, string | number> = {
      'Content-Type':   contentType,
      'Content-Length': body.length,
      'Accept':         `application/x-${contentType.split('/x-').pop()?.split('-request').join('')}-result`,
      ...extraHeaders,
    };

    const req: ClientRequest = requester(
      url,
      { method: 'POST', headers },
      (res: IncomingMessage) => {
        if ((res.statusCode ?? 0) >= 400) {
          reject(new Error(`HTTP ${res.statusCode} for POST ${url}`));
          res.resume();
          return;
        }
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => resolve(Buffer.concat(chunks)));
        res.on('error', reject);
      },
    );
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

// ─── Response parsers ─────────────────────────────────────────────────────────

/**
 * Extract raw PACK data from a side-band-64k encoded fetch response.
 * Channel 1 = pack data, channel 2 = progress, channel 3 = error.
 */
function extractPackData(responseBuf: Buffer): Buffer {
  const { packets } = decodePktLines(responseBuf);
  const packChunks: Buffer[] = [];
  let seenNak = false;

  for (const pkt of packets) {
    if (pkt.kind !== 'data') continue;
    const payload = pkt.data;
    if (payload.length === 0) continue;

    // Side-band-64k: first byte is channel (1/2/3)
    const channel = payload[0];
    if (channel === 1) {
      packChunks.push(payload.subarray(1));
    } else if (channel === 3) {
      throw new Error(`Remote error: ${payload.subarray(1).toString('utf8')}`);
    }
    // channel 2 = progress: ignore

    // Plain (non-sideband) responses may just contain NAK\n or ACK … \n
    const text = payload.toString('utf8').trimEnd();
    if (text === 'NAK') { seenNak = true; continue; }
    if (text.startsWith('PACK')) packChunks.push(payload);
  }

  if (packChunks.length === 0 && !seenNak) {
    throw new Error('No pack data received from server');
  }

  return Buffer.concat(packChunks);
}

function parsePushResponse(buf: Buffer): PushResult {
  const { packets } = decodePktLines(buf);
  const result: PushResult = { unpackOk: false, refs: [] };

  for (const pkt of packets) {
    if (pkt.kind !== 'data') continue;
    const line = pkt.data.toString('utf8').trimEnd();

    // Side-band-64k: strip channel byte
    const stripped = pkt.data[0] && pkt.data[0] <= 3
      ? pkt.data.subarray(1).toString('utf8').trimEnd()
      : line;

    if (stripped === 'unpack ok') {
      result.unpackOk = true;
    } else if (stripped.startsWith('ok ')) {
      result.refs.push({ refName: stripped.slice(3), ok: true });
    } else if (stripped.startsWith('ng ')) {
      const rest = stripped.slice(3);
      const spIdx = rest.indexOf(' ');
      const refName = spIdx >= 0 ? rest.slice(0, spIdx) : rest;
      const message = spIdx >= 0 ? rest.slice(spIdx + 1) : '';
      result.refs.push({ refName, ok: false, message });
    }
  }

  return result;
}

// ─── URL utility ─────────────────────────────────────────────────────────────

function appendPath(base: string, path: string): string {
  return base.replace(/\/?$/, '') + path;
}
