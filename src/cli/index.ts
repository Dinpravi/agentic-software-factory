#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultDeps, runCli } from './run.js';

// Compiled location is <root>/dist/cli/index.js, so the project root is two levels up.
const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

process.exitCode = runCli(process.argv.slice(2), {
  rootDir,
  env: process.env,
  deps: defaultDeps,
  stdout: (text) => process.stdout.write(`${text}\n`),
  stderr: (text) => process.stderr.write(`${text}\n`),
});
