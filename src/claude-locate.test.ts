import { describe, expect, it } from 'vitest';
import { locateClaude } from './claude-locate';

const exists = (paths: string[]) => (p: string) => paths.includes(p);

describe('locateClaude', () => {
  it('prefers an explicit setting', () => {
    expect(locateClaude({ configured: '/opt/claude', path: '/usr/bin', home: '/Users/me', platform: 'darwin', exists: exists([]) }))
      .toBe('/opt/claude');
  });

  it('finds claude on PATH', () => {
    expect(locateClaude({ path: '/a:/usr/local/bin', home: '/Users/me', platform: 'darwin', exists: exists(['/usr/local/bin/claude']) }))
      .toBe('/usr/local/bin/claude');
  });

  it('falls back to the usual install folders when PATH misses them', () => {
    expect(locateClaude({ path: '/usr/bin', home: '/Users/me', platform: 'darwin', exists: exists(['/Users/me/.local/bin/claude']) }))
      .toBe('/Users/me/.local/bin/claude');
    expect(locateClaude({ path: '', home: '/Users/me', platform: 'darwin', exists: exists(['/Users/me/.claude/local/claude']) }))
      .toBe('/Users/me/.claude/local/claude');
  });

  it('returns undefined when claude is not installed', () => {
    expect(locateClaude({ path: '/usr/bin', home: '/Users/me', platform: 'darwin', exists: exists([]) })).toBeUndefined();
  });

  it('looks for the Windows launchers', () => {
    expect(locateClaude({ path: 'C:\\bin', home: 'C:\\Users\\me', platform: 'win32', exists: (p) => p.endsWith('claude.cmd') }))
      .toMatch(/claude\.cmd$/);
  });
});
