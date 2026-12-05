import path from 'node:path';
import type { TestCaseResult } from '../../types/index.js';
import { languageOf } from './files.js';

/**
 * The test execution policy. Generated code is untrusted, so a test file is
 * run only when ALL of these hold:
 *
 * 1. Test execution was enabled explicitly for this validation (`--run-tests`).
 * 2. It is a JavaScript file (.js/.mjs/.cjs). TypeScript tests would need a
 *    compiler or loader, which the policy does not run.
 * 3. Static screening of the test file and every workspace file it imports
 *    (transitively, through relative imports) finds no hazard: only allowed
 *    Node.js built-ins (no network, processes, workers, vm, ...), no
 *    third-party packages (nothing is installed), no imports leaving the
 *    workspace, no computed require()/import(), no eval/Function, no
 *    fetch/WebSocket, no process internals.
 *
 * Project scripts (package.json "test" and friends) are never executed. The
 * "test" script is only inspected and reported; approved test files are run
 * directly by the factory's own runner, never through npm or a shell.
 *
 * Screening is a heuristic that fails closed on anything it does not
 * understand. It is not a sandbox: see TestRunnerPort for the process
 * restrictions, and the README for what is not isolated.
 */

const TEST_FILE = /(^|\/)(test|tests|__tests__|spec)\/|\.(test|spec)\.[cm]?[jt]sx?$/;
const IGNORED_DIRS = /(^|\/)(node_modules|\.git)\//;

export function isTestFile(relPath: string): boolean {
  return !IGNORED_DIRS.test(relPath) && TEST_FILE.test(relPath) && ['javascript', 'typescript'].includes(languageOf(relPath));
}

export function discoverTestFiles(paths: Iterable<string>): string[] {
  return [...paths].filter(isTestFile).sort();
}

/** Built-ins test code may use. Everything else (net, http, child_process, worker_threads, vm, ...) is refused. */
export const ALLOWED_BUILTINS: ReadonlySet<string> = new Set([
  'test',
  'assert',
  'assert/strict',
  'path',
  'path/posix',
  'url',
  'util',
  'fs',
  'fs/promises',
  'events',
  'buffer',
  'string_decoder',
  'querystring',
  'timers',
  'timers/promises',
  'crypto',
  'stream',
  'stream/promises',
]);

/** Node.js built-in module names (for telling a refused built-in from a package). */
const KNOWN_BUILTINS = new Set([
  ...ALLOWED_BUILTINS,
  'async_hooks', 'child_process', 'cluster', 'console', 'constants', 'dgram', 'diagnostics_channel', 'dns', 'dns/promises',
  'domain', 'http', 'http2', 'https', 'inspector', 'inspector/promises', 'module', 'net', 'os', 'perf_hooks', 'process',
  'punycode', 'readline', 'readline/promises', 'repl', 'sea', 'sqlite', 'stream/web', 'sys', 'tls', 'trace_events', 'tty',
  'v8', 'vm', 'wasi', 'worker_threads', 'zlib',
]);

const IMPORT_PATTERNS = [
  /\bimport\s+(?:[\w*{}\s,$]+?\s+from\s+)?['"]([^'"\n]+)['"]/g,
  /\bexport\s+(?:[\w*{}\s,$]+?)\s+from\s+['"]([^'"\n]+)['"]/g,
  /\brequire\s*\(\s*['"]([^'"\n]+)['"]\s*\)/g,
  /\bimport\s*\(\s*['"]([^'"\n]+)['"]\s*\)/g,
];

