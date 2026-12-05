import path from 'node:path';
import type { ExecutionReport, ExecutionStatus, FileChangeKind, ImplementationPlan, ObservedFileChanges } from '../../types/index.js';
import { isPathInside } from '../../safety/paths.js';

export interface Reconciliation {
  readonly status: ExecutionStatus;
  readonly completedSteps: readonly string[];
  readonly failedSteps: readonly string[];
  readonly blockedSteps: readonly string[];
  readonly unfinishedSteps: readonly string[];
  readonly diagnostics: readonly string[];
}

/**
 * A claimed path as a workspace-relative "/" path, or null when it points
 * outside the workspace. Absolute paths inside the workspace are accepted.
 */
export function normalizeClaimedPath(claimed: string, workspaceRoot: string): string | null {
  const unified = claimed.replace(/\\/g, '/');
  const absolute = path.isAbsolute(unified) ? unified : path.resolve(workspaceRoot, unified);
  if (!isPathInside(workspaceRoot, absolute)) return null;
  const rel = path.relative(workspaceRoot, absolute).split(path.sep).join('/');
  return rel === '' ? null : rel;
}

function observedAs(rel: string, observed: ObservedFileChanges): FileChangeKind | undefined {
  if (observed.created.includes(rel)) return 'created';
  if (observed.modified.includes(rel)) return 'modified';
  if (observed.deleted.includes(rel)) return 'deleted';
  return undefined;
}

/**
 * Decides the execution status from the provider's claims and what was
 * actually observed in the workspace. The provider's own status is only an
 * upper bound: the result is never better than what the evidence supports.
 *
 * - completed: the provider says completed, every plan step is completed,
 *   at least one file change was observed, and every claimed change matches
 *   an observed one.
 * - partially_completed: some steps completed and changes were observed,
 *   but not everything above holds.
 * - blocked: the provider reports blockers (or blocked steps) and nothing
 *   was completed.
 * - failed: otherwise.
 */
export function reconcile(
  plan: ImplementationPlan,
  report: ExecutionReport,
  observed: ObservedFileChanges,
  workspaceRoot: string,
): Reconciliation {
  const diagnostics: string[] = [];
  const reported = new Map(report.steps.map((s) => [s.stepId, s]));
  const completedSteps: string[] = [];
  const failedSteps: string[] = [];
  const blockedSteps: string[] = [];
  const unfinishedSteps: string[] = [];

  for (const step of plan.steps) {
    const claim = reported.get(step.id);
    if (claim === undefined) {
      unfinishedSteps.push(step.id);
      diagnostics.push(`Step ${step.id} was not reported by the provider; treated as not done.`);
    } else if (claim.status === 'completed') completedSteps.push(step.id);
    else if (claim.status === 'failed') failedSteps.push(step.id);
    else if (claim.status === 'blocked') blockedSteps.push(step.id);
    else unfinishedSteps.push(step.id);
  }

  let mismatch = false;
  const claimed = new Set<string>();
  for (const file of report.filesChanged) {
    const rel = normalizeClaimedPath(file.path, workspaceRoot);
    if (rel === null) {
      mismatch = true;
      diagnostics.push(`The provider claims a change outside the workspace (${file.path}); it was not observed and is ignored.`);
      continue;
    }
    claimed.add(rel);
    const actual = observedAs(rel, observed);
    // A new file that was then edited may be reported as "modified"; accept that.
    const matches = actual === file.change || (file.change === 'modified' && actual === 'created');
    if (!matches) {
      mismatch = true;
      diagnostics.push(
        actual === undefined
          ? `The provider claims ${rel} was ${file.change}, but no change to it was observed.`
          : `The provider claims ${rel} was ${file.change}, but it was observed as ${actual}.`,
      );
    }
  }
  const observedPaths = [...observed.created, ...observed.modified, ...observed.deleted];
  const unreported = observedPaths.filter((p) => !claimed.has(p));
  if (unreported.length > 0) {
    diagnostics.push(`Changed in the workspace but not reported by the provider: ${unreported.slice(0, 20).join(', ')}${unreported.length > 20 ? ', …' : ''}.`);
  }

  const allDone = plan.steps.length > 0 && completedSteps.length === plan.steps.length;
  const anyDone = completedSteps.length > 0;
  const changed = observedPaths.length > 0;
  const hasBlockers = report.blockers.length > 0 || blockedSteps.length > 0;

  let status: ExecutionStatus;
  if (report.status === 'completed' && allDone && changed && !mismatch) status = 'completed';
  else if (anyDone && changed) status = 'partially_completed';
  else if (hasBlockers || report.status === 'blocked') status = 'blocked';
  else status = 'failed';

  if (report.status === 'completed' && status !== 'completed') {
    const why = !allDone ? 'not every plan step is reported as completed' : !changed ? 'no workspace changes were observed' : 'reported file changes do not match observed changes';
    diagnostics.push(`The provider reported "completed", but the result is "${status}" because ${why}.`);
  }
  if (anyDone && !changed) diagnostics.push('Steps are reported as completed, but no workspace changes were observed.');

  return { status, completedSteps, failedSteps, blockedSteps, unfinishedSteps, diagnostics };
}
