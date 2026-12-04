import * as vscode from 'vscode';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { Orchestrator } from './orchestrator';
import { EditorBridge } from './editor-bridge';
import { ExplanationPanel } from './webview/panel';
import { RollbackStore, type RevertResult } from './rollback-store';
import { ClaudeAgentProvider } from './claude-bridge';
import { OpenAICompatibleProvider } from './openai-provider';
import { CodexCliProvider } from './codex-provider';
import { makeClaudeQuery } from './sdk-adapter';
import { VscodeSnapshotFs } from './vscode-snapshot-fs';
import type { PlanProvider } from './plan-source';
import type { SessionState } from './state-machine';
import type { WalkthroughMode } from './types';
import { formatLogEntry, type LogLevel } from './logger';
import { locateClaude } from './claude-locate';
import { claudeSetupError, setupProblemOf } from './friendly-errors';

const CHOOSE_PROVIDER = 'Choose Provider';
const INSTALL_CLAUDE = 'Install Claude Code';
const CLAUDE_SETUP_URL = 'https://code.claude.com/docs/en/setup';
const WALKTHROUGH_ID = 'pranaaviyer.justintime#justintime.gettingStarted';

const SECRET_KEY = 'justintime.anthropicApiKey';

/** Per-provider endpoint defaults for the OpenAI-compatible family. */
const OPENAI_FAMILY: Record<string, { baseUrl: string; label: string; defaultModel: string }> = {
  openai: { baseUrl: 'https://api.openai.com/v1', label: 'OpenAI', defaultModel: 'gpt-4o' },
  ollama: { baseUrl: 'http://localhost:11434/v1', label: 'Ollama', defaultModel: 'llama3.1' },
  custom: { baseUrl: '', label: 'Custom', defaultModel: '' },
};

/** Builds the PlanProvider for a run. May be async (reads SecretStorage). Swappable for E2E tests. */
export type ProviderFactory = (maxSteps: number) => PlanProvider | Promise<PlanProvider>;

/** Extension API returned from activate(); used by the E2E suite to drive the loop. */
export interface JustInTimeApi {
  setProviderFactory(factory: ProviderFactory): void;
  start(problem: string, mode?: WalkthroughMode): Promise<void>;
  apply(): Promise<void>;
  skip(): Promise<void>;
  revertAll(): Promise<RevertResult>;
  getState(): SessionState | undefined;
}

interface ActiveSession {
  orchestrator: Orchestrator;
  editor: EditorBridge;
  panel: ExplanationPanel;
}

let session: ActiveSession | undefined;
let extContext: vscode.ExtensionContext;
let output: vscode.OutputChannel | undefined;
/** Generation counter for runWalkthrough; incremented on each invocation to detect superseded starts. */
let runGeneration = 0;
const workspaceStores = new Map<string, Promise<RollbackStore>>();

function workspaceStore(workspaceRoot: string): Promise<RollbackStore> {
  let pending = workspaceStores.get(workspaceRoot);
  if (!pending) {
    pending = RollbackStore.forWorkspace(
      new VscodeSnapshotFs(), extContext.globalStorageUri.fsPath, workspaceRoot,
      new VscodeSnapshotFs(workspaceRoot),
    );
    workspaceStores.set(workspaceRoot, pending);
    void pending.catch(() => {
      if (workspaceStores.get(workspaceRoot) === pending) workspaceStores.delete(workspaceRoot);
    });
  }
  return pending;
}

async function command(action: () => Promise<unknown> | undefined): Promise<void> {
  try { await action(); } catch (error) {
    log('error', 'Command failed', error);
    showError(error);
  }
}

/**
 * Show an error. Setup problems (Claude Code missing, signed out, out of usage)
 * get a plain message and a button that opens the provider picker.
 */