const HAZARDS: readonly (readonly [RegExp, string])[] = [
  [/\brequire\s*\(\s*(?!['"][^'"\n]*['"]\s*\))/, 'require() with a computed argument'],
  [/\bimport\s*\(\s*(?!['"][^'"\n]*['"]\s*\))/, 'import() with a computed argument'],
  [/\beval\s*\(/, 'eval()'],
  [/\bFunction\s*\(/, 'the Function constructor'],
  [/\bfetch\s*\(/, 'fetch() (network access)'],
  [/\b(XMLHttpRequest|WebSocket|EventSource)\b/, 'a network API'],
  [/\bprocess\s*\.\s*(binding|_linkedBinding|dlopen|mainModule|kill|chdir|setuid|setgid)\b/, 'process internals'],
  [/\bcreateRequire\b|\bmodule\s*\.\s*constructor\b/, 'module loader access'],
  [/\b(globalThis|global|self|window)\s*\[/, 'computed access to the global object'],
];

/** Module specifiers a file imports (static, require, dynamic with a literal). */
export function importsOf(source: string): string[] {
  const found = new Set<string>();
  for (const pattern of IMPORT_PATTERNS) {
    for (const match of source.matchAll(pattern)) if (match[1] !== undefined) found.add(match[1]);
  }
  return [...found];
}

/** Hazards found by pattern. Comments and strings are not excluded: the screen errs on the side of refusing. */
export function hazardsIn(source: string): string[] {
  return HAZARDS.filter(([pattern]) => pattern.test(source)).map(([, label]) => label);
}

type Specifier =
  | { readonly kind: 'relative'; readonly target: string }
  | { readonly kind: 'allowed_builtin' }
  | { readonly kind: 'refused'; readonly reason: string };

function classifySpecifier(spec: string, fromFile: string): Specifier {
  if (spec.startsWith('./') || spec.startsWith('../')) {
    const target = path.posix.normalize(path.posix.join(path.posix.dirname(fromFile), spec));
    if (target === '..' || target.startsWith('../')) return { kind: 'refused', reason: `imports "${spec}", which is outside the workspace` };
    return { kind: 'relative', target };
  }
  if (spec.startsWith('/') || (/^[a-z][a-z0-9+.-]*:/i.test(spec) && !spec.startsWith('node:'))) {
    return { kind: 'refused', reason: `imports "${spec}" by absolute path or URL` };
  }
  const prefixed = spec.startsWith('node:');
  const name = prefixed ? spec.slice(5) : spec;
  // "test" exists only as "node:test"; a bare "test" is a package.
  const builtin = (KNOWN_BUILTINS.has(name) && (name !== 'test' || prefixed)) || prefixed;
  if (builtin && ALLOWED_BUILTINS.has(name)) return { kind: 'allowed_builtin' };
  if (builtin) return { kind: 'refused', reason: `uses the built-in "${spec}", which the test policy does not allow` };
  return { kind: 'refused', reason: `imports the package "${spec}", which is not installed (the factory never installs packages)` };
}

/** Candidate files for a relative import, in Node's order for CommonJS-style resolution. */
function resolveRelative(target: string, files: ReadonlyMap<string, string | null>, allPaths: ReadonlySet<string>): string | undefined {
  const candidates = [target, `${target}.js`, `${target}.mjs`, `${target}.cjs`, `${target}.json`, `${target}/index.js`, `${target}/index.mjs`, `${target}/index.cjs`];
  return candidates.find((c) => files.has(c) || allPaths.has(c));
}

export interface TestRunDecision {
  readonly run: boolean;
  /** Why it may not run (empty when allowed). */
  readonly reasons: readonly string[];
  /** Workspace files the screen inspected for this test. */
  readonly screened: readonly string[];
}

/**
 * Decides whether a test file may run, by screening it and the files it
 * imports. `sources` maps workspace-relative code files to their content,
 * or null when they could not be read; `allPaths` lists every workspace file.
 */
export function decideTestRun(testFile: string, sources: ReadonlyMap<string, string | null>, allPaths: ReadonlySet<string>): TestRunDecision {
  if (languageOf(testFile) !== 'javascript') {
    return { run: false, reasons: ['TypeScript test files are not run: that would need a compiler or loader, which the policy does not allow'], screened: [] };
  }
  const reasons = new Set<string>();
  const seen = new Set<string>();
  const queue = [testFile];
  while (queue.length > 0) {
    const file = queue.shift() ?? '';
    if (seen.has(file)) continue;
    seen.add(file);
    const lang = languageOf(file);
    if (lang === 'json') continue; // data, not code
    if (lang !== 'javascript') {
      reasons.add(`${file} is imported but is not plain JavaScript`);
      continue;
    }
    const source = sources.get(file);
    if (source === undefined || source === null) {
      reasons.add(`${file} could not be read for screening`);
      continue;
    }
    for (const hazard of hazardsIn(source)) reasons.add(`${file} uses ${hazard}`);
    for (const spec of importsOf(source)) {
      const kind = classifySpecifier(spec, file);
      if (kind.kind === 'refused') reasons.add(`${file} ${kind.reason}`);
      else if (kind.kind === 'relative') {
        const resolved = resolveRelative(kind.target, sources, allPaths);
        if (resolved !== undefined) queue.push(resolved);
        // An unresolved import simply makes the test fail when run.
      }
    }
  }
  return { run: reasons.size === 0, reasons: [...reasons].slice(0, 10), screened: [...seen].sort() };
}

export type TestScriptKind = 'none' | 'placeholder' | 'node_test' | 'unsupported';

export interface PackageScriptsReport {
  /** The "test" script, if any (as written; may be shown redacted). */
  readonly testScript?: string;
  readonly kind: TestScriptKind;
  readonly message: string;
  /** Lifecycle scripts that npm would run automatically; the factory never runs them. */
  readonly lifecycleScripts: readonly string[];
}

const LIFECYCLE = ['preinstall', 'install', 'postinstall', 'prepare', 'prepublish', 'prepublishOnly', 'prepack', 'postpack', 'pretest', 'posttest'];
const NPM_PLACEHOLDER = /^echo\s+["']?Error: no test specified["']?\s*&&\s*exit\s+1$/;
/** `node --test`, optionally with plain file/glob arguments: no shell syntax, no other flags. */
const NODE_TEST = /^node\s+--test(\s+[\w./*@-]+)*$/;
/** `node <file>`, a single plain script. */
const NODE_FILE = /^node\s+[\w./@-]+\.[cm]?js$/;

/**
 * Inspects package.json scripts. Nothing here is ever executed: a
 * recognised "test" script only tells the report that the project's own
 * tests use Node's built-in runner, which the factory reproduces with its
 * restricted runner on the approved files.
 */
export function inspectPackageScripts(packageJsonText: string): PackageScriptsReport {
  let data: unknown;
  try {
    data = JSON.parse(packageJsonText);
  } catch {
    return { kind: 'unsupported', message: 'package.json is not valid JSON, so its scripts were not inspected', lifecycleScripts: [] };
  }
  const scripts = typeof data === 'object' && data !== null && !Array.isArray(data) ? (data as Record<string, unknown>).scripts : undefined;
  if (typeof scripts !== 'object' || scripts === null || Array.isArray(scripts)) {
    return { kind: 'none', message: 'package.json defines no scripts', lifecycleScripts: [] };
  }
  const record = scripts as Record<string, unknown>;
  const lifecycleScripts = LIFECYCLE.filter((name) => typeof record[name] === 'string');
  const test = record.test;
  if (typeof test !== 'string') return { kind: 'none', message: 'package.json has no "test" script', lifecycleScripts };
  const script = test.trim();
  if (NPM_PLACEHOLDER.test(script)) return { testScript: script, kind: 'placeholder', message: 'the "test" script is npm\'s placeholder (no tests defined)', lifecycleScripts };
  if (NODE_TEST.test(script) || NODE_FILE.test(script)) {
    return {
      testScript: script,
      kind: 'node_test',
      message: 'the "test" script uses Node.js directly; it is not executed as written, but approved test files are run by the factory\'s restricted runner',
      lifecycleScripts,
    };
  }
  return {
    testScript: script,
    kind: 'unsupported',
    message: 'the "test" script is not a plain Node.js command (it may use other tools, shell syntax or packages), so it was not executed',
    lifecycleScripts,
  };
}

/**
 * Test cases from TAP output (Node's `--test-reporter=tap`). Nested subtests
 * are included. Skipped and todo tests are left out: they prove nothing.
 */
export function parseTap(output: string): TestCaseResult[] {
  const cases: TestCaseResult[] = [];
  for (const line of output.split(/\r?\n/)) {
    const match = /^\s*(not ok|ok)\s+\d+(?:\s+-\s+(.*))?$/.exec(line);
    if (!match) continue;
    const rest = match[2] ?? '';
    if (/\s#\s*(SKIP|TODO)\b/i.test(rest)) continue;
    const name = rest.replace(/\s#\s*.*$/, '').replace(/\\#/g, '#').trim();
    cases.push({ name: name === '' ? '(unnamed test)' : name, passed: match[1] === 'ok' });
  }
  return cases;
}
