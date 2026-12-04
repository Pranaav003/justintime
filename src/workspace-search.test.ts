import { describe, it, expect } from 'vitest';
import { searchWorkspace } from './workspace-search';

const reader = (files: Record<string, string>) => async (rel: string) => files[rel];

describe('searchWorkspace', () => {
  it('searches every supplied file, not a bounded prefix', async () => {
    const files: Record<string, string> = {};
    for (let i = 0; i < 2000; i++) files[`a/f${String(i).padStart(4, '0')}.ts`] = 'nothing here';
    files['z/deep/target.ts'] = 'export class Needle {}';
    const out = await searchWorkspace(Object.keys(files), reader(files), 'Needle');
    expect(out).toContain('z/deep/target.ts:1: export class Needle {}');
  });

  it('ranks declarations and non-test source above incidental matches', async () => {
    const files = {
      'a/usage.ts': 'const e = new Emitter<void>();\nfoo(Emitter);',
      'a/emitter.test.ts': 'export class Emitter {}',
      'b/event.ts': '// helpers\nexport class Emitter<T> {\n}',
    };
    const out = (await searchWorkspace(Object.keys(files), reader(files), 'Emitter')).split('\n');
    expect(out[0]).toBe('b/event.ts:2: export class Emitter<T> {');
    expect(out.findIndex((l) => l.startsWith('a/usage.ts'))).toBeLessThan(out.findIndex((l) => l.startsWith('a/emitter.test.ts')));
  });

  it('caps results, limits lines per file and reports how many matches were not shown', async () => {
    const files: Record<string, string> = {};
    for (let i = 0; i < 30; i++) files[`f${i}.ts`] = Array.from({ length: 10 }, () => 'hit').join('\n');
    const out = await searchWorkspace(Object.keys(files), reader(files), 'hit', { maxResults: 40, perFileLimit: 3 });
    const lines = out.split('\n');
    expect(lines.filter((l) => /^f\d+\.ts:\d+:/.test(l))).toHaveLength(40);
    expect(lines.filter((l) => l.startsWith('f0.ts:'))).toHaveLength(3);
    expect(out).toMatch(/300 matching lines in 30 files; showing 40/);
  });

  it('keeps the original no-match message and literal fallback for invalid regex', async () => {
    const files = { 'a.ts': 'call(x' };
    expect(await searchWorkspace(['a.ts'], reader(files), 'nope')).toBe('(no matches for "nope")');
    expect(await searchWorkspace(['a.ts'], reader(files), 'call(')).toBe('a.ts:1: call(x');
  });

  it('skips unreadable files and stops on cancellation', async () => {
    const controller = new AbortController();
    let reads = 0;
    const read = async (rel: string) => { reads++; if (rel === 'b.ts') controller.abort(); return rel === 'a.ts' ? undefined : 'x'; };
    await expect(searchWorkspace(['a.ts', 'b.ts', ...Array.from({ length: 200 }, (_, i) => `c${i}.ts`)], read, 'x', { signal: controller.signal }))
      .rejects.toMatchObject({ name: 'AbortError' });
    expect(reads).toBeLessThan(100);
  });

  it('reports files whose path matches the query, ahead of content hits', async () => {
    const files = {
      'src/vs/platform/instantiation/common/instantiationService.ts': 'export class InstantiationService {}',
      'src/other.ts': "import { x } from './instantiation/common/instantiationService';",
    };
    const out = (await searchWorkspace(Object.keys(files), reader(files), 'instantiation/common/instantiationService.ts')).split('\n');
    expect(out[0]).toBe('src/vs/platform/instantiation/common/instantiationService.ts: (file path matches)');
  });

  it('does not read a file twice or report path matches for unreadable files', async () => {
    const reads: string[] = [];
    const out = await searchWorkspace(['gone/needle.ts', 'a.ts'], async (rel) => { reads.push(rel); return rel === 'a.ts' ? 'x' : undefined; }, 'needle');
    expect(out).toBe('(no matches for "needle")');
    expect(reads.sort()).toEqual(['a.ts', 'gone/needle.ts']);
  });

  it('falls back to a literal search when a model-supplied regex backtracks catastrophically', async () => {
    // (a+)+b on 26 a's takes seconds of synchronous backtracking; longer lines take
    // hours and freeze the whole extension host.
    const files = { 'slow.ts': 'a'.repeat(26), 'lit.ts': 'see (a+)+b here' };
    const t0 = Date.now();
    const out = await searchWorkspace(Object.keys(files), reader(files), '(a+)+b');
    expect(Date.now() - t0).toBeLessThan(1500);
    expect(out).toContain('lit.ts:1: see (a+)+b here');
    expect(out).not.toContain('slow.ts');
  }, 20_000);

  it('also falls back when many files each stay under the per-file limit but add up', async () => {
    const files: Record<string, string> = {};
    for (let i = 0; i < 12; i++) files[`f${i}.ts`] = 'a'.repeat(20);
    const out = await searchWorkspace(Object.keys(files), reader(files), '(a+)+b', { regexBudgetMs: 150 });
    expect(out.startsWith('(regex too slow')).toBe(true);
  }, 20_000);
});

