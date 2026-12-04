import * as vscode from 'vscode';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { WorkspacePaths, WorkspacePathError, isFileNotFound } from './workspace-paths';
import { applyHunks } from './anchor';
import { searchWorkspace } from './workspace-search';
import type { HydratedStep, ApplyOutcome } from './types';

/**
 * Editor Bridge (design Section 7): the only module that drives the VS Code
 * editor. Navigation, target-range decorations (re-applied across tab switches),
 * WorkspaceEdit-based application (dirty-buffer safe, integrates with undo), and
 * the native diff editor via a virtual-document content provider.
 *
 * Filesystem boundaries have focused mocked-host tests and extension-host coverage.
 */

/**
 * Files enumerated for provider search and path resolution. Large repositories
 * must be searchable beyond what fits in a prompt; the prompt itself receives a
 * directory overview when the list exceeds REPO_MAP_PROMPT_LIMIT.
 */
export const WORKSPACE_FILE_LIMIT = 50_000;
/** Files above this size (generated bundles, data) are not searched. */
const MAX_SEARCH_FILE_BYTES = 1_000_000;
const LISTING_TTL_MS = 30_000;

export interface EditorBridgeConfig {
  highlightColor: string;
  secondaryHighlightColor: string;
}

/** Serves before/after virtual documents for the native diff editor. */
class DiffContentProvider implements vscode.TextDocumentContentProvider {
  private readonly store = new Map<string, string>();
  private readonly keyQueue: [string, string][] = [];
  private seq = 0;
  private static readonly MAX_PAIRS = 5;

  register(relPath: string, before: string, after: string): [vscode.Uri, vscode.Uri] {
    const id = this.seq++;
    const name = relPath.split('/').pop() ?? 'file';
    const leftPath = `/${id}/before/${name}`;
    const rightPath = `/${id}/after/${name}`;
    this.store.set(leftPath, before);
    this.store.set(rightPath, after);
    // Bound memory: evict the oldest diff pair once past the cap.
    this.keyQueue.push([leftPath, rightPath]);
    if (this.keyQueue.length > DiffContentProvider.MAX_PAIRS) {
      const [oldLeft, oldRight] = this.keyQueue.shift()!;
      this.store.delete(oldLeft);
      this.store.delete(oldRight);
    }
    return [
      vscode.Uri.from({ scheme: 'justintime-diff', path: leftPath }),
      vscode.Uri.from({ scheme: 'justintime-diff', path: rightPath }),
    ];
  }

  provideTextDocumentContent(uri: vscode.Uri): string {
    return this.store.get(uri.path) ?? '';
  }
}

/**
 * A colour keyword, hex colour or rgb()/hsl() call, else the fallback. VS Code
 * inserts decoration colours into CSS unescaped, and the highlight settings can
 * come from a repository's .vscode/settings.json.
 */
