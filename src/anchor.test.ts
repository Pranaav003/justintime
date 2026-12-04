import { describe, it, expect } from 'vitest';
import { findAnchor, applyHunks, locateSnippet } from './anchor';
import type { AnchoredHunk } from './types';

function hunk(partial: Partial<AnchoredHunk>): AnchoredHunk {
  return { contextBefore: '', oldText: '', newText: '', contextAfter: '', ...partial };
}

const file = ['function checkout() {', '  cart.total += item.price;', '  return cart;', '}'].join('\n');

describe('findAnchor', () => {
  it('locates a unique hunk and returns its line range + replacement', () => {
    const r = findAnchor(
      file,
      hunk({
        contextBefore: 'function checkout() {',
        oldText: '  cart.total += item.price;',
        newText: '  await lock.run(() => { cart.total += item.price; });',
        contextAfter: '  return cart;',
      }),
    );
    expect(r).toEqual({
      status: 'ok',
      startLine: 1,
      endLineExclusive: 2,
      replacementLines: ['  await lock.run(() => { cart.total += item.price; });'],
    });
  });

  it('returns not_found when oldText is absent', () => {
    const r = findAnchor(file, hunk({ oldText: '  cart.total -= item.price;' }));
    expect(r.status).toBe('not_found');
  });

  it('returns ambiguous when the block matches more than once', () => {
    const dup = ['x();', 'x();'].join('\n');
    const r = findAnchor(dup, hunk({ oldText: 'x();', newText: 'y();' }));
    expect(r).toEqual({ status: 'ambiguous', count: 2 });
  });

  it('disambiguates a repeated line using context', () => {
    const dup = ['a', 'x();', 'b', 'x();', 'c'].join('\n');
    const r = findAnchor(
      dup,
      hunk({ contextBefore: 'b', oldText: 'x();', newText: 'y();', contextAfter: 'c' }),
    );
    expect(r).toEqual({ status: 'ok', startLine: 3, endLineExclusive: 4, replacementLines: ['y();'] });
  });

  it('matches a CRLF file against an LF hunk', () => {
    const crlf = ['let a = 1;', 'let b = 2;'].join('\r\n');
    const r = findAnchor(crlf, hunk({ oldText: 'let b = 2;', newText: 'let b = 3;' }));
    expect(r).toEqual({ status: 'ok', startLine: 1, endLineExclusive: 2, replacementLines: ['let b = 3;'] });
  });

  it('tolerates trailing whitespace differences', () => {
    const trailing = 'const x = 1;   \nconst y = 2;';
    const r = findAnchor(trailing, hunk({ oldText: 'const x = 1;', newText: 'const x = 42;' }));
    expect(r.status).toBe('ok');
  });

  it('supports pure insertion (empty oldText) between context lines', () => {
    const r = findAnchor(
      file,
      hunk({ contextBefore: 'function checkout() {', oldText: '', newText: '  const lock = new Lock();', contextAfter: '  cart.total += item.price;' }),
    );
    expect(r).toEqual({ status: 'ok', startLine: 1, endLineExclusive: 1, replacementLines: ['  const lock = new Lock();'] });
  });

  it('returns not_found for an empty anchor block', () => {
    expect(findAnchor(file, hunk({})).status).toBe('not_found');
  });

  it('does not phantom-match a blank-line hunk against a trailing-newline artifact (A1)', () => {
    // File ends in a newline AND contains one real blank line.
    const r = findAnchor('a\n\nb\n', hunk({ oldText: '\n', newText: 'X' }));
    expect(r).toEqual({ status: 'ok', startLine: 1, endLineExclusive: 2, replacementLines: ['X'] });
  });
});

