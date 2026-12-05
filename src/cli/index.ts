#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultDeps, defaultExecutionDeps, defaultPlanDeps, defaultTicketDeps, defaultValidationDeps, runCli } from './run.js';

// Compiled location is <root>/dist/cli/index.js, so the project root is two levels up.
const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

// Ctrl+C cancels running work (and stops any child process) instead of
// killing the factory mid-way; a second Ctrl+C exits immediately.
const interrupt = new AbortController();
process.once('SIGINT', () => {
  interrupt.abort();
  process.once('SIGINT', () => process.exit(130));
});

const exitCode = await runCli(process.argv.slice(2), {
  rootDir,
  cwd: process.cwd(),
  env: process.env,
  deps: defaultDeps,
  tickets: defaultTicketDeps,
  planning: defaultPlanDeps,
  execution: defaultExecutionDeps,
  validation: defaultValidationDeps,
  signal: interrupt.signal,
  stdout: (text) => process.stdout.write(`${text}\n`),
  stderr: (text) => process.stderr.write(`${text}\n`),
});
process.exitCode = exitCode;
