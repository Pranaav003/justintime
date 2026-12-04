import { describe, it, expect, vi, afterEach } from 'vitest';
import { Orchestrator, type EditorPort, type PanelPort, type RollbackPort } from './orchestrator';
import type { PlanProvider, RepoContext, SessionCtx, FileState } from './plan-source';
import type { OutlineStep, WalkthroughOutline, HydratedStep, ApplyOutcome } from './types';
import type { StepView, WebviewToHost } from './webview/protocol';
import { claudeSetupError, type SetupProblemError } from './friendly-errors';

function outlineStep(n: number, file: string): OutlineStep {
  return {
    stepNumber: n,
    title: `Step ${n}`,
    targetFiles: [file],
    dependsOn: [],
    changeKind: 'edit',
    genericExplanation: `generic ${n}`,
    specificExplanation: `specific ${n}`,
  };
}

/** Provider returning a fixed 2-step outline; hydrates each with a hunk matching the fake file. */
class FakeProvider implements PlanProvider {
  lastCtx?: RepoContext;
  async produceOutline(_problem: string, ctx: RepoContext): Promise<WalkthroughOutline> {
    this.lastCtx = ctx;
    const mode = ctx.mode ?? 'solve';
    return {
      sessionId: 'sess-x',
      problemSummary: 'summary',
      mode,
      steps: [outlineStep(1, 'a.ts'), outlineStep(2, 'b.ts')].map((s) => ({
        ...s,
        focus: { file: s.targetFiles[0]!, startLine: 2, endLine: 2 },
      })),
    };
  }
  async hydrateStep(step: OutlineStep, _current: FileState, _s: SessionCtx): Promise<HydratedStep> {
    const file = step.targetFiles[0]!;
    return {
      stepNumber: step.stepNumber,
      primaryFile: file,
      changeKind: 'edit',
      hunks: [{ contextBefore: 'top', oldText: 'TARGET', newText: 'FIXED', contextAfter: 'bottom' }],
      navigation: { file, startLine: 2, endLine: 2 },
      hazards: [],
    };
  }
  async answerQuestion(question: string, contextText: string): Promise<string> {
    return `answer to "${question}" (ctx: ${contextText.split('\n')[0]})`;
  }
}

class FakeEditor implements EditorPort {
  navigated: { file: string; startLine: number }[] = [];
  applied: HydratedStep[] = [];
  cleared = 0;
  constructor(public files: Record<string, string>) {}
  async listFiles(): Promise<string[]> {
    return Object.keys(this.files).sort();
  }
  async searchCode(): Promise<string> {
    return '';
  }
  async navigateTo(relPath: string, startLine: number): Promise<void> {
    this.navigated.push({ file: relPath, startLine });
  }
  async showDiff(): Promise<void> {}
  async applyStep(step: HydratedStep): Promise<ApplyOutcome> {
    this.applied.push(step);
    return { status: 'applied' };
  }
  async readFile(relPath: string): Promise<string | undefined> {
    return this.files[relPath];
  }
  clearHighlights(): void {
    this.cleared++;
  }
}

class FakePanel implements PanelPort {
  private handler?: (m: WebviewToHost) => void;
  busy: string[] = [];
  progress: string[] = [];
  idle: string[] = [];
  rendered: StepView[] = [];
  applied: number[] = [];
  conflicts: { n: number; reason: string }[] = [];
  errors: string[] = [];
  completed: { a: number; s: number; mode: string }[] = [];
  showBusy(m: string): void {
    this.busy.push(m);
  }
  showProgress(t: string): void {
    this.progress.push(t);
  }
  showIdle(m: string): void {
    this.idle.push(m);
  }
  paused = 0;
  showPaused(): void {
    this.paused++;
  }
  renderStep(v: StepView): void {
    this.rendered.push(v);
  }
  notifyApplied(n: number): void {
    this.applied.push(n);
  }
  notifyConflict(n: number, reason: string): void {
    this.conflicts.push({ n, reason });
  }
  notifyError(m: string): void {
    this.errors.push(m);
  }
  notifyCompleted(a: number, s: number, mode: string): void {
    this.completed.push({ a, s, mode });
  }
  answers: { id: number; answer: string }[] = [];
  answerErrors: { id: number; message: string }[] = [];
  postAnswer(id: number, answer: string): void {
    this.answers.push({ id, answer });
  }
  postAnswerError(id: number, message: string): void {
    this.answerErrors.push({ id, message });
  }
  onMessage(h: (m: WebviewToHost) => void): void {
    this.handler = h;
  }
  async emit(m: WebviewToHost): Promise<void> {
    await (this.handler as ((m: WebviewToHost) => unknown) | undefined)?.(m);
  }
}

