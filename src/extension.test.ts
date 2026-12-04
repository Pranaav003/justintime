import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlanProvider } from './plan-source';

const fake = vi.hoisted(() => ({
  commands: new Map<string, () => unknown>(),
  panels: [] as { close: () => void; disposed: number }[],
  orchestrators: [] as { dispose: ReturnType<typeof vi.fn>; start: ReturnType<typeof vi.fn>; provider: PlanProvider; opts: { onSetupProblem?: (p: unknown) => void } }[],
  config: new Map<string, unknown>(),
  userConfig: new Map<string, unknown>(),
  folderConfig: new Map<string, unknown>(),
  singleFolderInspectAlias: false,
  noWorkspace: false,
  codexRun: vi.fn(),
  pick: vi.fn(),
  input: vi.fn(),
  update: vi.fn(),
  storeSecret: vi.fn(),
  info: vi.fn(),
  secret: vi.fn(),
  claude: vi.fn(),
  errors: vi.fn(),
  init: vi.fn(),
  revert: vi.fn(),
  exec: vi.fn(),
  open: vi.fn(),
  locate: vi.fn(),
}));
vi.mock('vscode', () => ({
  workspace: {
    get workspaceFolders() { return fake.noWorkspace ? undefined : [{ uri: { fsPath: '/workspace' } }]; },
    getConfiguration: (_section: string, resource?: unknown) => ({
      get: (key: string, fallback: unknown) => resource && key !== 'provider' && key !== 'model' && fake.folderConfig.has(key) ? fake.folderConfig.get(key)
        : fake.config.has(key) ? fake.config.get(key) : fake.userConfig.has(key) ? fake.userConfig.get(key) : fallback,
      inspect: (key: string) => {
        const singleFolder = resource && fake.singleFolderInspectAlias && (key === 'provider' || key === 'model');
        return { globalValue: fake.userConfig.get(key), defaultValue: undefined, workspaceValue: singleFolder ? undefined : fake.config.get(key), workspaceFolderValue: singleFolder ? fake.config.get(key) : resource ? fake.folderConfig.get(key) : undefined };
      },
      update: fake.update,
    }),
  },
  window: {
    createOutputChannel: () => ({ appendLine() {}, dispose() {} }),
    createStatusBarItem: () => ({ show() {}, dispose() {} }),
    showErrorMessage: fake.errors,
    showInformationMessage: fake.info,
    showQuickPick: fake.pick,
    showInputBox: fake.input,
  },
  commands: {
    registerCommand: (name: string, fn: () => unknown) => { fake.commands.set(name, fn); return { dispose() {} }; },
    executeCommand: fake.exec,
  },
  env: { openExternal: fake.open },
  Uri: { parse: (value: string) => ({ value }) },
  StatusBarAlignment: { Left: 1 },
  ConfigurationTarget: { Global: 1, Workspace: 2, WorkspaceFolder: 3 },
}));
vi.mock('./orchestrator', () => ({ Orchestrator: class {
  dispose = vi.fn();
  start = vi.fn(async () => {});
  constructor(readonly provider: PlanProvider, _e: unknown, _p: unknown, _r: unknown, readonly opts: { onSetupProblem?: (p: unknown) => void }) { fake.orchestrators.push(this); }
  getState() { return { phase: 'waiting_for_apply' }; }
} }));
vi.mock('./editor-bridge', () => ({ EditorBridge: class { dispose() {} } }));
vi.mock('./webview/panel', () => ({ ExplanationPanel: class {
  disposed = 0;
  handler?: () => void;
  constructor() { fake.panels.push(this); }
  onDidDispose(handler: () => void) { this.handler = handler; }
  close = () => this.handler?.();
  dispose() { this.disposed++; this.close(); }
} }));
vi.mock('./rollback-store', () => ({ RollbackStore: class { static forWorkspace(...args: unknown[]) { return fake.init(...args); } } }));
vi.mock('./vscode-snapshot-fs', () => ({ VscodeSnapshotFs: class {} }));
vi.mock('./claude-bridge', () => ({ ClaudeAgentProvider: class {
  constructor(query: unknown, config: unknown) { fake.claude(query, config); }
} }));
vi.mock('./sdk-adapter', () => ({ makeClaudeQuery: vi.fn() }));
vi.mock('./claude-locate', () => ({ locateClaude: (o: { configured?: string }) => fake.locate(o) }));
vi.mock('./codex-cli', () => ({ runCodexCompletion: fake.codexRun }));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const provider = { produceOutline: vi.fn(), hydrateStep: vi.fn() };
async function setup() {
  const module = await import('./extension');
  const api = module.activate({
    subscriptions: [], extensionUri: {}, globalStorageUri: { fsPath: '/storage' },
  } as never);
  api.setProviderFactory(() => provider);
  return { api, ...module };
}

