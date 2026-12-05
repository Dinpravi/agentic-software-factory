import { describe, expect, it } from 'vitest';
import { MAX_TICKET_LENGTH } from '../../src/factory/tickets/input.js';
import { matchListItem, parseTicketText } from '../../src/factory/tickets/parser.js';

const texts = (t: string) => parseTicketText(t).requirements.map((r) => r.text);
const codes = (t: string) => parseTicketText(t).clarification.reasons.map((r) => r.code);
const collapse = (s: string) => s.replace(/\s+/g, ' ');

describe('parseTicketText: normal tickets', () => {
  const ticket = [
    'Add CSV export to reports',
    '',
    'Users need to download report data. This comes up weekly.',
    '',
    'Requirements:',
    '- Export the currently filtered rows',
    '- Use UTF-8 encoding',
    '- The file name must include the report date',
  ].join('\n');

  it('uses the first line as the title', () => {
    const parsed = parseTicketText(ticket);
    expect(parsed.title).toBe('Add CSV export to reports');
    expect(parsed.titleSource).toBe('first_line');
  });

  it('extracts list items and requirement sentences in order, with line numbers', () => {
    expect(parseTicketText(ticket).requirements).toEqual([
      { id: 'R1', text: 'Users need to download report data.', line: 3, source: 'sentence' },
      { id: 'R2', text: 'Export the currently filtered rows', line: 6, source: 'list', section: 'Requirements' },
      { id: 'R3', text: 'Use UTF-8 encoding', line: 7, source: 'list', section: 'Requirements' },
      { id: 'R4', text: 'The file name must include the report date', line: 8, source: 'list', section: 'Requirements' },
    ]);
  });

  it('does not ask for clarification when the ticket is clear', () => {
    expect(parseTicketText(ticket).clarification).toEqual({ required: false, reasons: [] });
  });

  it('is deterministic', () => {
    expect(parseTicketText(ticket)).toEqual(parseTicketText(ticket));
  });
});

describe('parseTicketText: titles', () => {
  it.each([
    ['# Dark mode', 'Dark mode'],
    ['## Dark mode ##', 'Dark mode'],
    ['Title: Dark mode', 'Dark mode'],
    ['subject:   Dark mode  ', 'Dark mode'],
    ['Summary: Dark mode', 'Dark mode'],
  ])('reads an explicit title from %j', (first, title) => {
    const parsed = parseTicketText(`${first}\n\n- Add a toggle to settings`);
    expect(parsed.title).toBe(title);
    expect(parsed.titleSource).toBe('explicit');
  });

  it('skips leading blank lines and a byte-order mark', () => {
    const parsed = parseTicketText('﻿\n\n   Fix the header  \n- Make the logo smaller');
    expect(parsed.title).toBe('Fix the header');
  });

  it('does not treat "#hashtag" as a markdown heading', () => {
    expect(parseTicketText('#123 crash on save\n- Stop the crash').titleSource).toBe('first_line');
  });

  it('flags a missing title when the ticket starts with a list item', () => {
    const parsed = parseTicketText('- Add login\n- Add logout\n- Remember the session');
    expect(parsed.titleSource).toBe('derived');
    expect(parsed.title).toBe('Add login');
    expect(codes('- Add login\n- Add logout\n- Remember the session')).toContain('missing_title');
    // The first line is still a requirement, not swallowed by the title.
    expect(parsed.requirements[0]?.text).toBe('Add login');
  });

  it('flags a missing title when the first line is a section label', () => {
    const t = 'Requirements:\n- Add login\n- Add logout';
    expect(parseTicketText(t).titleSource).toBe('derived');
    expect(codes(t)).toContain('missing_title');
  });

  it('shortens an overlong first line instead of using it as a title', () => {
    const long = `${'word '.repeat(60)}must be handled.`;
    const parsed = parseTicketText(long);
    expect(parsed.titleSource).toBe('derived');
    expect(parsed.title.length).toBeLessThanOrEqual(80);
    expect(parsed.title.endsWith('…')).toBe(true);
    expect(codes(long)).toContain('missing_title');
  });

  it('caps an explicit title at 150 characters', () => {
    const parsed = parseTicketText(`Title: ${'x '.repeat(120)}\n- do it`);
    expect(parsed.title.length).toBeLessThanOrEqual(150);
  });
});

