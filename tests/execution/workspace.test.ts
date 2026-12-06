import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createWorkspaceInspector } from '../../src/adapters/workspace.js';
import {
  PROTECTED_FACTORY_PATHS,
  WORKSPACE_SNAPSHOT_OPTIONS,
  diffSnapshots,
  observeWorkspace,
  prepareWorkspace,
} from '../../src/factory/execution/workspace.js';
import { isSensitiveFileName } from '../../src/safety/sensitive-files.js';
import { FACTORY_ROOT, WORKSPACE, factoryConfig } from '../support/execution.js';
import { MemoryTree, factoryTree } from '../support/workspace.js';

const SMALL = { maxFiles: 100, maxFileHashBytes: 1024, maxTotalHashBytes: 4096 };

function prepare(tree: MemoryTree, env: Record<string, string> = {}) {
  return prepareWorkspace(factoryConfig(env), { inspector: tree.inspector(), fs: tree.fileSystem() });
}

/** Bypasses the config loader's own checks, to test prepareWorkspace as a second line of defence. */
function prepareAt(tree: MemoryTree, workspaceDir: string) {
  return prepareWorkspace({ ...factoryConfig(), workspaceDir }, { inspector: tree.inspector(), fs: tree.fileSystem() });
}

describe('workspace inspector (in-memory tree)', () => {
  it('lists files with content fingerprints, sorted, relative with "/"', () => {
    const tree = new MemoryTree().write('/w/b.txt', 'b').write('/w/a/x.ts', 'x');
    const snap = tree.inspector().snapshot('/w', SMALL);
    expect(snap.ok).toBe(true);
    if (!snap.ok) return;
    expect([...snap.value.entries.keys()]).toEqual(['a/x.ts', 'b.txt']);
    expect(snap.value.entries.get('b.txt')).toMatchObject({ kind: 'file', size: 1, fingerprint: expect.stringMatching(/^sha256:/) });
  });

  it('records symbolic links without following them', () => {
    const tree = new MemoryTree().write('/secret/key.txt', 'top secret').mkdir('/w').symlink('/w/link', '/secret');
    const snap = tree.inspector().snapshot('/w', SMALL);
    expect(snap.ok && [...snap.value.entries.keys()]).toEqual(['link']);
    expect(snap.ok && snap.value.entries.get('link')).toEqual({ kind: 'symlink', target: path.resolve('/secret'), resolved: path.resolve('/secret') });
  });

  it('marks dangling links as unresolved', () => {
    const tree = new MemoryTree().mkdir('/w').symlink('/w/gone', 'missing.txt');
    const snap = tree.inspector().snapshot('/w', SMALL);
    expect(snap.ok && snap.value.entries.get('gone')).toEqual({ kind: 'symlink', target: path.resolve('/w/missing.txt'), resolved: null });
  });

  it('skips named directories and reports them', () => {
    const tree = new MemoryTree().write('/w/.git/HEAD', 'ref').write('/w/node_modules/x/i.js', '').write('/w/a.ts', '');
    const snap = tree.inspector().snapshot('/w', { ...SMALL, skipDirNames: ['.git', 'node_modules'] });
    expect(snap.ok && [...snap.value.entries.keys()]).toEqual(['a.ts']);
    expect(snap.ok && snap.value.skippedDirs).toEqual(['.git', 'node_modules']);
  });

  it('only walks included paths and ignores missing ones', () => {
    const tree = new MemoryTree().write('/f/package.json', '{}').write('/f/src/a.ts', '').write('/f/other.txt', '');
    const snap = tree.inspector().snapshot('/f', { ...SMALL, include: ['package.json', 'src', 'missing.md'] });
    expect(snap.ok && [...snap.value.entries.keys()]).toEqual(['package.json', 'src/a.ts']);
  });

  it('falls back to size and mtime for large files', () => {
    const tree = new MemoryTree().write('/w/big.bin', 'x'.repeat(2000));
    const snap = tree.inspector().snapshot('/w', SMALL);
    expect(snap.ok && snap.value.entries.get('big.bin')).toMatchObject({ fingerprint: expect.stringMatching(/^stat:2000:/) });
  });

  it('fails on too many files and unreadable trees', () => {
    const tree = new MemoryTree().write('/w/a', '').write('/w/b', '').write('/w/c', '');
    expect(tree.inspector().snapshot('/w', { ...SMALL, maxFiles: 2 })).toMatchObject({ ok: false, error: { code: 'too_many_files' } });
    tree.setUnreadable('/w/b');
    expect(tree.inspector().snapshot('/w', SMALL)).toMatchObject({ ok: false, error: { code: 'unreadable', fsCode: 'EACCES' } });
  });

  it('the default factory inspector is created without touching the disk', () => {
    expect(typeof createWorkspaceInspector(new MemoryTree().fs).snapshot).toBe('function');
  });
});

