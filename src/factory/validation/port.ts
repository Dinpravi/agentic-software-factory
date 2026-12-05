import type { ProcessOutcome } from '../../adapters/process.js';
import type { Result } from '../../types/index.js';

/**
 * Ports the validation service uses to look at, parse and (under the test
 * policy) run workspace code. None of them knows about Claude Code: the
 * validator never relies on the execution provider.
 */

export type ReadErrorCode = 'not_found' | 'outside_workspace' | 'symlink' | 'not_a_file' | 'too_large' | 'unreadable';

export interface ReadError {
  readonly code: ReadErrorCode;
  readonly message: string;
}

export interface FileContent {
  readonly bytes: Uint8Array;
  readonly size: number;
}

/** Reads workspace files without following symbolic links and without writing. */
export interface WorkspaceReaderPort {
  /**
   * Reads the regular file `relPath` inside the canonical `root`. Refuses
   * paths outside the root, any symbolic link on the way, non-files and
   * files larger than `maxBytes`.
   */
  read(root: string, relPath: string, maxBytes: number): Result<FileContent, ReadError>;
}

export type CodeLanguage = 'javascript' | 'typescript';

export interface SyntaxCheckRequest {
  readonly language: CodeLanguage;
  /** Canonical workspace root. */
  readonly root: string;
  /** Workspace-relative path of the file. */
  readonly path: string;
  /** The file's content, as read by the validator. */
  readonly content: string;
  readonly signal?: AbortSignal;
}

/**
 * - valid / invalid: the file was parsed (not run).
 * - unsupported: no parser for this language is available here.
 * - error: the checker itself failed (timeout, crash), so nothing is known.
 */
export type SyntaxOutcome =
  | { readonly status: 'valid'; readonly checker: string }
  | { readonly status: 'invalid'; readonly checker: string; readonly message: string; readonly line?: number }
  | { readonly status: 'unsupported'; readonly message: string }
  | { readonly status: 'error'; readonly message: string };

/** Parses JavaScript or TypeScript source without running it. */
export interface SyntaxCheckerPort {
  check(request: SyntaxCheckRequest): Promise<SyntaxOutcome>;
}

export interface TestRunRequest {
  /** Canonical workspace root (also the only readable directory). */
  readonly root: string;
  /** Workspace-relative test file, already approved by the test policy. */
  readonly file: string;
  readonly timeoutMs: number;
  readonly maxOutputBytes: number;
  readonly signal?: AbortSignal;
}

export interface TestRunOutcome {
  /** Executable and arguments, for the record. */
  readonly command: readonly string[];
  readonly outcome: ProcessOutcome;
}

/** Runs one approved test file in a restricted process. */
export interface TestRunnerPort {
  /** What isolation the runner applies, and what it does not (for the report). */
  readonly isolationNotes: readonly string[];
  run(request: TestRunRequest): Promise<TestRunOutcome>;
}
