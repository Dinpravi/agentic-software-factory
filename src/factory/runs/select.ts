import type { ExecutionResult } from '../../types/index.js';

/** True when the execution observed at least one file change. */
export function changedFiles(execution: ExecutionResult): boolean {
  return execution.files.created.length + execution.files.modified.length + execution.files.deleted.length > 0;
}

/**
 * The default execution of a ticket for `validate` and `report`: the newest
 * execution that changed files, else the newest one. `executions` must be
 * newest first (as RunsRepository.findExecutions returns them).
 * `skippedNewer` is true when newer executions that changed nothing exist.
 */
export function selectDefaultExecution(executions: readonly ExecutionResult[]): { execution: ExecutionResult | undefined; skippedNewer: boolean } {
  const execution = executions.find(changedFiles) ?? executions[0];
  return { execution, skippedNewer: execution !== undefined && execution !== executions[0] };
}
