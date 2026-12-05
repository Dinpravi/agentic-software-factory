import path from 'node:path';
import type { FileLanguage } from '../../types/index.js';

const BY_EXTENSION: Readonly<Record<string, FileLanguage>> = {
  '.js': 'javascript',
  '.mjs': 'javascript',
  '.cjs': 'javascript',
  '.ts': 'typescript',
  '.mts': 'typescript',
  '.cts': 'typescript',
  '.tsx': 'typescript',
  '.json': 'json',
  '.html': 'html',
  '.htm': 'html',
  // Plain text: there is no syntax to check.
  '.md': 'text',
  '.markdown': 'text',
  '.txt': 'text',
  '.rst': 'text',
  // Binary formats: content is not inspected as text.
  '.png': 'binary',
  '.jpg': 'binary',
  '.jpeg': 'binary',
  '.gif': 'binary',
  '.webp': 'binary',
  '.ico': 'binary',
  '.pdf': 'binary',
  '.zip': 'binary',
  '.gz': 'binary',
  '.woff': 'binary',
  '.woff2': 'binary',
  '.ttf': 'binary',
};

/** Extension-less or dot files that are plain text. */
const TEXT_NAMES = new Set(['.gitkeep', '.gitignore', '.npmignore', '.editorconfig', 'license', 'licence', 'readme', 'changelog', 'notice']);

/**
 * The language of a file, from its name. Everything not listed (CSS, YAML,
 * Python, JSX, shell, ...) is "other": the validator has no parser for it
 * and says so.
 */
export function languageOf(relPath: string): FileLanguage {
  const base = path.posix.basename(relPath).toLowerCase();
  const ext = path.posix.extname(base);
  const known = BY_EXTENSION[ext];
  if (known !== undefined) return known;
  if (TEXT_NAMES.has(base) || TEXT_NAMES.has(path.posix.basename(base, ext))) return 'text';
  return 'other';
}

/** JSON files that commonly allow comments (JSONC). */
export function isJsonWithComments(relPath: string): boolean {
  const base = path.posix.basename(relPath).toLowerCase();
  return /^(ts|js)config(\..+)?\.json$/.test(base) || relPath.startsWith('.vscode/') || /^\.(eslintrc|babelrc|swcrc)(\.json)?$/.test(base);
}

/** Files that may legitimately be empty. */
export function mayBeEmpty(relPath: string): boolean {
  const base = path.posix.basename(relPath);
  return base === '.gitkeep' || base === '.keep' || base === '__init__.py' || base === '.nojekyll';
}

/** Decodes UTF-8 strictly; null for invalid UTF-8. A leading BOM is removed. */
export function decodeText(bytes: Uint8Array): string | null {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return text.startsWith('﻿') ? text.slice(1) : text;
  } catch {
    return null;
  }
}

const CONFLICT_MARKER = /^(<{7}|>{7})(?: |$)|^={7}$/m;
const PLACEHOLDER = /^\s*(?:\/\/|#|\/\*|<!--|\*)\s*(?:\.{3}|…)\s*(?:rest|existing|remaining|more|other|previous|same)\b/im;
const CODE_LANGUAGES: readonly FileLanguage[] = ['javascript', 'typescript', 'json', 'html'];

/**
 * Obvious signs that a file holds broken model output rather than code: a
 * Markdown code fence around it, merge-conflict markers, "... rest of the
 * code" placeholders, NUL bytes, or only whitespace.
 */
export function findMalformedOutput(relPath: string, language: FileLanguage, text: string): string[] {
  const problems: string[] = [];
  if (text.trim() === '') problems.push('contains only whitespace');
  if (text.includes('\0')) problems.push('contains NUL bytes');
  if (CONFLICT_MARKER.test(text)) problems.push('contains merge-conflict markers');
  if (CODE_LANGUAGES.includes(language)) {
    const firstLine = text.split(/\r?\n/).find((l) => l.trim() !== '') ?? '';
    if (/^\s*(```|~~~)/.test(firstLine)) problems.push('is wrapped in a Markdown code fence');
    if (PLACEHOLDER.test(text)) problems.push('contains a placeholder such as "// ... rest of the code"');
  }
  return problems.map((p) => `${relPath} ${p}`);
}
