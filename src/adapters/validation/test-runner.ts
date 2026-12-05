import path from 'node:path';
import type { TestRunnerPort } from '../../factory/validation/port.js';
import type { ProcessRunnerPort } from '../process.js';
import { SANDBOX_ENV, isolationNotes, sandboxArgs, type NodeSandboxFlags } from './node-permissions.js';

export interface TestRunnerOptions {
  readonly runner: ProcessRunnerPort;
  /** Absolute path of the Node.js executable (the factory's own, process.execPath). */
  readonly nodeExecutable: string;
  readonly sandbox: NodeSandboxFlags;
}

/**
 * Runs one test file that the test policy approved:
 *
 *   node --permission --allow-fs-read=<workspace> --no-addons
 *        --test-reporter=tap <workspace>/<file>
 *
 * Running a `node:test` file directly executes its tests and exits non-zero
 * if any fail; TAP output gives the individual cases. No shell, no npm, no
 * package scripts, an empty environment, the workspace as working directory,
 * a time limit, an output limit, and cancellation through the AbortSignal
 * (SIGTERM, then SIGKILL; see ProcessRunnerPort).
 */
export function createTestRunner(options: TestRunnerOptions): TestRunnerPort {
  return {
    isolationNotes: isolationNotes(options.sandbox),
    async run(request) {
      const file = path.resolve(request.root, request.file);
      const sandbox = sandboxArgs(options.sandbox, request.root);
      if (sandbox === undefined) {
        return {
          command: [],
          outcome: {
            kind: 'spawn_error',
            code: undefined,
            message: options.sandbox.permissionFlag === undefined
              ? 'this Node.js has no permission model, so test code is not run'
              : 'the workspace path contains a comma, which the permission flags cannot express',
          },
        };
      }
      const args = [...sandbox, '--test-reporter=tap', file];
      const outcome = await options.runner.run({
        command: options.nodeExecutable,
        args,
        cwd: request.root,
        env: SANDBOX_ENV,
        timeoutMs: request.timeoutMs,
        maxOutputBytes: request.maxOutputBytes,
        ...(request.signal ? { signal: request.signal } : {}),
      });
      return { command: [options.nodeExecutable, ...args], outcome };
    },
  };
}
