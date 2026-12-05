import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SyntaxCheckRequest, SyntaxCheckerPort, SyntaxOutcome } from '../../factory/validation/port.js';
import { redactSecrets } from '../../safety/redact.js';
import type { ProcessRunnerPort } from '../process.js';
import { SANDBOX_ENV, sandboxArgs, type NodeSandboxFlags } from './node-permissions.js';

/** The part of the TypeScript compiler API the checker uses (loaded only if installed). */
export interface TypeScriptCompiler {
  readonly version: string;
  transpileModule(
    input: string,
    options: { fileName: string; reportDiagnostics: boolean; compilerOptions: Record<string, unknown> },
  ): { diagnostics?: readonly TsDiagnostic[] };
}

interface TsDiagnostic {
  readonly messageText: string | TsMessageChain;
  readonly start?: number;
}

interface TsMessageChain {
  readonly messageText: string;
  readonly next?: readonly TsMessageChain[];
}

/**
 * How the factory's own TypeScript can parse code:
 * - api: TypeScript 5/6 expose `transpileModule` (in-process, no file access).
 * - cli: TypeScript 7+ (the native compiler) exposes no stable JS API, so its
 *   `tsc` is run as a process on the single file.
 */
export type TypeScriptSupport =
  | { readonly kind: 'api'; readonly compiler: TypeScriptCompiler }
  | { readonly kind: 'cli'; readonly version: string; readonly tscPath: string };

/** Finds the TypeScript installed with the factory (a dev dependency), if any. */
export async function loadInstalledTypeScript(): Promise<TypeScriptSupport | undefined> {
  try {
    const mod = (await import('typescript')) as unknown as { default?: Partial<TypeScriptCompiler> } & Partial<TypeScriptCompiler>;
    const ts = mod.default ?? mod;
    if (typeof ts.transpileModule === 'function' && typeof ts.version === 'string') return { kind: 'api', compiler: ts as TypeScriptCompiler };
    const version = typeof ts.version === 'string' ? ts.version : typeof mod.version === 'string' ? mod.version : undefined;
    const major = Number(version?.split('.')[0]);
    if (version === undefined || !(major >= 7)) return undefined;
    const packageJson = fileURLToPath(import.meta.resolve('typescript/package.json'));
    return { kind: 'cli', version, tscPath: path.join(path.dirname(packageJson), 'bin', 'tsc') };
  } catch {
    return undefined;
  }
}

/** TypeScript diagnostics TS1000-TS1999 are syntax (parser and grammar) errors. */
const TSC_DIAGNOSTIC = /^(.*)\((\d+),(\d+)\): error TS(\d+): (.*)$/;

export const SYNTAX_CHECK_TIMEOUT_MS = 15_000;
const SYNTAX_CHECK_MAX_OUTPUT = 64 * 1024;

function flatten(text: string | TsMessageChain): string {
  if (typeof text === 'string') return text;
  return [text.messageText, ...(text.next ?? []).map(flatten)].join(' ');
}

function lineAt(text: string, index: number): number {
  return text.slice(0, index).split('\n').length;
}

export interface SyntaxValidatorOptions {
  readonly runner: ProcessRunnerPort;
  /** Absolute path of the Node.js executable (the factory's own, process.execPath). */
  readonly nodeExecutable: string;
  readonly sandbox: NodeSandboxFlags;
  readonly loadTypeScript: () => Promise<TypeScriptSupport | undefined>;
}

/**
 * Parses code without running it:
 * - JavaScript: `node --check <file>` (compiles, never executes), under the
 *   permission model with read access to the workspace only, an empty
 *   environment, a time limit and an output limit.
 * - TypeScript: the factory's own TypeScript compiler, syntax errors only.
 *   With TypeScript 5/6, `transpileModule` in-process (no file access).
 *   With TypeScript 7+, `tsc --noEmit --noResolve --noLib --ignoreConfig
 *   <file>` as a process (the factory's compiler, not workspace code; the
 *   workspace's tsconfig is ignored, imports are not resolved), keeping only
 *   TS1xxx diagnostics. Types are not checked either way: that would need
 *   the project's configuration and installed dependencies.
 */
