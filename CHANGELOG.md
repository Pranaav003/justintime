# Changelog

## 1.0.2 (2026-12-04)

Security fixes. These matter if you open repositories you don't fully trust.

- **Repository Claude settings no longer run.** With the Claude provider, a repository's `.claude/settings.json` hooks and `.mcp.json` servers ran shell commands as soon as you asked a question. JustInTime now loads only your user-level Claude settings and no project MCP servers.
- **Claude reads stay inside the workspace.** Claude's Read, Glob and Grep tools could open files anywhere on your machine. They now work only inside the open workspace.
- **Solve never writes inside `.git`.** A step could add a command to `.git/config` or a hook to `.git/hooks`, which Git then runs. These steps are now refused.
- **The panel names the file a step writes.** The location line could show a different file from the one being changed. It now always shows the real file, and says "New file", "Delete" or "Rename: a → b".
- **Search can't freeze VS Code.** A badly written search pattern from the model could lock up the editor for minutes. Pattern searches now have a time limit and fall back to plain-text search.
- **Choosing OpenAI or Ollama clears an old custom URL**, so your key goes to the endpoint the confirmation names.
- **Highlight colour settings accept only colours**, so a workspace can't inject CSS into the editor.
- **Explanations can't add fake buttons or banners** to the panel.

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
