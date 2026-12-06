import path from 'node:path';
import type { WorkspaceSnapshot } from '../../adapters/workspace.js';
import type { FileInspection, FileLanguage, SyntaxVerdict } from '../../types/index.js';
import { Cancelled, safetyOf, VALIDATION_LIMITS, type AddCheck, type ValidationDeps } from './context.js';
import { decodeText, findMalformedOutput, isJsonWithComments, languageOf, mayBeEmpty } from './files.js';
import { checkHtml, checkJson } from './syntax.js';

/** The files an execution changed, as the factory observed them. */
export interface ObservedChanges {
  readonly created: readonly string[];
  readonly modified: readonly string[];
  readonly deleted: readonly string[];
}

function inSkippedDir(rel: string, snapshot: WorkspaceSnapshot): boolean {
  return snapshot.skippedDirs.some((d) => rel === d || rel.startsWith(`${d}/`));
}

/**
 * Steps 3 and 4 of validation: every created or modified file exists, is
 * readable, non-empty and not obviously malformed, and its syntax is checked;
 * every deleted file is absent. Decoded texts go into `contents` for reuse by
 * the test step.
 */
export async function inspectFiles(
  changes: ObservedChanges,
  current: WorkspaceSnapshot,
  root: string,
  deps: ValidationDeps,
  add: AddCheck,
  files: FileInspection[],
  contents: Map<string, string | null>,
  warnings: string[],
  ensureNotAborted: () => void,
  signal: AbortSignal | undefined,
): Promise<void> {
  const expected = [
    ...changes.created.map((p) => ({ path: p, change: 'created' as const })),
    ...changes.modified.map((p) => ({ path: p, change: 'modified' as const })),
  ].sort((a, b) => a.path.localeCompare(b.path));
  let processChecks = 0;

  for (const [index, item] of expected.entries()) {
    ensureNotAborted();
    const rel = item.path;
    const language = languageOf(rel);
    const record = (status: FileInspection['status'], syntax: SyntaxVerdict, size?: number) =>
      files.push({ path: rel, change: item.change, language, ...(size !== undefined ? { size } : {}), status, syntax });

    if (index >= VALIDATION_LIMITS.maxInspectedFiles) {
      add({ id: `file:${rel}`, category: 'file', status: 'skipped', basis: 'not_tested', target: rel, message: `Not inspected: more than ${VALIDATION_LIMITS.maxInspectedFiles} changed files.` });
      record('not_inspected', 'not_checked');
      continue;
    }
    const entry = current.entries.get(rel);
    if (entry === undefined) {
      if (inSkippedDir(rel, current)) {
        add({ id: `file:${rel}`, category: 'file', status: 'skipped', basis: 'not_tested', target: rel, message: 'Not inspected: inside a directory the validator does not track (.git, node_modules).' });
        record('not_inspected', 'not_checked');
      } else {
        add({ id: `file:${rel}`, category: 'file', status: 'failed', basis: 'static', target: rel, message: `${rel} was ${item.change} by the execution but no longer exists.` });
        record('problem', 'not_checked');
      }
      continue;
    }
    if (entry.kind !== 'file') {
      add({ id: `file:${rel}`, category: 'file', status: 'skipped', basis: 'not_tested', target: rel, message: `Not inspected: ${rel} is ${entry.kind === 'symlink' ? 'a symbolic link (never followed)' : 'not a regular file'}.` });
      record('not_inspected', 'not_checked');
      continue;
    }

    const access = safetyOf(deps).evaluate({ kind: 'file_access', access: 'read', path: rel });
    if (access.decision !== 'allowed') {
      add({ id: `file:${rel}`, category: 'file', status: 'failed', basis: 'static', target: rel, message: `Not read (${access.policyId}): ${access.reason}` });
      record('problem', 'not_checked', entry.size);
      continue;
    }
    const read = deps.reader.read(root, rel, VALIDATION_LIMITS.maxFileBytes);
    if (!read.ok) {
      const tooLarge = read.error.code === 'too_large';
      add({ id: `file:${rel}`, category: 'file', status: tooLarge ? 'skipped' : 'failed', basis: tooLarge ? 'not_tested' : 'static', target: rel, message: `${rel}: ${read.error.message}` });
      record(tooLarge ? 'not_inspected' : 'problem', 'not_checked', entry.size);
      continue;
    }
    const { bytes, size } = read.value;
    if (size === 0 && !mayBeEmpty(rel)) {
      add({ id: `file:${rel}`, category: 'file', status: 'failed', basis: 'static', target: rel, message: `${rel} is empty.` });
      record('problem', 'not_checked', size);
      continue;
    }
    if (language === 'binary') {
      add({ id: `file:${rel}`, category: 'file', status: 'passed', basis: 'static', target: rel, message: `${rel} exists and is readable (${size} bytes; binary, content not inspected).` });
      record('ok', 'not_applicable', size);
      continue;
    }
    const text = decodeText(bytes);
    if (text === null) {
      const known = language !== 'other';
      add({
        id: `file:${rel}`,
        category: 'file',
        status: known ? 'failed' : 'skipped',
        basis: known ? 'static' : 'not_supported',
        target: rel,
        message: known ? `${rel} is not valid UTF-8 text.` : `${rel} is not UTF-8 text; its format is not supported.`,
      });
      record(known ? 'problem' : 'not_inspected', 'not_checked', size);
      continue;
    }
    contents.set(rel, text);
    const malformed = size === 0 ? [] : findMalformedOutput(rel, language, text);
    add(
      malformed.length === 0
        ? { id: `file:${rel}`, category: 'file', status: 'passed', basis: 'static', target: rel, message: `${rel} exists, is readable and ${size === 0 ? 'is allowed to be empty' : `is not empty (${size} bytes)`}.` }
        : { id: `file:${rel}`, category: 'file', status: 'failed', basis: 'static', target: rel, message: `Malformed output: ${malformed.join('; ')}.` },
    );

    // Syntax.
    const verdict = await checkSyntax(rel, language, text, root, deps, add, warnings, processChecks, signal);
    if (verdict.usedProcess) processChecks++;
    record(malformed.length === 0 ? 'ok' : 'problem', verdict.syntax, size);
  }

  for (const rel of [...changes.deleted].sort()) {
    const present = current.entries.has(rel);
    add({
      id: `file:${rel}`,
      category: 'file',
      status: present ? 'failed' : 'passed',
      basis: 'static',
      target: rel,
      message: present ? `${rel} was deleted by the execution but exists again.` : `${rel} was deleted by the execution and is absent.`,
    });
    files.push({ path: rel, change: 'deleted', language: languageOf(rel), status: present ? 'problem' : 'ok', syntax: 'not_applicable' });
  }
}