function showError(error: unknown): void {
  const problem = setupProblemOf(error);
  if (!problem) {
    void vscode.window.showErrorMessage(`JustInTime: ${error instanceof Error ? error.message : String(error)}`);
    return;
  }
  const buttons = problem.kind === 'claude_missing' ? [CHOOSE_PROVIDER, INSTALL_CLAUDE] : [CHOOSE_PROVIDER];
  void Promise.resolve(vscode.window.showErrorMessage(problem.message, ...buttons)).then((choice) => {
    if (choice === CHOOSE_PROVIDER) {
      void vscode.commands.executeCommand('justintime.setApiKey');
    } else if (choice === INSTALL_CLAUDE) {
      void vscode.env.openExternal(vscode.Uri.parse(CLAUDE_SETUP_URL));
    }
  });
}

async function revertWorkspace(): Promise<RevertResult> {
  // Invalidate queued provider factories and cancel work before joining the mutation queue.
  disposeSession();
  const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  if (!root) return { restored: 0, deleted: 0, errors: [] };
  return (await workspaceStore(root)).revertAll();
}

/** Structured log to the JustInTime output channel (timestamp/level/type/stack). */
function log(level: LogLevel, message: string, error?: unknown): void {
  output?.appendLine(formatLogEntry(level, message, error));
}
let providerFactory: ProviderFactory = (maxSteps) => defaultProvider(maxSteps);

/**
 * A setting from the user's own settings only. Workspace and folder values are
 * ignored, so a repository's .vscode/settings.json cannot choose a process to run
 * or where the stored API key is sent.
 */
function userSetting(cfg: vscode.WorkspaceConfiguration, key: string): string | undefined {
  const v = cfg.inspect<string>(key);
  return v?.globalValue || v?.defaultValue || undefined;
}

/** Construct the configured provider, resolving keys from SecretStorage. */
async function defaultProvider(maxSteps: number): Promise<PlanProvider> {
  const cfg = vscode.workspace.getConfiguration('justintime');
  const provider = cfg.get<string>('provider', 'claude-agent-sdk');
  const model = cfg.get<string>('model') || undefined;

  if (provider === 'codex-cli') {
    // Executables are machine preferences; workspace settings cannot select a process to run.
    return new CodexCliProvider({
      model,
      maxSteps,
      executable: userSetting(cfg, 'codexExecutable'),
      workspaceRoots: vscode.workspace.workspaceFolders?.map((folder) => folder.uri.fsPath),
      log,
    });
  }

  if (provider === 'claude-agent-sdk') {
    // Read the stored key directly from SecretStorage and pass it to the provider
    // via its apiKey option (injected into the subprocess env). Never write to the
    // shared process.env — all co-installed extensions can read it. (Finding 1 / 5)
    const storedKey = await extContext.secrets.get(SECRET_KEY);
    return new ClaudeAgentProvider(makeClaudeQuery(), {
      maxSteps,
      model,
      claudeExecutable: resolveClaudeExecutable(userSetting(cfg, 'claudeExecutable')),
      ...(storedKey ? { apiKey: storedKey } : {}),
    });
  }

  const preset = OPENAI_FAMILY[provider] ?? OPENAI_FAMILY.custom!;
  // The stored API key goes to this URL, so a cloned repo's settings must not pick it.
  const baseUrl = userSetting(cfg, 'baseUrl') || preset.baseUrl;
  if (!baseUrl) {
    throw new Error(`Set "justintime.baseUrl" for the ${provider} provider (run "JustInTime: Choose Provider").`);
  }
  const apiKey = (await extContext.secrets.get(`justintime.key.${provider}`)) ?? '';
  return new OpenAICompatibleProvider({
    baseUrl,
    apiKey,
    model: model ?? preset.defaultModel,
    ...(provider === 'ollama' ? { temperature: null } : {}),
    label: preset.label,
    maxSteps,
    log,
  });
}

/** List models an OpenAI-compatible endpoint advertises via GET /models (empty on failure). */
async function fetchModels(baseUrl: string, apiKey: string): Promise<string[]> {
  try {
    const resp = await fetch(`${baseUrl.replace(/\/+$/, '')}/models`, {
      headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
    });
    if (!resp.ok) {
      return [];
    }
    const data = (await resp.json()) as { data?: { id?: unknown }[] };
    return (data.data ?? [])
      .map((m) => m.id)
      .filter((id): id is string => typeof id === 'string')
      .sort();
  } catch {
    return [];
  }
}