describe('prepareWorkspace: isolation', () => {
  it('accepts the default workspace and fingerprints the protected factory files', () => {
    const result = prepare(factoryTree(FACTORY_ROOT));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.root).toBe(WORKSPACE);
    expect(result.value.factoryRoot).toBe(FACTORY_ROOT);
    expect([...result.value.factoryBefore.entries.keys()].sort()).toEqual(['CLAUDE.md', 'package.json', 'src/index.ts', 'tests/a.test.ts']);
  });

  it.each([
    ['the factory root itself', FACTORY_ROOT],
    ['a directory containing the factory', path.dirname(FACTORY_ROOT)],
  ])('refuses %s (in the config loader and again in prepareWorkspace)', (_label, dir) => {
    expect(() => factoryConfig({ FACTORY_WORKSPACE_DIR: dir })).toThrow(/project root/);
    expect(prepareAt(factoryTree(FACTORY_ROOT), dir)).toMatchObject({ ok: false, error: { code: 'workspace_unsafe' } });
  });

  it.each(['src', 'tests', 'node_modules', '.git', '.claude', 'dist'])('refuses a workspace inside the factory %s/ directory', (dir) => {
    const tree = factoryTree(FACTORY_ROOT).mkdir(path.join(FACTORY_ROOT, dir, 'ws'));
    const result = prepareAt(tree, path.join(FACTORY_ROOT, dir, 'ws'));
    expect(result).toMatchObject({ ok: false, error: { code: 'workspace_unsafe', message: expect.stringContaining(`${dir}/`) } });
  });

  it('refuses a workspace that is a symlink into the factory source (canonical path)', () => {
    const outside = path.resolve('/virtual/sneaky');
    const tree = factoryTree(FACTORY_ROOT).symlink(outside, path.join(FACTORY_ROOT, 'src'));
    const result = prepare(tree, { FACTORY_WORKSPACE_DIR: outside });
    expect(result).toMatchObject({ ok: false, error: { code: 'workspace_unsafe', message: expect.stringContaining('src/') } });
  });

  it('refuses a workspace that is a symlink to the factory root', () => {
    const outside = path.resolve('/virtual/sneaky');
    const tree = factoryTree(FACTORY_ROOT).symlink(outside, FACTORY_ROOT);
    expect(prepare(tree, { FACTORY_WORKSPACE_DIR: outside })).toMatchObject({ ok: false, error: { code: 'workspace_unsafe' } });
  });

  it('accepts a workspace outside the factory and resolves it canonically', () => {
    const real = path.resolve('/projects/shop');
    const link = path.resolve('/virtual/ws-link');
    const tree = factoryTree(FACTORY_ROOT).mkdir(real).symlink(link, real);
    const result = prepare(tree, { FACTORY_WORKSPACE_DIR: link });
    expect(result.ok && result.value.root).toBe(real);
  });

  it.each([
    ['tickets', { FACTORY_TICKETS_DIR: path.join(WORKSPACE, 'tickets') }],
    ['runs', { FACTORY_RUNS_DIR: path.join(WORKSPACE, 'runs') }],
  ])('refuses a workspace overlapping the %s directory', (name, env) => {
    const tree = factoryTree(FACTORY_ROOT).mkdir(path.join(WORKSPACE, name));
    expect(prepare(tree, env)).toMatchObject({ ok: false, error: { code: 'workspace_unsafe', message: expect.stringContaining(name) } });
  });

  it('reports a missing workspace as unavailable', () => {
    const tree = factoryTree(FACTORY_ROOT).remove(WORKSPACE);
    expect(prepare(tree)).toMatchObject({ ok: false, error: { code: 'workspace_unavailable', message: expect.stringContaining('FACTORY_WORKSPACE_DIR') } });
  });

  it('reports a workspace that is a file as unavailable', () => {
    const tree = factoryTree(FACTORY_ROOT).remove(WORKSPACE).write(WORKSPACE, 'not a dir');
    expect(prepare(tree)).toMatchObject({ ok: false, error: { code: 'workspace_unavailable' } });
  });

  it('reports an inaccessible or read-only workspace as a permission problem', () => {
    expect(prepare(factoryTree(FACTORY_ROOT).setUnreadable(WORKSPACE))).toMatchObject({ ok: false, error: { code: 'workspace_permission' } });
    expect(prepare(factoryTree(FACTORY_ROOT).setReadOnly(WORKSPACE))).toMatchObject({ ok: false, error: { code: 'workspace_permission' } });
  });

  it('refuses symbolic links that escape the workspace (absolute and ../ traversal)', () => {
    const abs = factoryTree(FACTORY_ROOT).write('/etc/hosts', 'x').symlink(path.join(WORKSPACE, 'hosts'), '/etc/hosts');
    expect(prepare(abs)).toMatchObject({ ok: false, error: { code: 'workspace_unsafe', message: expect.stringContaining('hosts') } });
    const rel = factoryTree(FACTORY_ROOT).symlink(path.join(WORKSPACE, 'app', 'up'), '../../src');
    expect(prepare(rel)).toMatchObject({ ok: false, error: { code: 'workspace_unsafe', message: expect.stringContaining('app/up') } });
  });

  it('refuses a link whose lexical target is inside but which resolves outside', () => {
    const tree = factoryTree(FACTORY_ROOT)
      .symlink(path.join(WORKSPACE, 'hop'), path.resolve('/outside'))
      .mkdir('/outside')
      .symlink(path.join(WORKSPACE, 'inner'), 'hop');
    expect(prepare(tree)).toMatchObject({ ok: false, error: { code: 'workspace_unsafe' } });
  });

  it('allows symbolic links that stay inside the workspace', () => {
    const tree = factoryTree(FACTORY_ROOT).write(path.join(WORKSPACE, 'a.txt'), '').symlink(path.join(WORKSPACE, 'b.txt'), 'a.txt');
    expect(prepare(tree).ok).toBe(true);
  });

  it.each(['.env', '.env.local', 'config/id_rsa', 'deploy/server.pem', 'credentials.json', '.npmrc'])(
    'refuses a workspace containing a credential file (%s)',
    (file) => {
      const tree = factoryTree(FACTORY_ROOT).write(path.join(WORKSPACE, file), 'SECRET=1');
      const result = prepare(tree);
      expect(result).toMatchObject({ ok: false, error: { code: 'workspace_unsafe', message: expect.stringContaining(file) } });
      expect(JSON.stringify(result)).not.toContain('SECRET=1');
    },
  );

  it('ignores .git and node_modules contents', () => {
    const tree = factoryTree(FACTORY_ROOT)
      .write(path.join(WORKSPACE, '.git', 'config'), '')
      .write(path.join(WORKSPACE, 'node_modules', 'pkg', '.env'), 'x');
    expect(prepare(tree).ok).toBe(true);
    expect(WORKSPACE_SNAPSHOT_OPTIONS.skipDirNames).toEqual(['.git', 'node_modules']);
  });

  it('protects the factory source, tests, manifests, documentation and configuration', () => {
    for (const p of ['src', 'tests', 'package.json', 'package-lock.json', 'CLAUDE.md', 'README.md', 'docs', 'tsconfig.json', '.env', '.claude']) {
      expect(PROTECTED_FACTORY_PATHS).toContain(p);
    }
  });
});

