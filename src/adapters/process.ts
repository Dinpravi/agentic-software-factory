import { spawn as nodeSpawn } from 'node:child_process';
import { fsErrorCode } from './fs-errors.js';

/** A command to run. Arguments are passed as an array, never through a shell. */
export interface ProcessRunRequest {
  readonly command: string;
  readonly args: readonly string[];
  /** Written to the child's stdin, which is then closed. */
  readonly stdin?: string;
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** The child is terminated after this many milliseconds. */
  readonly timeoutMs: number;
  /** The child is terminated once stdout exceeds this many bytes. */
  readonly maxOutputBytes: number;
  /** Aborting terminates the child. */
  readonly signal?: AbortSignal;
}

interface Captured {
  readonly stdout: string;
  /** The last part of stderr, at most MAX_STDERR_BYTES. */
  readonly stderr: string;
  readonly durationMs: number;
}

/**
 * How a run ended. Every outcome is a value: `run` never rejects.
 * - exited: the process ended by itself (or was killed by an outside signal).
 * - timeout / aborted / output_limit: the runner terminated it.
 * - not_found: the executable does not exist (ENOENT).
 * - spawn_error: it could not be started for another reason (e.g. EACCES).
 */
export type ProcessOutcome =
  | (Captured & { readonly kind: 'exited'; readonly exitCode: number | null; readonly signal: string | null })
  | (Captured & { readonly kind: 'timeout' | 'aborted' | 'output_limit' })
  | { readonly kind: 'not_found'; readonly message: string }
  | { readonly kind: 'spawn_error'; readonly code: string | undefined; readonly message: string };

/** Runs external processes. Injected so that tests never start real ones. */
export interface ProcessRunnerPort {
  run(request: ProcessRunRequest): Promise<ProcessOutcome>;
}

/** The parts of a Node ChildProcess the runner uses, so tests can supply a fake. */
export interface ChildProcessLike {
  readonly stdout: { on(event: 'data', listener: (chunk: Buffer | string) => void): unknown } | null;
  readonly stderr: { on(event: 'data', listener: (chunk: Buffer | string) => void): unknown } | null;
  readonly stdin: {
    on(event: 'error', listener: (error: Error) => void): unknown;
    end(data?: string): unknown;
  } | null;
  on(event: 'error', listener: (error: Error) => void): unknown;
  on(event: 'close', listener: (code: number | null, signal: string | null) => void): unknown;
  kill(signal?: NodeJS.Signals): boolean;
}

export type SpawnFunction = (
  command: string,
  args: readonly string[],
  options: {
    cwd?: string;
    env?: Record<string, string | undefined>;
    shell: false;
    stdio: ['pipe', 'pipe', 'pipe'];
    windowsHide: true;
  },
) => ChildProcessLike;

export interface ProcessRunnerOptions {
  readonly spawn?: SpawnFunction;
  /** Time between SIGTERM and SIGKILL when terminating a child. */
  readonly killGraceMs?: number;
  readonly now?: () => number;
}

/** Only the tail of stderr is kept: it holds the error, and it bounds memory. */
export const MAX_STDERR_BYTES = 64 * 1024;
export const DEFAULT_KILL_GRACE_MS = 5000;

/**
 * Creates a runner that spawns processes without a shell (`shell: false`), so
 * arguments are never interpreted: no expansion, no command chaining.
 *
 * Termination is SIGTERM, then SIGKILL after `killGraceMs` if the child is
 * still running. The promise settles once the child has closed, so no
 * process outlives a run (bounded by a final safety delay in case `close`
 * never arrives).
 */
