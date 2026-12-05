/**
 * Parsers that run inside the factory (no process, no code execution):
 * JSON parsing and a structural HTML check. JavaScript and TypeScript are
 * checked through the SyntaxCheckerPort.
 */

export type StaticSyntaxOutcome = { readonly valid: true } | { readonly valid: false; readonly message: string; readonly line?: number };

function lineAt(text: string, index: number): number {
  return text.slice(0, index).split('\n').length;
}

export function checkJson(text: string): StaticSyntaxOutcome {
  try {
    JSON.parse(text);
    return { valid: true };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const position = /position (\d+)/.exec(message);
    const line = position?.[1] !== undefined ? lineAt(text, Number(position[1])) : undefined;
    return { valid: false, message: `invalid JSON: ${message.slice(0, 300)}`, ...(line !== undefined ? { line } : {}) };
  }
}

/** Elements that never have an end tag. */
const VOID_ELEMENTS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
/** Elements whose end tag may be omitted (HTML parsing rules), so leaving them open is not an error. */
const OPTIONAL_END = new Set(['html', 'head', 'body', 'p', 'li', 'dt', 'dd', 'option', 'optgroup', 'tr', 'td', 'th', 'thead', 'tbody', 'tfoot', 'colgroup', 'caption', 'rt', 'rp']);
/** Elements whose content is raw text: tags inside are not parsed. */
const RAW_TEXT = new Set(['script', 'style', 'textarea', 'title']);
const MAX_HTML_PROBLEMS = 10;

/**
 * A structural check, not a full HTML validator: tags must be well formed,
 * every element that needs an end tag must be closed in the right order,
 * and comments must be terminated. Attributes and content models are not
 * checked.
 */
export function checkHtml(text: string): StaticSyntaxOutcome {
  const problems: { message: string; line: number }[] = [];
  const stack: { name: string; line: number }[] = [];
  let i = 0;

  while (i < text.length && problems.length < MAX_HTML_PROBLEMS) {
    const lt = text.indexOf('<', i);
    if (lt === -1) break;
    if (text.startsWith('<!--', lt)) {
      const end = text.indexOf('-->', lt + 4);
      if (end === -1) {
        problems.push({ message: 'unterminated comment', line: lineAt(text, lt) });
        break;
      }
      i = end + 3;
      continue;
    }
    if (text.startsWith('<!', lt) || text.startsWith('<?', lt)) {
      const end = text.indexOf('>', lt);
      if (end === -1) {
        problems.push({ message: 'unterminated declaration', line: lineAt(text, lt) });
        break;
      }
      i = end + 1;
      continue;
    }
    const tag = /^<(\/?)([A-Za-z][A-Za-z0-9:-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/.exec(text.slice(lt));
    if (!tag) {
      // A lone "<" followed by a letter is a broken tag; "<" before a space or digit is text.
      if (/^<\/?[A-Za-z]/.test(text.slice(lt, lt + 3))) problems.push({ message: 'malformed or unterminated tag', line: lineAt(text, lt) });
      i = lt + 1;
      continue;
    }
    const [whole, slash, rawName, attrs] = tag;
    const name = (rawName ?? '').toLowerCase();
    const line = lineAt(text, lt);
    i = lt + whole.length;

    if (slash === '/') {
      if (VOID_ELEMENTS.has(name)) continue;
      const at = stack.map((e) => e.name).lastIndexOf(name);
      if (at === -1) {
        problems.push({ message: `unexpected closing tag </${name}>`, line });
        continue;
      }
      for (const open of stack.splice(at + 1)) {
        if (!OPTIONAL_END.has(open.name)) problems.push({ message: `<${open.name}> (line ${open.line}) is not closed before </${name}>`, line });
      }
      stack.pop();
      continue;
    }
    if (VOID_ELEMENTS.has(name) || (attrs ?? '').trimEnd().endsWith('/')) continue;
    if (RAW_TEXT.has(name)) {
      const close = text.toLowerCase().indexOf(`</${name}`, i);
      if (close === -1) {
        problems.push({ message: `<${name}> is not closed`, line });
        break;
      }
      i = close;
    }
    stack.push({ name, line });
  }
  for (const open of stack) {
    if (!OPTIONAL_END.has(open.name) && problems.length < MAX_HTML_PROBLEMS) problems.push({ message: `<${open.name}> is not closed`, line: open.line });
  }
  const first = problems[0];
  if (first === undefined) return { valid: true };
  const more = problems.length > 1 ? ` (and ${problems.length - 1} more problem(s))` : '';
  return { valid: false, message: `HTML structure: ${first.message}${more}`, line: first.line };
}