function cssColor(value: string, fallback: string): string {
  const v = value.trim();
  return /^(?:[a-z]+|#[0-9a-f]{3,8}|(?:rgba?|hsla?)\([0-9.,%\s/a-z-]*\))$/i.test(v) && !/url|expression/i.test(v) ? v : fallback;
}

export class EditorBridge implements vscode.Disposable {
  private readonly targetDecoration: vscode.TextEditorDecorationType;
  private readonly secondaryDecoration: vscode.TextEditorDecorationType;
  private current?: { uri: vscode.Uri; range: vscode.Range };
  private readonly disposables: vscode.Disposable[] = [];
  private readonly diffProvider = new DiffContentProvider();
  private readonly paths: WorkspacePaths;

  constructor(
    workspaceRoot: string,
    config: EditorBridgeConfig,
  ) {
    this.paths = new WorkspacePaths(workspaceRoot);
    this.targetDecoration = vscode.window.createTextEditorDecorationType({
      backgroundColor: cssColor(config.highlightColor, 'rgba(88, 166, 255, 0.15)'),
      isWholeLine: true,
    });
    this.secondaryDecoration = vscode.window.createTextEditorDecorationType({
      backgroundColor: cssColor(config.secondaryHighlightColor, 'rgba(88, 166, 255, 0.08)'),
      isWholeLine: true,
    });
    this.disposables.push(
      this.targetDecoration,
      this.secondaryDecoration,
      vscode.workspace.registerTextDocumentContentProvider('justintime-diff', this.diffProvider),
      // Decorations are per-editor and lost on tab switch; re-apply on focus change.
      vscode.window.onDidChangeActiveTextEditor(() => this.reapplyDecorations()),
    );
  }

  private async uriFor(relPath: string): Promise<vscode.Uri> {
    return vscode.Uri.file(await this.paths.resolve(relPath));
  }

  private async writableUriFor(relPath: string): Promise<vscode.Uri> {
    return vscode.Uri.file(await this.paths.validateWritable(await this.paths.resolve(relPath)));
  }

  private listing?: { at: number; files: Promise<string[]> };

  /**
   * Bounded, noise-excluded list of workspace-relative file paths. One walkthrough
   * searches repeatedly, so a listing is reused for a short window.
   */
  async listFiles(): Promise<string[]> {
    const now = Date.now();
    if (!this.listing || now - this.listing.at > LISTING_TTL_MS) {
      const files = this.enumerateFiles();
      this.listing = { at: now, files };
      files.catch(() => { if (this.listing?.files === files) this.listing = undefined; });
    }
    return [...(await this.listing.files)];
  }

  private async enumerateFiles(): Promise<string[]> {
    const exclude =
      '{**/node_modules/**,**/.git/**,**/dist/**,**/dist-e2e/**,**/dist-smoke/**,**/out/**,**/build/**,**/.vscode-test/**,**/coverage/**,**/*.map,**/*.vsix,**/*.lock,**/*-lock.json,**/*.png,**/*.jpg,**/*.jpeg,**/*.gif,**/*.webp,**/*.bmp,**/*.ico,**/*.icns,**/*.tiff,**/*.pdf,**/*.zip,**/*.gz,**/*.tgz,**/*.jar,**/*.woff,**/*.woff2,**/*.ttf,**/*.otf,**/*.eot,**/*.mp3,**/*.mp4,**/*.mov,**/*.wav,**/*.wasm,**/*.exe,**/*.dll,**/*.so,**/*.dylib,**/*.node,**/*.pyc,**/*.class}';
    await this.paths.canonicalRoot();
    const pattern = new vscode.RelativePattern(vscode.Uri.file(this.paths.root), '**/*');
    const uris = await vscode.workspace.findFiles(pattern, exclude, WORKSPACE_FILE_LIMIT);
    await this.paths.canonicalRoot();
    const files: string[] = [];
    const validate = this.paths.batchValidator();
    const bounded = uris.slice(0, WORKSPACE_FILE_LIMIT);
    for (let start = 0; start < bounded.length; start += 64) {
      await Promise.all(bounded.slice(start, start + 64).map(async (uri) => {
        try {
          const absolute = await validate(uri.fsPath);
          files.push(path.relative(this.paths.root, absolute).split(path.sep).join('/'));
        } catch (error) {
          if (!(error instanceof WorkspacePathError)) throw error;
        }
      }));
    }
    await this.paths.canonicalRoot();
    return files.sort();
  }

  /** Search every enumerated workspace file for a keyword/regex; returns ranked file:line matches. */
  async searchCode(query: string, signal?: AbortSignal): Promise<string> {
    signal?.throwIfAborted();
    const files = await this.listFiles();
    signal?.throwIfAborted();
    const open = new Map<string, string>();
    for (const doc of vscode.workspace.textDocuments ?? []) open.set(doc.uri.fsPath, '');
    const validate = this.paths.batchValidator();
    const read = async (rel: string): Promise<string | undefined> => this.readForSearch(rel, open, validate);
    return searchWorkspace(files, read, query, { signal });
  }

  /**
   * Disk read for search, without opening editor documents (opening thousands
   * would load them into the extension host). Unsaved editor text wins. Each
   * path is revalidated after reading; unreadable, escaping, oversized and binary
   * files are skipped rather than failing the search.
   */
  private async readForSearch(
    rel: string,
    open: Map<string, string>,
    validate: (absolute: string) => Promise<string>,
  ): Promise<string | undefined> {
    const absolute = path.join(this.paths.root, ...rel.split('/'));
    try {
      if (open.has(absolute)) {
        const doc = (vscode.workspace.textDocuments ?? []).find((d) => d.uri.fsPath === absolute);
        if (doc) return doc.getText();
      }
      const stat = await fs.stat(absolute);
      if (!stat.isFile() || stat.size > MAX_SEARCH_FILE_BYTES) return undefined;
      const bytes = await fs.readFile(absolute);
      await validate(absolute);
      return bytes.includes(0) ? undefined : bytes.toString('utf8');
    } catch {
      return undefined;
    }
  }

  private async openFile(uri: vscode.Uri): Promise<vscode.TextDocument | undefined> {
    try {
      return await vscode.workspace.openTextDocument(uri);
    } catch (error) {
      await this.paths.validateAbsolute(uri.fsPath);
      // Binary files (images, fonts, archives) have no text form; treat them as
      // unreadable-as-text rather than failing the whole walkthrough.
      if (await looksBinary(uri.fsPath)) return undefined;
      // Some hosts drop the resolver's error code. Confirm absence on disk,
      // while preserving any explicit permission/unavailable error from the host.
      if (error && typeof error === 'object' && 'code' in error && error.code !== undefined && !isFileNotFound(error)) throw error;
      try {
        await fs.stat(uri.fsPath);
      } catch (statError) {
        if (!isFileNotFound(statError)) throw statError;
        return undefined;
      }
      throw error;
    }
  }

  /** Current content of a workspace-relative file, or undefined if it does not exist. */
  async readFile(relPath: string): Promise<string | undefined> {
    const uri = await this.uriFor(relPath);
    const doc = await this.openFile(uri);
    if (!doc) return undefined;
    await this.paths.validateAbsolute(uri.fsPath);
    return doc.getText();
  }

  /** Open + reveal + highlight the target range. startLine/endLine are 1-based, advisory. */
  async navigateTo(relPath: string, startLine: number, endLine: number): Promise<void> {
    const uri = await this.uriFor(relPath);
    const doc = await this.openFile(uri);
    // Target may not exist yet (create step) — nothing to navigate to.
    if (!doc) return;
    await this.paths.validateAbsolute(uri.fsPath);
    // Reuse a single preview tab in the main editor column instead of piling up
    // a new permanent tab per step; keep focus on the explanation panel.
    const editor = await vscode.window.showTextDocument(doc, {
      viewColumn: vscode.ViewColumn.One,
      preview: true,
      preserveFocus: true,
    });
    await this.paths.validateAbsolute(uri.fsPath);
    const range = this.clampRange(doc, startLine, endLine);
    editor.revealRange(range, vscode.TextEditorRevealType.InCenter);
    this.current = { uri, range };
    editor.setDecorations(this.targetDecoration, [range]);
  }

  private clampRange(doc: vscode.TextDocument, startLine1: number, endLine1: number): vscode.Range {
    const last = Math.max(0, doc.lineCount - 1);
    const s = Math.min(Math.max(0, startLine1 - 1), last);
    const e = Math.min(Math.max(s, endLine1 - 1), last);
    return new vscode.Range(new vscode.Position(s, 0), doc.lineAt(e).range.end);
  }

  private reapplyDecorations(): void {
    if (!this.current) {
      return;
    }
    const editor = vscode.window.activeTextEditor;
    if (editor && editor.document.uri.toString() === this.current.uri.toString()) {
      editor.setDecorations(this.targetDecoration, [this.current.range]);
    }
  }

  clearHighlights(): void {
    this.current = undefined;
    for (const editor of vscode.window.visibleTextEditors) {
      editor.setDecorations(this.targetDecoration, []);
      editor.setDecorations(this.secondaryDecoration, []);
    }
  }

  /** Open a native diff editor comparing before/after for a step. */
  async showDiff(title: string, relPath: string, beforeText: string, afterText: string): Promise<void> {
    await this.paths.resolve(relPath);
    const [left, right] = this.diffProvider.register(relPath, beforeText, afterText);
    await vscode.commands.executeCommand('vscode.diff', left, right, title, {
      preview: true,
      viewColumn: vscode.ViewColumn.One,
      preserveFocus: true,
    });
  }

  /** Apply a hydrated step's change via WorkspaceEdit. */
  async applyStep(step: HydratedStep): Promise<ApplyOutcome> {
    try {
      switch (step.changeKind) {
        case 'edit':
          return await this.applyEdit(step);
        case 'create':
          return await this.applyCreate(step);
        case 'delete':
          return await this.applyDelete(step);
        case 'rename':
          return await this.applyRename(step);
        default:
          return { status: 'error', message: `unknown changeKind` };
      }
    } catch (err) {
      return { status: 'error', message: err instanceof Error ? err.message : String(err) };
    }
  }

  private async applyEdit(step: HydratedStep): Promise<ApplyOutcome> {
    const uri = await this.writableUriFor(step.primaryFile);
    const doc = await vscode.workspace.openTextDocument(uri);
    await this.paths.validateWritable(uri.fsPath);
    const text = doc.getText();
    const res = applyHunks(text, step.hunks ?? []);
    if (res.status === 'error') {
      return { status: 'conflict', reason: `${res.reason} (hunk ${res.hunkIndex})` };
    }
    const fullRange = new vscode.Range(doc.positionAt(0), doc.positionAt(text.length));
    const edit = new vscode.WorkspaceEdit();
    edit.replace(uri, fullRange, res.text);
    await this.paths.validateWritable(uri.fsPath);
    const ok = await vscode.workspace.applyEdit(edit);
    if (!ok) {
      return { status: 'error', message: 'applyEdit returned false' };
    }
    // Persist so the change lands on disk and stays consistent with the
    // fs-based rollback store (the edit otherwise lives only in the buffer).
    await this.paths.validateWritable(uri.fsPath);
    const saved = await doc.save();
    if (!saved) {
      return { status: 'error', message: 'doc.save() returned false — file not persisted' };
    }
    return { status: 'applied' };
  }

  private async applyCreate(step: HydratedStep): Promise<ApplyOutcome> {
    const uri = await this.writableUriFor(step.primaryFile);
    const edit = new vscode.WorkspaceEdit();
    edit.createFile(uri, {
      ignoreIfExists: false,
      contents: Buffer.from(step.fullFileContent ?? '', 'utf8'),
    });
    await this.paths.validateWritable(uri.fsPath);
    const ok = await vscode.workspace.applyEdit(edit);
    // No doc.save() needed: WorkspaceEdit.createFile with 'contents' uses the VS Code
    // filesystem API and writes directly to disk (not a buffer-level edit), so the
    // file is already persisted. Unlike applyEdit (which replaces buffer content and
    // needs an explicit save), create/delete/rename are filesystem-level operations. (Finding 6)
    return ok ? { status: 'applied' } : { status: 'error', message: 'createFile failed' };
  }

  private async applyDelete(step: HydratedStep): Promise<ApplyOutcome> {
    const uri = await this.writableUriFor(step.primaryFile);
    const edit = new vscode.WorkspaceEdit();
    edit.deleteFile(uri, { ignoreIfNotExists: true });
    await this.paths.validateWritable(uri.fsPath);
    const ok = await vscode.workspace.applyEdit(edit);
    // No doc.save() needed: deleteFile is a filesystem-level operation (see applyCreate comment). (Finding 6)
    return ok ? { status: 'applied' } : { status: 'error', message: 'deleteFile failed' };
  }

  private async applyRename(step: HydratedStep): Promise<ApplyOutcome> {
    if (!step.renameTo) {
      return { status: 'error', message: 'rename step missing renameTo' };
    }
    const source = await this.writableUriFor(step.primaryFile);
    const destination = await this.writableUriFor(step.renameTo);
    const edit = new vscode.WorkspaceEdit();
    edit.renameFile(source, destination, { overwrite: false });
    await this.paths.validateWritable(source.fsPath);
    await this.paths.validateWritable(destination.fsPath);
    const ok = await vscode.workspace.applyEdit(edit);
    // No doc.save() needed: renameFile is a filesystem-level operation (see applyCreate comment). (Finding 6)
    return ok ? { status: 'applied' } : { status: 'error', message: 'renameFile failed' };
  }

  dispose(): void {
    for (const d of this.disposables) {
      d.dispose();
    }
  }
}

/** True when the file's first 8 KB contain a NUL byte (git's binary heuristic). Unreadable → false. */
async function looksBinary(fsPath: string): Promise<boolean> {
  let handle: fs.FileHandle | undefined;
  try {
    handle = await fs.open(fsPath, 'r');
    const buf = Buffer.alloc(8192);
    const { bytesRead } = await handle.read(buf, 0, buf.length, 0);
    return buf.subarray(0, bytesRead).includes(0);
  } catch {
    return false;
  } finally {
    await handle?.close();
  }
}