export function createProcessRunner(options: ProcessRunnerOptions = {}): ProcessRunnerPort {
  const spawn = options.spawn ?? (nodeSpawn as unknown as SpawnFunction);
  const killGraceMs = options.killGraceMs ?? DEFAULT_KILL_GRACE_MS;
  const now = options.now ?? (() => Date.now());

  return {
    run(request) {
      return new Promise<ProcessOutcome>((resolve) => {
        const started = now();
        if (request.signal?.aborted) {
          resolve({ kind: 'aborted', stdout: '', stderr: '', durationMs: 0 });
          return;
        }

        let child: ChildProcessLike;
        try {
          child = spawn(request.command, request.args, {
            ...(request.cwd !== undefined ? { cwd: request.cwd } : {}),
            ...(request.env !== undefined ? { env: { ...request.env } } : {}),
            shell: false,
            stdio: ['pipe', 'pipe', 'pipe'],
            windowsHide: true,
          });
        } catch (error) {
          resolve(startFailure(error));
          return;
        }

        const stdoutChunks: Buffer[] = [];
        let stdoutBytes = 0;
        let stderr = Buffer.alloc(0);
        let reason: 'timeout' | 'aborted' | 'output_limit' | undefined;
        let settled = false;
        const timers: Array<ReturnType<typeof setTimeout>> = [];

        const captured = (): Captured => ({
          stdout: Buffer.concat(stdoutChunks).toString('utf8'),
          stderr: stderr.toString('utf8'),
          durationMs: now() - started,
        });

        const finish = (outcome: ProcessOutcome) => {
          if (settled) return;
          settled = true;
          for (const t of timers) clearTimeout(t);
          request.signal?.removeEventListener('abort', onAbort);
          resolve(outcome);
        };

        // A function, so the check is re-read after `kill` (which may close the child synchronously).
        const isSettled = () => settled;

        const kill = (signal: NodeJS.Signals) => {
          try {
            child.kill(signal);
          } catch {
            // Already gone; `close` (or the safety delay) settles the run.
          }
        };

        const terminate = (why: 'timeout' | 'aborted' | 'output_limit') => {
          if (reason !== undefined || settled) return;
          reason = why;
          kill('SIGTERM');
          if (isSettled()) return;
          timers.push(
            setTimeout(() => {
              if (isSettled()) return;
              kill('SIGKILL');
              if (isSettled()) return;
              // If the child never reports `close`, settle anyway.
              timers.push(setTimeout(() => finish({ kind: why, ...captured() }), killGraceMs));
            }, killGraceMs),
          );
        };

        function onAbort() {
          terminate('aborted');
        }

        child.stdout?.on('data', (chunk) => {
          if (reason !== undefined) return;
          const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
          stdoutBytes += buf.length;
          if (stdoutBytes > request.maxOutputBytes) {
            terminate('output_limit');
            return;
          }
          stdoutChunks.push(buf);
        });
        child.stderr?.on('data', (chunk) => {
          const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
          stderr = Buffer.concat([stderr, buf]);
          if (stderr.length > MAX_STDERR_BYTES) stderr = stderr.subarray(stderr.length - MAX_STDERR_BYTES);
        });
        child.on('error', (error) => {
          // Spawn failures arrive here (ENOENT for a missing executable).
          if (reason === undefined) finish(startFailure(error));
        });
        child.on('close', (exitCode, signal) => {
          finish(reason !== undefined ? { kind: reason, ...captured() } : { kind: 'exited', exitCode, signal, ...captured() });
        });

        timers.push(setTimeout(() => terminate('timeout'), request.timeoutMs));
        request.signal?.addEventListener('abort', onAbort, { once: true });

        // A child that exits early makes stdin emit EPIPE; that is not an error of ours.
        child.stdin?.on('error', () => undefined);
        child.stdin?.end(request.stdin ?? '');
      });
    },
  };
}

function startFailure(error: unknown): ProcessOutcome {
  const code = fsErrorCode(error);
  const message = error instanceof Error ? error.message : String(error);
  return code === 'ENOENT' ? { kind: 'not_found', message } : { kind: 'spawn_error', code, message };
}

/** The real runner, used by the CLI. */
export const nodeProcessRunner: ProcessRunnerPort = createProcessRunner();