/** Resolve the `claude` CLI, or fail with a setup problem the user can act on. */
function resolveClaudeExecutable(configured?: string): string {
  const found = locateClaude({
    configured,
    path: process.env.PATH ?? '',
    home: homedir(),
    platform: process.platform,
    exists: existsSync,
  });
  if (!found) throw claudeSetupError('claude_missing', '');
  return found;
}

export function activate(context: vscode.ExtensionContext): JustInTimeApi {
  extContext = context;
  workspaceStores.clear();
  output = vscode.window.createOutputChannel('JustInTime');
  context.subscriptions.push(output);
  log('info', `JustInTime activated (v${context.extension?.packageJSON?.version ?? '?'})`);
  context.subscriptions.push(
    vscode.commands.registerCommand('justintime.start', () => command(() => startCommand())),
    vscode.commands.registerCommand('justintime.explain', () => command(() => startCommand('explain'))),
    vscode.commands.registerCommand('justintime.solve', () => command(() => startCommand('solve'))),
    vscode.commands.registerCommand('justintime.pause', () => session?.orchestrator.pause()),
    vscode.commands.registerCommand('justintime.resume', () => command(() => session?.orchestrator.resume())),
    vscode.commands.registerCommand('justintime.skip', () => command(() => session?.orchestrator.skip())),
    vscode.commands.registerCommand('justintime.revertAll', () => command(revertAllCommand)),
    vscode.commands.registerCommand('justintime.setApiKey', () => command(setApiKey)),
    vscode.commands.registerCommand('justintime.getStarted', () =>
      command(() => Promise.resolve(vscode.commands.executeCommand('workbench.action.openWalkthrough', WALKTHROUGH_ID, false)))),
  );

  // A one-click launcher in the status bar so you don't need the Command Palette.
  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  status.text = '$(compass) JustInTime';
  status.tooltip = `Start a walkthrough (${process.platform === 'darwin' ? '⌘⌥J' : 'Ctrl+Alt+J'})`;
  status.command = 'justintime.start';
  status.show();
  context.subscriptions.push(status);

  return {
    setProviderFactory: (factory) => {
      ++runGeneration;
      providerFactory = factory;
    },
    start: (problem, mode) => runWalkthrough(problem, mode ?? 'solve'),
    apply: () => session?.orchestrator.apply() ?? Promise.resolve(),
    skip: () => session?.orchestrator.skip() ?? Promise.resolve(),
    revertAll: revertWorkspace,
    getState: () => session?.orchestrator.getState(),
  };
}

export function deactivate(): void {
  disposeSession();
}

async function startCommand(preselected?: WalkthroughMode): Promise<void> {
  let mode = preselected;
  if (!mode) {
    const pick = await vscode.window.showQuickPick(
      [
        { label: '$(tools) Solve', description: 'Propose gated code changes, step by step', mode: 'solve' as const },
        { label: '$(book) Explain', description: 'Read-only — walk through and explain the code, no changes', mode: 'explain' as const },
      ],
      { title: 'JustInTime', placeHolder: 'Choose a mode' },
    );
    if (!pick) {
      return;
    }
    mode = pick.mode;
  }

  const problem = await vscode.window.showInputBox({
    prompt:
      mode === 'explain'
        ? 'What would you like JustInTime to explain?'
        : 'Describe the code problem for JustInTime to solve',
    placeHolder:
      mode === 'explain'
        ? 'e.g. How does the checkout flow handle concurrent updates?'
        : 'e.g. Fix the race condition in the checkout flow',
    ignoreFocusOut: true,
  });
  if (problem) {
    await runWalkthrough(problem, mode);
  }
}