export function createSyntaxValidator(options: SyntaxValidatorOptions): SyntaxCheckerPort {
  let typescript: Promise<TypeScriptSupport | undefined> | undefined;

  return {
    async check(request): Promise<SyntaxOutcome> {
      if (request.language === 'typescript') {
        typescript ??= options.loadTypeScript();
        const ts = await typescript;
        if (ts === undefined) {
          return { status: 'unsupported', message: 'TypeScript syntax was not checked: no suitable TypeScript compiler is installed with the factory.' };
        }
        return ts.kind === 'api' ? checkWithApi(ts.compiler, request.path, request.content) : checkWithTsc(ts, request, options);
      }

      const file = path.resolve(request.root, request.path);
      const sandbox = sandboxArgs(options.sandbox, request.root);
      if (sandbox === undefined) {
        return { status: 'unsupported', message: 'JavaScript syntax was not checked: this Node.js cannot restrict file access for the check.' };
      }
      const outcome = await options.runner.run({
        command: options.nodeExecutable,
        args: [...sandbox, '--check', file],
        cwd: request.root,
        env: SANDBOX_ENV,
        timeoutMs: SYNTAX_CHECK_TIMEOUT_MS,
        maxOutputBytes: SYNTAX_CHECK_MAX_OUTPUT,
        ...(request.signal ? { signal: request.signal } : {}),
      });
      const checker = 'node --check';
      switch (outcome.kind) {
        case 'exited': {
          if (outcome.exitCode === 0 && outcome.signal === null) return { status: 'valid', checker };
          const stderr = redactSecrets(outcome.stderr).split(file).join(request.path);
          const error = /^(SyntaxError: .*)$/m.exec(stderr)?.[1];
          if (error === undefined) {
            return { status: 'error', message: `node --check exited with code ${outcome.exitCode} without a syntax error: ${stderr.trim().split('\n')[0]?.slice(0, 200) ?? ''}` };
          }
          const line = new RegExp(`${request.path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:(\\d+)`).exec(stderr)?.[1];
          return { status: 'invalid', checker, message: error.slice(0, 300), ...(line !== undefined ? { line: Number(line) } : {}) };
        }
        case 'timeout':
          return { status: 'error', message: `node --check did not finish within ${SYNTAX_CHECK_TIMEOUT_MS / 1000} s` };
        case 'output_limit':
          return { status: 'error', message: 'node --check produced too much output' };
        case 'aborted':
          return { status: 'error', message: 'cancelled' };
        case 'not_found':
        case 'spawn_error':
          return { status: 'error', message: `Node.js could not be started: ${redactSecrets(outcome.message).slice(0, 200)}` };
      }
    },
  };
}

function checkWithApi(ts: TypeScriptCompiler, relPath: string, content: string): SyntaxOutcome {
  const checker = `TypeScript ${ts.version} parser`;
  try {
    const output = ts.transpileModule(content, {
      fileName: path.posix.basename(relPath),
      reportDiagnostics: true,
      compilerOptions: { target: 'esnext', module: 'esnext', jsx: 'preserve', noResolve: true, isolatedModules: true },
    });
    const first = output.diagnostics?.[0];
    if (first === undefined) return { status: 'valid', checker };
    return {
      status: 'invalid',
      checker,
      message: flatten(first.messageText).slice(0, 300),
      ...(first.start !== undefined ? { line: lineAt(content, first.start) } : {}),
    };
  } catch (error) {
    return { status: 'error', message: `The TypeScript parser failed: ${error instanceof Error ? error.message.slice(0, 200) : 'unknown error'}` };
  }
}

const TSC_TIMEOUT_MS = 30_000;
const TSC_MAX_OUTPUT = 256 * 1024;

async function checkWithTsc(
  ts: { readonly version: string; readonly tscPath: string },
  request: SyntaxCheckRequest,
  options: SyntaxValidatorOptions,
): Promise<SyntaxOutcome> {
  const checker = `TypeScript ${ts.version} tsc (syntax only)`;
  const outcome = await options.runner.run({
    command: options.nodeExecutable,
    args: [ts.tscPath, '--noEmit', '--pretty', 'false', '--noResolve', '--noLib', '--skipLibCheck', '--jsx', 'preserve', '--ignoreConfig', request.path],
    cwd: request.root,
    env: SANDBOX_ENV,
    timeoutMs: TSC_TIMEOUT_MS,
    maxOutputBytes: TSC_MAX_OUTPUT,
    ...(request.signal ? { signal: request.signal } : {}),
  });
  if (outcome.kind !== 'exited') {
    const why = outcome.kind === 'timeout' ? `did not finish within ${TSC_TIMEOUT_MS / 1000} s` : outcome.kind === 'output_limit' ? 'produced too much output' : outcome.kind === 'aborted' ? 'cancelled' : 'could not be started';
    return { status: 'error', message: `tsc ${why}` };
  }
  if (outcome.exitCode === 0 && outcome.signal === null) return { status: 'valid', checker };
  const lines = redactSecrets(`${outcome.stdout}\n${outcome.stderr}`).split(/\r?\n/);
  for (const line of lines) {
    const match = TSC_DIAGNOSTIC.exec(line.trim());
    const code = Number(match?.[4]);
    if (match && code >= 1000 && code < 2000) {
      return { status: 'invalid', checker, message: `TS${code}: ${(match[5] ?? '').slice(0, 300)}`, line: Number(match[2]) };
    }
  }
  // Only semantic diagnostics (expected without libraries or resolution), or none we recognise.
  if (lines.some((l) => /error TS5\d{3}/.test(l)) || outcome.signal !== null) {
    return { status: 'error', message: `tsc failed: ${lines.find((l) => l.trim() !== '')?.slice(0, 200) ?? `exit code ${outcome.exitCode}`}` };
  }
  return { status: 'valid', checker };
}
