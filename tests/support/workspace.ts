import path from 'node:path';
import type { FileSystemPort } from '../../src/adapters/filesystem.js';
import { createWorkspaceInspector, type InspectorFs, type WorkspaceInspectorPort } from '../../src/adapters/workspace.js';
import type { ExecutionCliDeps } from '../../src/cli/execute-commands.js';
import type { ValidationCliDeps } from '../../src/cli/validate-commands.js';
import { createWorkspaceReader, type ReaderFs } from '../../src/adapters/validation/workspace-reader.js';
import { fsError, sequenceRandom } from './fakes.js';

type Node =
  | { readonly type: 'file'; data: Uint8Array; mtimeMs: number }
  | { readonly type: 'dir' }
  | { readonly type: 'link'; readonly target: string };

const encoder = new TextEncoder();

/**
 * An in-memory directory tree with symbolic links, for the real workspace
 * inspector (createWorkspaceInspector) and prepareWorkspace. Paths are
 * absolute virtual paths; nothing touches the disk.
 */
export class MemoryTree {
  private readonly nodes = new Map<string, Node>();
  private readonly readOnly = new Set<string>();
  private readonly unreadable = new Set<string>();
  private clock = 1;

  constructor() {
    this.nodes.set(path.parse(path.resolve('/')).root, { type: 'dir' });
  }

  mkdir(p: string): this {
    const abs = path.resolve(p);
    const parent = path.dirname(abs);
    if (parent !== abs && !this.nodes.has(parent)) this.mkdir(parent);
    if (!this.nodes.has(abs)) this.nodes.set(abs, { type: 'dir' });
    return this;
  }

  write(p: string, content: string): this {
    const abs = path.resolve(p);
    this.mkdir(path.dirname(abs));
    this.nodes.set(abs, { type: 'file', data: encoder.encode(content), mtimeMs: this.clock++ });
    return this;
  }

  /** Writes raw bytes (e.g. invalid UTF-8). */
  writeBytes(p: string, data: Uint8Array): this {
    const abs = path.resolve(p);
    this.mkdir(path.dirname(abs));
    this.nodes.set(abs, { type: 'file', data, mtimeMs: this.clock++ });
    return this;
  }

  symlink(p: string, target: string): this {
    const abs = path.resolve(p);
    this.mkdir(path.dirname(abs));
    this.nodes.set(abs, { type: 'link', target });
    return this;
  }

  remove(p: string): this {
    const abs = path.resolve(p);
    for (const key of [...this.nodes.keys()]) {
      if (key === abs || key.startsWith(`${abs}${path.sep}`)) this.nodes.delete(key);
    }
    return this;
  }

  setReadOnly(p: string): this {
    this.readOnly.add(path.resolve(p));
    return this;
  }

  /** Makes lstat of this path fail with EACCES. */
  setUnreadable(p: string): this {
    this.unreadable.add(path.resolve(p));
    return this;
  }

  has(p: string): boolean {
    return this.nodes.has(path.resolve(p));
  }

  /** Resolves every symlink in the path, like realpath(3). */
  realpath(p: string): string {
    const abs = path.resolve(p);
    const { root } = path.parse(abs);
    const parts = abs.slice(root.length).split(path.sep).filter((s) => s !== '');
    let current = root;
    let hops = 0;
    while (parts.length > 0) {
      const next = path.join(current, parts.shift() ?? '');
      if (this.unreadable.has(next)) throw fsError('EACCES', next);
      const node = this.nodes.get(next);
      if (node === undefined) throw fsError('ENOENT', next);
      if (node.type === 'link') {
        if (++hops > 40) throw fsError('ELOOP', next);
        const target = path.resolve(current, node.target);
        const t = path.parse(target);
        parts.unshift(...target.slice(t.root.length).split(path.sep).filter((s) => s !== ''));
        current = t.root;
      } else {
        current = next;
      }
    }
    return current;
  }