describe('parseTicketText: list formats', () => {
  it.each([
    ['-', '- one\n- two'],
    ['*', '* one\n* two'],
    ['+', '+ one\n+ two'],
    ['•', '• one\n• two'],
    ['1.', '1. one\n2. two'],
    ['1)', '1) one\n2) two'],
    ['(1)', '(1) one\n(2) two'],
    ['a)', 'a) one\nb) two'],
    ['(a)', '(a) one\n(b) two'],
    ['checkbox', '- [ ] one\n- [x] two'],
  ])('extracts %s items', (_label, list) => {
    expect(texts(`Ticket title\n\n${list}`)).toEqual(['one', 'two']);
  });

  it('accepts multi-digit numbers and tab indentation', () => {
    expect(texts('T\n\n10. ten\n\t11) eleven')).toEqual(['ten', 'eleven']);
  });

  it.each(['-1 degree offset', '**bold** text', '2024.5 release', 'e.g. something', '-', '1.'])(
    'does not mistake %j for a list item',
    (line) => {
      expect(matchListItem(line)).toBeNull();
    },
  );

  it('nests indented items under their parent', () => {
    const reqs = parseTicketText(
      'T\n\n1. Create directories:\n    * src\n    * tests\n2. Add a README',
    ).requirements;
    expect(reqs.map((r) => [r.id, r.text, r.parentId])).toEqual([
      ['R1', 'Create directories:', undefined],
      ['R2', 'src', 'R1'],
      ['R3', 'tests', 'R1'],
      ['R4', 'Add a README', undefined],
    ]);
  });

  it('nests bullets under a numbered item at the same indentation', () => {
    const reqs = parseTicketText(
      'T\n\n1. Validate the input\n\n* Reject empty text\n* Reject binary data\n\n2. Store the result\n\n* Print JSON',
    ).requirements;
    expect(reqs.map((r) => [r.text, r.parentId])).toEqual([
      ['Validate the input', undefined],
      ['Reject empty text', 'R1'],
      ['Reject binary data', 'R1'],
      ['Store the result', undefined],
      ['Print JSON', 'R4'],
    ]);
  });

  describe('numbered section headings', () => {
    const shape = (text: string) =>
      parseTicketText(text).requirements.map((r) => [r.text, r.parentId ?? null, r.section ?? null]);

    it('treats "1. Ticket Input" style items with their own content as sections', () => {
      expect(
        shape('T\n\n1. Ticket Input\n\n* Accept text\n* Keep original\n\n2. Ticket Output:\n\n* Print JSON'),
      ).toEqual([
        ['Accept text', null, 'Ticket Input'],
        ['Keep original', null, 'Ticket Input'],
        ['Print JSON', null, 'Ticket Output'],
      ]);
    });

    it('recognises sections whose content is prose or an indented list', () => {
      const text =
        'T\n\n1. Storage and Retrieval\n\nTickets must be saved as JSON.\n\n' +
        '2. ID Generation\n   - Unique IDs\n   - No collisions';
      expect(shape(text)).toEqual([
        ['Tickets must be saved as JSON.', null, 'Storage and Retrieval'],
        ['Unique IDs', null, 'ID Generation'],
        ['No collisions', null, 'ID Generation'],
      ]);
    });

    it('allows gaps in the numbering and keeps the text after a section intact', () => {
      const text = 'T\n\n1. Ticket Input\n\n* Accept text\n\n6. Ticket Storage\n\nRequirements:\n\n* Save tickets';
      expect(shape(text)).toEqual([
        ['Accept text', null, 'Ticket Input'],
        ['Save tickets', null, 'Requirements'],
      ]);
    });

    it.each([
      ['a single numbered item', 'T\n\n1. Ticket Input\n\n* Accept text'],
      ['items without content of their own', 'T\n\n1. Ticket Input\n2. Ticket Output\n\n* Print JSON'],
      ['sentence-case items', 'T\n\n1. Request form\n   * Rate-limited\n2. Email link\n   * Single use'],
      ['items ending in punctuation', 'T\n\n1. Ticket Input.\n   * a\n2. Ticket Output.\n   * b'],
      ['items with requirement language', 'T\n\n1. Must Log In\n   * a\n2. Should Log Out\n   * b'],
      ['checkbox items', 'T\n\n1. [ ] Ticket Input\n   * a\n2. [ ] Ticket Output\n   * b'],
      ['wrapped item text', 'T\n\n1. Ticket Input\nfrom the user\n2. Ticket Output\nas JSON'],
      ['items nested inside another list', 'T\n\n- Parent\n    1. Ticket Input\n        * a\n    2. Ticket Output\n        * b'],
    ])('keeps numbered items as requirements for %s', (_label, text) => {
      const reqs = parseTicketText(text).requirements;
      const numbered = reqs.filter((r) => /Ticket|Request|Email|Log/.test(r.text));
      expect(numbered.length).toBeGreaterThan(0);
      expect(reqs.every((r) => r.section === undefined)).toBe(true);
    });

    it('requires every item in the list to look like a heading', () => {
      const reqs = parseTicketText('T\n\n1. Ticket Input\n   * a\n2. Store the result\n   * b').requirements;
      expect(reqs.map((r) => r.text)).toEqual(['Ticket Input', 'a', 'Store the result', 'b']);
    });
  });

  it('nests a list under a lead-in line ending in ":"', () => {
    const reqs = parseTicketText('T\n\nCreate a ticket model containing:\n\n- An ID\n- A title').requirements;
    expect(reqs.map((r) => [r.id, r.text, r.source, r.parentId])).toEqual([
      ['R1', 'Create a ticket model containing:', 'sentence', undefined],
      ['R2', 'An ID', 'list', 'R1'],
      ['R3', 'A title', 'list', 'R1'],
    ]);
  });

  it('uses short headings as sections', () => {
    const parsed = parseTicketText('T\n\n## Scope\n- one\n\nConstraints\n\n- two\n\nAcceptance criteria:\n- three');
    expect(parsed.requirements.map((r) => r.section)).toEqual(['Scope', 'Constraints']);
    // Items under an acceptance criteria heading are criteria, not requirements (Demo 1 bug).
    expect(parsed.acceptanceCriteria?.map((c) => [c.id, c.text])).toEqual([['AC1', 'three']]);
  });
});

