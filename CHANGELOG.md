# Changelog

## 1.0.1 (2026-12-04)

Security fix. A repository's `.vscode/settings.json` could set `justintime.claudeExecutable` to choose the program JustInTime runs, or set `justintime.baseUrl` to send your stored API key and code to another server. Both settings are now read only from your user settings; workspace values are ignored.

Also updates `cross-spawn` (via the Claude Agent SDK) to 7.1.2.

## 1.0.0 (2026-12-03)

First public release.

- New **Get Started** page: choose a provider, try Explain, then try Solve.
- Clear messages when Claude Code is not installed, not signed in, or out of usage, with a button that opens the provider picker (and one that opens the Claude Code install page when it is missing).
- JustInTime now also looks for `claude` in the usual install folders, not just on PATH.
- Commands are grouped under "JustInTime" in the Command Palette and renamed to say what they do: New Walkthrough, Explain Code, Solve a Problem, Choose Provider, Revert All Applied Changes.
- Solve: a change whose original text appears exactly once in the file now applies even when the model leaves comment lines out of the surrounding context.
- Explain with OpenAI-compatible providers and Codex: file listing and code search now cover the whole workspace instead of a 600-file sample. On the 21,000-file VS Code repo, Codex went from covering 6% of the key facts to 65%.
- New Codex CLI provider, using your existing Codex login.
- Marketplace icon, description and README for new users.

## 0.3.x (July to August 2026)

- OpenAI, Ollama and any OpenAI-compatible endpoint as providers, with a model picker.
- Status bar launcher and `⌘⌥J` / `Ctrl+Alt+J`.
- Code search tool for providers without their own file tools.
- Follow-up chat answers are grounded in the code instead of guessed.
- Security and reliability fixes from code audits.

## 0.2.x (July 2026)

- Ask follow-up questions on any step; the chat is kept per step.
- Pause and Resume, Cancel during analysis, and a configurable analysis timeout.
- Faster analysis on large projects, and a softer highlight colour.

## 0.1.x (July 2026)

- Explain (read-only) and Solve modes.
- Step-by-step walkthroughs with gated diffs, Apply & Next, Skip and Revert All.