describe('locateSnippet', () => {
  it('returns the 1-based inclusive line range of a verbatim snippet', () => {
    expect(locateSnippet(file, '  return cart;')).toEqual({ startLine: 3, endLine: 3 });
  });

  it('locates a multi-line snippet', () => {
    expect(locateSnippet(file, '  cart.total += item.price;\n  return cart;')).toEqual({ startLine: 2, endLine: 3 });
  });

  it('returns undefined when the snippet is not present (falls back to advisory lines)', () => {
    expect(locateSnippet(file, 'no.such.code();')).toBeUndefined();
  });

  it('tolerates a snippet whose leading indentation was dropped', () => {
    expect(locateSnippet(file, 'return cart;')).toEqual({ startLine: 3, endLine: 3 });
    expect(locateSnippet(file, 'cart.total += item.price;\n  return cart;\n')).toEqual({ startLine: 2, endLine: 3 });
  });

  it('tolerates collapsed internal whitespace and surrounding blank lines', () => {
    const text = 'a\nconst  x =   1;\nb\n';
    expect(locateSnippet(text, '\nconst x = 1;\n\n')).toEqual({ startLine: 2, endLine: 2 });
  });

  it('chooses the repeated match nearest the advisory line', () => {
    const text = ['function a() {', '  return x;', '}', 'function b() {', '  return x;', '}'].join('\n');
    expect(locateSnippet(text, 'return x;', 5)).toEqual({ startLine: 5, endLine: 5 });
    expect(locateSnippet(text, 'return x;', 1)).toEqual({ startLine: 2, endLine: 2 });
    expect(locateSnippet(text, 'return x;')).toBeUndefined();
  });

  it('keeps edit anchoring strict about indentation', () => {
    expect(findAnchor(file, hunk({ oldText: 'return cart;' })).status).toBe('not_found');
  });
});

describe('applyHunks', () => {
  it('applies a single hunk and preserves LF endings', () => {
    const r = applyHunks(file, [
      hunk({ oldText: '  return cart;', newText: '  return Object.freeze(cart);' }),
    ]);
    expect(r).toEqual({
      status: 'ok',
      text: ['function checkout() {', '  cart.total += item.price;', '  return Object.freeze(cart);', '}'].join('\n'),
    });
  });

  it('preserves CRLF endings in the output', () => {
    const crlf = ['a();', 'b();'].join('\r\n');
    const r = applyHunks(crlf, [hunk({ oldText: 'b();', newText: 'c();' })]);
    expect(r).toEqual({ status: 'ok', text: 'a();\r\nc();' });
  });

  it('applies multiple non-overlapping hunks correctly', () => {
    const r = applyHunks(file, [
      hunk({ oldText: '  cart.total += item.price;', newText: '  cart.total += item.price * qty;' }),
      hunk({ oldText: '  return cart;', newText: '  return cart.snapshot();' }),
    ]);
    expect(r.status).toBe('ok');
    if (r.status === 'ok') {
      expect(r.text).toContain('* qty;');
      expect(r.text).toContain('cart.snapshot()');
    }
  });

  it('errors when two hunks overlap', () => {
    const r = applyHunks(file, [
      hunk({ contextBefore: 'function checkout() {', oldText: '  cart.total += item.price;', newText: 'A' }),
      hunk({ oldText: '  cart.total += item.price;\n  return cart;', newText: 'B' }),
    ]);
    expect(r.status).toBe('error');
    if (r.status === 'error') {
      expect(r.reason).toBe('overlap');
    }
  });

  it('errors with the hunk index when a hunk cannot be anchored', () => {
    const r = applyHunks(file, [hunk({ oldText: 'does.not.exist();', newText: 'nope' })]);
    expect(r).toEqual({ status: 'error', reason: 'not_found', hunkIndex: 0 });
  });

  it('reports the offending hunk index on overlap, not the bystander (A2)', () => {
    const f3 = ['l1', 'l2', 'l3'].join('\n');
    const r = applyHunks(f3, [
      hunk({ oldText: 'l2', newText: 'A' }), // index 0, lines [1,2)
      hunk({ oldText: 'l1\nl2', newText: 'B' }), // index 1, lines [0,2) — the one that overruns
    ]);
    expect(r).toEqual({ status: 'error', reason: 'overlap', hunkIndex: 1 });
  });

  it('supports deletion (empty newText removes the matched lines)', () => {
    const r = applyHunks(file, [hunk({ oldText: '  cart.total += item.price;\n', newText: '' })]);
    expect(r.status).toBe('ok');
    if (r.status === 'ok') {
      expect(r.text).toBe(['function checkout() {', '  return cart;', '}'].join('\n'));
    }
  });
});

