/**
 * Flags for running Node.js on untrusted workspace files with the Node.js
 * permission model: file reads only inside the workspace, no file writes, no
 * child processes, no worker threads, no native addons, no WASI, no
 * inspector.
 *
 * Network access is restricted only on Node.js versions whose permission
 * model covers it (an `--allow-net` flag exists); on the others it is NOT
 * restricted, and the validator says so in its report.
 */
export interface NodeSandboxFlags {
  /** `--permission`, or `--experimental-permission` on older Node.js 22 releases; undefined if unavailable. */
  readonly permissionFlag: string | undefined;
  /** True when the permission model also denies network access. */
  readonly restrictsNetwork: boolean;
}

/** Works out the flags from the set of flags this Node.js accepts (`process.allowedNodeEnvironmentFlags`). */
export function nodeSandboxFlags(allowedFlags: ReadonlySet<string>): NodeSandboxFlags {
  const permissionFlag = allowedFlags.has('--permission') ? '--permission' : allowedFlags.has('--experimental-permission') ? '--experimental-permission' : undefined;
  return { permissionFlag, restrictsNetwork: permissionFlag !== undefined && allowedFlags.has('--allow-net') };
}

/** Arguments that put a Node.js process under the permission model with read access to `root` only. */
export function sandboxArgs(flags: NodeSandboxFlags, root: string): string[] | undefined {
  // The allow-list flag cannot express a path containing a comma on every
  // supported version, so such a workspace is not run at all.
  if (flags.permissionFlag === undefined || root.includes(',')) return undefined;
  return [flags.permissionFlag, `--allow-fs-read=${root}`, '--no-addons', '--disable-warning=ExperimentalWarning'];
}

/** The child's whole environment: nothing is inherited, so no secret reaches generated code. */
export const SANDBOX_ENV: Readonly<Record<string, string>> = { NO_COLOR: '1', NODE_ENV: 'test' };

export function isolationNotes(flags: NodeSandboxFlags): string[] {
  if (flags.permissionFlag === undefined) {
    return ['This Node.js has no permission model, so test code is never run here.'];
  }
  return [
    `Tests run with this Node.js (${flags.permissionFlag}): file reads only inside the workspace; no file writes, child processes, worker threads, native addons, WASI or inspector.`,
    'The test process gets an empty environment (no credentials, no NODE_OPTIONS), runs with the workspace as its working directory, a time limit and an output limit, and is terminated with SIGTERM then SIGKILL.',
    flags.restrictsNetwork
      ? 'Network access is denied by the permission model.'
      : 'Network access is NOT restricted by this Node.js version; only the static screen (no network modules, fetch or WebSocket) guards against it.',
    'This is not a full sandbox (no container, VM or OS-level isolation); CPU and memory are bounded only by the time limit.',
  ];
}
