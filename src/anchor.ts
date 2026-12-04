import type { AnchoredHunk } from './types';

/**
 * Content anchoring for diff hunks. Pure — no VS Code, no fs.
 *
 * A hunk is located by matching its `contextBefore + oldText + contextAfter`
 * block against the current file, line by line, after normalizing CRLF->LF and
 * tolerating trailing whitespace. If that contiguous block is absent (models skip
 * comment lines between context and oldText), a unique oldText still anchors.
 * Absolute line numbers are never trusted; this
 * is what makes JustInTime immune to line-drift and to the extension's own
 * prior edits shifting later steps (design Sections 3 & 5).
 *
 * Line indices in results are 0-based into the normalized (LF) line array.
 */

export type AnchorResult =
  | { status: 'ok'; startLine: number; endLineExclusive: number; replacementLines: string[] }
  | { status: 'not_found' }
  | { status: 'ambiguous'; count: number };

export type ApplyResult =
  | { status: 'ok'; text: string }
  | { status: 'error'; reason: 'not_found' | 'ambiguous' | 'overlap'; hunkIndex: number };

/** Split into lines on LF after CRLF normalization; keeps a trailing empty element. */
function toFileLines(text: string): string[] {
  return text.replace(/\r\n/g, '\n').split('\n');
}

/**
 * Split a hunk field into lines, dropping a single trailing empty element caused
 * by a trailing newline (models frequently append one). An empty string yields
 * zero lines (i.e. "no context" / "no replacement").
 */
function toHunkLines(text: string): string[] {
  if (text === '') {
    return [];
  }
  const parts = text.replace(/\r\n/g, '\n').split('\n');
  if (parts.length > 0 && parts[parts.length - 1] === '') {
    parts.pop();
  }
  return parts;
}

/** Line equality tolerant of trailing spaces/tabs only (leading indentation is significant). */
function lineEq(a: string, b: string): boolean {
  return a.replace(/[ \t]+$/, '') === b.replace(/[ \t]+$/, '');
}

function findAnchorOnLines(fileLines: string[], h: AnchoredHunk): AnchorResult {
  const before = toHunkLines(h.contextBefore);
  const old = toHunkLines(h.oldText);
  const after = toHunkLines(h.contextAfter);
  const block = [...before, ...old, ...after];
  if (block.length === 0) {
    return { status: 'not_found' };
  }

  // A file ending in a newline yields a trailing '' from the split; excluding it
  // prevents a blank-line block element from phantom-matching that artifact.
  const searchLen =
    fileLines.length > 0 && fileLines[fileLines.length - 1] === '' ? fileLines.length - 1 : fileLines.length;
  const matchStarts = (lines: string[], from = 0, to = searchLen): number[] => {
    const found: number[] = [];
    for (let i = Math.max(0, from); i + lines.length <= Math.min(to, searchLen); i++) {
      let matched = true;
      for (let j = 0; j < lines.length; j++) {
        if (!lineEq(fileLines[i + j]!, lines[j]!)) {
          matched = false;
          break;
        }
      }
      if (matched) {
        found.push(i);
      }
    }
    return found;
  };
  const ok = (start: number): AnchorResult => ({
    status: 'ok',
    startLine: start,
    endLineExclusive: start + old.length,
    replacementLines: toHunkLines(h.newText),
  });

  const starts = matchStarts(block);
  if (starts.length === 1) {
    return ok(starts[0]! + before.length);
  }
  if (starts.length > 1) {
    return { status: 'ambiguous', count: starts.length };
  }

  // The contiguous block is absent. Models often skip lines (typically comments)
  // between their context and oldText. oldText is exactly what gets replaced, and
  // the context only disambiguates, so fall back to oldText itself. A pure
  // insertion has no oldText and depends on adjacent context, so it stays strict.
  if (old.length === 0) {
    return { status: 'not_found' };
  }
  const oldStarts = matchStarts(old);
  if (oldStarts.length === 0) {
    return { status: 'not_found' };
  }
  if (oldStarts.length === 1) {
    return ok(oldStarts[0]!);
  }
  // Repeated oldText: accept only the single occurrence whose context sits
  // nearby (within NEAR_CONTEXT_LINES above/below), never a guess.
  const near = oldStarts.filter((s) => {
    const beforeNear = before.length === 0 || matchStarts(before, s - NEAR_CONTEXT_LINES - before.length, s).length > 0;
    const afterNear =
      after.length === 0 || matchStarts(after, s + old.length, s + old.length + NEAR_CONTEXT_LINES + after.length).length > 0;
    return (before.length > 0 || after.length > 0) && beforeNear && afterNear;
  });
  if (near.length === 1) {
    return ok(near[0]!);
  }
  return { status: 'ambiguous', count: oldStarts.length };
}