describe('isSensitiveFileName', () => {
  it.each(['.env', '.env.production', 'id_rsa', 'id_ed25519', 'cert.pem', 'tls.key', 'store.p12', 'secrets.json', 'service-account.json', '.netrc', '.git-credentials'])(
    'flags %s',
    (name) => expect(isSensitiveFileName(name)).toBe(true),
  );
  it.each(['.env.example', '.env.sample', '.env.template', 'index.ts', 'keyboard.ts', 'environment.ts', 'README.md'])(
    'allows %s',
    (name) => expect(isSensitiveFileName(name)).toBe(false),
  );
});

describe('diffSnapshots and observeWorkspace', () => {
  it('reports created, modified and deleted files', () => {
    const tree = new MemoryTree().write('/w/keep.ts', 'a').write('/w/edit.ts', 'a').write('/w/drop.ts', 'a');
    const inspector = tree.inspector();
    const before = inspector.snapshot('/w', SMALL);
    tree.write('/w/edit.ts', 'b').remove('/w/drop.ts').write('/w/new/n.ts', 'n');
    const after = inspector.snapshot('/w', SMALL);
    if (!before.ok || !after.ok) throw new Error('snapshot failed');
    expect(diffSnapshots(before.value, after.value)).toEqual({ created: ['new/n.ts'], modified: ['edit.ts'], deleted: ['drop.ts'] });
  });

  it('detects changes to protected factory files and new escaping links', () => {
    const tree = factoryTree(FACTORY_ROOT);
    const prepared = prepare(tree);
    if (!prepared.ok) throw new Error('prepare failed');
    tree.write(path.join(FACTORY_ROOT, 'package.json'), '{"hacked":true}').symlink(path.join(WORKSPACE, 'out'), '/etc');
    const deps = { inspector: tree.inspector(), fs: tree.fileSystem() };
    const observed = observeWorkspace(prepared.value, deps);
    expect(observed.factoryChanges).toEqual(['package.json']);
    expect(observed.escapingSymlinks).toEqual(['out']);
    expect(observed.changes.created).toEqual(['out']);
  });

  it('reports a workspace that became unreadable', () => {
    const tree = factoryTree(FACTORY_ROOT);
    const prepared = prepare(tree);
    if (!prepared.ok) throw new Error('prepare failed');
    tree.setUnreadable(WORKSPACE);
    const observed = observeWorkspace(prepared.value, { inspector: tree.inspector(), fs: tree.fileSystem() });
    expect(observed.problem).toMatchObject({ code: 'workspace_permission' });
  });
});
