import path from 'node:path';
import type { FileSystemPort } from '../../adapters/filesystem.js';
import { fsErrorCode } from '../../adapters/fs-errors.js';
import type { SnapshotOptions, WorkspaceInspectorPort, WorkspaceSnapshot } from '../../adapters/workspace.js';
import { isPathInside } from '../../safety/paths.js';
import { FORBIDDEN_WORKSPACE_LOCATIONS, PROTECTED_FACTORY_PATHS, PROTECTED_WORKSPACE_PATHS } from '../../safety/policy.js';
import { describeSecrets, findSecretsInText } from '../../safety/secrets.js';
import { isSensitivePath } from '../../safety/sensitive-files.js';
import type { ExecutionErrorDetail, FactoryConfig, ObservedFileChanges, Result } from '../../types/index.js';
import type { WorkspaceReaderPort } from '../validation/port.js';

// The protected locations are defined by the central safety policy; re-exported for existing importers.
export { FORBIDDEN_WORKSPACE_LOCATIONS, PROTECTED_FACTORY_PATHS, PROTECTED_WORKSPACE_PATHS };

/** Limits for workspace snapshots. `.git` and `node_modules` are not compared file by file. */
export const WORKSPACE_SNAPSHOT_OPTIONS: SnapshotOptions = {
  skipDirNames: ['.git', 'node_modules'],
  maxFiles: 20_000,
  maxFileHashBytes: 50 * 1024 * 1024,
  maxTotalHashBytes: 1024 * 1024 * 1024,
};

const FACTORY_SNAPSHOT_OPTIONS: SnapshotOptions = {
  include: PROTECTED_FACTORY_PATHS,
  maxFiles: 20_000,
  maxFileHashBytes: 50 * 1024 * 1024,
  maxTotalHashBytes: 512 * 1024 * 1024,
};

/** Git metadata and Claude settings inside the workspace (see PROTECTED_WORKSPACE_PATHS). */
const METADATA_SNAPSHOT_OPTIONS: SnapshotOptions = {
  include: PROTECTED_WORKSPACE_PATHS,
  maxFiles: 5_000,
  maxFileHashBytes: 5 * 1024 * 1024,
  maxTotalHashBytes: 64 * 1024 * 1024,
};

/** Limits for scanning workspace file contents for secrets. */
export const SECRET_SCAN_LIMITS = { maxFileBytes: 1024 * 1024, maxFiles: 5_000 } as const;

export interface WorkspaceDeps {
  readonly inspector: WorkspaceInspectorPort;
  readonly fs: FileSystemPort;
  /**
   * Reads file contents without following symlinks. When present, the
   * workspace is also scanned for secrets by content (private keys,
   * tokens), not only by file name.
   */
  readonly reader?: WorkspaceReaderPort;
}

export interface PreparedWorkspace {
  /** Canonical workspace path (all symlinks resolved). */
  readonly root: string;
  /** Canonical factory root. */
  readonly factoryRoot: string;
  readonly before: WorkspaceSnapshot;
  readonly factoryBefore: WorkspaceSnapshot;
  /** Git metadata and Claude settings inside the workspace, before the run. */
  readonly metadataBefore: WorkspaceSnapshot;
}

function problem(code: ExecutionErrorDetail['code'], message: string): { ok: false; error: ExecutionErrorDetail } {
  return { ok: false, error: { code, message, retryable: false } };
}

function canonical(inspector: WorkspaceInspectorPort, p: string): string {
  try {
    return inspector.realpath(p);
  } catch {
    return path.resolve(p); // does not exist (yet): compare the plain path
  }
}

/** Symlinks whose target (lexical or real) lies outside `root`. Writing through them would escape. */
export function findEscapingSymlinks(snapshot: WorkspaceSnapshot, root: string): string[] {
  const out: string[] = [];
  for (const [rel, entry] of snapshot.entries) {
    if (entry.kind !== 'symlink') continue;
    const outside = !isPathInside(root, entry.target) || (entry.resolved !== null && !isPathInside(root, entry.resolved));
    if (outside) out.push(rel);
  }
  return out;
}

/** Paths that look like credential files, by name or location (.env, keys, .ssh/, .aws/, ...). */
export function findSensitiveFiles(snapshot: WorkspaceSnapshot): string[] {
  return [...snapshot.entries.keys()].filter((rel) => isSensitivePath(rel));
}

const decoder = new TextDecoder('utf-8');