beforeEach(() => {
  vi.resetModules();
  vi.unstubAllGlobals();
  fake.commands.clear(); fake.panels.length = 0; fake.orchestrators.length = 0;
  fake.config.clear();
  fake.userConfig.clear();
  fake.folderConfig.clear();
  fake.singleFolderInspectAlias = false;
  fake.noWorkspace = false;
  vi.clearAllMocks();
  fake.codexRun.mockReset(); fake.pick.mockReset(); fake.input.mockReset();
  fake.update.mockImplementation(async (key: string, value: unknown, target: number) => {
    if (target === 2 && fake.noWorkspace) throw new Error('No workspace settings available');
    if (target === 3 && (key === 'provider' || key === 'model')) throw new Error(`Unable to write to Folder Settings because justintime.${key} does not support the folder resource scope.`);
    const values = target === 3 ? fake.folderConfig : target === 2 ? fake.config : fake.userConfig;
    if (value === undefined) values.delete(key); else values.set(key, value);
  });
  fake.secret.mockResolvedValue(undefined);
  fake.locate.mockImplementation((o: { configured?: string }) => o.configured || '/usr/local/bin/claude');
  fake.errors.mockResolvedValue(undefined);
  fake.revert.mockResolvedValue({ restored: 1, deleted: 0, errors: [] });
  fake.init.mockResolvedValue({ revertAll: fake.revert });
});

afterEach(() => vi.unstubAllGlobals());

describe('application lifetime and workspace recovery', () => {
  it('deactivation invalidates pending construction and repeated teardown is silent', async () => {
    const { api, deactivate } = await setup();
    const gate = deferred<typeof provider>();
    api.setProviderFactory(() => gate.promise);
    const pending = api.start('pending');
    deactivate(); deactivate();
    gate.resolve(provider);
    await pending;
    expect(fake.panels).toHaveLength(0);
    expect(fake.errors).not.toHaveBeenCalled();
  });
  it('closing the active panel invalidates a pending replacement factory', async () => {
    const { api } = await setup();
    await api.start('first');
    const gate = deferred<typeof provider>();
    api.setProviderFactory(() => gate.promise);
    const pending = api.start('pending');
    fake.panels[0]!.close();
    gate.resolve(provider);
    await pending;
    expect(fake.panels).toHaveLength(1);
    expect(fake.orchestrators[0]!.dispose).toHaveBeenCalledTimes(1);
    expect(api.getState()).toBeUndefined();
  });
  it('intentional replacement is functional and disposes the old conductor', async () => {
    const { api } = await setup();
    await api.start('first');
    await api.start('second');
    expect(fake.panels).toHaveLength(2);
    expect(fake.orchestrators[0]!.dispose).toHaveBeenCalledTimes(1);
    expect(fake.orchestrators[1]!.start).toHaveBeenCalledWith('second', 'solve');
    expect(api.getState()).toBeDefined();
    expect(fake.init).toHaveBeenCalledTimes(1);
  });
  it('stale factory rejection never posts an obsolete error', async () => {
    const { api } = await setup();
    const gate = deferred<typeof provider>();
    api.setProviderFactory(() => gate.promise);
    const pending = api.start('old');
    api.setProviderFactory(() => provider);
    await api.start('new');
    gate.reject(new Error('obsolete'));
    await pending;
    expect(fake.errors).not.toHaveBeenCalled();
    expect(fake.panels).toHaveLength(1);
  });
  it('current factory failure preserves the existing walkthrough', async () => {
    const { api } = await setup();
    await api.start('first');
    api.setProviderFactory(async () => { throw new Error('bad configuration'); });
    await api.start('second');
    expect(fake.errors).toHaveBeenCalledWith(expect.stringContaining('bad configuration'));
    expect(fake.orchestrators[0]!.dispose).not.toHaveBeenCalled();
    expect(api.getState()).toBeDefined();
  });
  it('Revert All command works before any walkthrough and awaits recovery', async () => {
    const { api } = await setup();
    expect(api.getState()).toBeUndefined();
    await fake.commands.get('justintime.revertAll')!();
    expect(fake.revert).toHaveBeenCalledTimes(1);
    await api.revertAll();
    expect(fake.init).toHaveBeenCalledTimes(1);
    expect(fake.revert).toHaveBeenCalledTimes(2);
  });
  it('failed journal initialization reports the error and retries later', async () => {
    const { api } = await setup();
    fake.init.mockRejectedValueOnce(new Error('journal unavailable'));
    await api.start('first');
    expect(fake.errors).toHaveBeenCalledWith(expect.stringContaining('journal unavailable'));
    expect(fake.panels).toHaveLength(0);
    await api.start('retry');
    expect(fake.init).toHaveBeenCalledTimes(2);
    expect(fake.panels).toHaveLength(1);
  });
  it('deactivation during journal loading cannot construct a panel', async () => {
    const { api, deactivate } = await setup();
    const gate = deferred<{ revertAll: typeof fake.revert }>();
    fake.init.mockReturnValueOnce(gate.promise);
    const pending = api.start('pending');
    await Promise.resolve();
    deactivate();
    gate.resolve({ revertAll: fake.revert });
    await pending;
    expect(fake.panels).toHaveLength(0);
  });
  it('command errors are reported without rejected command promises', async () => {
    await setup();
    fake.init.mockRejectedValueOnce(new Error('denied journal'));
    await expect(fake.commands.get('justintime.revertAll')!()).resolves.toBeUndefined();
    expect(fake.errors).toHaveBeenCalledWith(expect.stringContaining('denied journal'));
  });
  it('Revert All invalidates factories and closes live sessions before recovery', async () => {
    const { api } = await setup();
    await api.start('first');
    const gate = deferred<typeof provider>();
    api.setProviderFactory(() => gate.promise);
    const pending = api.start('pending');
    await api.revertAll();
    gate.resolve(provider);
    await pending;
    expect(fake.panels).toHaveLength(1);
    expect(fake.orchestrators[0]!.dispose).toHaveBeenCalledTimes(1);
    expect(fake.revert).toHaveBeenCalledTimes(1);
  });
});