/** How far context may sit from a repeated oldText when the block isn't contiguous. */
const NEAR_CONTEXT_LINES = 30;

/** Locate a single hunk within a file. */
export function findAnchor(fileText: string, h: AnchoredHunk): AnchorResult {
  return findAnchorOnLines(toFileLines(fileText), h);
}

/**
 * Locate a verbatim snippet in a file, returning a 1-based inclusive line range,
 * or undefined if it isn't found uniquely. Used to anchor navigation/highlights
 * to the real code instead of trusting the model's advisory line numbers.
 */
export function locateSnippet(
  fileText: string,
  snippet: string,
  hintLine?: number,
): { startLine: number; endLine: number } | undefined {
  const r = findAnchor(fileText, { contextBefore: '', oldText: snippet, newText: '', contextAfter: '' });
  if (r.status === 'ok' && r.endLineExclusive > r.startLine) {
    return { startLine: r.startLine + 1, endLine: r.endLineExclusive };
  }
  // Navigation only (never edits): models routinely drop leading indentation or
  // reflow spaces when quoting a line, so retry ignoring whitespace runs.
  const norm = (line: string) => line.trim().replace(/\s+/g, ' ');
  const block = toHunkLines(snippet).map(norm);
  while (block.length > 0 && block[0] === '') block.shift();
  while (block.length > 0 && block[block.length - 1] === '') block.pop();
  if (block.length === 0) return undefined;
  const lines = toFileLines(fileText).map(norm);
  const starts: number[] = [];
  for (let i = 0; i + block.length <= lines.length; i++) {
    if (block.every((b, j) => lines[i + j] === b)) starts.push(i);
  }
  let chosen: number | undefined;
  if (starts.length === 1) {
    chosen = starts[0];
  } else if (starts.length > 1 && hintLine !== undefined) {
    // Repeated code: the model's advisory line disambiguates.
    chosen = starts.reduce((best, s) => (Math.abs(s + 1 - hintLine) < Math.abs(best + 1 - hintLine) ? s : best));
  }
  return chosen === undefined ? undefined : { startLine: chosen + 1, endLine: chosen + block.length };
}

/**
 * Apply every hunk against the ORIGINAL file (each anchored independently),
 * then splice from the bottom up so earlier edits don't shift later indices.
 * Overlapping regions are rejected. Preserves the file's dominant EOL.
 *
 * Used for the diff-preview "after" text; the VS Code applier builds an
 * equivalent WorkspaceEdit from the same anchors.
 */
export function applyHunks(fileText: string, hunks: AnchoredHunk[]): ApplyResult {
  const eol = fileText.includes('\r\n') ? '\r\n' : '\n';
  const fileLines = toFileLines(fileText);

  const regions: { startLine: number; endLineExclusive: number; replacementLines: string[]; index: number }[] = [];
  for (let k = 0; k < hunks.length; k++) {
    const r = findAnchorOnLines(fileLines, hunks[k]!);
    if (r.status !== 'ok') {
      return { status: 'error', reason: r.status, hunkIndex: k };
    }
    regions.push({ startLine: r.startLine, endLineExclusive: r.endLineExclusive, replacementLines: r.replacementLines, index: k });
  }

  // Sort descending by start so splices don't invalidate later indices.
  regions.sort((a, b) => b.startLine - a.startLine);
  for (let k = 0; k < regions.length - 1; k++) {
    const higher = regions[k]!; // later in the file
    const lower = regions[k + 1]!; // earlier in the file
    if (lower.endLineExclusive > higher.startLine) {
      return { status: 'error', reason: 'overlap', hunkIndex: lower.index };
    }
  }

  const out = fileLines.slice();
  for (const r of regions) {
    out.splice(r.startLine, r.endLineExclusive - r.startLine, ...r.replacementLines);
  }
  return { status: 'ok', text: out.join(eol) };
}
