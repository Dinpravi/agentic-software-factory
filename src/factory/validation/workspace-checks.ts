import type { WorkspaceSnapshot } from '../../adapters/workspace.js';
import { REVIEW_WORKSPACE_PATHS } from '../../safety/policy.js';
import { isSensitivePath } from '../../safety/sensitive-files.js';
import { diffSnapshots } from '../execution/workspace.js';
import { VALIDATION_LIMITS, type AddCheck } from './context.js';

/** Checks that the workspace still matches the manifest recorded right after the execution. */
export function checkSinceExecution(current: WorkspaceSnapshot, afterExecution: WorkspaceSnapshot | null, add: AddCheck): void {
  if (afterExecution === null) {
    add({ id: 'workspace.since-execution', category: 'workspace', status: 'skipped', basis: 'not_tested', message: 'No post-execution manifest was recorded, so later changes cannot be detected.' });
    return;
  }
  const diff = diffSnapshots(afterExecution, current);
  const parts = (['created', 'modified', 'deleted'] as const)
    .filter((k) => diff[k].length > 0)
    .map((k) => `${k}: ${diff[k].slice(0, 10).join(', ')}${diff[k].length > 10 ? ', …' : ''}`);
  add(
    parts.length === 0
      ? { id: 'workspace.since-execution', category: 'workspace', status: 'passed', basis: 'static', message: 'The workspace is unchanged since the execution (all fingerprints match).' }
      : { id: 'workspace.since-execution', category: 'workspace', status: 'failed', basis: 'static', message: `The workspace changed after the execution, so it is not what was executed (${parts.join('; ')}).` },
  );
}

/** Checks that every created file is a regular, non-credential file; flags review paths and large files. */
export function checkUnexpectedFiles(created: readonly string[], current: WorkspaceSnapshot, add: AddCheck, warnings: string[]): void {
  const problems: string[] = [];
  for (const rel of created) {
    const entry = current.entries.get(rel);
    if (entry?.kind === 'symlink') problems.push(`${rel} is a symbolic link`);
    else if (entry?.kind === 'other') problems.push(`${rel} is not a regular file`);
    if (isSensitivePath(rel)) problems.push(`${rel} looks like a credential file`);
    if (REVIEW_WORKSPACE_PATHS.some((p) => rel === p || rel.startsWith(p))) warnings.push(`The execution created ${rel} (CI, git hook or tool configuration); review it before using the project.`);
    if (entry?.kind === 'file' && entry.size > VALIDATION_LIMITS.maxFileBytes) warnings.push(`The execution created a large file: ${rel} (${entry.size} bytes).`);
  }
  add(
    problems.length === 0
      ? { id: 'workspace.unexpected-files', category: 'workspace', status: 'passed', basis: 'static', message: 'Every file the execution created is a regular file and none looks like a credential file.' }
      : { id: 'workspace.unexpected-files', category: 'workspace', status: 'failed', basis: 'static', message: `Unexpected files: ${problems.slice(0, 10).join('; ')}.` },
  );
}