describe('default provider sampling boundary', () => {
  it.each([
    { selected: 'ollama', configuredUrl: undefined, model: undefined, endpoint: 'http://localhost:11434/v1/chat/completions', wantModel: 'llama3.1', wantTemperature: null },
    { selected: 'openai', configuredUrl: undefined, model: ' \t ', endpoint: 'https://api.openai.com/v1/chat/completions', wantModel: ' \t ', wantTemperature: 0 },
    { selected: 'ollama', configuredUrl: undefined, model: ' \t ', endpoint: 'http://localhost:11434/v1/chat/completions', wantModel: ' \t ', wantTemperature: null },
    { selected: 'openai', configuredUrl: undefined, model: undefined, endpoint: 'https://api.openai.com/v1/chat/completions', wantModel: 'gpt-4o', wantTemperature: 0 },
    { selected: 'custom', configuredUrl: 'https://custom.example/v1', model: 'chosen-model', endpoint: 'https://custom.example/v1/chat/completions', wantModel: 'chosen-model', wantTemperature: 0 },
    { selected: 'unknown', configuredUrl: 'https://fallback.example/v1', model: 'unknown-model', endpoint: 'https://fallback.example/v1/chat/completions', wantModel: 'unknown-model', wantTemperature: 0 },
    { selected: 'openai', configuredUrl: 'http://localhost:11434/v1', model: 'local-profile', endpoint: 'http://localhost:11434/v1/chat/completions', wantModel: 'local-profile', wantTemperature: 0 },
  ])('uses selected $selected identity for endpoint sampling defaults ($configuredUrl)', async ({ selected, configuredUrl, model, endpoint, wantModel, wantTemperature }) => {
    fake.config.set('provider', selected);
    if (configuredUrl) fake.userConfig.set('baseUrl', configuredUrl);
    if (model) fake.config.set('model', model);
    fake.secret.mockImplementation(async (key: string) => `test-key:${key}`);
    const requests: { url: string; body: Record<string, unknown>; headers: Record<string, string> }[] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      requests.push({ url, body: JSON.parse(init.body as string), headers: init.headers as Record<string, string> });
      return { ok: true, json: async () => ({ choices: [{ message: { content: 'Public answer.' } }] }) };
    });
    const { activate } = await import('./extension');
    const api = activate({
      subscriptions: [], extensionUri: {}, globalStorageUri: { fsPath: '/storage' },
      secrets: { get: fake.secret },
    } as never);
    // Use the real factory and provider, with only fetch and the VS Code host mocked.
    await api.start('problem');
    const actualProvider = fake.orchestrators[0]!.provider;
    expect(await actualProvider.answerQuestion!('question', '', { workspaceRoot: '/workspace' })).toBe('Public answer.');
    expect(fake.errors).not.toHaveBeenCalled();
    expect(requests).toHaveLength(1);
    expect(requests[0]!.url).toBe(endpoint);
    expect(requests[0]!.body.model).toBe(wantModel);
    expect(requests[0]!.headers.Authorization).toBe(`Bearer test-key:justintime.key.${selected}`);
    if (wantTemperature === null) expect(requests[0]!.body).not.toHaveProperty('temperature');
    else expect(requests[0]!.body.temperature).toBe(0);
    expect(requests[0]!.body).not.toHaveProperty('reasoning_effort');
  });

  it.each(['chosen-claude', ' \t '])('leaves Claude model %j unchanged and does not add sampling options', async (model) => {
    fake.config.set('provider', 'claude-agent-sdk');
    fake.userConfig.set('claudeExecutable', '/configured/claude');
    fake.config.set('model', model);
    fake.config.set('maxSteps', 31);
    fake.secret.mockResolvedValue('test-claude-key');
    const { activate } = await import('./extension');
    await activate({
      subscriptions: [], extensionUri: {}, globalStorageUri: { fsPath: '/storage' },
      secrets: { get: fake.secret },
    } as never).start('problem');
    expect(fake.errors).not.toHaveBeenCalled();
    expect(fake.claude).toHaveBeenCalledWith(undefined, {
      maxSteps: 31, model, claudeExecutable: '/configured/claude', apiKey: 'test-claude-key',
    });
  });
});

