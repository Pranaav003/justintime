import { promises as fs } from 'node:fs';
import * as path from 'node:path';

export class WorkspacePathError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WorkspacePathError';
  }
}

/** Missing is distinct from permission, unavailable and malformed-path errors. */
export function isFileNotFound(error: unknown): boolean {
  if (!error || typeof error !== 'object' || !('code' in error)) return false;
  return error.code === 'ENOENT' || error.code === 'FileNotFound';
}

function contains(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`));
}

/** Fresh containment checks at each I/O boundary; this is not an OS race sandbox. */
export class WorkspacePaths {
  readonly root: string;
  private identity?: Promise<{ canonical: string; dev: number; ino: number }>;

  constructor(root: string) {
    this.root = path.resolve(root);
  }

  async canonicalRoot(): Promise<string> {
    // Capture once, but re-read on EVERY use, including canonicalRoot callers.
    this.identity ??= this.readRoot();
    const original = await this.identity;
    const current = await this.readRoot();
    if (current.canonical !== original.canonical || current.dev !== original.dev || current.ino !== original.ino) {
      throw new WorkspacePathError('Workspace root identity changed');
    }
    return original.canonical;
  }

  private async readRoot(): Promise<{ canonical: string; dev: number; ino: number }> {
    try {
      const canonical = await fs.realpath(this.root);
      const stat = await fs.stat(this.root);
      if (!stat.isDirectory()) throw new WorkspacePathError('Workspace root is not a directory');
      return { canonical, dev: stat.dev, ino: stat.ino };
    } catch (error) {
      if (isFileNotFound(error)) throw new WorkspacePathError('Workspace root is missing or dangling');
      throw error;
    }
  }

  async resolve(relativePath: string): Promise<string> {
    if (!relativePath || relativePath.includes('\0') || path.isAbsolute(relativePath)
      || path.win32.isAbsolute(relativePath) || /^[a-z]:/i.test(relativePath) || relativePath.includes('\\')) {
      throw new WorkspacePathError(`Unsafe workspace path: ${JSON.stringify(relativePath)}`);
    }
    return this.validateAbsolute(path.resolve(this.root, relativePath));
  }

  /**
   * Validator for bulk listing/search: same checks and errors as
   * validateAbsolute, but each ancestor directory is checked once per validator
   * (thousands of files share a few hundred directories). Callers create one per
   * operation and re-check canonicalRoot() when it completes.
   */
  batchValidator(): (absolutePath: string) => Promise<string> {
    const dirs = new Map<string, Promise<'ok' | 'absent'>>();
    let canonicalRoot: Promise<string> | undefined;
    const check = async (component: string, target: string, canonical: string): Promise<'ok' | 'absent'> => {
      let stat;
      try {
        stat = await fs.lstat(component);
      } catch (error) {
        if (!isFileNotFound(error)) throw error;
        return 'absent';
      }
      let real: string;
      try {
        real = await fs.realpath(component);
      } catch (error) {
        if (isFileNotFound(error)) throw new WorkspacePathError(`Dangling workspace path: ${component}`);
        throw error;
      }
      if ((component === target && real === canonical) || !contains(canonical, real)) throw new WorkspacePathError(`Path resolves outside workspace: ${component}`);
      if (component !== target && !stat.isDirectory() && !stat.isSymbolicLink()) {
        throw new WorkspacePathError(`Workspace path parent is not a directory: ${component}`);
      }
      return 'ok';
    };
    const directory = (dir: string, canonical: string): Promise<'ok' | 'absent'> => {
      if (dir === this.root) return Promise.resolve('ok');
      let state = dirs.get(dir);
      if (!state) {
        state = directory(path.dirname(dir), canonical).then((parent) => (parent === 'absent' ? 'absent' : check(dir, '', canonical)));
        dirs.set(dir, state);
      }
      return state;
    };
    return async (absolutePath: string): Promise<string> => {
      if (!path.isAbsolute(absolutePath) || absolutePath.includes('\0')) {
        throw new WorkspacePathError('Expected an absolute workspace file path');
      }
      const target = path.resolve(absolutePath);
      if (target === this.root || !contains(this.root, target)) {
        throw new WorkspacePathError(`Path is outside workspace file scope: ${target}`);
      }
      const canonical = await (canonicalRoot ??= this.canonicalRoot());
      if ((await directory(path.dirname(target), canonical)) === 'ok') await check(target, target, canonical);
      return target;
    };
  }

  /**
   * validateAbsolute for paths JustInTime will change. Also refuses anything
   * inside a .git directory or a .git file (checked on the canonical path, any
   * case): Git runs commands from its config and hooks on the next status.
   */
  async validateWritable(absolutePath: string): Promise<string> {
    const target = await this.validateAbsolute(absolutePath);
    const canonical = await this.canonicalRoot();
    // Canonicalize the deepest existing ancestor so a symlink cannot alias .git.
    let existing = target;
    let suffix: string[] = [];
    for (;;) {
      try {
        existing = await fs.realpath(existing);
        break;
      } catch (error) {
        if (!isFileNotFound(error)) throw error;
        suffix = [path.basename(existing), ...suffix];
        existing = path.dirname(existing);
      }
    }
    const components = [...path.relative(canonical, existing).split(path.sep), ...suffix];
    if (components.some((c) => c.replace(/[. ]+$/, '').toLowerCase() === '.git')) {
      throw new WorkspacePathError('JustInTime does not change files inside .git');
    }
    return target;
  }

  async validateAbsolute(absolutePath: string): Promise<string> {
    if (!path.isAbsolute(absolutePath) || absolutePath.includes('\0')) {
      throw new WorkspacePathError('Expected an absolute workspace file path');
    }
    const target = path.resolve(absolutePath);
    if (target === this.root || !contains(this.root, target)) {
      throw new WorkspacePathError(`Path is outside workspace file scope: ${target}`);
    }
    const canonical = await this.canonicalRoot();
    let ancestor = this.root;
    for (const component of path.relative(this.root, target).split(path.sep)) {
      ancestor = path.join(ancestor, component);
      let stat;
      try {
        stat = await fs.lstat(ancestor);
      } catch (error) {
        if (!isFileNotFound(error)) throw error;
        // The first absent component makes the remaining suffix absent too.
        break;
      }
      let real: string;
      try {
        real = await fs.realpath(ancestor);
      } catch (error) {
        // lstat succeeded: ENOENT here identifies a dangling link, not an absent parent.
        if (isFileNotFound(error)) throw new WorkspacePathError(`Dangling workspace path: ${ancestor}`);
        throw error;
      }
      if ((ancestor === target && real === canonical) || !contains(canonical, real)) throw new WorkspacePathError(`Path resolves outside workspace: ${ancestor}`);
      if (ancestor !== target && !stat.isDirectory() && !stat.isSymbolicLink()) {
        throw new WorkspacePathError(`Workspace path parent is not a directory: ${ancestor}`);
      }
    }
    // An intervening await must not authorize replacement of the root itself.
    await this.canonicalRoot();
    return target;
  }
}
