/**
 * Setup problems a new user can fix themselves (Claude Code missing, signed out,
 * or out of usage). They carry a plain message and are surfaced with a button
 * that opens the provider picker, instead of a raw SDK error string.
 */

export type SetupProblemKind = 'claude_missing' | 'claude_signed_out' | 'claude_usage_limit';

export class SetupProblemError extends Error {
  constructor(
    message: string,
    public readonly kind: SetupProblemKind,
  ) {
    super(message);
    this.name = 'SetupProblemError';
  }
}

const MISSING = [
  /executable not found/i,
  /spawn \S*claude\S* ENOENT/i,
  /claude: command not found/i,
];
const SIGNED_OUT = [
  /not logged in/i,
  /please run \/login/i,
  /invalid api key/i,
  /oauth token has expired/i,
  /authentication_failed/i,
];
const USAGE = [
  /usage limit/i,
  /hit your limit/i,
  /credit balance is too low/i,
  /out of (extra )?usage/i,
];

/** Classify a Claude failure from its text and, when present, the SDK's assistant error code. */
export function classifyClaudeFailure(text: string, sdkError?: string): SetupProblemKind | undefined {
  if (MISSING.some((re) => re.test(text))) return 'claude_missing';
  if (SIGNED_OUT.some((re) => re.test(text))) return 'claude_signed_out';
  if (USAGE.some((re) => re.test(text))) return 'claude_usage_limit';
  if (sdkError === 'authentication_failed' || sdkError === 'oauth_org_not_allowed') return 'claude_signed_out';
  if (sdkError === 'billing_error' || sdkError === 'rate_limit') return 'claude_usage_limit';
  return undefined;
}

export function claudeSetupError(kind: SetupProblemKind, raw: string): SetupProblemError {
  switch (kind) {
    case 'claude_missing':
      return new SetupProblemError(
        "JustInTime can't find Claude Code (the `claude` command). Install Claude Code and sign in, or choose another provider.",
        kind,
      );
    case 'claude_signed_out':
      return new SetupProblemError(
        'Claude Code is not signed in. Run `claude` in a terminal and sign in, or choose another provider.',
        kind,
      );
    case 'claude_usage_limit': {
      const reset = /resets?\b[^|]*/i.exec(raw)?.[0]?.trim();
      return new SetupProblemError(
        `You have reached your Claude usage limit${reset ? ` (${reset})` : ''}. Try again later, or choose another provider.`,
        kind,
      );
    }
  }
}

export function setupProblemOf(error: unknown): SetupProblemError | undefined {
  return error instanceof SetupProblemError ? error : undefined;
}
