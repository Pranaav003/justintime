# JustInTime actual webview UI refresh

Spec: user request and locked Popper contract `2026-11-12_improve-justintime-actual-webview`; report at Approjects/.popper/reports/ same ID.

## Global constraints
Improve the actual VS Code webview with UI UX Pro Max guidance, preserving existing Solve/Explain/review behavior and protocol. Use native VS Code fonts/theme tokens, semantic controls, bounded responsive content, labels, visible focus and accessible feedback. No framework, runtime dependency, remote font/assets, CSP relaxation or core mutation changes. Preserve all prior uncommitted changes; no commit/push. Node commands: PATH=/opt/homebrew/opt/node/bin:$PATH. Current branch cleanup/provider-chat is the existing isolated task branch. Tests first for behavior fixes; report failed-before/passed-after evidence. Do not recursively start SuperPoppers or spawn agents. Parent owns README, baseline, integration QA, final verification and project Page.

### Task 1: Webview UI
Read .superpowers/sdd/2026-11-12-webview-ui/task-1-brief.md. Test-first semantic layout, chat, focus/draft, action fence and terminal states; then minimal client/html changes.

### Task 2: Ready delivery
Read task-2-brief.md. Test-first receiver registration, bounded/coalesced startup state and lifecycle.

### Task 3: Integration and delivery
Review each task; actual-browser themed/narrow/zoom/keyboard/axe validation with real client; pair tests; update README and baseline, full verify/coverage/host/package/audit; update Page with results and image; learn findings.
