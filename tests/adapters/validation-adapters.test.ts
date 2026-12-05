import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  SANDBOX_ENV,
  createLocalValidationTools,
  createSyntaxValidator,
  createTestRunner,
  createWorkspaceReader,
  isolationNotes,
  loadInstalledTypeScript,
  nodeSandboxFlags,
  sandboxArgs,
  type TypeScriptCompiler,
} from '../../src/adapters/validation/index.js';
import { FakeProcessRunner, exited } from '../support/process.js';
import { MemoryTree } from '../support/workspace.js';

const ROOT = path.resolve('/ws');
const NODE = '/virtual/bin/node';
const FLAGS = nodeSandboxFlags(new Set(['--permission', '--allow-fs-read']));

describe('Node.js permission flags', () => {
  it('uses --permission, or --experimental-permission on older Node.js 22', () => {
    expect(nodeSandboxFlags(new Set(['--permission']))).toEqual({ permissionFlag: '--permission', restrictsNetwork: false });
    expect(nodeSandboxFlags(new Set(['--experimental-permission']))).toEqual({ permissionFlag: '--experimental-permission', restrictsNetwork: false });
    expect(nodeSandboxFlags(new Set(['--permission', '--allow-net']))).toEqual({ permissionFlag: '--permission', restrictsNetwork: true });
    expect(nodeSandboxFlags(new Set())).toEqual({ permissionFlag: undefined, restrictsNetwork: false });
  });

  it('grants read access to the workspace only, and nothing else', () => {
    const args = sandboxArgs(FLAGS, ROOT) ?? [];
    expect(args).toEqual(['--permission', `--allow-fs-read=${ROOT}`, '--no-addons', '--disable-warning=ExperimentalWarning']);
    expect(args.join(' ')).not.toMatch(/allow-fs-write|allow-child-process|allow-worker|allow-addons|allow-wasi|allow-net/);
    expect(sandboxArgs(FLAGS, '/a,b')).toBeUndefined();
    expect(sandboxArgs(nodeSandboxFlags(new Set()), ROOT)).toBeUndefined();
  });

  it('gives an empty environment and states honestly what is not isolated', () => {
    expect(SANDBOX_ENV).toEqual({ NO_COLOR: '1', NODE_ENV: 'test' });
    const notes = isolationNotes(FLAGS).join('\n');
    expect(notes).toMatch(/Network access is NOT restricted/);
    expect(notes).toMatch(/not a full sandbox/);
    expect(isolationNotes(nodeSandboxFlags(new Set(['--permission', '--allow-net']))).join('\n')).toMatch(/Network access is denied/);
    expect(isolationNotes(nodeSandboxFlags(new Set()))[0]).toMatch(/never run/);
  });
});

describe('workspace reader', () => {
  const tree = () =>
    new MemoryTree()
      .write('/ws/src/a.js', 'const a = 1;')
      .write('/ws/empty.txt', '')
      .write('/outside/secret.txt', 'secret')
      .symlink('/ws/link.txt', '/outside/secret.txt')
      .symlink('/ws/dirlink', '/outside')
      .mkdir('/ws/dir');
  const read = (rel: string, max = 1024) => createWorkspaceReader(tree().readerFs()).read(ROOT, rel, max);

  it('reads regular files inside the workspace', () => {
    const result = read('src/a.js');
    expect(result.ok && new TextDecoder().decode(result.value.bytes)).toBe('const a = 1;');
    expect(result.ok && result.value.size).toBe(12);
    expect(read('empty.txt')).toMatchObject({ ok: true, value: { size: 0 } });
  });

  it.each([
    ['../outside/secret.txt', 'outside_workspace'],
    ['src/../../outside/secret.txt', 'outside_workspace'],
    ['/outside/secret.txt', 'outside_workspace'],
    ['', 'outside_workspace'],
    ['a\0b', 'outside_workspace'],
    ['link.txt', 'symlink'],
    ['dirlink/secret.txt', 'symlink'],
    ['missing.js', 'not_found'],
    ['src/a.js/x', 'not_found'],
    ['dir', 'not_a_file'],
  ])('refuses %s (%s)', (rel, code) => {
    expect(read(rel)).toMatchObject({ ok: false, error: { code } });
  });

  it('refuses files over the limit without reading them whole', () => {
    expect(read('src/a.js', 5)).toMatchObject({ ok: false, error: { code: 'too_large' } });
  });

  it('reports unreadable files', () => {
    const t = tree().setUnreadable('/ws/src/a.js');
    expect(createWorkspaceReader(t.readerFs()).read(ROOT, 'src/a.js', 1024)).toMatchObject({ ok: false, error: { code: 'unreadable' } });
  });
});