describe('findAnchor — context that skips lines (models drop comments between context and oldText)', () => {
  // Shape of a real Claude hydration against vscode-demo fuzzyScorer.ts (2026-12-03):
  // contextBefore = lines 515-517, oldText starts at 525 — the comment block between was skipped.
  const tabbed = [
    '\t\t\tconst labelPrefixMatch = matchesPrefix(query.normalized, label);',
    '\t\t\tlet baseScore: number;',
    '\t\t\tif (labelPrefixMatch) {',
    '\t\t\t\tbaseScore = LABEL_PREFIX_SCORE_THRESHOLD;',
    '',
    '\t\t\t\t// We give another boost to labels that are short',
    '\t\t\t\tconst prefixLengthBoost = Math.round((query.normalized.length / label.length) * 100);',
    '\t\t\t\tbaseScore += prefixLengthBoost;',
    '\t\t\t} else {',
    '\t\t\t\tbaseScore = LABEL_SCORE_THRESHOLD;',
    '\t\t\t}',
  ].join('\n');

  it('anchors on a unique oldText when contextBefore is not contiguous with it', () => {
    const r = findAnchor(
      tabbed,
      hunk({
        contextBefore: '\t\t\tconst labelPrefixMatch = matchesPrefix(query.normalized, label);\n\t\t\tlet baseScore: number;\n\t\t\tif (labelPrefixMatch) {',
        oldText: '\t\t\t\tconst prefixLengthBoost = Math.round((query.normalized.length / label.length) * 100);\n\t\t\t\tbaseScore += prefixLengthBoost;',
        newText: '\t\t\t\tbaseScore += 2 * Math.round((query.normalized.length / label.length) * 100);',
        contextAfter: '\t\t\t} else {',
      }),
    );
    expect(r).toEqual({
      status: 'ok',
      startLine: 6,
      endLineExclusive: 8,
      replacementLines: ['\t\t\t\tbaseScore += 2 * Math.round((query.normalized.length / label.length) * 100);'],
    });
  });

  it('anchors when contextAfter is not contiguous with oldText', () => {
    const r = findAnchor(
      tabbed,
      hunk({ oldText: '\t\t\t\tbaseScore = LABEL_PREFIX_SCORE_THRESHOLD;', newText: 'X', contextAfter: '\t\t\t} else {' }),
    );
    expect(r).toMatchObject({ status: 'ok', startLine: 3, endLineExclusive: 4 });
  });

  it('uses nearby (non-contiguous) context to pick between repeated oldText occurrences', () => {
    const f = ['function a() {', '  // note', '  x();', '}', 'function b() {', '  // note', '  x();', '}'].join('\n');
    const r = findAnchor(f, hunk({ contextBefore: 'function b() {', oldText: '  x();', newText: '  y();', contextAfter: '' }));
    expect(r).toMatchObject({ status: 'ok', startLine: 6, endLineExclusive: 7 });
  });

  it('stays ambiguous when gapped context cannot single out a repeated oldText', () => {
    const f = ['function a() {', '  // note', '  x();', '}', 'function b() {', '  // note', '  x();', '}'].join('\n');
    const r = findAnchor(f, hunk({ contextBefore: 'function zzz() {', oldText: '  x();', newText: '  y();' }));
    expect(r.status).toBe('ambiguous');
  });

  it('stays not_found when oldText itself is absent, whatever the context', () => {
    const r = findAnchor(tabbed, hunk({ contextBefore: '\t\t\tif (labelPrefixMatch) {', oldText: '\t\t\t\tnotInFile();', newText: 'X' }));
    expect(r.status).toBe('not_found');
  });

  it('does not relax a pure insertion (empty oldText) whose context is not adjacent', () => {
    const r = findAnchor(
      tabbed,
      hunk({ contextBefore: '\t\t\tif (labelPrefixMatch) {', oldText: '', newText: 'X', contextAfter: '\t\t\t} else {' }),
    );
    expect(r.status).toBe('not_found');
  });

  it('applyHunks applies the gapped-context hunk at the right place', () => {
    const r = applyHunks(tabbed, [
      hunk({ contextBefore: '\t\t\tif (labelPrefixMatch) {', oldText: '\t\t\t\tbaseScore += prefixLengthBoost;', newText: '\t\t\t\tbaseScore += 2 * prefixLengthBoost;' }),
    ]);
    expect(r.status).toBe('ok');
    if (r.status === 'ok') {
      expect(r.text.split('\n')[7]).toBe('\t\t\t\tbaseScore += 2 * prefixLengthBoost;');
      expect(r.text.split('\n')).toHaveLength(11);
    }
  });
});
