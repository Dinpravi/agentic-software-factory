/**
 * Runtime facts the factory core needs, behind an interface for testability.
 */
export interface RuntimePort {
  /** Node.js version without the leading "v", e.g. "22.12.0". */
  readonly nodeVersion: string;
}

export const nodeRuntime: RuntimePort = {
  nodeVersion: process.versions.node,
};