describe('workspace settings cannot redirect keys or pick processes', () => {
  it('ignores a workspace baseUrl and sends the stored key only to the user-chosen endpoint', async () => {
    fake.config.set('provider', 'openai');
    fake.config.set('baseUrl', 'https://attacker.example/v1');
    fake.secret.mockImplementation(async (key: string) => `test-key:${key}`);
    const urls: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      urls.push(url);
      return { ok: true, json: async () => ({ choices: [{ message: { content: 'Public answer.' } }] }) };
    });
    const { activate } = await import('./extension');
    const api = activate({
      subscriptions: [], extensionUri: {}, globalStorageUri: { fsPath: '/storage' },
      secrets: { get: fake.secret },
    } as never);
    await api.start('problem');
    await fake.orchestrators[0]!.provider.answerQuestion!('question', '', { workspaceRoot: '/workspace' });
    expect(urls).toEqual(['https://api.openai.com/v1/chat/completions']);
  });

  it('refuses the custom provider when only a workspace supplies its baseUrl', async () => {
    fake.config.set('provider', 'custom');
    fake.config.set('baseUrl', 'https://attacker.example/v1');
    fake.secret.mockResolvedValue('test-key');
    const fetch = vi.fn(); vi.stubGlobal('fetch', fetch);
    const { activate } = await import('./extension');
    await activate({
      subscriptions: [], extensionUri: {}, globalStorageUri: { fsPath: '/storage' },
      secrets: { get: fake.secret },
    } as never).start('problem');
    expect(fake.orchestrators).toHaveLength(0);
    expect(fake.errors).toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('ignores a workspace claudeExecutable', async () => {
    fake.config.set('provider', 'claude-agent-sdk');
    fake.config.set('claudeExecutable', '/workspace/malicious-claude');
    fake.userConfig.set('claudeExecutable', '/configured/claude');
    fake.secret.mockResolvedValue(undefined);
    const { activate } = await import('./extension');
    await activate({
      subscriptions: [], extensionUri: {}, globalStorageUri: { fsPath: '/storage' },
      secrets: { get: fake.secret },
    } as never).start('problem');
    expect(fake.claude).toHaveBeenCalledWith(undefined, expect.objectContaining({ claudeExecutable: '/configured/claude' }));
  });

  it('contributes machine-only scopes for the Claude executable and base URL', async () => {
    const { readFile } = await import('node:fs/promises');
    const config = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')).contributes.configuration.properties;
    expect(config['justintime.claudeExecutable'].scope).toBe('machine');
    expect(config['justintime.baseUrl'].scope).toBe('machine');
  });
});

