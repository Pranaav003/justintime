import { describe, it, expect } from 'vitest';
import { buildExplainPrompt, buildOutlinePrompt, REPO_MAP_PROMPT_LIMIT } from './prompt-templates';

describe('repo map prompt section', () => {
  it('lists every file for a small workspace', () => {
    const prompt = buildExplainPrompt('q', 5, ['src/a.ts', 'src/b.ts']);
    expect(prompt).toContain('src/a.ts\nsrc/b.ts');
  });

  it('describes a large workspace truthfully as a partial overview instead of a random file list', () => {
    const files: string[] = [];
    for (let i = 0; i < 5000; i++) files.push(`src/vs/editor/f${i}.ts`);
    for (let i = 0; i < 3000; i++) files.push(`extensions/git/f${i}.ts`);
    files.push('README.md');
    for (const prompt of [buildExplainPrompt('q', 5, files), buildOutlinePrompt('q', 5, files)]) {
      expect(prompt).toContain('8001 files');
      expect(prompt).toMatch(/not a complete file list/i);
      expect(prompt).toContain('search_code');
      expect(prompt).toMatch(/src\/vs\/editor\/ \(5000 files\)/);
      expect(prompt).toMatch(/extensions\/git\/ \(3000 files\)/);
      expect(prompt).not.toContain('src/vs/editor/f17.ts');
      expect(prompt.length).toBeLessThan(40_000);
    }
  });

  it('keeps the overview bounded for very wide trees', () => {
    const files = Array.from({ length: 30_000 }, (_, i) => `pkg${i % 4000}/sub${i % 7}/f${i}.ts`);
    const prompt = buildExplainPrompt('q', 5, files);
    expect(prompt.length).toBeLessThan(40_000);
    expect(REPO_MAP_PROMPT_LIMIT).toBe(600);
  });

  it('builds the overview in near-linear time (it runs on every explain request)', () => {
    const files = Array.from({ length: 50_000 }, (_, i) => `pkg${i % 8000}/sub${i % 7}/f${i}.ts`);
    buildExplainPrompt('q', 5, files.slice(0, 1000)); // warm up
    const start = performance.now();
    buildExplainPrompt('q', 5, files);
    expect(performance.now() - start).toBeLessThan(400);
  });
});
