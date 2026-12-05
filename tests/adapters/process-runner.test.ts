import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_STDERR_BYTES,
  createProcessRunner,
  type ChildProcessLike,
  type ProcessRunRequest,
  type SpawnFunction,
} from '../../src/adapters/process.js';
import { fsError } from '../support/fakes.js';

/**
 * A stand-in for a child process. `onKill` decides how it reacts to signals:
 * 'exit' closes on SIGTERM, 'stubborn' only on SIGKILL, 'hung' never.
 */
class FakeChild extends EventEmitter implements ChildProcessLike {
  readonly stdout = new EventEmitter();
  readonly stderr = new EventEmitter();
  stdinData: string | undefined;
  readonly kills: string[] = [];
  readonly stdin = {
    on: (_event: 'error', _listener: (error: Error) => void) => this.stdin,
    end: (data?: string) => {
      this.stdinData = data;
      return this.stdin;
    },
  };

  constructor(private readonly onKill: 'exit' | 'stubborn' | 'hung' = 'exit') {
    super();
  }

  kill(signal?: NodeJS.Signals): boolean {
    this.kills.push(signal ?? 'SIGTERM');
    if (this.onKill === 'exit' || (this.onKill === 'stubborn' && signal === 'SIGKILL')) {
      setTimeout(() => this.emit('close', null, signal ?? 'SIGTERM'), 0);
    }
    return true;
  }

  out(text: string) {
    this.stdout.emit('data', Buffer.from(text));
  }
  err(text: string) {
    this.stderr.emit('data', Buffer.from(text));
  }
  exit(code: number) {
    this.emit('close', code, null);
  }
}

function setup(child = new FakeChild()) {
  const calls: Array<{ command: string; args: readonly string[]; options: Parameters<SpawnFunction>[2] }> = [];
  const spawn: SpawnFunction = (command, args, options) => {
    calls.push({ command, args, options });
    return child;
  };
  let clock = 1000;
  const runner = createProcessRunner({ spawn, killGraceMs: 5000, now: () => clock });
  return { child, calls, runner, advance: (ms: number) => (clock += ms) };
}