/**
 * Files whose contents contain a recognisable secret, with the kinds found
 * (never the values). Binary files, files over the size limit and anything
 * the reader refuses are skipped; at most SECRET_SCAN_LIMITS.maxFiles are read.
 */
export function findFilesWithSecrets(snapshot: WorkspaceSnapshot, root: string, reader: WorkspaceReaderPort): string[] {
  const found: string[] = [];
  let scanned = 0;
  for (const [rel, entry] of snapshot.entries) {
    if (entry.kind !== 'file' || entry.size > SECRET_SCAN_LIMITS.maxFileBytes) continue;
    if (++scanned > SECRET_SCAN_LIMITS.maxFiles) break;
    const read = reader.read(root, rel, SECRET_SCAN_LIMITS.maxFileBytes);
    if (!read.ok || read.value.bytes.subarray(0, 8000).includes(0)) continue;
    const secrets = findSecretsInText(decoder.decode(read.value.bytes));
    if (secrets.length > 0) found.push(`${rel} (${describeSecrets(secrets)})`);
  }
  return found;
}

function snapshotProblem(what: string, error: { code: string; message: string; fsCode?: string }) {
  if (error.code === 'too_many_files') return problem('workspace_unsafe', `The ${what} is too large to track changes: ${error.message}.`);
  if (error.fsCode === 'EACCES' || error.fsCode === 'EPERM') return problem('workspace_permission', `The ${what} cannot be read: ${error.message}.`);
  return problem('workspace_unavailable', `The ${what} cannot be read: ${error.message}.`);
}

/**
 * Resolves and checks the configured workspace before anything runs in it:
 *
 * 1. Canonical path: the configured path is resolved with realpath, so a
 *    symlinked workspace is judged by where it really points.
 * 2. Separation: it must not be the factory root, contain it, lie inside a
 *    factory directory (src, tests, dist, node_modules, .git, .claude), or
 *    overlap the tickets or runs directories.
 * 3. Usability: it must be an existing, writable directory.
 * 4. Contents: no symlink may point outside it, and no credential files
 *    (.env, keys, .ssh/, .aws/, ...) may be present, since the provider can
 *    read files. With a reader, file contents are also scanned for secrets
 *    (private keys, tokens), so detection does not rely on names alone.
 *
 * It also fingerprints the workspace, the protected factory files and the
 * workspace's git metadata and Claude settings, so changes can be observed
 * afterwards. The rules come from the central safety policy (src/safety).
 */
export function prepareWorkspace(config: FactoryConfig, deps: WorkspaceDeps): Result<PreparedWorkspace, ExecutionErrorDetail> {
  const { inspector, fs } = deps;
  let root: string;
  try {
    root = inspector.realpath(config.workspaceDir);
  } catch (error) {
    const code = fsErrorCode(error);
    if (code === 'EACCES' || code === 'EPERM') return problem('workspace_permission', `The workspace ${config.workspaceDir} cannot be accessed (${code}).`);
    return problem('workspace_unavailable', `The workspace ${config.workspaceDir} does not exist${code && code !== 'ENOENT' ? ` (${code})` : ''}. Create it or set FACTORY_WORKSPACE_DIR.`);
  }
  const factoryRoot = canonical(inspector, config.rootDir);

  if (isPathInside(root, factoryRoot)) {
    return problem('workspace_unsafe', `The workspace ${root} is the factory root or contains it; refusing to execute against the factory.`);
  }
  for (const location of FORBIDDEN_WORKSPACE_LOCATIONS) {
    const forbidden = canonical(inspector, path.join(factoryRoot, location));
    if (isPathInside(forbidden, root)) {
      return problem('workspace_unsafe', `The workspace ${root} lies inside the factory's ${location}/ directory.`);
    }
  }
  for (const [name, dir] of [['tickets', config.ticketsDir], ['runs', config.runsDir]] as const) {
    const other = canonical(inspector, dir);
    if (isPathInside(root, other) || isPathInside(other, root)) {
      return problem('workspace_unsafe', `The workspace ${root} overlaps the ${name} directory ${other}.`);
    }
  }
  if (!fs.isDirectory(root)) return problem('workspace_unavailable', `The workspace ${root} is not a directory.`);
  if (!fs.isWritable(root)) return problem('workspace_permission', `The workspace ${root} is not writable.`);

  const before = inspector.snapshot(root, WORKSPACE_SNAPSHOT_OPTIONS);
  if (!before.ok) return snapshotProblem('workspace', before.error);
  const escaping = findEscapingSymlinks(before.value, root);
  if (escaping.length > 0) {
    return problem('workspace_unsafe', `The workspace contains symbolic links that point outside it: ${escaping.slice(0, 5).join(', ')}. Remove them before executing.`);
  }
  const sensitive = findSensitiveFiles(before.value);
  if (sensitive.length > 0) {
    return problem('workspace_unsafe', `The workspace contains files that may hold credentials: ${sensitive.slice(0, 5).join(', ')}. Move them out of the workspace before executing.`);
  }
  if (deps.reader !== undefined) {
    const secrets = findFilesWithSecrets(before.value, root, deps.reader);
    if (secrets.length > 0) {
      return problem('workspace_unsafe', `The workspace contains files with what look like secrets: ${secrets.slice(0, 5).join(', ')}. Values are not shown. Remove the secrets (use placeholders) before continuing.`);
    }
  }

  const factoryBefore = inspector.snapshot(factoryRoot, FACTORY_SNAPSHOT_OPTIONS);
  if (!factoryBefore.ok) return snapshotProblem('factory source', factoryBefore.error);
  const metadataBefore = inspector.snapshot(root, METADATA_SNAPSHOT_OPTIONS);
  if (!metadataBefore.ok) return snapshotProblem('workspace git metadata', metadataBefore.error);

  return { ok: true, value: { root, factoryRoot, before: before.value, factoryBefore: factoryBefore.value, metadataBefore: metadataBefore.value } };
}