  readonly fs: InspectorFs = {
    lstat: (p) => {
      const abs = path.resolve(p);
      if (this.unreadable.has(abs)) throw fsError('EACCES', abs);
      const node = this.nodes.get(abs);
      if (node === undefined) throw fsError('ENOENT', abs);
      return {
        isFile: () => node.type === 'file',
        isDirectory: () => node.type === 'dir',
        isSymbolicLink: () => node.type === 'link',
        size: node.type === 'file' ? node.data.byteLength : 0,
        mtimeMs: node.type === 'file' ? node.mtimeMs : 0,
      };
    },
    readdir: (p) => {
      const abs = path.resolve(p);
      if (this.nodes.get(abs)?.type !== 'dir') throw fsError('ENOTDIR', abs);
      const prefix = abs.endsWith(path.sep) ? abs : `${abs}${path.sep}`;
      return [...this.nodes.keys()]
        .filter((k) => k.startsWith(prefix) && k !== abs && !k.slice(prefix.length).includes(path.sep))
        .map((k) => k.slice(prefix.length));
    },
    readFile: (p) => {
      const node = this.nodes.get(path.resolve(p));
      if (node?.type !== 'file') throw fsError('ENOENT', p);
      return node.data;
    },
    readlink: (p) => {
      const node = this.nodes.get(path.resolve(p));
      if (node?.type !== 'link') throw fsError('EINVAL', p);
      return node.target;
    },
    realpath: (p) => this.realpath(p),
  };

  /** ReaderFs for the real workspace reader: lstat, and reads that refuse a final symlink (like O_NOFOLLOW). */
  readerFs(): ReaderFs {
    return {
      lstat: (p) => this.fs.lstat(p),
      readNoFollow: (p, maxBytes) => {
        const node = this.nodes.get(path.resolve(p));
        if (this.unreadable.has(path.resolve(p))) throw fsError('EACCES', p);
        if (node === undefined) throw fsError('ENOENT', p);
        if (node.type === 'link') throw fsError('ELOOP', p);
        if (node.type !== 'file') throw fsError('ENOTFILE', p);
        return node.data.slice(0, maxBytes + 1);
      },
    };
  }

  /** Every file path and its content, for checking that nothing changed. */
  dump(): string {
    return JSON.stringify([...this.nodes].map(([k, n]) => [k, n.type === 'file' ? new TextDecoder().decode(n.data) : n.type === 'link' ? `-> ${n.target}` : 'dir']));
  }

  /** The real inspector walking this tree. */
  inspector(): WorkspaceInspectorPort {
    return createWorkspaceInspector(this.fs);
  }

  /** FileSystemPort (isDirectory/isWritable) following symlinks, like stat. */
  fileSystem(): FileSystemPort {
    const resolve = (p: string) => {
      try {
        return this.realpath(p);
      } catch {
        return undefined;
      }
    };
    return {
      isDirectory: (p) => {
        const real = resolve(p);
        return real !== undefined && this.nodes.get(real)?.type === 'dir';
      },
      isWritable: (p) => {
        const real = resolve(p);
        return real !== undefined && !this.readOnly.has(real);
      },
    };
  }
}

/** The standard virtual factory layout: root with src/, tests/, workspace/, tickets/, runs/ and protected files. */
export function factoryTree(root: string): MemoryTree {
  return new MemoryTree()
    .write(path.join(root, 'package.json'), '{"name":"factory"}')
    .write(path.join(root, 'CLAUDE.md'), '# factory')
    .write(path.join(root, 'src', 'index.ts'), 'export {};')
    .write(path.join(root, 'tests', 'a.test.ts'), '')
    .write(path.join(root, 'workspace', '.gitkeep'), '')
    .mkdir(path.join(root, 'tickets'))
    .mkdir(path.join(root, 'runs'));
}

/** Execution deps for CLI tests that never reach execution. */
export function noExecutionDeps(): ExecutionCliDeps {
  const tree = new MemoryTree();
  return { inspector: tree.inspector(), fs: tree.fileSystem(), random: sequenceRandom() };
}

/** Validation deps for CLI tests that never reach validation. */
export function noValidationDeps(tree: MemoryTree = new MemoryTree()): ValidationCliDeps {
  return {
    reader: createWorkspaceReader(tree.readerFs()),
    random: sequenceRandom(),
    nodeExecutable: '/virtual/bin/node',
    nodeFlags: new Set(['--permission', '--allow-fs-read']),
    loadTypeScript: () => Promise.resolve(undefined),
  };
}