async function runWalkthrough(problem: string, mode: WalkthroughMode): Promise<void> {
  // Guard against a double-start race: if a second invocation fires while the first
  // is still in an async gap (provider construction), the first is superseded. (Finding 3)
  const gen = ++runGeneration;

  const folders = vscode.workspace.workspaceFolders;
  if (!folders || folders.length === 0) {
    void vscode.window.showErrorMessage('JustInTime requires an open workspace folder.');
    return;
  }
  const workspaceRoot = folders[0]!.uri.fsPath;

  const config = vscode.workspace.getConfiguration('justintime');
  const maxSteps = config.get<number>('maxSteps', 30);
  const showPrerequisites = config.get<boolean>('showPrerequisites', true);
  const highlightColor = config.get<string>('highlightColor', 'rgba(88, 166, 255, 0.15)');
  const secondaryHighlightColor = config.get<string>('secondaryHighlightColor', 'rgba(88, 166, 255, 0.08)');

  // Resolve the provider before touching the current session, so a config error
  // (e.g. missing base URL) doesn't tear down an in-progress walkthrough.
  let provider: PlanProvider;
  try {
    provider = await providerFactory(maxSteps);
  } catch (err) {
    if (gen !== runGeneration) return;
    log('error', 'Failed to initialize provider', err);
    showError(err);
    return;
  }
  // If another runWalkthrough() started while we were awaiting providerFactory,
  // this invocation is superseded — discard it without touching the new session. (Finding 3)
  if (gen !== runGeneration) {
    return;
  }

  try {
    const rollback = await workspaceStore(workspaceRoot);
    if (gen !== runGeneration) return;
    disposeSession(false);

    const panel = new ExplanationPanel(extContext.extensionUri);
    const editor = new EditorBridge(workspaceRoot, { highlightColor, secondaryHighlightColor });
    const orchestrator = new Orchestrator(provider, editor, panel, rollback, {
      workspaceRoot,
      maxSteps,
      showPrerequisites,
      analysisTimeoutSeconds: config.get<number>('analysisTimeoutSeconds', 600),
      log,
      onSetupProblem: (problem) => {
        if (session?.orchestrator === orchestrator) showError(problem);
      },
    });

    session = { orchestrator, editor, panel };
    panel.onDidDispose(() => {
      if (session?.panel === panel) {
        ++runGeneration;
        session = undefined;
        orchestrator.dispose();
        editor.dispose();
      }
    });

    await orchestrator.start(problem, mode);
  } catch (err) {
    if (gen !== runGeneration) return;
    log('error', 'Failed to start walkthrough', err);
    showError(err);
  }
}

async function revertAllCommand(): Promise<void> {
  const result = await revertWorkspace();
  const errorNote = result.errors.length ? ` (${result.errors.length} error(s): ${result.errors.join('; ')})` : '';
  void vscode.window.showInformationMessage(
    `JustInTime reverted ${result.restored} file(s), removed ${result.deleted}${errorNote}.`,
  );
}