function sameEntry(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Files created, modified and deleted between two snapshots of the same root. */
export function diffSnapshots(before: WorkspaceSnapshot, after: WorkspaceSnapshot): ObservedFileChanges {
  const created: string[] = [];
  const modified: string[] = [];
  const deleted: string[] = [];
  for (const [rel, entry] of after.entries) {
    const old = before.entries.get(rel);
    if (old === undefined) created.push(rel);
    else if (!sameEntry(old, entry)) modified.push(rel);
  }
  for (const rel of before.entries.keys()) if (!after.entries.has(rel)) deleted.push(rel);
  return { created: created.sort(), modified: modified.sort(), deleted: deleted.sort() };
}

export interface WorkspaceObservation {
  readonly changes: ObservedFileChanges;
  /** Protected factory paths that changed during the run. */
  readonly factoryChanges: readonly string[];
  /** Workspace git metadata and Claude settings that changed during the run. */
  readonly metadataChanges: readonly string[];
  /** Symlinks pointing outside the workspace that exist after the run. */
  readonly escapingSymlinks: readonly string[];
  /** Set when the after-snapshot could not be taken. */
  readonly problem?: ExecutionErrorDetail;
}

/** Observes what changed since `prepareWorkspace`, in the workspace and in the factory. */
export function observeWorkspace(prepared: PreparedWorkspace, deps: WorkspaceDeps): WorkspaceObservation {
  const none: ObservedFileChanges = { created: [], modified: [], deleted: [] };
  const after = deps.inspector.snapshot(prepared.root, WORKSPACE_SNAPSHOT_OPTIONS);
  const factoryAfter = deps.inspector.snapshot(prepared.factoryRoot, FACTORY_SNAPSHOT_OPTIONS);
  const metadataAfter = deps.inspector.snapshot(prepared.root, METADATA_SNAPSHOT_OPTIONS);
  const changed = (before: WorkspaceSnapshot, now: WorkspaceSnapshot) => {
    const d = diffSnapshots(before, now);
    return [...d.created, ...d.modified, ...d.deleted].sort();
  };
  const factoryChanges = factoryAfter.ok ? changed(prepared.factoryBefore, factoryAfter.value) : [];
  // An unreadable metadata snapshot counts as changed: it cannot be shown to be intact.
  const metadataChanges = metadataAfter.ok ? changed(prepared.metadataBefore, metadataAfter.value) : [...PROTECTED_WORKSPACE_PATHS];
  if (!after.ok) {
    const failed = snapshotProblem('workspace (after execution)', after.error);
    return { changes: none, factoryChanges, metadataChanges, escapingSymlinks: [], problem: failed.error };
  }
  return {
    changes: diffSnapshots(prepared.before, after.value),
    factoryChanges,
    metadataChanges,
    escapingSymlinks: findEscapingSymlinks(after.value, prepared.root),
    ...(factoryAfter.ok ? {} : { problem: snapshotProblem('factory source (after execution)', factoryAfter.error).error }),
  };
}
