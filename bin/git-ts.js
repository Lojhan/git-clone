#!/usr/bin/env node
import { fileURLToPath } from 'url';
import { dirname, resolve } from 'path';
import { spawn } from 'child_process';

const __dirname  = dirname(fileURLToPath(import.meta.url));
const cliPath    = resolve(__dirname, '../src/cli/index.ts');
// Resolve tsx loader absolutely so it works from any cwd
const tsxLoader  = new URL('../node_modules/tsx/dist/esm/index.mjs', import.meta.url).href;

const child = spawn(
  process.execPath,
  ['--import', tsxLoader, cliPath, ...process.argv.slice(2)],
  { stdio: 'inherit', env: process.env },
);

child.on('exit', (code) => process.exit(code ?? 0));
