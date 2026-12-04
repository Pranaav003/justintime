import { describe, expect, it } from 'vitest';
import { classifyClaudeFailure, claudeSetupError, setupProblemOf, SetupProblemError } from './friendly-errors';

describe('classifyClaudeFailure', () => {
  it.each([
    ['Claude Code executable not found at /x/claude. Is options.pathToClaudeCodeExecutable set?', 'claude_missing'],
    ['spawn /usr/local/bin/claude ENOENT', 'claude_missing'],
    ['Not logged in · Please run /login', 'claude_signed_out'],
    ['Invalid API key · Please run /login', 'claude_signed_out'],
    ['OAuth token has expired. Please obtain a new token or refresh your existing token.', 'claude_signed_out'],
    ["You've hit your limit · resets 3pm (America/New_York)", 'claude_usage_limit'],
    ['Claude AI usage limit reached|1764612000', 'claude_usage_limit'],
    ['Your credit balance is too low to access the Anthropic API.', 'claude_usage_limit'],
  ])('%s -> %s', (text, kind) => {
    expect(classifyClaudeFailure(text)).toBe(kind);
  });

  it('uses the SDK assistant error code when the text is unhelpful', () => {
    expect(classifyClaudeFailure('', 'authentication_failed')).toBe('claude_signed_out');
    expect(classifyClaudeFailure('', 'oauth_org_not_allowed')).toBe('claude_signed_out');
    expect(classifyClaudeFailure('', 'billing_error')).toBe('claude_usage_limit');
    expect(classifyClaudeFailure('', 'rate_limit')).toBe('claude_usage_limit');
  });

  it('leaves ordinary failures alone', () => {
    expect(classifyClaudeFailure('Model output failed validation: steps missing')).toBeUndefined();
    expect(classifyClaudeFailure('', 'server_error')).toBeUndefined();
    expect(classifyClaudeFailure('ENOENT: no such file or directory, open src/a.ts')).toBeUndefined();
  });
});

describe('claudeSetupError', () => {
  it('says what to do and offers another provider', () => {
    for (const kind of ['claude_missing', 'claude_signed_out', 'claude_usage_limit'] as const) {
      const err = claudeSetupError(kind, 'raw');
      expect(err).toBeInstanceOf(SetupProblemError);
      expect(err.kind).toBe(kind);
      expect(err.message).toMatch(/choose another provider/i);
    }
    expect(claudeSetupError('claude_missing', '').message).toMatch(/Install Claude Code/);
    expect(claudeSetupError('claude_signed_out', '').message).toMatch(/run `claude`/i);
  });

  it('keeps the reset time from a usage-limit message', () => {
    const err = claudeSetupError('claude_usage_limit', "You've hit your limit · resets 3pm");
    expect(err.message).toContain('resets 3pm');
  });
});

describe('setupProblemOf', () => {
  it('finds a setup problem and ignores everything else', () => {
    const err = claudeSetupError('claude_signed_out', '');
    expect(setupProblemOf(err)).toBe(err);
    expect(setupProblemOf(new Error('boom'))).toBeUndefined();
    expect(setupProblemOf('text')).toBeUndefined();
  });
});
