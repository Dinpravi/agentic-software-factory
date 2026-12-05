import type { ProcessOutcome, ProcessRunRequest, ProcessRunnerPort } from '../../src/adapters/process.js';

/** A process runner whose outcomes are scripted by the test. No process is ever started. */
export class FakeProcessRunner implements ProcessRunnerPort {
  readonly calls: ProcessRunRequest[] = [];

  constructor(private readonly respond: (request: ProcessRunRequest, index: number) => ProcessOutcome | Promise<ProcessOutcome>) {}

  run(request: ProcessRunRequest): Promise<ProcessOutcome> {
    const index = this.calls.push(request) - 1;
    return Promise.resolve().then(() => this.respond(request, index));
  }
}

/** A runner for tests that must not start any process. */
export function noProcessRunner(): FakeProcessRunner {
  return new FakeProcessRunner((request) => {
    throw new Error(`unexpected process: ${request.command}`);
  });
}

export function exited(
  stdout: string,
  options: { exitCode?: number | null; stderr?: string; signal?: string | null } = {},
): ProcessOutcome {
  return {
    kind: 'exited',
    exitCode: options.exitCode === undefined ? 0 : options.exitCode,
    signal: options.signal ?? null,
    stdout,
    stderr: options.stderr ?? '',
    durationMs: 1234,
  };
}

/** A successful `claude -p --output-format json` envelope carrying `structured`. */
export function claudeResult(structured: unknown, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: JSON.stringify(structured),
    structured_output: structured,
    api_error_status: null,
    total_cost_usd: 0.0421,
    num_turns: 2,
    session_id: '00000000-0000-0000-0000-000000000000',
    ...extra,
  });
}

/** `claude --version` succeeding. */
export const VERSION_OK: ProcessOutcome = exited('2.1.335 (Claude Code)\n');