describe('syntax validator: JavaScript via node --check', () => {
  function setup(outcome: Parameters<typeof exited>[0] | ReturnType<typeof exited>, flags = FLAGS) {
    const runner = new FakeProcessRunner(() => (typeof outcome === 'string' ? exited(outcome) : outcome));
    const checker = createSyntaxValidator({ runner, nodeExecutable: NODE, sandbox: flags, loadTypeScript: () => Promise.resolve(undefined) });
    return { runner, checker };
  }
  const request = { language: 'javascript' as const, root: ROOT, path: 'src/a.js', content: 'const a = 1;' };

  it('runs the factory Node.js with --check under the permission model, no shell and an empty environment', async () => {
    const { runner, checker } = setup('');
    expect(await checker.check(request)).toEqual({ status: 'valid', checker: 'node --check' });
    expect(runner.calls[0]).toMatchObject({
      command: NODE,
      args: ['--permission', `--allow-fs-read=${ROOT}`, '--no-addons', '--disable-warning=ExperimentalWarning', '--check', path.join(ROOT, 'src/a.js')],
      cwd: ROOT,
      env: SANDBOX_ENV,
      timeoutMs: 15_000,
    });
  });

  it('reports a syntax error with its line, relative to the workspace', async () => {
    const stderr = `${path.join(ROOT, 'src/a.js')}:3\nconst x = ;\n          ^\n\nSyntaxError: Unexpected token ';'\n    at checkSyntax (node:internal/main/check_syntax:72:5)\n`;
    const { checker } = setup(exited('', { exitCode: 1, stderr }));
    expect(await checker.check(request)).toEqual({ status: 'invalid', checker: 'node --check', message: "SyntaxError: Unexpected token ';'", line: 3 });
  });

  it.each([
    [exited('', { exitCode: 1, stderr: 'Error: Access to this API has been restricted' }), /without a syntax error/],
    [{ kind: 'timeout' as const, stdout: '', stderr: '', durationMs: 15_000 }, /did not finish/],
    [{ kind: 'output_limit' as const, stdout: '', stderr: '', durationMs: 1 }, /too much output/],
    [{ kind: 'not_found' as const, message: 'spawn ENOENT' }, /could not be started/],
  ])('reports checker failures as errors (%#)', async (outcome, message) => {
    const { checker } = setup(outcome);
    const result = await checker.check(request);
    expect(result.status).toBe('error');
    expect(result.status === 'error' && result.message).toMatch(message);
  });

  it('does not run when the Node.js has no permission model', async () => {
    const { runner, checker } = setup('', nodeSandboxFlags(new Set()));
    expect((await checker.check(request)).status).toBe('unsupported');
    expect(runner.calls).toHaveLength(0);
  });
});

