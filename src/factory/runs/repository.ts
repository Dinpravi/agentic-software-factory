import path from 'node:path';
import type { FileStoragePort } from '../../adapters/filesystem.js';
import { fsErrorCode } from '../../adapters/fs-errors.js';
import { resolveWithin } from '../../safety/paths.js';
import type { ExecutionRecord, ExecutionResult, Result, Ticket, ValidationIssue, ValidationResult } from '../../types/index.js';
import { isExecutionId } from '../execution/id.js';
import { validateExecutionRecord } from '../execution/record.js';
import { validateExecutionResult } from '../execution/validation.js';
import { isValidationId } from '../validation/id.js';

/**
 * Run artifacts in the runs directory, one file each, never overwritten:
 * - `<executionId>.json`          ExecutionResult
 * - `<executionId>.record.json`   ExecutionRecord (plan + workspace manifest)
 * - `<validationId>.json`         ValidationResult
 */
export type RunsErrorCode = 'not_found' | 'invalid_id' | 'corrupt' | 'exists' | 'io';

export interface RunsError {
  readonly code: RunsErrorCode;
  readonly message: string;
  readonly issues?: readonly ValidationIssue[];
}

export interface SkippedRunFile {
  readonly file: string;
  readonly reason: string;
}

/** Results and records can be large (manifests list every workspace file). */
export const MAX_RUN_FILE_BYTES = 64 * 1024 * 1024;
const RECORD_SUFFIX = '.record.json';
const JSON_SUFFIX = '.json';

function failure(code: RunsErrorCode, message: string, issues?: readonly ValidationIssue[]) {
  return { ok: false as const, error: { code, message, ...(issues ? { issues } : {}) } };
}

export class RunsRepository {
  constructor(
    private readonly fs: FileStoragePort,
    private readonly runsDir: string,
  ) {}

  /** Path of an artifact, for messages. */
  pathFor(name: string): string {
    return resolveWithin(this.runsDir, name);
  }

  saveExecutionResult(result: ExecutionResult): Result<string, RunsError> {
    if (!isExecutionId(result.executionId)) return failure('invalid_id', `"${result.executionId}" is not an execution ID.`);
    return this.writeNew(`${result.executionId}${JSON_SUFFIX}`, result);
  }

  saveExecutionRecord(record: ExecutionRecord): Result<string, RunsError> {
    if (!isExecutionId(record.executionId)) return failure('invalid_id', `"${record.executionId}" is not an execution ID.`);
    return this.writeNew(`${record.executionId}${RECORD_SUFFIX}`, record);
  }

  saveValidationResult(result: ValidationResult): Result<string, RunsError> {
    if (!isValidationId(result.validationId)) return failure('invalid_id', `"${result.validationId}" is not a validation ID.`);
    return this.writeNew(`${result.validationId}${JSON_SUFFIX}`, result);
  }

  getExecutionResult(executionId: string): Result<ExecutionResult, RunsError> {
    if (!isExecutionId(executionId)) return failure('invalid_id', `"${executionId}" is not a valid execution ID.`);
    const data = this.readJson(`${executionId}${JSON_SUFFIX}`, `Execution ${executionId}`);
    if (!data.ok) return data;
    const valid = validateExecutionResult(data.value);
    if (!valid.ok) return failure('corrupt', `${executionId}${JSON_SUFFIX} is not a valid execution result.`, valid.error);
    if (valid.value.executionId !== executionId) return failure('corrupt', `${executionId}${JSON_SUFFIX} contains execution ${valid.value.executionId}.`);
    return valid;
  }

  getExecutionRecord(executionId: string, ticket: Ticket): Result<ExecutionRecord, RunsError> {
    if (!isExecutionId(executionId)) return failure('invalid_id', `"${executionId}" is not a valid execution ID.`);
    const data = this.readJson(`${executionId}${RECORD_SUFFIX}`, `The execution record for ${executionId}`);
    if (!data.ok) return data;
    const valid = validateExecutionRecord(data.value, ticket);
    if (!valid.ok) return failure('corrupt', `${executionId}${RECORD_SUFFIX} is not a valid execution record.`, valid.error);
    if (valid.value.executionId !== executionId) return failure('corrupt', `${executionId}${RECORD_SUFFIX} belongs to execution ${valid.value.executionId}.`);
    return valid;
  }

  /**
   * Execution results for a ticket, newest first. Files that cannot be read
   * or validated are reported in `skipped`, never silently used.
   */
  findExecutions(ticketId: string): Result<{ executions: ExecutionResult[]; skipped: SkippedRunFile[] }, RunsError> {
    let names: string[];
    try {
      names = this.fs.listFiles(this.runsDir);
    } catch (error) {
      if (fsErrorCode(error) === 'ENOENT') return { ok: true, value: { executions: [], skipped: [] } };
      return failure('io', `Could not list ${this.runsDir}${fsErrorCode(error) ? ` (${fsErrorCode(error)})` : ''}.`);
    }
    const executions: ExecutionResult[] = [];
    const skipped: SkippedRunFile[] = [];
    for (const name of names.sort()) {
      if (!name.endsWith(JSON_SUFFIX) || name.endsWith(RECORD_SUFFIX)) continue;
      const id = name.slice(0, -JSON_SUFFIX.length);
      if (!isExecutionId(id)) continue;
      const loaded = this.getExecutionResult(id);
      if (!loaded.ok) skipped.push({ file: name, reason: loaded.error.message });
      else if (loaded.value.ticketId === ticketId) executions.push(loaded.value);
    }
    executions.sort((a, b) => b.completedAt.localeCompare(a.completedAt) || b.executionId.localeCompare(a.executionId));
    return { ok: true, value: { executions, skipped } };
  }

  private writeNew(name: string, data: unknown): Result<string, RunsError> {
    const file = resolveWithin(this.runsDir, name);
    try {
      this.fs.writeTextFileExclusive(file, `${JSON.stringify(data, null, 2)}\n`);
      return { ok: true, value: file };
    } catch (error) {
      const code = fsErrorCode(error);
      if (code === 'EEXIST') return failure('exists', `${name} already exists; it was not overwritten.`);
      return failure('io', `Could not save ${name} in ${this.runsDir}${code ? ` (${code})` : ''}.`);
    }
  }

  private readJson(name: string, what: string): Result<unknown, RunsError> {
    const file = resolveWithin(this.runsDir, name);
    let raw: string;
    try {
      if (this.fs.fileSize(file) > MAX_RUN_FILE_BYTES) return failure('corrupt', `${name} is too large.`);
      raw = this.fs.readTextFile(file);
    } catch (error) {
      const code = fsErrorCode(error);
      if (code === 'ENOENT') return failure('not_found', `${what} was not found (${path.basename(file)}).`);
      return failure('io', `Could not read ${name}${code ? ` (${code})` : ''}.`);
    }
    try {
      return { ok: true, value: JSON.parse(raw) as unknown };
    } catch {
      return failure('corrupt', `${name} is not valid JSON.`);
    }
  }
}