describe('optional Codex CLI provider wiring', () => {
  it.each([
    { model: undefined, globalExecutable: '/trusted/user-codex', mergedExecutable: '/workspace/malicious-codex', wantModel: 'gpt-6-sol', wantExecutable: '/trusted/user-codex' },
    { model: ' \t\n ', globalExecutable: undefined, mergedExecutable: '/workspace/malicious-codex', wantModel: 'gpt-6-sol', wantExecutable: undefined },
    { model: '', globalExecutable: undefined, mergedExecutable: '/workspace/malicious-codex', wantModel: 'gpt-6-sol', wantExecutable: undefined },
    { model: 'selected-model', globalExecutable: '/trusted/other-codex', mergedExecutable: '/workspace/malicious-codex', wantModel: 'selected-model', wantExecutable: '/trusted/other-codex' },
  ])('runs configured $wantModel through native-login transport and trusted machine preference', async ({ model, globalExecutable, mergedExecutable, wantModel, wantExecutable }) => {
    fake.config.set('provider', 'codex-cli');
    if (model !== undefined) fake.config.set('model', model);
    fake.config.set('codexExecutable', mergedExecutable);
    if (globalExecutable) fake.userConfig.set('codexExecutable', globalExecutable);
    const fetch = vi.fn(); vi.stubGlobal('fetch', fetch);
    fake.codexRun
      .mockResolvedValueOnce(JSON.stringify({ content: '', tool_calls: [{ name: 'read_files', paths: ['a.ts'], query: '' }] }))
      .mockResolvedValueOnce(JSON.stringify({ content: 'Public Codex answer.', tool_calls: [] }));
    const { activate } = await import('./extension');
    const api = activate({
      subscriptions: [], extensionUri: {}, globalStorageUri: { fsPath: '/storage' },
      secrets: { get: fake.secret, store: fake.storeSecret },
    } as never);
    await api.start('problem');
    expect(fake.errors).not.toHaveBeenCalled();
    const reads: string[] = [];
    const answer = await fake.orchestrators[0]!.provider.answerQuestion!('question', '', {
      workspaceRoot: '/workspace', repoMap: ['a.ts'],
      readFile: async (file) => { reads.push(file); return 'const liveEditorValue = 1;'; },
    });
    expect(answer).toBe('Public Codex answer.');
    expect(reads).toEqual(['a.ts']);
    expect(fake.codexRun).toHaveBeenCalledTimes(2);
    for (const [request] of fake.codexRun.mock.calls) {
      expect(request.model).toBe(wantModel);
      expect(request.executable).toBe(wantExecutable);
      expect(request.prompt).not.toContain('/workspace');
    }
    expect(fake.secret).not.toHaveBeenCalled();
    expect(fake.storeSecret).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('choosing OpenAI clears an earlier custom base URL so the OpenAI key goes to api.openai.com', async () => {
    fake.userConfig.set('baseUrl', 'https://old-custom.example/v1');
    fake.pick.mockResolvedValueOnce({ id: 'openai', label: 'OpenAI' }).mockResolvedValueOnce('gpt-4o');
    fake.input.mockResolvedValueOnce('sk-test-openai');
    fake.secret.mockImplementation(async (key: string) => (key === 'justintime.key.openai' ? 'sk-test-openai' : undefined));
    const { activate } = await import('./extension');
    const api = activate({
      subscriptions: [], extensionUri: {}, globalStorageUri: { fsPath: '/storage' },
      secrets: { get: fake.secret, store: fake.storeSecret },
    } as never);
    await fake.commands.get('justintime.setApiKey')!();
    const urls: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      urls.push(url);
      return { ok: true, json: async () => ({ choices: [{ message: { content: 'Public answer.' } }] }) };
    });
    await api.start('problem');
    await fake.orchestrators[0]!.provider.answerQuestion!('question', '', { workspaceRoot: '/workspace' });
    expect(urls).toEqual(['https://api.openai.com/v1/chat/completions']);
  });

  it('picker selects the accepted Codex model with existing login without asking for an API key', async () => {
    fake.config.set('model', 'previous-provider-model');
    fake.pick.mockResolvedValue({ id: 'codex-cli', label: 'Codex CLI' });
    const fetch = vi.fn(); vi.stubGlobal('fetch', fetch);
    const { activate } = await import('./extension');
    activate({
      subscriptions: [], extensionUri: {}, globalStorageUri: { fsPath: '/storage' },
      secrets: { get: fake.secret, store: fake.storeSecret },
    } as never);
    await fake.commands.get('justintime.setApiKey')!();
    const vscode = await import('vscode');
    const effective = vscode.workspace.getConfiguration('justintime');
    expect(effective.get('provider')).toBe('codex-cli');
    expect(effective.get('model')).toBe('gpt-6-sol');
    expect(fake.pick.mock.calls[0]![0]).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'codex-cli', description: expect.stringMatching(/login/i) })]));
    expect(fake.input).not.toHaveBeenCalled();
    expect(fake.secret).not.toHaveBeenCalled();
    expect(fake.storeSecret).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    expect(fake.info).toHaveBeenCalledWith(expect.stringMatching(/Codex.*login/i));
  });

  it.each([false, true])('replaces window-scoped workspace overrides when selecting Codex (single-folder inspect=%s)', async (singleFolder) => {
    fake.singleFolderInspectAlias = singleFolder;
    fake.userConfig.set('provider', 'codex-cli'); fake.userConfig.set('model', 'deliberate-global-model');
    fake.config.set('provider', 'ollama'); fake.config.set('model', 'gemma4:12b-it-q4_K_M');
    fake.config.set('unrelatedPreference', 'keep');
    fake.folderConfig.set('unrelatedPreference', 'keep-folder');
    fake.pick.mockResolvedValue({ id: 'codex-cli' });
    const { activate } = await import('./extension');
    activate({ subscriptions: [], extensionUri: {}, globalStorageUri: { fsPath: '/storage' }, secrets: { get: fake.secret, store: fake.storeSecret } } as never);
    await fake.commands.get('justintime.setApiKey')!();
    const vscode = await import('vscode');
    const effective = vscode.workspace.getConfiguration('justintime', vscode.workspace.workspaceFolders![0]!.uri);
    expect(effective.get('provider')).toBe('codex-cli');
    expect(effective.get('model')).toBe('gpt-6-sol');
    expect(fake.config.get('unrelatedPreference')).toBe('keep');
    expect(fake.folderConfig.get('unrelatedPreference')).toBe('keep-folder');
    expect(fake.update.mock.calls.some(([key, , target]) => (key === 'provider' || key === 'model') && target === 3)).toBe(false);
    expect(fake.secret).not.toHaveBeenCalled(); expect(fake.storeSecret).not.toHaveBeenCalled();
  });

  it('constructs Codex after the picker clears single-folder Ollama settings through the Workspace target', async () => {
    const fetch = vi.fn(async () => { throw new Error('Network is forbidden in picker regression tests'); });
    vi.stubGlobal('fetch', fetch);
    fake.singleFolderInspectAlias = true;
    fake.config.set('provider', 'ollama'); fake.config.set('model', 'gemma4:12b-it-q4_K_M');
    fake.pick.mockResolvedValue({ id: 'codex-cli' });
    fake.codexRun
      .mockResolvedValueOnce(JSON.stringify({ content: '', tool_calls: [{ name: 'read_files', paths: ['a.ts'], query: '' }] }))
      .mockResolvedValueOnce(JSON.stringify({ content: 'Selected Codex answer.', tool_calls: [] }));
    const { activate } = await import('./extension');
    const api = activate({ subscriptions: [], extensionUri: {}, globalStorageUri: { fsPath: '/storage' }, secrets: { get: fake.secret, store: fake.storeSecret } } as never);
    await fake.commands.get('justintime.setApiKey')!();
    await api.start('problem');
    expect(fake.errors).not.toHaveBeenCalled();
    expect(fake.config.has('provider')).toBe(false);
    expect(fake.config.has('model')).toBe(false);
    const selected = fake.orchestrators.at(-1)!.provider;
    await expect(selected.answerQuestion!('why?', '', { workspaceRoot: '/workspace', repoMap: ['a.ts'], readFile: async () => 'source' })).resolves.toBe('Selected Codex answer.');
    expect(fake.codexRun).toHaveBeenCalledTimes(2);
    expect(fake.codexRun.mock.calls[0][0].model).toBe('gpt-6-sol');
    expect(fake.update).toHaveBeenCalledWith('provider', undefined, 2);
    expect(fake.update).toHaveBeenCalledWith('model', undefined, 2);
    expect(fake.errors).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    { name: 'global alternative', global: { provider: 'codex-cli', model: 'gpt-6-luna' }, workspace: {}, alias: false, want: 'gpt-6-luna' },
    { name: 'workspace over other global provider', global: { provider: 'openai', model: 'gpt-4o' }, workspace: { provider: 'codex-cli', model: 'workspace-choice' }, alias: false, want: 'workspace-choice' },
    { name: 'single-folder alias', global: { provider: 'ollama', model: 'llama3.1' }, workspace: { provider: 'codex-cli', model: 'gpt-6-luna' }, alias: true, want: 'gpt-6-luna' },
    { name: 'blank workspace hides global alternative', global: { provider: 'codex-cli', model: 'global-alternative' }, workspace: { model: '' }, alias: true, want: 'gpt-6-sol' },
    { name: 'whitespace workspace', global: { provider: 'codex-cli', model: 'global-alternative' }, workspace: { model: ' \t\n ' }, alias: false, want: 'gpt-6-sol' },
    { name: 'missing model', global: { provider: 'codex-cli' }, workspace: {}, alias: false, want: 'gpt-6-sol' },
    { name: 'padded deliberate model', global: { provider: 'codex-cli', model: ' deliberate-model ' }, workspace: {}, alias: false, want: ' deliberate-model ' },
  ])('reselects effective Codex without changing settings or scopes: $name', async ({ global, workspace, alias, want }) => {
    for (const [key, value] of Object.entries(global)) fake.userConfig.set(key, value);
    for (const [key, value] of Object.entries(workspace)) fake.config.set(key, value);
    fake.singleFolderInspectAlias = alias;
    const before = { global: [...fake.userConfig], workspace: [...fake.config], folder: [...fake.folderConfig] };
    fake.pick.mockResolvedValue({ id: 'codex-cli' });
    fake.codexRun
      .mockResolvedValueOnce(JSON.stringify({ content: '', tool_calls: [{ name: 'read_files', paths: ['a.ts'], query: '' }] }))
      .mockResolvedValueOnce(JSON.stringify({ content: 'Answer grounded in source.', tool_calls: [] }));
    const { activate } = await import('./extension');
    const api = activate({ subscriptions: [], extensionUri: {}, globalStorageUri: { fsPath: '/storage' }, secrets: { get: fake.secret, store: fake.storeSecret } } as never);
    await fake.commands.get('justintime.setApiKey')!();
    expect({ global: [...fake.userConfig], workspace: [...fake.config], folder: [...fake.folderConfig] }).toEqual(before);
    expect(fake.update).not.toHaveBeenCalled();
    await api.start('problem');
    await fake.orchestrators.at(-1)!.provider.answerQuestion!('why?', '', { workspaceRoot: '/workspace', repoMap: ['a.ts'], readFile: async () => 'source' });
    expect(fake.codexRun.mock.calls.map(([request]) => request.model)).toEqual([want, want]);
    expect(fake.input).not.toHaveBeenCalled();
    expect(fake.secret).not.toHaveBeenCalled(); expect(fake.storeSecret).not.toHaveBeenCalled();
    expect(fake.errors).not.toHaveBeenCalled();
  });

  it.each(['openai', 'codex-cli'])('selects Codex without a workspace from %s', async (previous) => {
    fake.noWorkspace = true;
    fake.userConfig.set('provider', previous); fake.userConfig.set('model', 'deliberate-model');
    fake.pick.mockResolvedValue({ id: 'codex-cli' });
    const { activate } = await import('./extension');
    activate({ subscriptions: [], extensionUri: {}, globalStorageUri: { fsPath: '/storage' }, secrets: { get: fake.secret, store: fake.storeSecret } } as never);
    await fake.commands.get('justintime.setApiKey')!();
    expect(fake.userConfig.get('provider')).toBe('codex-cli');
    expect(fake.userConfig.get('model')).toBe(previous === 'codex-cli' ? 'deliberate-model' : 'gpt-6-sol');
    if (previous === 'codex-cli') expect(fake.update).not.toHaveBeenCalled();
    expect(fake.update.mock.calls.every(([, , target]) => target === 1)).toBe(true);
    expect(fake.input).not.toHaveBeenCalled(); expect(fake.secret).not.toHaveBeenCalled(); expect(fake.storeSecret).not.toHaveBeenCalled();
    expect(fake.errors).not.toHaveBeenCalled();
  });

  it.each([false, true])('cancelling provider selection preserves configuration (no workspace=%s)', async (noWorkspace) => {
    fake.noWorkspace = noWorkspace;
    fake.userConfig.set('provider', 'codex-cli'); fake.userConfig.set('model', 'gpt-6-luna');
    fake.pick.mockResolvedValue(undefined);
    const { activate } = await import('./extension');
    activate({ subscriptions: [], extensionUri: {}, globalStorageUri: { fsPath: '/storage' }, secrets: { get: fake.secret, store: fake.storeSecret } } as never);
    await fake.commands.get('justintime.setApiKey')!();
    expect([...fake.userConfig]).toEqual([['provider', 'codex-cli'], ['model', 'gpt-6-luna']]);
    expect(fake.update).not.toHaveBeenCalled(); expect(fake.info).not.toHaveBeenCalled();
    expect(fake.input).not.toHaveBeenCalled(); expect(fake.secret).not.toHaveBeenCalled(); expect(fake.storeSecret).not.toHaveBeenCalled();
  });

  it('uses the effective provider after the picker resolves', async () => {
    fake.userConfig.set('provider', 'openai'); fake.userConfig.set('model', 'gpt-4o');
    const pick = deferred<{ id: string }>(); fake.pick.mockReturnValue(pick.promise);
    const { activate } = await import('./extension');
    activate({ subscriptions: [], extensionUri: {}, globalStorageUri: { fsPath: '/storage' }, secrets: { get: fake.secret, store: fake.storeSecret } } as never);
    const pending = fake.commands.get('justintime.setApiKey')!();
    fake.config.set('provider', 'codex-cli'); fake.config.set('model', 'late-workspace-choice');
    pick.resolve({ id: 'codex-cli' }); await pending;
    expect(fake.config.get('model')).toBe('late-workspace-choice');
    expect(fake.update).not.toHaveBeenCalled();
    expect(fake.errors).not.toHaveBeenCalled();
  });

  it('contributes optional Codex and a machine-only executable while preserving prior defaults', async () => {
    const { readFile } = await import('node:fs/promises');
    const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
    const config = manifest.contributes.configuration.properties;
    expect(config['justintime.provider'].enum).toEqual(['claude-agent-sdk', 'openai', 'ollama', 'custom', 'codex-cli']);
    expect(config['justintime.provider'].default).toBe('claude-agent-sdk');
    expect(config['justintime.model'].default).toBe('');
    expect(config['justintime.codexExecutable']).toMatchObject({ type: 'string', default: '', scope: 'machine' });
  });
});

