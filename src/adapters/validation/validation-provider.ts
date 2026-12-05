import type { SyntaxCheckerPort, TestRunnerPort, WorkspaceReaderPort } from '../../factory/validation/port.js';
import type { ProcessRunnerPort } from '../process.js';
import { nodeSandboxFlags } from './node-permissions.js';
import { createSyntaxValidator, type TypeScriptSupport } from './syntax-validator.js';
import { createTestRunner } from './test-runner.js';
import { createWorkspaceReader, type ReaderFs } from './workspace-reader.js';

export interface LocalValidationTools {
  readonly reader: WorkspaceReaderPort;
  readonly syntax: SyntaxCheckerPort;
  readonly tests: TestRunnerPort;
}

export interface LocalValidationOptions {
  readonly runner: ProcessRunnerPort;
  /** The factory's own Node.js (process.execPath): never one found in the workspace or on PATH. */
  readonly nodeExecutable: string;
  /** Flags this Node.js accepts (process.allowedNodeEnvironmentFlags), to pick permission flags. */
  readonly nodeFlags: ReadonlySet<string>;
  readonly loadTypeScript: () => Promise<TypeScriptSupport | undefined>;
  readonly readerFs?: ReaderFs;
}

/**
 * The local, process-based validation tools: workspace reader, syntax
 * checker and restricted test runner. No Claude Code, no network service.
 */
export function createLocalValidationTools(options: LocalValidationOptions): LocalValidationTools {
  const sandbox = nodeSandboxFlags(options.nodeFlags);
  return {
    reader: createWorkspaceReader(options.readerFs),
    syntax: createSyntaxValidator({ runner: options.runner, nodeExecutable: options.nodeExecutable, sandbox, loadTypeScript: options.loadTypeScript }),
    tests: createTestRunner({ runner: options.runner, nodeExecutable: options.nodeExecutable, sandbox }),
  };
}
