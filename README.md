# git-ts

> **A complete Git implementation written from scratch in TypeScript — and yes, this repo pushes itself.**

This repository is committed, tagged, and pushed to GitHub **using its own implementation**. No `git` binary is involved in the push workflow; every object is packed and uploaded by the code living in `src/`.

## Self-hosting proof

```sh
# The last push of this very repo was executed with:
GH_TOKEN=<token> node --import tsx/esm bin/git-ts.js push origin main
# Writing objects: 100% (107/107), done.
```

The commit `e2d95f0` (which added the `push` command itself) was the first one shipped this way. From that point on, all updates to this repo travel through the same HTTP Smart Protocol stack described below.

---

## What's implemented

| Command | Description |
|---|---|
| `init` | Initialise a new repository |
| `clone` | Clone a remote repository over HTTPS |
| `add` | Stage files to the index |
| `commit` | Record a new commit |
| `status` | Show working-tree / index status |
| `log` | Display commit history |
| `diff` | Show working-tree or commit diffs |
| `branch` | Create / list branches |
| `tag` | Create / list tags |
| `fetch` | Download objects and refs from a remote |
| `push` | Upload objects and update remote refs |
| `checkout` | Switch branches or restore files |
| `hash-object` | Compute object ID |
| `cat-file` | Inspect objects |
| `write-tree` | Write a tree object from the index |
| `ls-files` | List index entries |

---

## Architecture

```
src/
├── cli/          CLI router (bin/git-ts.js entry point)
├── config/       .git/config parser and accessors
├── hash/         SHA-1 / SHA-256 abstraction
├── network/      pkt-line, upload-pack, receive-pack wire protocol
├── objects/      Loose object read/write, object database
├── pack/         Packfile builder and parser
├── plumbing/     add, commit, checkout, branch, tag, diff …
├── refs/         Ref store (HEAD, branches, tags, packed-refs)
├── repository/   Repository handle — ties everything together
└── transport/    clone, fetch, push (HTTP Smart Protocol)
```

The push path:

1. `GET /info/refs?service=git-receive-pack` — discover what the remote already has
2. Walk commits/trees/blobs reachable from local tips but **not** from remote tips
3. Pack those objects into a binary packfile (`src/pack/packfile.ts`)
4. `POST /git-receive-pack` — send ref-update commands + packfile
5. Parse `report-status` from the server response

---

## Usage

```sh
npm install          # only dev dependency is typescript + tsx
node --import tsx/esm bin/git-ts.js <command> [args]

# or, after npm link / adding to PATH:
git-ts clone https://github.com/Lojhan/git-clone.git
git-ts add .
git-ts commit -m "message"
GH_TOKEN=<token> git-ts push origin main
```

Authentication for HTTPS remotes is read from the first set environment variable: `GH_TOKEN`, `GITHUB_TOKEN`, or `GIT_TOKEN`.

---

## Tests

219 tests, zero external test frameworks — just Node's built-in `node:test`.

```sh
npm test
# tests 219 | pass 219 | fail 0
```

---

## Requirements

- Node.js ≥ 22.0.0
- No native addons, no C extensions — pure TypeScript/JavaScript