async function setApiKey(): Promise<void> {
  const pick = await vscode.window.showQuickPick(
    [
      { label: 'Claude (recommended)', description: 'Uses your Claude Code login, or an Anthropic API key', id: 'claude-agent-sdk' },
      { label: 'OpenAI', description: 'Needs an API key and a model', id: 'openai' },
      { label: 'Ollama (local)', description: 'Runs on this machine. Pick an installed model', id: 'ollama' },
      { label: 'Other OpenAI-compatible endpoint', description: 'Base URL, API key and model', id: 'custom' },
      { label: 'Codex CLI', description: 'Uses your Codex login. Defaults to gpt-6-sol', id: 'codex-cli' },
    ],
    { title: 'JustInTime: choose a provider', placeHolder: 'Which model should run your walkthroughs?' },
  );
  if (!pick) {
    return;
  }
  const cfg = vscode.workspace.getConfiguration('justintime');
  const G = vscode.ConfigurationTarget.Global;

  if (pick.id === 'codex-cli') {
    // Reselection preserves deliberate model values and their configuration scope.
    if (cfg.get<string>('provider') !== 'codex-cli') {
      // Provider/model are window-scoped, including single-folder .vscode settings.
      const active = vscode.workspace.getConfiguration('justintime', vscode.workspace.workspaceFolders?.[0]?.uri);
      for (const key of ['provider', 'model']) {
        const values = active.inspect(key);
        if (values?.workspaceValue !== undefined || values?.workspaceFolderValue !== undefined) {
          await cfg.update(key, undefined, vscode.ConfigurationTarget.Workspace);
        }
      }
      await cfg.update('model', 'gpt-6-sol', G);
      await cfg.update('provider', 'codex-cli', G);
    }
    void vscode.window.showInformationMessage('JustInTime: provider set to Codex CLI using your existing Codex login.');
    return;
  }

  if (pick.id === 'claude-agent-sdk') {
    const key = await vscode.window.showInputBox({
      prompt: 'Anthropic API key (leave blank to use your existing `claude` login)',
      password: true,
      ignoreFocusOut: true,
    });
    if (key) {
      // Store only in SecretStorage — never in process.env (which is shared with
      // all co-installed extensions in the VS Code extension host). (Finding 1)
      await extContext.secrets.store(SECRET_KEY, key);
    }
    await cfg.update('provider', 'claude-agent-sdk', G);
    void vscode.window.showInformationMessage('JustInTime: provider set to Claude.');
    return;
  }

  // OpenAI-compatible family
  const preset = OPENAI_FAMILY[pick.id]!;
  let baseUrl = preset.baseUrl;
  if (pick.id === 'custom') {
    const entered = await vscode.window.showInputBox({
      prompt: 'OpenAI-compatible base URL (including /v1)',
      value: 'https://',
      ignoreFocusOut: true,
    });
    if (!entered) {
      return;
    }
    baseUrl = entered;
    await cfg.update('baseUrl', entered, G);
  } else {
    // Use the preset endpoint (OpenAI, or Ollama on localhost). A base URL left
    // from an earlier custom setup would otherwise receive this provider's key.
    await cfg.update('baseUrl', '', G);
  }

  const key = await vscode.window.showInputBox({
    prompt: `API key for ${preset.label}${pick.id === 'ollama' ? ' (leave blank — Ollama needs none)' : ''}`,
    password: true,
    ignoreFocusOut: true,
  });
  // For Ollama a blank key is fine; store whatever was entered (possibly empty).
  await extContext.secrets.store(`justintime.key.${pick.id}`, key ?? '');

  // Offer models to pick from instead of forcing the user to type (and typo) one.
  const curatedOpenAI = ['gpt-4o', 'gpt-4o-mini', 'gpt-4.1', 'gpt-4.1-mini', 'o4-mini'];
  const candidates = pick.id === 'openai' ? curatedOpenAI : await fetchModels(baseUrl, key ?? '');
  let model: string | undefined;
  if (candidates.length > 0) {
    const OTHER = '$(edit) Other… (type a name)';
    const chosen = await vscode.window.showQuickPick([...candidates, OTHER], {
      title: `${preset.label} — choose a model`,
      placeHolder: candidates.length === curatedOpenAI.length && pick.id === 'openai' ? 'Common models' : 'Installed models',
    });
    if (!chosen) {
      return;
    }
    model =
      chosen === OTHER
        ? await vscode.window.showInputBox({ prompt: `Model name for ${preset.label}`, value: preset.defaultModel, ignoreFocusOut: true })
        : chosen;
  } else {
    model = await vscode.window.showInputBox({
      prompt: `Model name for ${preset.label} (couldn't list models from ${baseUrl})`,
      value: preset.defaultModel,
      ignoreFocusOut: true,
    });
  }
  if (model) {
    await cfg.update('model', model, G);
  }

  await cfg.update('provider', pick.id, G);
  void vscode.window.showInformationMessage(
    `JustInTime: provider set to ${preset.label} (${baseUrl}). Model: ${model || preset.defaultModel || '(unset)'}.`,
  );
}

function disposeSession(invalidate = true): void {
  if (invalidate) ++runGeneration;
  // Clear `session` first so the panel's onDidDispose callback (fired
  // synchronously by panel.dispose) doesn't re-dispose the editor.
  const s = session;
  session = undefined;
  s?.orchestrator.dispose();
  s?.editor.dispose();
  s?.panel.dispose();
}
