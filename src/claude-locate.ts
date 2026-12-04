import { join, win32 } from 'node:path';

export interface LocateOptions {
  /** The justintime.claudeExecutable setting; wins when set. */
  configured?: string;
  /** The PATH value to search. */
  path: string;
  home: string;
  platform: NodeJS.Platform;
  exists: (path: string) => boolean;
}

/**
 * Find the installed `claude` CLI: the explicit setting, then PATH, then the
 * folders the Claude Code installers use (VS Code launched from the Dock does
 * not always see the shell's PATH). Undefined means Claude Code is not installed.
 */
export function locateClaude(opts: LocateOptions): string | undefined {
  if (opts.configured) return opts.configured;
  const windows = opts.platform === 'win32';
  const joinPath = windows ? win32.join : join;
  const names = windows ? ['claude.cmd', 'claude.exe', 'claude'] : ['claude'];
  const dirs = opts.path.split(windows ? ';' : ':').filter(Boolean);
  dirs.push(
    joinPath(opts.home, '.local', 'bin'),
    joinPath(opts.home, '.claude', 'local'),
    ...(windows ? [] : ['/opt/homebrew/bin', '/usr/local/bin']),
  );
  for (const dir of dirs) {
    for (const name of names) {
      const candidate = joinPath(dir, name);
      if (opts.exists(candidate)) return candidate;
    }
  }
  return undefined;
}