const request = (overrides: Partial<ProcessRunRequest> = {}): ProcessRunRequest => ({
  command: 'claude',
  args: ['-p', '--output-format', 'json'],
  stdin: 'prompt text',
  cwd: '/virtual/tmp',
  env: { HOME: '/virtual/home', PATH: '/usr/bin' },
  timeoutMs: 60_000,
  maxOutputBytes: 1000,
  ...overrides,
});

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('createProcessRunner', () => {
  it('spawns without a shell, with argument array, cwd and env, and writes stdin', async () => {
    const { child, calls, runner, advance } = setup();
    const run = runner.run(request({ args: ['--flag', 'value; rm -rf / $(whoami)'] }));
    child.out('{"ok":');
    child.out('true}');
    child.err('warning\n');
    advance(250);
    child.exit(0);
    await expect(run).resolves.toEqual({
      kind: 'exited',
      exitCode: 0,
      signal: null,
      stdout: '{"ok":true}',
      stderr: 'warning\n',
      durationMs: 250,
    });
    expect(calls).toEqual([
      {
        command: 'claude',
        args: ['--flag', 'value; rm -rf / $(whoami)'], // passed verbatim, never interpreted
        options: { cwd: '/virtual/tmp', env: { HOME: '/virtual/home', PATH: '/usr/bin' }, shell: false, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true },
      },
    ]);
    expect(child.stdinData).toBe('prompt text');
  });

  it('reports the exit code of a failing process', async () => {
    const { child, runner } = setup();
    const run = runner.run(request());
    child.err('boom');
    child.exit(3);
    await expect(run).resolves.toMatchObject({ kind: 'exited', exitCode: 3, stderr: 'boom' });
  });

  it('reports a missing executable as not_found', async () => {
    const { child, runner } = setup();
    const run = runner.run(request());
    child.emit('error', Object.assign(new Error('spawn claude ENOENT'), { code: 'ENOENT' }));
    child.exit(-2); // Node may also emit close; it must not change the outcome
    await expect(run).resolves.toEqual({ kind: 'not_found', message: 'spawn claude ENOENT' });
  });

  it('reports other start failures as spawn_error, including synchronous throws', async () => {
    const { child, runner } = setup();
    const run = runner.run(request());
    child.emit('error', fsError('EACCES'));
    await expect(run).resolves.toMatchObject({ kind: 'spawn_error', code: 'EACCES' });

    const throwing = createProcessRunner({
      spawn: () => {
        throw new TypeError('bad options');
      },
    });
    await expect(throwing.run(request())).resolves.toEqual({ kind: 'spawn_error', code: undefined, message: 'bad options' });
  });

  describe('timeout', () => {
    it('sends SIGTERM at the timeout and reports timeout once the child has closed', async () => {
      const { child, runner } = setup();
      const run = runner.run(request({ timeoutMs: 10_000 }));
      child.out('partial');
      await vi.advanceTimersByTimeAsync(9_999);
      expect(child.kills).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      expect(child.kills).toEqual(['SIGTERM']);
      await vi.advanceTimersByTimeAsync(1);
      await expect(run).resolves.toMatchObject({ kind: 'timeout', stdout: 'partial' });
      expect(vi.getTimerCount()).toBe(0); // nothing left behind
    });

    it('escalates to SIGKILL when the child ignores SIGTERM', async () => {
      const { child, runner } = setup(new FakeChild('stubborn'));
      const run = runner.run(request({ timeoutMs: 1000 }));
      await vi.advanceTimersByTimeAsync(1000);
      expect(child.kills).toEqual(['SIGTERM']);
      await vi.advanceTimersByTimeAsync(5000);
      expect(child.kills).toEqual(['SIGTERM', 'SIGKILL']);
      await vi.advanceTimersByTimeAsync(1);
      await expect(run).resolves.toMatchObject({ kind: 'timeout' });
      expect(vi.getTimerCount()).toBe(0);
    });

    it('still settles if the child never reports close', async () => {
      const { child, runner } = setup(new FakeChild('hung'));
      const run = runner.run(request({ timeoutMs: 1000 }));
      await vi.advanceTimersByTimeAsync(1000 + 5000 + 5000);
      expect(child.kills).toEqual(['SIGTERM', 'SIGKILL']);
      await expect(run).resolves.toMatchObject({ kind: 'timeout' });
    });

    it('clears its timers when the process ends normally', async () => {
      const { child, runner } = setup();
      const run = runner.run(request());
      child.exit(0);
      await run;
      expect(vi.getTimerCount()).toBe(0);
      expect(child.kills).toEqual([]);
    });
  });

  describe('cancellation', () => {
    it('terminates the child when the signal aborts', async () => {
      const { child, runner } = setup();
      const controller = new AbortController();
      const run = runner.run(request({ signal: controller.signal }));
      controller.abort();
      expect(child.kills).toEqual(['SIGTERM']);
      await vi.advanceTimersByTimeAsync(1);
      await expect(run).resolves.toMatchObject({ kind: 'aborted' });
      expect(vi.getTimerCount()).toBe(0);
    });

    it('does not start a process when already aborted', async () => {
      const { calls, runner } = setup();
      const controller = new AbortController();
      controller.abort();
      await expect(runner.run(request({ signal: controller.signal }))).resolves.toMatchObject({ kind: 'aborted' });
      expect(calls).toHaveLength(0);
    });

    it('stops listening to the signal after the run', async () => {
      const { child, runner } = setup();
      const controller = new AbortController();
      const run = runner.run(request({ signal: controller.signal }));
      child.exit(0);
      await run;
      controller.abort();
      expect(child.kills).toEqual([]);
    });

    it('terminates only once, even if timeout and abort both fire', async () => {
      const { child, runner } = setup(new FakeChild('stubborn'));
      const controller = new AbortController();
      const run = runner.run(request({ signal: controller.signal, timeoutMs: 1000 }));
      controller.abort();
      await vi.advanceTimersByTimeAsync(1000);
      expect(child.kills).toEqual(['SIGTERM']);
      await vi.advanceTimersByTimeAsync(5001);
      await expect(run).resolves.toMatchObject({ kind: 'aborted' });
    });
  });

  describe('output limits', () => {
    it('terminates a child whose stdout exceeds the limit and keeps only output within it', async () => {
      const { child, runner } = setup();
      const run = runner.run(request({ maxOutputBytes: 10 }));
      child.out('12345');
      child.out('678901');
      child.out('more after the limit');
      expect(child.kills).toEqual(['SIGTERM']);
      await vi.advanceTimersByTimeAsync(1);
      await expect(run).resolves.toMatchObject({ kind: 'output_limit', stdout: '12345' });
    });

    it('keeps only the tail of a very large stderr', async () => {
      const { child, runner } = setup();
      const run = runner.run(request());
      child.err('x'.repeat(MAX_STDERR_BYTES));
      child.err('THE END');
      child.exit(1);
      const outcome = await run;
      expect(outcome.kind === 'exited' && outcome.stderr.length).toBe(MAX_STDERR_BYTES);
      expect(outcome.kind === 'exited' && outcome.stderr.endsWith('THE END')).toBe(true);
    });
  });

  it('reports a child killed by an outside signal as exited with that signal', async () => {
    const { child, runner } = setup();
    const run = runner.run(request());
    child.emit('close', null, 'SIGKILL');
    await expect(run).resolves.toMatchObject({ kind: 'exited', exitCode: null, signal: 'SIGKILL' });
  });
});