async function checkSyntax(
  rel: string,
  language: FileLanguage,
  text: string,
  root: string,
  deps: ValidationDeps,
  add: AddCheck,
  warnings: string[],
  processChecks: number,
  signal: AbortSignal | undefined,
): Promise<{ syntax: SyntaxVerdict; usedProcess: boolean }> {
  const id = `syntax:${rel}`;
  const pass = (message: string) => add({ id, category: 'syntax', status: 'passed', basis: 'static', target: rel, message });
  const fail = (message: string, line?: number) =>
    add({ id, category: 'syntax', status: 'failed', basis: 'static', target: rel, message: `${rel}${line !== undefined ? `:${line}` : ''}: ${message}` });

  switch (language) {
    case 'text':
    case 'binary':
      return { syntax: 'not_applicable', usedProcess: false };
    case 'other':
      add({ id, category: 'syntax', status: 'skipped', basis: 'not_supported', target: rel, message: `No syntax check is available for ${path.posix.extname(rel) || 'this kind of'} file.` });
      return { syntax: 'not_supported', usedProcess: false };
    case 'json': {
      const outcome = checkJson(text);
      if (outcome.valid) {
        pass('Valid JSON (parsed).');
        return { syntax: 'valid', usedProcess: false };
      }
      if (isJsonWithComments(rel)) {
        add({ id, category: 'syntax', status: 'skipped', basis: 'not_supported', target: rel, message: `${rel} may contain comments (JSONC), which is not checked.` });
        return { syntax: 'not_supported', usedProcess: false };
      }
      fail(outcome.message, outcome.line);
      return { syntax: 'invalid', usedProcess: false };
    }
    case 'html': {
      const outcome = checkHtml(text);
      if (outcome.valid) pass('HTML structure is well formed (structural check, not full HTML validation).');
      else fail(outcome.message, outcome.line);
      return { syntax: outcome.valid ? 'valid' : 'invalid', usedProcess: false };
    }
    case 'javascript':
    case 'typescript': {
      if (processChecks >= VALIDATION_LIMITS.maxProcessSyntaxChecks) {
        add({ id, category: 'syntax', status: 'skipped', basis: 'not_tested', target: rel, message: `Not checked: more than ${VALIDATION_LIMITS.maxProcessSyntaxChecks} code files.` });
        return { syntax: 'not_checked', usedProcess: false };
      }
      const outcome = await deps.syntax.check({ language, root, path: rel, content: text, ...(signal ? { signal } : {}) });
      switch (outcome.status) {
        case 'valid':
          pass(`Parsed without syntax errors (${outcome.checker}; the code was not run${language === 'typescript' ? ', types were not checked' : ''}).`);
          return { syntax: 'valid', usedProcess: true };
        case 'invalid':
          fail(`${outcome.message} (${outcome.checker})`, outcome.line);
          return { syntax: 'invalid', usedProcess: true };
        case 'unsupported':
          add({ id, category: 'syntax', status: 'skipped', basis: 'not_supported', target: rel, message: outcome.message });
          return { syntax: 'not_supported', usedProcess: false };
        case 'error':
          if (signal?.aborted) throw new Cancelled();
          warnings.push(`Syntax check of ${rel} could not complete: ${outcome.message}`);
          add({ id, category: 'syntax', status: 'skipped', basis: 'not_tested', target: rel, message: `Not checked: ${outcome.message}` });
          return { syntax: 'not_checked', usedProcess: true };
      }
    }
  }
}
