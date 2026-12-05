import path from 'node:path';
import type { WorkspaceSnapshot } from '../../adapters/workspace.js';
import {
  EXECUTION_RECORD_SCHEMA_VERSION,
  type ExecutionRecord,
  type ExecutionResult,
  type ImplementationPlan,
  type ManifestEntry,
  type Result,
  type Ticket,
  type ValidationIssue,
  type WorkspaceManifest,
} from '../../types/index.js';
import { validateImplementationPlan } from '../planner/plan-validation.js';
import { isExecutionId } from './id.js';
import { WORKSPACE_SNAPSHOT_OPTIONS } from './workspace.js';

const RECORD_KEYS = ['schemaVersion', 'executionId', 'ticketId', 'plan', 'workspaceAfter'] as const;
const MANIFEST_KEYS = ['root', 'entries', 'skippedDirs'] as const;
const MAX_FINGERPRINT_LENGTH = 200;

type Obj = Record<string, unknown>;

function isObject(value: unknown): value is Obj {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A snapshot as plain JSON data. */
export function snapshotToManifest(snapshot: WorkspaceSnapshot): WorkspaceManifest {
  const entries: Record<string, ManifestEntry> = {};
  for (const [rel, entry] of [...snapshot.entries].sort(([a], [b]) => a.localeCompare(b))) entries[rel] = entry;
  return { root: snapshot.root, entries, skippedDirs: [...snapshot.skippedDirs] };
}

/** A manifest as a snapshot, so it can be compared with `diffSnapshots`. */
export function manifestToSnapshot(manifest: WorkspaceManifest): WorkspaceSnapshot {
  return { root: manifest.root, entries: new Map(Object.entries(manifest.entries)), skippedDirs: manifest.skippedDirs };
}

export function buildExecutionRecord(result: ExecutionResult, plan: ImplementationPlan, after: WorkspaceSnapshot | null): ExecutionRecord {
  return {
    schemaVersion: EXECUTION_RECORD_SCHEMA_VERSION,
    executionId: result.executionId,
    ticketId: result.ticketId,
    plan,
    workspaceAfter: after ? snapshotToManifest(after) : null,
  };
}

/** A safe manifest key: relative, "/"-separated, no "." or ".." segments. */
function isRelativeKey(key: string): boolean {
  if (key === '' || key.includes('\0') || key.includes('\\') || key.startsWith('/')) return false;
  return key.split('/').every((s) => s !== '' && s !== '.' && s !== '..');
}

function checkEntry(value: unknown, at: string, issues: ValidationIssue[]): void {
  if (!isObject(value)) {
    issues.push({ path: at, message: 'must be an object' });
    return;
  }
  const keys = Object.keys(value).sort().join(',');
  if (value.kind === 'file') {
    if (keys !== 'fingerprint,kind,size') issues.push({ path: at, message: 'file entries have exactly kind, size and fingerprint' });
    if (typeof value.size !== 'number' || !Number.isSafeInteger(value.size) || value.size < 0) issues.push({ path: `${at}.size`, message: 'must be a non-negative integer' });
    if (typeof value.fingerprint !== 'string' || value.fingerprint === '' || value.fingerprint.length > MAX_FINGERPRINT_LENGTH) {
      issues.push({ path: `${at}.fingerprint`, message: 'must be a short non-empty string' });
    }
  } else if (value.kind === 'symlink') {
    if (keys !== 'kind,resolved,target') issues.push({ path: at, message: 'symlink entries have exactly kind, target and resolved' });
    if (typeof value.target !== 'string') issues.push({ path: `${at}.target`, message: 'must be a string' });
    if (value.resolved !== null && typeof value.resolved !== 'string') issues.push({ path: `${at}.resolved`, message: 'must be a string or null' });
  } else if (value.kind === 'other') {
    if (keys !== 'kind') issues.push({ path: at, message: 'other entries have only kind' });
  } else {
    issues.push({ path: `${at}.kind`, message: 'must be file, symlink or other' });
  }
}

function checkManifest(value: unknown, issues: ValidationIssue[]): void {
  if (value === null) return;
  if (!isObject(value)) {
    issues.push({ path: 'workspaceAfter', message: 'must be an object or null' });
    return;
  }
  for (const key of Object.keys(value)) {
    if (!(MANIFEST_KEYS as readonly string[]).includes(key)) issues.push({ path: `workspaceAfter.${key}`, message: 'is not a known field' });
  }
  if (typeof value.root !== 'string' || !path.isAbsolute(value.root)) issues.push({ path: 'workspaceAfter.root', message: 'must be an absolute path' });
  if (!Array.isArray(value.skippedDirs) || !value.skippedDirs.every((d) => typeof d === 'string' && isRelativeKey(d))) {
    issues.push({ path: 'workspaceAfter.skippedDirs', message: 'must be a list of relative paths' });
  }
  if (!isObject(value.entries)) {
    issues.push({ path: 'workspaceAfter.entries', message: 'must be an object' });
    return;
  }
  const keys = Object.keys(value.entries);
  if (keys.length > WORKSPACE_SNAPSHOT_OPTIONS.maxFiles) {
    issues.push({ path: 'workspaceAfter.entries', message: `has more than ${WORKSPACE_SNAPSHOT_OPTIONS.maxFiles} entries` });
    return;
  }
  for (const key of keys) {
    if (!isRelativeKey(key)) {
      issues.push({ path: `workspaceAfter.entries`, message: `has an unsafe path ${JSON.stringify(key.slice(0, 200))}` });
      continue;
    }
    checkEntry(value.entries[key], `workspaceAfter.entries[${JSON.stringify(key)}]`, issues);
  }
}

/**
 * Validates an execution record read from disk. The plan is checked against
 * the ticket like any plan, so a tampered record cannot cite requirements
 * the ticket does not have.
 */
export function validateExecutionRecord(value: unknown, ticket: Ticket): Result<ExecutionRecord, readonly ValidationIssue[]> {
  if (!isObject(value)) return { ok: false, error: [{ path: '', message: 'record must be an object' }] };
  const issues: ValidationIssue[] = [];
  for (const key of Object.keys(value)) {
    if (!(RECORD_KEYS as readonly string[]).includes(key)) issues.push({ path: key, message: 'is not a known field' });
  }
  if (value.schemaVersion !== EXECUTION_RECORD_SCHEMA_VERSION) issues.push({ path: 'schemaVersion', message: `must be ${EXECUTION_RECORD_SCHEMA_VERSION}` });
  if (!isExecutionId(value.executionId)) issues.push({ path: 'executionId', message: 'must be an execution ID' });
  if (value.ticketId !== ticket.id) issues.push({ path: 'ticketId', message: `must be ${ticket.id}` });
  const plan = validateImplementationPlan(value.plan, { ticket });
  if (!plan.ok) issues.push(...plan.error.map((i) => ({ path: `plan${i.path ? `.${i.path}` : ''}`, message: i.message })));
  checkManifest(value.workspaceAfter, issues);
  if (issues.length > 0) return { ok: false, error: issues };
  return { ok: true, value: value as unknown as ExecutionRecord };
}