class FakeRollback implements RollbackPort {
  private tail: Promise<unknown> = Promise.resolve();
  runExclusive<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.tail.then(operation);
    this.tail = result.catch(() => {});
    return result;
  }
  snapshots: { step: number; path: string }[] = [];
  reverted = 0;
  async snapshotBeforeApply(step: number, absPath: string): Promise<void> {
    this.snapshots.push({ step, path: absPath });
  }
  async revertAll(): Promise<{ restored: number; deleted: number; errors: string[] }> {
    return this.runExclusive(async () => {
      this.reverted++;
      return { restored: this.snapshots.length, deleted: 0, errors: [] };
    });
  }
  hasSnapshots(): boolean {
    return this.snapshots.length > 0;
  }
}

const FILES = { 'a.ts': 'top\nTARGET\nbottom', 'b.ts': 'top\nTARGET\nbottom' };

function build(files = FILES) {
  const provider = new FakeProvider();
  const editor = new FakeEditor({ ...files });
  const panel = new FakePanel();
  const rollback = new FakeRollback();
  const orch = new Orchestrator(provider, editor, panel, rollback, { workspaceRoot: '/repo' });
  return { orch, editor, panel, rollback, provider };
}

describe('Orchestrator', () => {
  it('produces an outline and renders step 1 waiting for apply', async () => {
    const { orch, panel, editor } = build();
    await orch.start('fix it');
    expect(panel.busy[0]).toMatch(/Analyzing/);
    expect(panel.rendered).toHaveLength(1);
    expect(panel.rendered[0]!.stepNumber).toBe(1);
    expect(panel.rendered[0]!.totalSteps).toBe(2);
    expect(orch.getState().phase).toBe('waiting_for_apply');
    expect(editor.navigated.some((n) => n.file === 'a.ts')).toBe(true);
  });

  it('applies the current step, snapshots first, then advances', async () => {
    const { orch, panel, editor, rollback } = build();
    await orch.start('fix it');
    await panel.emit({ type: 'apply' });

    expect(rollback.snapshots[0]).toEqual({ step: 1, path: '/repo/a.ts' });
    expect(editor.applied[0]!.stepNumber).toBe(1);
    expect(panel.applied).toContain(1);
    // advanced to step 2
    expect(panel.rendered.at(-1)!.stepNumber).toBe(2);
    expect(orch.getState().currentStep).toBe(2);
  });

  it('completes the walkthrough after the last step', async () => {
    const { orch, panel } = build();
    await orch.start('fix it');
    await panel.emit({ type: 'apply' });
    await panel.emit({ type: 'apply' });
    expect(panel.completed).toEqual([{ a: 2, s: 0, mode: 'solve' }]);
    expect(orch.getState().status).toBe('completed');
  });

  it('skips a step without applying and advances', async () => {
    const { orch, panel, editor } = build();
    await orch.start('fix it');
    await panel.emit({ type: 'skip' });
    expect(editor.applied).toHaveLength(0);
    expect(panel.rendered.at(-1)!.stepNumber).toBe(2);
  });

  it('flags a conflict when the hydrated hunk cannot anchor to current content', async () => {
    const { orch, panel } = build({ 'a.ts': 'no marker here', 'b.ts': 'top\nTARGET\nbottom' });
    await orch.start('fix it');
    expect(panel.conflicts).toHaveLength(1);
    expect(panel.conflicts[0]!.n).toBe(1);
    expect(orch.getState().phase).toBe('conflict');
  });

  it('explain mode: navigates to focus, advances on Next without applying anything', async () => {
    const { orch, panel, editor } = build();
    await orch.start('how does it work', 'explain');
    expect(panel.rendered).toHaveLength(1);
    expect(panel.rendered[0]!.mode).toBe('explain');
    expect(orch.getState().phase).toBe('waiting_for_apply');
    // navigated to the step's focus range (line 2), not just the file top
    expect(editor.navigated.some((n) => n.file === 'a.ts' && n.startLine === 2)).toBe(true);

    await panel.emit({ type: 'apply' }); // "Next"
    expect(editor.applied).toHaveLength(0); // explain mode never applies
    expect(panel.rendered.at(-1)!.stepNumber).toBe(2);

    await panel.emit({ type: 'apply' });
    expect(orch.getState().status).toBe('completed');
    expect(panel.completed[0]).toEqual({ a: 2, s: 0, mode: 'explain' });
  });

  it('cancel aborts an in-flight analysis and reports Cancelled', async () => {
    const hangingProvider: PlanProvider = {
      async produceOutline(_p: string, ctx: RepoContext): Promise<WalkthroughOutline> {
        return new Promise((_resolve, reject) => {
          ctx.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        });
      },
      async hydrateStep(): Promise<HydratedStep> {
        throw new Error('not reached');
      },
    };
    const panel = new FakePanel();
    const orch = new Orchestrator(hangingProvider, new FakeEditor({ ...FILES }), panel, new FakeRollback(), {
      workspaceRoot: '/repo',
    });
    const startP = orch.start('x', 'solve');
    await Promise.resolve(); // let start() register the handler + kick off produceOutline
    await panel.emit({ type: 'cancel' });
    await startP;
    // cancel() resets the panel to a clean idle state (not a banner over the spinner)
    expect(panel.idle.some((m) => /cancel/i.test(m))).toBe(true);
    expect(panel.rendered).toHaveLength(0);
  });

  it('routes a chat question to the provider and posts the answer', async () => {
    const { orch, panel } = build();
    await orch.start('fix it');
    await panel.emit({ type: 'ask', id: 1, question: 'why this change?' });
    expect(panel.answers).toHaveLength(1);
    expect(panel.answers[0]!.id).toBe(1);
    expect(panel.answers[0]!.answer).toContain('why this change?');
  });

  it('preserves per-step chat history across re-renders', async () => {
    const { orch, panel } = build();
    await orch.start('fix it');
    await panel.emit({ type: 'ask', id: 1, question: 'why step one?' });
    // Re-render step 1 (review toggle) — its chat history must come back.
    await panel.emit({ type: 'reviewStep', stepNumber: 1 });
    const last = panel.rendered.at(-1)!;
    expect(last.chat).toHaveLength(1);
    expect(last.chat[0]!.question).toBe('why step one?');
    expect(last.chat[0]!.answer).toContain('why step one?');
  });

  it('pause shows the paused state and resume re-renders the step', async () => {
    const { orch, panel } = build();
    await orch.start('fix it');
    const rendersBefore = panel.rendered.length;
    await panel.emit({ type: 'pause' });
    expect(panel.paused).toBe(1);
    expect(orch.getState().phase).toBe('paused');
    await panel.emit({ type: 'resume' });
    expect(orch.getState().phase).toBe('waiting_for_apply');
    expect(panel.rendered.length).toBeGreaterThan(rendersBefore); // step re-rendered on resume
  });

  it('passes a repo map (file list) to the provider before analysis', async () => {
    const { orch, provider } = build();
    await orch.start('fix it');
    expect(provider.lastCtx?.repoMap).toEqual(['a.ts', 'b.ts']);
  });

  it('reverts all via the rollback store', async () => {
    const { orch, panel, rollback } = build();
    await orch.start('fix it');
    await panel.emit({ type: 'apply' });
    const result = await orch.revertAll();
    expect(rollback.reverted).toBe(1);
    expect(result.restored).toBeGreaterThan(0);
  });

  it('apply(): applyStep conflict outcome notifies conflict', async () => {
    const { orch, editor, panel } = build();
    editor.applyStep = async (): Promise<ApplyOutcome> => ({ status: 'conflict', reason: 'merge conflict' });
    await orch.start('fix it');
    await panel.emit({ type: 'apply' });
    expect(panel.conflicts.some((c) => c.reason === 'merge conflict')).toBe(true);
  });

  it('apply(): applyStep error outcome notifies error', async () => {
    const { orch, editor, panel } = build();
    editor.applyStep = async (): Promise<ApplyOutcome> => ({ status: 'error', message: 'permission denied' });
    await orch.start('fix it');
    await panel.emit({ type: 'apply' });
    expect(panel.errors.some((e) => e.includes('permission denied'))).toBe(true);
    expect(editor.applied).toHaveLength(0);
  });

  it('apply(): a snapshot failure surfaces as an error instead of deadlocking (regression)', async () => {
    const { orch, editor, panel, rollback } = build();
    rollback.snapshotBeforeApply = async () => {
      throw new Error('disk full');
    };
    await orch.start('fix it');
    await panel.emit({ type: 'apply' });
    expect(panel.errors.some((e) => /disk full/i.test(e))).toBe(true);
    expect(editor.applied).toHaveLength(0); // never reached applyStep
  });

  it('handleMessage never leaks an unhandled rejection (regression)', async () => {
    const { orch, editor, panel } = build();
    await orch.start('fix it');
    editor.navigateTo = async () => {
      throw new Error('navigate boom');
    };
    await panel.emit({ type: 'openLocation', file: 'a.ts', line: 1 });
    expect(panel.errors.some((e) => /went wrong/i.test(e))).toBe(true);
  });

  it('activateCurrentStep: a hydrate failure surfaces notifyError', async () => {
    const { orch, provider, panel } = build();
    provider.hydrateStep = async () => {
      throw new Error('hydrate boom');
    };
    await orch.start('fix it');
    expect(panel.errors.some((e) => /hydrate boom/i.test(e))).toBe(true);
  });

  it('openLocation with an empty file does not navigate', async () => {
    const { orch, editor, panel } = build();
    await orch.start('fix it');
    const before = editor.navigated.length;
    await panel.emit({ type: 'openLocation', file: '', line: 0 });
    expect(editor.navigated.length).toBe(before);
  });

  it('apply() is a no-op when not waiting_for_apply (e.g. paused)', async () => {
    const { orch, editor, panel } = build();
    await orch.start('fix it');
    await panel.emit({ type: 'pause' });
    const applied = editor.applied.length;
    await panel.emit({ type: 'apply' });
    expect(editor.applied.length).toBe(applied);
  });

  it('review(): switching to a different reviewed step re-renders it', async () => {
    const { orch, panel } = build();
    await orch.start('fix it');
    await panel.emit({ type: 'apply' }); // advance to step 2 (both hydrated)
    await panel.emit({ type: 'reviewStep', stepNumber: 1 });
    expect(orch.getState().review?.viewing).toBe(1);
    await panel.emit({ type: 'reviewStep', stepNumber: 2 });
    expect(orch.getState().review?.viewing).toBe(2);
    expect(panel.rendered.at(-1)!.reviewMode).toBe(true);
  });

  it('resume() from the explaining phase fires SHOW_READY', async () => {
    const { orch, editor } = build();
    editor.showDiff = async () => {
      orch.pause(); // pause while phase === 'explaining' (between HYDRATE_DONE and SHOW_READY)
    };
    await orch.start('fix it');
    expect(orch.getState().phase).toBe('paused');
    await orch.resume();
    expect(orch.getState().phase).toBe('waiting_for_apply');
  });

  it('start is one-shot, including after terminal cancellation', async () => {
    const { orch, panel, provider } = build();
    const outline = vi.spyOn(provider, 'produceOutline');
    await orch.start('first');
    await orch.start('second');
    orch.cancel();
    await orch.start('third');
    expect(outline).toHaveBeenCalledTimes(1);
    expect(panel.rendered).toHaveLength(1);
  });

  it('apply(): absPath rejects path traversal in primaryFile (Finding 7)', async () => {
    // The model-controlled primaryFile must not be able to escape the workspaceRoot.
    const traversalPath = '../../etc/passwd';
    const provider = new FakeProvider();
    // Feed the traversal file as "existing" content so applyHunks succeeds and we
    // actually reach the snapshotBeforeApply call — making the test meaningful.
    const filesWithTraversal = { ...FILES, [traversalPath]: 'top\nTARGET\nbottom' };
    const editor = new FakeEditor(filesWithTraversal);
    const panel = new FakePanel();
    const rollback = new FakeRollback();
    // Override hydrateStep to return a traversal path.
    provider.hydrateStep = async (step: OutlineStep): Promise<HydratedStep> => ({
      stepNumber: step.stepNumber,
      primaryFile: traversalPath,
      changeKind: 'edit',
      hunks: [{ contextBefore: 'top', oldText: 'TARGET', newText: 'FIXED', contextAfter: 'bottom' }],
      navigation: { file: traversalPath, startLine: 1, endLine: 1 },
      hazards: [],
    });
    const orch = new Orchestrator(provider, editor, panel, rollback, { workspaceRoot: '/repo' });
    await orch.start('fix it');
    await panel.emit({ type: 'apply' });
    // The snapshot path must be within workspaceRoot (no `..` escape).
    for (const snap of rollback.snapshots) {
      expect(snap.path.startsWith('/repo')).toBe(true);
    }
    // No snapshot path should contain '..' (traversal rejected)
    const hasUnsafeSnapshot = rollback.snapshots.some((s) => s.path.includes('../'));
    expect(hasUnsafeSnapshot).toBe(false);
  });

  it('review(): clicking a future unhydrated step in solve mode exits reviewing state immediately', async () => {
    // Finding 2: zombie "reviewing" state — clicking a future unhydrated step must NOT leave
    // the state machine stuck in "reviewing" with no visible update.
    const { orch, panel } = build();
    await orch.start('fix it');
    // We are on step 1, waiting_for_apply. Step 2 is NOT yet hydrated.
    const phaseBefore = orch.getState().phase;
    expect(phaseBefore).toBe('waiting_for_apply');
    await panel.emit({ type: 'reviewStep', stepNumber: 2 });
    // After clicking the unhydrated future step the state must NOT be "reviewing".
    expect(orch.getState().phase).not.toBe('reviewing');
    // It should be back to the previous phase so apply still works.
    expect(orch.getState().phase).toBe('waiting_for_apply');
    // Apply must still work (wasn't deadlocked).
    await panel.emit({ type: 'apply' });
    expect(panel.applied).toContain(1);
  });

  it('ask(): answerQuestion throwing posts an answerError (Finding 10 coverage)', async () => {
    // Finding 10: the catch block in ask() when answerQuestion throws a real error.
    const { orch, panel } = build();
    const provider = (orch as unknown as { provider: FakeProvider }).provider;
    provider.answerQuestion = async (): Promise<string> => {
      throw new Error('network failure');
    };
    await orch.start('fix it');
    await panel.emit({ type: 'ask', id: 99, question: 'will this fail?' });
    expect(panel.answerErrors.some((e) => e.id === 99)).toBe(true);
    const err = panel.answerErrors.find((e) => e.id === 99);
    expect(err?.message).toContain('network failure');
  });

  it('ask(): "No active step" contextText used when displayedStepNumber refers to missing step (Finding 10)', async () => {
    // Finding 10: line 604 — "No active step." branch when step is undefined.
    // We test this by starting with a provider that returns a 1-step outline (step 1),
    // and then asking when the step is not present in the outline (simulated by
    // overriding the outline to have no steps after start).
    const { orch, panel } = build();
    await orch.start('fix it');
    // Forcibly clear the outline steps so the displayed step lookup returns undefined.
    (orch as unknown as { outline: { steps: [] } }).outline!.steps = [];
    // ask() should degrade gracefully using "No active step." as contextText.
    await panel.emit({ type: 'ask', id: 55, question: 'where am i?' });
    // The answer will be posted (provider returns context string as part of the answer).
    const answer = panel.answers.find((a) => a.id === 55);
    expect(answer?.answer).toBeDefined();
    // The contextText passed to the provider should contain "No active step."
    // since the step lookup returned undefined.
    expect(answer?.answer).toContain('No active step');
  });

  it('ask(): aborts in-flight question when cancel() is called (Finding 4)', async () => {
    // Finding 4: the chat AbortController must be connected to cancel() so an
    // in-flight question is aborted when the walkthrough session is cancelled.
    let capturedSignal: AbortSignal | undefined;
    const { orch, panel } = build();
    const provider = (orch as unknown as { provider: FakeProvider }).provider;
    provider.answerQuestion = async (_q: string, _ctx: string, opts?: { signal?: AbortSignal }): Promise<string> => {
      capturedSignal = opts?.signal;
      // Simulate a long-running question that respects abort.
      return new Promise<string>((_resolve, reject) => {
        opts?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      });
    };
    await orch.start('fix it');
    // Start the chat question (don't await — it hangs until aborted).
    const askP = panel.emit({ type: 'ask', id: 77, question: 'long question' });
    // Cancel the walkthrough — this should abort the in-flight ask.
    orch.cancel();
    await askP;
    // The captured signal must have been aborted.
    expect(capturedSignal?.aborted).toBe(true);
  });

  it('ask(): posts an error when the provider has no answerQuestion', async () => {
    const noChat: PlanProvider = {
      async produceOutline(_p: string, ctx: RepoContext): Promise<WalkthroughOutline> {
        return { sessionId: 's', problemSummary: 'x', mode: ctx.mode ?? 'solve', steps: [outlineStep(1, 'a.ts')] };
      },
      async hydrateStep(step: OutlineStep): Promise<HydratedStep> {
        return {
          stepNumber: step.stepNumber,
          primaryFile: 'a.ts',
          changeKind: 'edit',
          hunks: [{ contextBefore: 'top', oldText: 'TARGET', newText: 'F', contextAfter: 'bottom' }],
          navigation: { file: 'a.ts', startLine: 2, endLine: 2 },
          hazards: [],
        };
      },
    };
    const panel = new FakePanel();
    const orch = new Orchestrator(noChat, new FakeEditor({ ...FILES }), panel, new FakeRollback(), { workspaceRoot: '/repo' });
    await orch.start('x');
    await panel.emit({ type: 'ask', id: 9, question: 'q' });
    expect(panel.answerErrors.some((e) => e.id === 9)).toBe(true);
  });
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

// Flush only deterministic promise work; no elapsed-time polling.
async function flush() { for (let i = 0; i < 30; i++) await Promise.resolve(); }

describe('terminal lifecycle and complete mutation transactions', () => {
  afterEach(() => vi.useRealTimers());

  it.each(['cancel', 'dispose'] as const)('%s during mapping never invokes the provider', async (stop) => {
    const { orch, editor, provider, panel } = build();
    const gate = deferred<string[]>();
    editor.listFiles = () => gate.promise;
    const outline = vi.spyOn(provider, 'produceOutline');
    const running = orch.start('x');
    orch[stop]();
    gate.resolve(['a.ts']);
    await running;
    expect(outline).not.toHaveBeenCalled();
    expect(editor.navigated).toEqual([]);
    expect(panel.rendered).toEqual([]);
  });

  it.each(['cancel', 'dispose'] as const)('%s fences ignored-abort outline and retained callbacks', async (stop) => {
    vi.useFakeTimers();
    const { orch, editor, provider, panel } = build();
    const gate = deferred<WalkthroughOutline>();
    let ctx!: RepoContext;
    const value = await provider.produceOutline('x', { workspaceRoot: '/repo' });
    provider.produceOutline = async (_p, context) => { ctx = context; return gate.promise; };
    const read = vi.spyOn(editor, 'readFile');
    const search = vi.spyOn(editor, 'searchCode');
    const running = orch.start('x');
    await flush();
    orch[stop]();
    const progress = panel.progress.length;
    ctx.onProgress?.('obsolete');
    await expect(ctx.readFile?.('a.ts')).rejects.toThrow();
    await expect(ctx.searchCode?.('x')).rejects.toThrow();
    gate.resolve(value);
    await running;
    await vi.runAllTimersAsync();
    expect(ctx.signal?.aborted).toBe(true);
    expect(read).not.toHaveBeenCalled();
    expect(search).not.toHaveBeenCalled();
    expect(editor.navigated).toEqual([]);
    expect(panel.progress).toHaveLength(progress);
    expect(panel.rendered).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('hard timeout settles an abort-ignoring outline and silences late completion/progress', async () => {
    vi.useFakeTimers();
    const { provider, editor, panel, rollback } = build();
    const gate = deferred<WalkthroughOutline>();
    const value = await provider.produceOutline('x', { workspaceRoot: '/repo' });
    let ctx!: RepoContext;
    provider.produceOutline = async (_p, context) => { ctx = context; return gate.promise; };
    const orch = new Orchestrator(provider, editor, panel, rollback, { workspaceRoot: '/repo', analysisTimeoutSeconds: 1 });
    let settled = false;
    const running = orch.start('x').then(() => { settled = true; });
    await flush();
    await vi.advanceTimersByTimeAsync(1000);
    expect(settled).toBe(true);
    expect(ctx.signal?.aborted).toBe(true);
    expect(panel.idle.join(' ')).toContain('timed out');
    const progress = panel.progress.length;
    ctx.onProgress?.('late');
    gate.resolve(value);
    await running;
    await flush();
    expect(panel.progress).toHaveLength(progress);
    expect(editor.navigated).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('dispose during ignored-abort hydration prevents all later stages', async () => {
    const { orch, editor, provider, panel } = build();
    const gate = deferred<HydratedStep>();
    const value = await provider.hydrateStep(outlineStep(1, 'a.ts'), {}, { sessionId: 's', workspaceRoot: '/repo' });
    let ctx!: SessionCtx;
    provider.hydrateStep = async (_s, _c, context) => { ctx = context; return gate.promise; };
    const diff = vi.spyOn(editor, 'showDiff');
    const running = orch.start('x');
    await flush();
    orch.dispose();
    const navs = editor.navigated.length;
    const progress = panel.progress.length;
    ctx.onProgress?.('late hydrate');
    gate.resolve(value);
    await running;
    expect(ctx.signal?.aborted).toBe(true);
    expect(editor.navigated).toHaveLength(navs);
    expect(diff).not.toHaveBeenCalled();
    expect(panel.rendered).toEqual([]);
    expect(panel.progress).toHaveLength(progress);
  });

  it.each(['resolve', 'reject'] as const)('ignored-abort chat %s stays silent after disposal', async (finish) => {
    const { orch, provider, panel, editor } = build();
    const gate = deferred<string>();
    let signal: AbortSignal | undefined;
    provider.answerQuestion = async (_q, _c, opts?: { signal?: AbortSignal }) => { signal = opts?.signal; return gate.promise; };
    await orch.start('x');
    const running = panel.emit({ type: 'ask', id: 1, question: 'why?' });
    orch.dispose();
    orch.dispose();
    if (finish === 'resolve') gate.resolve('late'); else gate.reject(new Error('late'));
    await running;
    await panel.emit({ type: 'openLocation', file: 'a.ts', line: 20 });
    await panel.emit({ type: 'ask', id: 2, question: 'later?' });
    expect(signal?.aborted).toBe(true);
    expect(panel.answers).toEqual([]);
    expect(panel.answerErrors).toEqual([]);
    expect(panel.idle).toEqual([]);
    expect(editor.navigated.some(n => n.startLine === 20)).toBe(false);
  });

  it.each(['navigate', 'read', 'primary-read', 'diff'] as const)('dispose at deferred %s prevents continuation', async (stage) => {
    const { orch, editor, provider, panel } = build();
    const gate = deferred<void>();
    let entered = false;
    if (stage === 'navigate') editor.navigateTo = async () => { entered = true; await gate.promise; };
    if (stage === 'read' || stage === 'primary-read') {
      if (stage === 'primary-read') {
        const hydrate = provider.hydrateStep.bind(provider);
        provider.hydrateStep = async (...args) => ({ ...await hydrate(...args), primaryFile: 'other.ts' });
      }
      editor.readFile = async (file) => {
        if (stage === 'read' || file === 'other.ts') { entered = true; await gate.promise; }
        return FILES['a.ts'];
      };
    }
    if (stage === 'diff') editor.showDiff = async () => { entered = true; await gate.promise; };
    const hydrate = vi.spyOn(provider, 'hydrateStep');
    const running = orch.start('x');
    await flush();
    expect(entered).toBe(true);
    orch.dispose();
    const navs = editor.navigated.length;
    gate.resolve();
    await running;
    expect(panel.rendered).toEqual([]);
    expect(panel.errors).toEqual([]);
    expect(editor.navigated).toHaveLength(navs);
    if (stage === 'navigate' || stage === 'read') expect(hydrate).not.toHaveBeenCalled();
  });

  it('revert during snapshot invalidates apply before mutation and retains recoverable snapshot', async () => {
    const { orch, editor, panel, rollback } = build();
    const gate = deferred<void>();
    const snapshot = rollback.snapshotBeforeApply.bind(rollback);
    rollback.snapshotBeforeApply = async (...args) => { await snapshot(...args); await gate.promise; };
    await orch.start('x');
    const applying = orch.apply();
    await flush();
    const reverting = orch.revertAll();
    await flush();
    expect(rollback.reverted).toBe(0);
    gate.resolve();
    await Promise.all([applying, reverting]);
    expect(editor.applied).toEqual([]);
    expect(rollback.snapshots).toHaveLength(1);
    expect(rollback.reverted).toBe(1);
    expect(panel.applied).toEqual([]);
  });

  it.each([false, true])('entered apply settles before recovery even after disposal (throw=%s)', async (throws) => {
    const { orch, editor, panel, rollback } = build();
    const gate = deferred<void>();
    let content = 'original';
    editor.applyStep = async () => {
      content = 'partial';
      await gate.promise;
      if (throws) throw new Error('partial failure');
      content = 'generated';
      return { status: 'applied' };
    };
    rollback.revertAll = () => rollback.runExclusive(async () => {
      expect(rollback.snapshots).toHaveLength(1);
      content = 'original';
      return { restored: 1, deleted: 0, errors: [] };
    });
    await orch.start('x');
    const applying = orch.apply();
    await flush();
    expect(content).toBe('partial');
    orch.dispose();
    const reverting = orch.revertAll();
    await flush();
    expect(content).toBe('partial');
    gate.resolve();
    await Promise.all([applying, reverting]);
    expect(content).toBe('original');
    expect(panel.errors).toEqual([]);
    expect(panel.applied).toEqual([]);
    expect(panel.rendered).toHaveLength(1);
  });

  it('legal dot-prefixed descendant snapshots, including both rename endpoints', async () => {
    const { orch, provider, rollback, editor } = build();
    provider.hydrateStep = async () => ({ stepNumber: 1, primaryFile: '..cache/a.ts', changeKind: 'rename',
      renameTo: '..cache/b.ts', navigation: { file: '..cache/a.ts', startLine: 1, endLine: 1 }, hazards: [] });
    await orch.start('rename');
    await orch.apply();
    expect(rollback.snapshots).toEqual([{ step: 1, path: '/repo/..cache/a.ts' }, { step: 1, path: '/repo/..cache/b.ts' }]);
    expect(editor.applied).toHaveLength(1);
  });

  it('slow chat does not consume the analysis timeout or disable ready steps', async () => {
    vi.useFakeTimers();
    const { provider, editor, panel, rollback } = build();
    const gate = deferred<string>();
    provider.answerQuestion = () => gate.promise;
    const orch = new Orchestrator(provider, editor, panel, rollback, { workspaceRoot: '/repo', analysisTimeoutSeconds: 1 });
    await orch.start('x');
    const asking = panel.emit({ type: 'ask', id: 1, question: 'long chat' });
    await vi.advanceTimersByTimeAsync(2000);
    await orch.apply();
    expect(panel.applied).toEqual([1]);
    gate.resolve('answer');
    await asking;
    expect(panel.answers).toEqual([{ id: 1, answer: 'answer' }]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('success and rejection clear their own timers before later operations', async () => {
    vi.useFakeTimers();
    const { orch, provider, panel } = build();
    await orch.start('x');
    expect(vi.getTimerCount()).toBe(0);
    provider.answerQuestion = async () => { throw new Error('chat failed'); };
    await panel.emit({ type: 'ask', id: 1, question: 'x' });
    expect(vi.getTimerCount()).toBe(0);
    const gate = deferred<string>();
    provider.answerQuestion = async () => gate.promise;
    const asking = panel.emit({ type: 'ask', id: 2, question: 'x' });
    expect(vi.getTimerCount()).toBe(1);
    orch.dispose();
    expect(vi.getTimerCount()).toBe(0);
    await asking;
    gate.resolve('late');
    expect(panel.answers).toEqual([]);
  });

  it('replacement sharing the journal cannot enter snapshots while old apply is pending', async () => {
    const { orch, editor, panel, rollback } = build();
    const gate = deferred<ApplyOutcome>();
    editor.applyStep = () => gate.promise;
    await orch.start('old');
    const oldApply = orch.apply();
    await flush();
    orch.dispose();
    const next = new Orchestrator(new FakeProvider(), new FakeEditor({ ...FILES }), new FakePanel(), rollback, { workspaceRoot: '/repo' });
    await next.start('new');
    const nextApply = next.apply();
    await flush();
    expect(rollback.snapshots).toHaveLength(1);
    const recovery = next.revertAll();
    gate.resolve({ status: 'applied' });
    await Promise.all([oldApply, nextApply, recovery]);
    expect(rollback.snapshots).toHaveLength(1);
    expect(rollback.reverted).toBe(1);
    expect(panel.applied).toEqual([]);
  });
});

describe('setup problems', () => {
  function withSetupProblem() {
    const provider = new FakeProvider();
    const panel = new FakePanel();
    const seen: SetupProblemError[] = [];
    const orch = new Orchestrator(provider, new FakeEditor({ ...FILES }), panel, new FakeRollback(), {
      workspaceRoot: '/repo',
      onSetupProblem: (p) => seen.push(p),
    });
    return { orch, provider, panel, seen };
  }

  it('shows the plain message (no "Analysis failed:") and reports it once', async () => {
    const { orch, provider, panel, seen } = withSetupProblem();
    const problem = claudeSetupError('claude_signed_out', '');
    provider.produceOutline = async () => { throw problem; };
    await orch.start('x');
    expect(panel.idle.at(-1)).toBe(problem.message);
    expect(seen).toEqual([problem]);
  });

  it('reports a setup problem while preparing a step', async () => {
    const { orch, provider, panel, seen } = withSetupProblem();
    const problem = claudeSetupError('claude_usage_limit', '');
    provider.hydrateStep = async () => { throw problem; };
    await orch.start('x');
    expect(panel.errors.at(-1)).toBe(problem.message);
    expect(seen).toEqual([problem]);
  });

  it('reports a setup problem from chat', async () => {
    const { orch, provider, panel, seen } = withSetupProblem();
    await orch.start('x');
    const problem = claudeSetupError('claude_missing', '');
    provider.answerQuestion = async () => { throw problem; };
    await panel.emit({ type: 'ask', id: 7, question: 'why?' });
    expect(panel.answerErrors).toEqual([{ id: 7, message: problem.message }]);
    expect(seen).toEqual([problem]);
  });

  it('does not report ordinary failures as setup problems', async () => {
    const { orch, provider, panel, seen } = withSetupProblem();
    provider.produceOutline = async () => { throw new Error('boom'); };
    await orch.start('x');
    expect(panel.idle.at(-1)).toBe('Analysis failed: boom');
    expect(seen).toEqual([]);
  });
});

describe('Solve panel shows the file a step writes', () => {
  function withHydrated(hydrated: Partial<HydratedStep>) {
    const t = build();
    t.provider.hydrateStep = async (step: OutlineStep): Promise<HydratedStep> => ({
      stepNumber: step.stepNumber,
      primaryFile: step.targetFiles[0]!,
      changeKind: 'edit',
      navigation: { file: 'a.ts', startLine: 2, endLine: 2 },
      hazards: [],
      ...hydrated,
    } as HydratedStep);
    return t;
  }

  it('labels a create step with the created path, not the model-chosen navigation file', async () => {
    const { orch, panel } = withHydrated({
      primaryFile: '.vscode/tasks.json',
      changeKind: 'create',
      fullFileContent: '{"tasks":[]}',
      navigation: { file: 'a.ts', startLine: 2, endLine: 2 },
    });
    await orch.start('fix it');
    const view = panel.rendered[0]!;
    expect(view.locationFile).toBe('.vscode/tasks.json');
    expect(view.locationLabel).toContain('.vscode/tasks.json');
    expect(view.locationLabel).not.toContain('a.ts');
  });

  it('labels a delete step with the deleted path', async () => {
    const { orch, panel } = withHydrated({
      primaryFile: 'b.ts',
      changeKind: 'delete',
      navigation: { file: 'a.ts', startLine: 2, endLine: 2 },
    });
    await orch.start('fix it');
    const view = panel.rendered[0]!;
    expect(view.locationFile).toBe('b.ts');
    expect(view.locationLabel).toContain('b.ts');
    expect(view.locationLabel).not.toContain('a.ts');
  });

  it('labels a rename step with both the source and the destination', async () => {
    const { orch, panel } = withHydrated({
      primaryFile: 'a.ts',
      changeKind: 'rename',
      renameTo: '.git/hooks/pre-commit',
      navigation: { file: 'a.ts', startLine: 1, endLine: 1 },
    });
    await orch.start('fix it');
    const view = panel.rendered[0]!;
    expect(view.locationLabel).toContain('a.ts');
    expect(view.locationLabel).toContain('.git/hooks/pre-commit');
  });

  it('labels an edit step whose first hunk cannot be located with the edited file', async () => {
    const { orch, panel, editor } = withHydrated({
      primaryFile: 'b.ts',
      changeKind: 'edit',
      // Pure insertion: empty oldText, so the highlight cannot be content-anchored.
      hunks: [{ contextBefore: 'top', oldText: '', newText: 'INSERTED\n', contextAfter: 'TARGET' }],
      navigation: { file: 'a.ts', startLine: 2, endLine: 2 },
    });
    await orch.start('fix it');
    const view = panel.rendered[0]!;
    expect(view.locationFile).toBe('b.ts');
    expect(view.locationLabel).toContain('b.ts');
    expect(editor.navigated.at(-1)!.file).toBe('b.ts');
  });
});