describe('parseTicketText: multiline input', () => {
  it('joins wrapped list item lines with a single space', () => {
    expect(texts('T\n\n- Export the table\n  including hidden columns\n- Use UTF-8')).toEqual([
      'Export the table including hidden columns',
      'Use UTF-8',
    ]);
  });

  it('joins an indented paragraph after a blank line into its list item', () => {
    expect(texts('T\n\n- Use UTF-8\n\n  Excel requires a BOM.\n- Next')).toEqual([
      'Use UTF-8 Excel requires a BOM.',
      'Next',
    ]);
  });

  it('does not join a question onto the item above it', () => {
    const t = 'T\n\n- Persist the choice\nShould we follow the system theme?';
    expect(texts(t)).toEqual(['Persist the choice']);
    expect(codes(t)).toContain('open_questions');
  });

  it('splits prose into sentences and keeps only requirement sentences', () => {
    const t =
      'Password reset\nUsers must be able to reset\ntheir password. It is popular.\nThe link should expire after 1 hour.';
    const reqs = parseTicketText(t).requirements;
    expect(reqs.map((r) => [r.text, r.line])).toEqual([
      ['Users must be able to reset their password.', 2],
      ['The link should expire after 1 hour.', 4],
    ]);
  });

  it.each(['Do not log passwords.', "Don't log passwords.", 'Never log passwords.', 'Ensure logs are rotated.', 'Make sure logs are rotated.', 'Always log requests.'])(
    'treats a directive sentence as a requirement: %j',
    (sentence) => {
      expect(texts(`Logging\n\n${sentence}`)).toEqual([sentence]);
    },
  );

  it('does not treat questions as requirements even with "should"', () => {
    expect(texts('Theme\n\nShould we support dark mode?')).toEqual([]);
  });

  it.each([
    ['LF', '\n'],
    ['CRLF', '\r\n'],
    ['CR', '\r'],
  ])('handles %s line endings identically', (_label, eol) => {
    const t = ['Title line', '', '- one', '- two'].join(eol);
    expect(texts(t)).toEqual(['one', 'two']);
    expect(parseTicketText(t).requirements[1]?.line).toBe(4);
  });
});