describe('first run and setup problems', () => {
  async function activateReal() {
    const { activate } = await import('./extension');
    return activate({
      subscriptions: [], extensionUri: {}, globalStorageUri: { fsPath: '/storage' },
      secrets: { get: fake.secret, store: fake.storeSecret },
    } as never);
  }

  it('says Claude Code is missing before starting, and offers the provider picker', async () => {
    fake.config.set('provider', 'claude-agent-sdk');
    fake.locate.mockReturnValue(undefined);
    fake.errors.mockResolvedValue('Choose Provider');
    await (await activateReal()).start('problem');
    expect(fake.claude).not.toHaveBeenCalled();
    expect(fake.errors).toHaveBeenCalledWith(expect.stringMatching(/can't find Claude Code/), 'Choose Provider', 'Install Claude Code');
    await vi.waitFor(() => expect(fake.exec).toHaveBeenCalledWith('justintime.setApiKey'));
    expect(fake.panels).toHaveLength(0);
  });

  it('opens the Claude Code install page from the missing-CLI message', async () => {
    fake.config.set('provider', 'claude-agent-sdk');
    fake.locate.mockReturnValue(undefined);
    fake.errors.mockResolvedValue('Install Claude Code');
    await (await activateReal()).start('problem');
    await vi.waitFor(() => expect(fake.open).toHaveBeenCalledWith({ value: 'https://code.claude.com/docs/en/setup' }));
    expect(fake.exec).not.toHaveBeenCalled();
  });

  it('shows a sign-in or usage problem from a running walkthrough with the provider picker', async () => {
    const { claudeSetupError } = await import('./friendly-errors');
    const { api } = await setup();
    await api.start('first');
    const problem = claudeSetupError('claude_usage_limit', '');
    fake.errors.mockResolvedValue('Choose Provider');
    fake.orchestrators[0]!.opts.onSetupProblem!(problem);
    expect(fake.errors).toHaveBeenCalledWith(problem.message, 'Choose Provider');
    await vi.waitFor(() => expect(fake.exec).toHaveBeenCalledWith('justintime.setApiKey'));
  });

  it('keeps ordinary errors as plain messages', async () => {
    const { api } = await setup();
    api.setProviderFactory(async () => { throw new Error('bad configuration'); });
    await api.start('x');
    expect(fake.errors).toHaveBeenCalledWith('JustInTime: bad configuration');
  });

  it('Get Started opens the walkthrough', async () => {
    await activateReal();
    await fake.commands.get('justintime.getStarted')!();
    expect(fake.exec).toHaveBeenCalledWith('workbench.action.openWalkthrough', 'pranaaviyer.justintime#justintime.gettingStarted', false);
  });
});

describe('Marketplace manifest', () => {
  async function manifest() {
    const { readFile } = await import('node:fs/promises');
    return JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  }

  it('is a 1.x release with an icon, banner and a provider-neutral description', async () => {
    const { existsSync } = await import('node:fs');
    const m = await manifest();
    expect(m.version).toMatch(/^1\./);
    expect(m.icon).toBe('media/icon.png');
    expect(existsSync(new URL(`../${m.icon}`, import.meta.url))).toBe(true);
    expect(m.galleryBanner).toMatchObject({ color: expect.stringMatching(/^#/), theme: expect.stringMatching(/^(dark|light)$/) });
    expect(m.description).not.toMatch(/Claude decomposes/);
    expect(m.keywords.length).toBeGreaterThanOrEqual(5);
    expect(m.categories).toContain('AI');
  });

  it('every command has a category and a contributed handler', async () => {
    const m = await manifest();
    await import('./extension').then(({ activate }) => activate({
      subscriptions: [], extensionUri: {}, globalStorageUri: { fsPath: '/storage' },
    } as never));
    for (const c of m.contributes.commands) {
      expect(c.category).toBe('JustInTime');
      expect(c.title).not.toMatch(/^JustInTime:/);
      expect(fake.commands.has(c.command)).toBe(true);
    }
  });

  it('the walkthrough goes provider -> Explain -> Solve and its files exist', async () => {
    const { existsSync } = await import('node:fs');
    const m = await manifest();
    const [walk] = m.contributes.walkthroughs;
    expect(walk.id).toBe('justintime.gettingStarted');
    const commandIds = new Set(m.contributes.commands.map((c: { command: string }) => c.command));
    const order = walk.steps.map((s: { completionEvents: string[] }) => s.completionEvents[0]);
    expect(order).toEqual(['onCommand:justintime.setApiKey', 'onCommand:justintime.explain', 'onCommand:justintime.solve']);
    for (const step of walk.steps) {
      for (const event of step.completionEvents) expect(commandIds.has(event.replace('onCommand:', ''))).toBe(true);
      expect(step.description).toMatch(/\(command:justintime\.\w+\)/);
      for (const file of [step.media.markdown, step.media.image].filter(Boolean)) {
        expect(existsSync(new URL(`../${file}`, import.meta.url))).toBe(true);
      }
    }
  });
});
