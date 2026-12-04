import { readFile, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { CodexCliProviderConfig } from '../src/codex-provider';
import { searchWorkspace } from '../src/workspace-search';

/**
 * Eval variants. `baseline` reproduces the shipped extension: the bounded
 * 600-file repo map is both the prompt listing and the search corpus, and the
 * provider uses its built-in limits. Later variants add one factor at a time:
 *   read    — exact-path reads outside the map, explicit truncation + line ranges (provider code)
 *   search  — + whole-workspace ranked search and a full file list (prompt shows an overview)
 *   rounds  — + 8 tool rounds instead of 5
 */
export interface VariantSetup {
  /** Repo map handed to the provider (prompt listing + path resolution). */
  promptMap: string[];
  /** Files searchCode greps (EditorBridge greps listFiles()). */
  searchFiles: string[];
  providerConfig: Partial<CodexCliProviderConfig>;
  searchCode?: (query: string) => Promise<string>;
}

const MAX_SEARCH_BYTES = 1_000_000;

/** Mirrors the bridge's search reader: skip oversized and binary files. */
function searchReader(root: string) {
  return async (rel: string): Promise<string | undefined> => {
    try {
      const abs = resolve(root, rel);
      if ((await stat(abs)).size > MAX_SEARCH_BYTES) return undefined;
      const buf = await readFile(abs);
      return buf.includes(0) ? undefined : buf.toString('utf8');
    } catch {
      return undefined;
    }
  };
}

export function configure(
  variant: string,
  env: { repo: string; root: string; map: string[]; evalDir: string },
): VariantSetup {
  const fullMapFile = env.repo === 'vscode-demo' ? 'maps/vscode-demo.all.txt' : 'maps/justintime-demo.all.txt';
  const fullMap = (): string[] => require('node:fs').readFileSync(resolve(env.evalDir, fullMapFile), 'utf8').split('\n').filter(Boolean);
  const wholeSearch = (files: string[]) => (query: string) => searchWorkspace(files, searchReader(env.root), query);
  switch (variant) {
    case 'baseline':
    case 'read':
      return { promptMap: env.map, searchFiles: env.map, providerConfig: {} };
    case 'search': {
      const all = fullMap();
      return { promptMap: all, searchFiles: all, providerConfig: {}, searchCode: wholeSearch(all) };
    }
    case 'rounds': {
      const all = fullMap();
      return { promptMap: all, searchFiles: all, providerConfig: { maxToolRounds: 8 }, searchCode: wholeSearch(all) };
    }
    default:
      throw new Error(`unknown variant ${variant}`);
  }
}