describe('parseTicketText: does not invent requirements', () => {
  const samples = [
    'Add search\n\n- Search by name\n  and by email\n- Results must be paged\n\nIt should be fast. Nice to have.',
    'T\n\n1. Input\n\n* Accept text\n\nCreate a model containing:\n\n- An ID',
    '- [ ] one\n- [x] two\n\n  three',
  ];

  it.each(samples)('every requirement is verbatim text from the input (%#)', (t) => {
    const original = collapse(t);
    for (const r of parseTicketText(t).requirements) {
      expect(original).toContain(r.text);
    }
  });

  it('returns no requirements, and flags it, when none are present', () => {
    const t = 'Login page\n\nThe login page looks a bit off on mobile. Not sure why.';
    const parsed = parseTicketText(t);
    expect(parsed.requirements).toEqual([]);
    expect(parsed.clarification.required).toBe(true);
    expect(codes(t)).toContain('no_requirements');
  });
});

describe('parseTicketText: ambiguous tickets', () => {
  it('flags very short tickets', () => {
    expect(codes('fix login')).toEqual(expect.arrayContaining(['too_short', 'no_requirements']));
  });

  it('flags placeholders such as TBD, TODO and ?? with their line numbers', () => {
    const parsed = parseTicketText('Export\n\n- Format: TBD\n- Size limit ??\n- Use todo list');
    const reason = parsed.clarification.reasons.find((r) => r.code === 'unresolved_markers');
    expect(reason?.lines).toEqual([3, 4]); // lowercase "todo" is ordinary text
  });

  it('flags open questions with their line numbers', () => {
    const parsed = parseTicketText('Export\n\n- Use CSV\nWhich columns are needed?');
    expect(parsed.clarification.reasons.find((r) => r.code === 'open_questions')?.lines).toEqual([4]);
  });

  it('flags a question in the middle of a line', () => {
    const parsed = parseTicketText('Reset\n\n- Send an email\nWhich provider do we use? TBD');
    const reason = parsed.clarification.reasons.find((r) => r.code === 'open_questions');
    expect(reason?.lines).toEqual([4]);
  });

  it('does not treat a "?" inside a URL as a question', () => {
    expect(codes('Search page\n\n- The page must link to /search?q=all')).not.toContain('open_questions');
  });

  it('reports every applicable reason together', () => {
    expect(codes('- what ??')).toEqual([
      'missing_title',
      'too_short',
      'unresolved_markers',
      'open_questions',
    ]);
  });

  it('sets required=true exactly when there are reasons', () => {
    for (const t of ['fix', 'Clear ticket title\n\n- Do one thing\n- Do another thing']) {
      const c = parseTicketText(t).clarification;
      expect(c.required).toBe(c.reasons.length > 0);
    }
  });
});

describe('parseTicketText: large input', () => {
  it.each([
    ['one huge line', 'a'.repeat(MAX_TICKET_LENGTH)],
    ['whitespace run', `${' '.repeat(MAX_TICKET_LENGTH - 1)}x`],
    ['hash run', '#'.repeat(MAX_TICKET_LENGTH)],
    ['many sentences', 'It must work. '.repeat(MAX_TICKET_LENGTH / 14)],
    ['many list items', '- item\n'.repeat(MAX_TICKET_LENGTH / 7)],
    ['many questions', 'why?\n'.repeat(MAX_TICKET_LENGTH / 5)],
  ])('parses %s at the size limit quickly', (_label, text) => {
    const start = performance.now();
    parseTicketText(text);
    // Measured at well under 20 ms; the generous bound only catches
    // pathological (quadratic or exponential) behaviour.
    expect(performance.now() - start).toBeLessThan(1000);
  });
});