describe('syntax validator: TypeScript', () => {
  const noProcess = new FakeProcessRunner(() => {
    throw new Error('the API path must not start a process');
  });
  const tsRequest = (content: string, file = 'src/a.ts') => ({ language: 'typescript' as const, root: ROOT, path: file, content });

  it('reports TypeScript as unsupported when no suitable compiler is installed', async () => {
    const checker = createSyntaxValidator({ runner: noProcess, nodeExecutable: NODE, sandbox: FLAGS, loadTypeScript: () => Promise.resolve(undefined) });
    expect(await checker.check(tsRequest('let a = 1;'))).toMatchObject({ status: 'unsupported', message: expect.stringContaining('no suitable TypeScript compiler') });
  });

  it('uses transpileModule diagnostics in-process when the compiler API exists (TypeScript 5/6)', async () => {
    const compiler: TypeScriptCompiler = {
      version: '5.9.9',
      transpileModule: (input) => (input.includes('bad') ? { diagnostics: [{ messageText: { messageText: 'Expression expected.', next: [{ messageText: 'detail' }] }, start: input.indexOf('bad') }] } : { diagnostics: [] }),
    };
    const checker = createSyntaxValidator({ runner: noProcess, nodeExecutable: NODE, sandbox: FLAGS, loadTypeScript: () => Promise.resolve({ kind: 'api', compiler }) });
    expect(await checker.check(tsRequest('let a = 1;'))).toEqual({ status: 'valid', checker: 'TypeScript 5.9.9 parser' });
    expect(await checker.check(tsRequest('let a = 1;\nbad'))).toEqual({ status: 'invalid', checker: 'TypeScript 5.9.9 parser', message: 'Expression expected. detail', line: 2 });
  });

  describe('with the tsc command (TypeScript 7+)', () => {
    const support = { kind: 'cli' as const, version: '7.0.2', tscPath: '/factory/node_modules/typescript/bin/tsc' };
    const setup = (outcome: ReturnType<typeof exited>) => {
      const runner = new FakeProcessRunner(() => outcome);
      return { runner, checker: createSyntaxValidator({ runner, nodeExecutable: NODE, sandbox: FLAGS, loadTypeScript: () => Promise.resolve(support) }) };
    };

    it('runs the factory\'s tsc on the one file, ignoring the workspace tsconfig and imports', async () => {
      const { runner, checker } = setup(exited(''));
      expect(await checker.check(tsRequest('export const a = 1;'))).toEqual({ status: 'valid', checker: 'TypeScript 7.0.2 tsc (syntax only)' });
      expect(runner.calls[0]).toMatchObject({
        command: NODE,
        args: [support.tscPath, '--noEmit', '--pretty', 'false', '--noResolve', '--noLib', '--skipLibCheck', '--jsx', 'preserve', '--ignoreConfig', 'src/a.ts'],
        cwd: ROOT,
        env: SANDBOX_ENV,
      });
    });

    it('reports TS1xxx diagnostics as syntax errors', async () => {
      const { checker } = setup(exited('src/a.ts(2,8): error TS1110: Type expected.\n', { exitCode: 1 }));
      expect(await checker.check(tsRequest('x'))).toEqual({ status: 'invalid', checker: 'TypeScript 7.0.2 tsc (syntax only)', message: 'TS1110: Type expected.', line: 2 });
    });

    it('ignores type errors: types are not checked', async () => {
      const { checker } = setup(exited("error TS2318: Cannot find global type 'Array'.\nsrc/a.ts(1,7): error TS2322: Type 'string' is not assignable to type 'number'.\n", { exitCode: 2 }));
      expect((await checker.check(tsRequest('const n: number = "s";'))).status).toBe('valid');
    });

    it('reports option errors and timeouts as checker errors', async () => {
      expect((await setup(exited("error TS5023: Unknown compiler option '--ignoreConfig'.", { exitCode: 1 })).checker.check(tsRequest('x'))).status).toBe('error');
      const timeout = new FakeProcessRunner(() => ({ kind: 'timeout', stdout: '', stderr: '', durationMs: 30_000 }));
      const checker = createSyntaxValidator({ runner: timeout, nodeExecutable: NODE, sandbox: FLAGS, loadTypeScript: () => Promise.resolve(support) });
      expect(await checker.check(tsRequest('x'))).toEqual({ status: 'error', message: 'tsc did not finish within 30 s' });
    });
  });

  it('finds the TypeScript installed with the factory', async () => {
    const support = await loadInstalledTypeScript();
    expect(support).toBeDefined();
    if (support?.kind === 'cli') expect(support.tscPath).toMatch(/typescript[\\/]bin[\\/]tsc$/);
  });
});

describe('test runner', () => {
  it('runs one approved file with node under the permission model and TAP output', async () => {
    const runner = new FakeProcessRunner(() => exited('ok 1 - a'));
    const tests = createTestRunner({ runner, nodeExecutable: NODE, sandbox: FLAGS });
    const controller = new AbortController();
    const { command, outcome } = await tests.run({ root: ROOT, file: 'tests/a.test.js', timeoutMs: 5000, maxOutputBytes: 1000, signal: controller.signal });
    expect(outcome.kind).toBe('exited');
    const file = path.join(ROOT, 'tests/a.test.js');
    expect(command).toEqual([NODE, '--permission', `--allow-fs-read=${ROOT}`, '--no-addons', '--disable-warning=ExperimentalWarning', '--test-reporter=tap', file]);
    expect(runner.calls[0]).toMatchObject({ command: NODE, cwd: ROOT, env: SANDBOX_ENV, timeoutMs: 5000, maxOutputBytes: 1000, signal: controller.signal });
    expect(runner.calls[0]?.args).not.toContain('npm');
    expect(tests.isolationNotes.join(' ')).toMatch(/--permission/);
  });

  it('refuses to run anything without a permission model', async () => {
    const runner = new FakeProcessRunner(() => exited(''));
    const tests = createTestRunner({ runner, nodeExecutable: NODE, sandbox: nodeSandboxFlags(new Set()) });
    const { outcome } = await tests.run({ root: ROOT, file: 'a.test.js', timeoutMs: 5000, maxOutputBytes: 1000 });
    expect(outcome).toMatchObject({ kind: 'spawn_error', message: expect.stringContaining('no permission model') });
    expect(runner.calls).toHaveLength(0);
  });

  it('is composed with the reader and syntax checker', () => {
    const tools = createLocalValidationTools({ runner: new FakeProcessRunner(() => exited('')), nodeExecutable: NODE, nodeFlags: new Set(['--permission']), loadTypeScript: () => Promise.resolve(undefined), readerFs: new MemoryTree().readerFs() });
    expect(Object.keys(tools).sort()).toEqual(['reader', 'syntax', 'tests']);
  });
});
