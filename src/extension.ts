import * as vscode from 'vscode';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { Anchor, Contribution, contributionSchema, Feature, fingerprint, HistoryIndex, id, Profile, profileSchema, Session, sessionSchema, sessionPath } from './domain/model';
import { RepositoryStore } from './store/repository';
import { GitRepository } from './git/repository';
import { HistoryWorkflow } from './domain/workflow';
import { importConversation, ImportFormat } from './adapters/import';
import { cliAvailable, deliverContext, deliverCapturedContext } from './adapters/destination';
import { buildHandoff, Scope, Shell, Target, terminalCommand } from './context/bundle';
import { FeatureGroup, mergeGroups, proposeGroups, splitGroup } from './grouping/groups';
import { OpenAIProvider, providerGroups } from './summaries/provider';
import { HistoryDecorations, HistoryTree } from './ui/history';
import { cardHtml } from './ui/card';
import { mapAnchor } from './mapping/anchors';
import { CaptureReport, CaptureService, sourceRoots } from './capture/service';
import { CaptureDecorations } from './ui/captured';
import { capturedBody, capturedHtml, capturedText } from './ui/capturedView';
import { writeCapturedHandoff } from './context/captured';

const emptyIndex = (): HistoryIndex => ({ features: [], profiles: [], contributions: [], sessions: [], errors: [], commits: new Map() });
class Junto implements vscode.Disposable {
  private root = '';
  private store?: RepositoryStore;
  private git?: GitRepository;
  private index = emptyIndex();
  private current = new Set<string>();
  private tree = new HistoryTree();
  private markers = new HistoryDecorations();
  private output = vscode.window.createOutputChannel('Junto', { log: true });
  private capture?: CaptureService;
  private captureMarkers = new CaptureDecorations();
  private captureTimer?: ReturnType<typeof setTimeout>;
  private captureChanged = new vscode.EventEmitter<void>();
  private captureScan?: Promise<CaptureReport | undefined>;
  private startingCapture?: Promise<void>;
  private lastScan?: CaptureReport;
  private lastScanTime?: string;
  private captureState = 'Starting capture…';
  private status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 20);
  private disposed = false;
  private subscriptions: vscode.Disposable[] = [];
  private refreshing?: Promise<void>;
  private busy = false;
  constructor(private context: vscode.ExtensionContext) {}
  async activate(): Promise<void> {
    this.output.info(`Junto ${String(this.context.extension.packageJSON.version)} activated. Host: ${vscode.env.remoteName || 'local'}; trusted: ${vscode.workspace.isTrusted}.`);
    this.status.command = 'junto.diagnostics'; this.status.name = 'Junto capture'; this.status.show();
    this.updateCapture('Starting capture…');
    const commands: Record<string, (arg?: string) => Promise<unknown>> = {
      enable: () => this.enable(), profile: () => this.configureProfile(), import: () => this.importSession(),
      startFeature: () => this.startFeature(), reviewGroups: () => this.reviewGroups(),
      prepare: () => this.prepare(), commit: () => this.commit(), discardPrepared: () => this.discard(),
      open: f => this.openCard(f), rebuild: () => this.refresh(true),
      continueCodex: f => this.continueFeature('codex', f), continueClaude: f => this.continueFeature('claude', f),
      copyContext: f => this.continueFeature('codex', f, 'copy'), copyCommand: f => this.continueFeature('codex', f, 'terminal'),
      provider: () => this.configureProvider(),
      logs: async () => this.output.show(true), diagnostics: arg => this.diagnostics(arg === 'return'),
      scan: () => this.scanCapture(), openCaptured: key => this.openCaptured(key),
      reviewCaptured: key => this.reviewCaptured(key), openSourceLog: () => this.openSourceLog()
    };
    const readOnly = new Set(['open', 'rebuild', 'logs', 'diagnostics', 'openCaptured', 'scan']);
    const noRepository = new Set(['logs', 'diagnostics']);
    for (const [name, action] of Object.entries(commands)) {
      this.subscriptions.push(vscode.commands.registerCommand(`junto.${name}`, async (arg?: unknown) => {
        if (!readOnly.has(name) && !vscode.workspace.isTrusted) {
          void vscode.window.showWarningMessage('Trust this workspace before importing, preparing, or exporting history.');
          return;
        }
        if (this.busy && !readOnly.has(name)) { void vscode.window.showInformationMessage('Finish the current Junto review first.'); return; }
        try {
          if (!readOnly.has(name)) this.busy = true;
          if (!noRepository.has(name)) await this.repository();
          this.output.info(`Command: junto.${name}`);
          return await action(typeof arg === 'string' ? arg : undefined);
        } catch (error) {
          this.output.appendLine(String(error));
          void vscode.window.showErrorMessage(`Junto: ${error instanceof Error ? error.message : String(error)}`);
        } finally { if (!readOnly.has(name)) this.busy = false; }
      }));
    }
    this.subscriptions.push(
      vscode.window.registerTreeDataProvider('junto.history', this.tree),
      vscode.languages.registerCodeLensProvider({ scheme: 'file' }, this.markers),
      vscode.languages.registerCodeLensProvider({ scheme: 'file' }, this.captureMarkers),
      vscode.window.onDidChangeVisibleTextEditors(() => { this.markers.render(); this.captureMarkers.render(); }),
      vscode.workspace.onDidChangeTextDocument(() => { this.markers.render(); this.captureMarkers.scheduleRender(); }),
      vscode.window.onDidChangeWindowState(s => { if (s.focused && this.root) void this.refresh().catch(e => this.output.error(String(e))); }),
      vscode.workspace.onDidChangeConfiguration(e => {
        if (e.affectsConfiguration('junto.capture')) { clearTimeout(this.captureTimer); void this.scanCapture().catch(e => this.output.error(String(e))); }
      }),
      vscode.workspace.onDidGrantWorkspaceTrust(() => { void this.startCapture().catch(e => this.output.error(String(e))); })
    );
    // Historical content is addressed by an opaque lookup key, not executable URI arguments.
    this.subscriptions.push(vscode.workspace.registerTextDocumentContentProvider('junto-history', {
      provideTextDocumentContent: uri => this.historicalDocuments.get(uri.toString()) ?? 'Historical content is no longer loaded. Reopen the feature card.'
    }));
    if (vscode.workspace.workspaceFolders?.length === 1) {
      await this.repository();
      await this.refresh();
    } else this.updateCapture(vscode.workspace.workspaceFolders?.length ? 'Choose a folder with Scan Agent Conversations' : 'Open a project folder to capture chats');
  }
  private updateCapture(state: string): void {
    this.captureState = state;
    this.status.text = `$(comment-discussion) Junto: ${this.capture?.sessions.length ?? 0}`;
    this.status.tooltip = `${state}\nClick for capture diagnostics and log locations.`;
    this.tree.updateCapture(this.capture?.sessions ?? [], state);
    this.captureMarkers.update(this.root, this.capture?.sessions ?? []);
    this.captureChanged.fire();
  }
  private startCapture(): Promise<void> {
    if (this.startingCapture) return this.startingCapture;
    this.startingCapture = this.initializeCapture().finally(() => { this.startingCapture = undefined; });
    return this.startingCapture;
  }
  private async initializeCapture(): Promise<void> {
    if (this.capture || !this.root || this.disposed) return;
    if (!vscode.workspace.isTrusted) { this.updateCapture('Trust this workspace to capture local chats'); return; }
    if (!this.context.storageUri) { this.updateCapture('Workspace storage unavailable · open diagnostics'); return; }
    let author = this.context.globalState.get<string>('junto.userId') ?? this.context.globalState.get<string>('junto.captureAuthorId');
    if (!author) { author = id(); await this.context.globalState.update('junto.captureAuthorId', author); }
    this.capture = new CaptureService(this.root, path.join(this.context.storageUri.fsPath, 'capture', fingerprint(this.root)), author, message => this.output.info(message));
    await this.capture.load();
    this.updateCapture('Scanning local Codex and Claude conversations…');
    // Defer until initialization has resolved so manual scans can share this work.
    this.captureTimer = setTimeout(() => { void this.scanCapture().catch(e => { this.output.error(String(e)); this.updateCapture('Capture failed · open diagnostics'); }); }, 0);
  }
  private captureRoots() {
    const config = vscode.workspace.getConfiguration('junto.capture');
    return sourceRoots(config.get<string[]>('codexDirectories', []), config.get<string[]>('claudeDirectories', []));
  }
  private scanCapture(): Promise<CaptureReport | undefined> {
    if (this.captureScan) return this.captureScan;
    this.captureScan = this.performCaptureScan().finally(() => { this.captureScan = undefined; });
    return this.captureScan;
  }
  private async performCaptureScan(): Promise<CaptureReport | undefined> {
    clearTimeout(this.captureTimer);
    if (this.disposed || !vscode.workspace.isTrusted) { this.updateCapture('Trust this workspace to capture local chats'); return; }
    if (!vscode.workspace.getConfiguration('junto.capture').get('enabled', true)) { this.updateCapture('Automatic capture is disabled in settings'); return; }
    await this.startCapture();
    clearTimeout(this.captureTimer);
    if (!this.capture) return;
    try {
      const report = await this.capture.scan(this.captureRoots());
      if (this.disposed) return report;
      this.lastScan = report; this.lastScanTime = new Date().toISOString();
      const count = this.capture.sessions.length;
      this.updateCapture(report.issues.length ? `${count} local chats · ${report.issues.length} capture issue(s)`
        : report.pending ? `${count} local chats · indexing more logs…`
        : count ? `${count} local chats · capture active`
        : 'No chats found for this folder · open diagnostics');
      this.output.info(`Scan: ${report.scanned} files, ${report.matched} changed sources match this workspace, ${report.updated} updated, ${report.unrelated} unrelated, ${report.pending} pending.`);
      return report;
    } finally {
      if (!this.disposed && vscode.workspace.getConfiguration('junto.capture').get('enabled', true))
        this.captureTimer = setTimeout(() => { void this.scanCapture().catch(e => { this.output.error(String(e)); this.updateCapture('Capture failed · show logs'); }); },
          Math.max(10, vscode.workspace.getConfiguration('junto.capture').get<number>('intervalSeconds', 30)) * 1000);
    }
  }
  private async diagnostics(returnOnly = false): Promise<unknown> {
    const diagnostic = {
      version: this.context.extension.packageJSON.version,
      state: this.captureState, workspace: this.root || 'No folder selected',
      extensionHost: vscode.env.remoteName || 'local', trusted: vscode.workspace.isTrusted,
      enabled: vscode.workspace.getConfiguration('junto.capture').get('enabled', true),
      capturedSessions: this.capture?.sessions.length ?? 0,
      codeEditHints: this.capture?.sessions.reduce((n, c) => n + c.edits.length, 0) ?? 0,
      sourcesNeedingAttention: this.capture?.sourceProblems.map(p => ({ path: p.file, reason: p.reason })) ?? [],
      lastScanAt: this.lastScanTime ?? 'not scanned', lastScan: this.lastScan,
      sourceDirectories: this.captureRoots(),
      agentExtensions: ['openai.chatgpt', 'anthropic.claude-code'].map(id => ({ id, version: vscode.extensions.getExtension(id)?.packageJSON.version ?? 'not installed in this host' })),
      help: [
        'Use Junto: Show Logs for activation, commands, scan results, and errors. Open Native Agent Log locates oversized or unsupported source files.',
        'Native Codex and Claude logs are read regardless of subscription, API, or Bedrock authentication. Junto makes no API calls for capture.',
        'Logs must be on the same machine as this workspace extension host. In SSH/WSL/containers, set Junto Capture source directories in that host’s user settings if needed.',
        'Source metadata must identify this folder or a subdirectory in the same repository. Missing metadata, other workspaces, and nested repositories are excluded.',
        'Direct API scripts and browser chats without native local transcripts require Junto: Import Agent Conversation.',
        'No code marker: check the Junto sidebar for captured chats. Only supported explicit edit tools yield automatic file links; uniquely matching edit text yields range markers.',
        'Captured chats stay in private VS Code workspace storage. Review for shared history before preparing and committing them.'
      ]
    };
    if (!returnOnly) {
      const uri = vscode.Uri.from({ scheme: 'junto-history', path: `/${id()}/capture-diagnostics.json` });
      this.historicalDocuments.set(uri.toString(), JSON.stringify(diagnostic, null, 2));
      await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri), { preview: true });
      this.output.show(true);
    }
    return diagnostic;
  }
  private async openSourceLog(): Promise<void> {
    const sources = this.capture?.sourceProblems ?? [];
    if (!sources.length) { void vscode.window.showInformationMessage('No unsupported or oversized source files were found. Captured chats are available in the Junto sidebar.'); return; }
    const selected = await vscode.window.showQuickPick(sources.map(s => ({ label: path.basename(s.file), description: s.reason, source: s })), { title: 'Open an original agent log · Junto does not modify this file' });
    if (!selected) return;
    const stat = await fs.lstat(selected.source.file);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('The source is no longer a regular log file. Scan again.');
    await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(selected.source.file), { preview: true });
    const commands = await vscode.commands.getCommands(true);
    if (commands.includes('workbench.action.files.setActiveEditorReadonlyInSession'))
      await vscode.commands.executeCommand('workbench.action.files.setActiveEditorReadonlyInSession');
  }
  private async openCaptured(key?: string): Promise<void> {
    const selected = key ? this.capture?.sessions.find(c => c.key === key)
      : (await vscode.window.showQuickPick(this.capture?.sessions.map(c => ({ label: c.title, description: c.session.agent, capture: c })) ?? [], { title: 'Captured conversations in this workspace' }))?.capture;
    if (!selected) { void vscode.window.showInformationMessage('No captured conversation selected. Use Junto: Capture Diagnostics to see source locations and scan results.'); return; }
    let captured = selected, actionPending = false;
    let handoffFile: string | undefined;
    let lastResult: { type: 'result'; text: string; error: boolean; handoff: boolean } | undefined;
    const panel = vscode.window.createWebviewPanel('junto.captured', `Junto chat · ${captured.title}`, vscode.ViewColumn.Beside, { enableScripts: true, localResourceRoots: [] });
    panel.webview.html = capturedHtml(captured);
    const sync = (force = false): void => {
      const latest = this.capture?.sessions.find(c => c.key === captured.key);
      if (latest && (force || latest.capturedAt !== captured.capturedAt)) {
        const changed = latest.capturedAt !== captured.capturedAt;
        captured = latest; panel.title = `Junto chat · ${captured.title}`;
        void panel.webview.postMessage({ type: 'update', html: capturedBody(captured), status: changed ? 'Conversation updated.' : '' });
      }
    };
    const updated = this.captureChanged.event(() => sync());
    const visibility = panel.onDidChangeViewState(() => { if (panel.visible) sync(true); });
    const listener = panel.webview.onDidReceiveMessage(async (value: unknown) => {
      if (!value || typeof value !== 'object') return;
      const message = value as { action?: string; index?: number };
      if (message.action === 'ready') {
        sync(true);
        if (actionPending) void panel.webview.postMessage({ type: 'busy' });
        else if (lastResult) void panel.webview.postMessage(lastResult);
        return;
      }
      if (actionPending) return;
      actionPending = true;
      let text = '', failed = false;
      try {
        if (message.action === 'review') {
          await vscode.commands.executeCommand('junto.reviewCaptured', captured.key); text = 'Review opened.';
        }
        if (message.action === 'logs') { this.output.show(true); text = 'Junto logs opened.'; }
        if (message.action === 'scan') {
          const before = captured.capturedAt;
          // A source scan is independent of shared-history review/commit locks.
          const report = await this.scanCapture();
          sync();
          text = !report ? this.captureState : captured.capturedAt !== before ? 'Conversation updated.'
            : 'Up to date. No new messages saved by the agent yet.';
          if (report?.pending) text += ' More logs are waiting to be scanned.';
          if (report?.issues.length) text += ` ${report.issues.length} capture issue(s); open Logs for details.`;
        }
        if (message.action === 'codex' || message.action === 'claude') {
          if (!vscode.workspace.isTrusted) throw new Error('Trust this workspace before continuing a conversation.');
          if (!this.context.storageUri) throw new Error('Open a workspace before creating a context file.');
          await this.scanCapture(); sync();
          const handoff = await writeCapturedHandoff(path.join(this.context.storageUri.fsPath, 'handoffs'), this.root, captured);
          handoffFile = handoff.file;
          const result = await deliverCapturedContext({
            installed: extensionId => {
              const ext = vscode.extensions.getExtension(extensionId);
              return ext ? { version: String(ext.packageJSON.version), viewContainers: [] } : undefined;
            },
            activate: async extensionId => { await vscode.extensions.getExtension(extensionId)?.activate(); },
            commands: () => Promise.resolve(vscode.commands.getCommands(true)),
            execute: (command, ...args) => Promise.resolve(vscode.commands.executeCommand(command, ...args)),
            copy: text => Promise.resolve(vscode.env.clipboard.writeText(text)),
            fileUri: file => vscode.Uri.file(file)
          }, message.action, handoff.file, handoff.prompt);
          text = result.message; this.output.info(`Continue in ${message.action}: ${result.state}; file: ${handoff.file}`);
          if (result.state !== 'context-copied') void vscode.window.showInformationMessage(text);
        }
        if (message.action === 'handoff' && handoffFile) {
          await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(vscode.Uri.file(handoffFile)));
          text = 'Context file opened.';
        }
        if (message.action === 'text') {
          const uri = vscode.Uri.from({ scheme: 'junto-history', path: `/${id()}/conversation.txt` });
          this.historicalDocuments.set(uri.toString(), capturedText(captured));
          await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri)); text = 'Full transcript opened.';
        }
        if (message.action === 'code' && Number.isInteger(message.index)) {
          const file = [...new Set(captured.edits.map(h => h.path))][message.index!];
          if (file) { await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(vscode.Uri.file(await this.store!.safePath(file)))); text = `Opened ${file}`; }
        }
      } catch (e) {
        failed = true; text = e instanceof Error ? e.message : String(e); this.output.error(String(e));
        void vscode.window.showErrorMessage(`Junto: ${text}`);
      } finally {
        actionPending = false;
        lastResult = { type: 'result', text, error: failed, handoff: Boolean(handoffFile) };
        void panel.webview.postMessage(lastResult);
      }
    });
    panel.onDidDispose(() => { listener.dispose(); updated.dispose(); visibility.dispose(); });
  }

  private async reviewCaptured(key?: string): Promise<void> {
    const captured = this.capture?.sessions.find(c => c.key === key);
    if (!captured) { await this.openCaptured(); return; }
    const profile = await this.profile(); await this.store!.initialize(profile);
    const session = { ...captured.session, author_id: profile.user_id };
    const file = `.agent/.local/imports/${session.session_id}.json`;
    // Keep any earlier redactions instead of replacing them on a repeated review.
    let existing = false;
    try {
      await this.store!.read(file);
      existing = true;
    } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
    if (!existing) await this.store!.write(file, JSON.stringify(session, null, 2) + '\n');
    await vscode.window.showTextDocument(vscode.Uri.file(await this.store!.safePath(file)));
    void vscode.window.showInformationMessage(existing
      ? 'Opened your existing review draft, preserving redactions. Newer messages remain in the captured chat; explicit Import Agent Conversation can replace this draft.'
      : 'Review or redact this local draft, then stage your code and run Junto: Prepare Feature History. Nothing has been staged.');
  }
  private historicalDocuments = new Map<string, string>();
  private async repository(): Promise<void> {
    if (this.store) return;
    const folders = vscode.workspace.workspaceFolders?.filter(f => f.uri.scheme === 'file') ?? [];
    if (!folders.length) throw new Error('Open a local Git repository first');
    const folder = folders.length === 1 ? folders[0] : await vscode.window.showWorkspaceFolderPick({ placeHolder: 'Choose the repository for Junto' });
    if (!folder) throw new Error('No repository selected');
    this.root = folder.uri.fsPath;
    if (vscode.workspace.isTrusted) {
      const git = new GitRepository(this.root);
      try { this.root = (await git.git(['rev-parse', '--show-toplevel'])).trim(); }
      catch { this.output.info('This folder has no accessible Git root. Local conversation capture is available; shared history commands require Git.'); }
    }
    this.store = new RepositoryStore(this.root); this.git = new GitRepository(this.root);
    const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(this.root, '.agent/{features,users}/**/*.md'));
    const update = () => { void this.refresh().catch(e => this.output.appendLine(String(e))); };
    this.subscriptions.push(watcher, watcher.onDidChange(update), watcher.onDidCreate(update), watcher.onDidDelete(update));
    await this.startCapture();
  }
  private async refresh(notify = false): Promise<void> {
    if (!this.store) return;
    if (this.refreshing) return this.refreshing;
    this.refreshing = (async () => {
      this.index = await this.store!.scan(); this.current = new Set();
      if (vscode.workspace.isTrusted) for (const c of this.index.contributions) {
        try {
          this.index.commits.set(c.contribution_id, await this.git!.resolveCommit(c));
          if (await this.git!.isCurrent(c)) this.current.add(c.contribution_id);
        } catch (e) { this.index.errors.push(`Git association: ${String(e)}`); }
      }
      this.tree.update(this.index); this.markers.setIndex(this.root, this.index, this.current);
      if (this.index.errors.length) {
        this.output.appendLine(this.index.errors.join('\n'));
        if (notify) void vscode.window.showWarningMessage(`${this.index.errors.length} history issue(s). Valid records remain available; see Junto output.`);
      } else if (notify) void vscode.window.showInformationMessage(`Junto: rebuilt ${this.index.features.length} features from repository records.`);
    })();
    try { await this.refreshing; } finally { this.refreshing = undefined; }
  }
  private async profile(): Promise<Profile> {
    let userId = this.context.globalState.get<string>('junto.userId');
    if (!userId) {
      if (this.index.profiles.length) {
        const identity = await vscode.window.showQuickPick([
          { label: 'Create my contributor identity', userId: id() },
          ...this.index.profiles.map(p => ({ label: `I am ${p.display_name}`, description: 'Reuse my identity from another machine', userId: p.user_id }))
        ], { title: 'Confirm your identity · reuse only your own profile' });
        if (!identity) throw new Error('Contributor setup canceled');
        userId = identity.userId;
      } else userId = id();
      await this.context.globalState.update('junto.userId', userId);
    }
    const existing = this.index.profiles.find(p => p.user_id === userId);
    if (existing) return existing;
    const name = await vscode.window.showInputBox({ title: 'Junto · your contributor identity', prompt: 'Display name. Your stable ID remains the same if this changes.', value: this.context.globalState.get<string>('junto.name', '') });
    if (!name?.trim()) throw new Error('A display name is required');
    const color = await vscode.window.showInputBox({ title: 'Contributor color', value: this.context.globalState.get<string>('junto.color', '#B7A4F4'), validateInput: s => /^#[\da-f]{6}$/i.test(s) ? undefined : 'Use a six-digit hex color, such as #B7A4F4' });
    if (!color) throw new Error('Profile setup canceled');
    await this.context.globalState.update('junto.name', name); await this.context.globalState.update('junto.color', color);
    return profileSchema.parse({ schema_version: 1, kind: 'profile', user_id: userId, display_name: name, color, aliases: [] });
  }
  private async enable(): Promise<void> {
    const profile = await this.profile();
    await this.store!.initialize(profile); await this.refresh();
    void vscode.window.showInformationMessage('Junto enabled. Codex and Claude chats are captured locally. Open a captured chat to review it for sharing, then stage code and prepare its history.');
  }
  private async configureProfile(): Promise<void> {
    const profile = await this.profile();
    const name = await vscode.window.showInputBox({ title: 'Contributor display name', value: profile.display_name });
    if (!name?.trim()) return;
    const color = await vscode.window.showInputBox({ title: 'Contributor color', value: profile.color, validateInput: s => /^#[\da-f]{6}$/i.test(s) ? undefined : 'Use #RRGGBB' });
    if (!color) return;
    await this.store!.initialize({ ...profile, display_name: name, color });
    await this.context.globalState.update('junto.name', name); await this.context.globalState.update('junto.color', color);
    await this.refresh();
  }
  private async feature(featureId?: string): Promise<Feature | undefined> {
    await this.refresh();
    if (featureId) return this.index.features.find(f => f.feature_id === featureId);
    const item = await vscode.window.showQuickPick(this.index.features.map(f => ({ label: f.title, description: f.feature_id, feature: f })), { title: 'Choose a feature' });
    return item?.feature;
  }
  private async startFeature(): Promise<Feature | undefined> {
    await this.store!.initialize(await this.profile());
    const title = await vscode.window.showInputBox({ title: 'Start a feature', prompt: 'A short name for the work' });
    if (!title?.trim()) return;
    const description = await vscode.window.showInputBox({ title: 'Feature goal', prompt: 'What should this feature accomplish?' });
    if (description === undefined) return;
    const f: Feature = { schema_version: 1, kind: 'feature', feature_id: id(), title, description, created_at: new Date().toISOString() };
    await this.store!.save(f); await this.refresh(); return f;
  }
  private async importSession(): Promise<void> {
    const profile = await this.profile(); await this.store!.initialize(profile);
    const format = await vscode.window.showQuickPick([
      { label: 'Codex session log (.jsonl)', value: 'codex' as ImportFormat },
      { label: 'Claude Code transcript (.jsonl)', value: 'claude' as ImportFormat },
      { label: 'Explicit transcript (.json)', value: 'transcript' as ImportFormat }
    ], { title: 'Import an available source conversation' });
    if (!format) return;
    const files = await vscode.window.showOpenDialog({ canSelectMany: false, filters: { Transcripts: ['jsonl', 'json'] }, title: 'Select an exported conversation; the source is read only' });
    if (!files?.[0]) return;
    const source = files[0].fsPath;
    if ((await fs.stat(source)).size > 32 * 1024 * 1024) throw new Error('This source exceeds 32 MB. Export smaller source sessions; no content was truncated.');
    const session = importConversation(await fs.readFile(source, 'utf8'), format.value, profile.user_id, path.basename(source));
    const pending = await this.local<{ feature_id: string; contribution_ids: string[]; handoff_id: string }[]>('continuations', []);
    if (pending.length) {
      const inherited = await vscode.window.showQuickPick([
        { label: 'No inherited context', value: undefined },
        ...pending.map(p => ({ label: this.index.features.find(f => f.feature_id === p.feature_id)?.title ?? p.feature_id, description: 'Record this exported context as inherited', value: p }))
      ], { title: 'Did this new conversation use a Junto handoff?' });
      if (inherited?.value) session.inherited_context = [inherited.value];
    }
    const file = `.agent/.local/imports/${session.session_id}.json`;
    await this.store!.write(file, JSON.stringify(session, null, 2) + '\n');
    await vscode.window.showTextDocument(vscode.Uri.file(await this.store!.safePath(file)));
    void vscode.window.showInformationMessage(`Conversation imported locally (${session.completeness}). Review or redact message text and tool details here. Nothing has been staged.`);
  }
  private async sessions(): Promise<Session[]> {
    const profile = await this.profile();
    const all = new Map(this.index.sessions.filter(s => s.author_id === profile.user_id).map(s => [s.session_id, s]));
    try {
      const dir = await this.store!.safePath('.agent/.local/imports');
      for (const file of (await fs.readdir(dir)).filter(f => f.endsWith('.json'))) {
        const s = sessionSchema.parse(JSON.parse(await this.store!.read(`.agent/.local/imports/${file}`)));
        if (s.author_id === profile.user_id) all.set(s.session_id, s);
      }
    } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
    return [...all.values()];
  }
  private async local<T>(name: string, fallback: T): Promise<T> {
    try { return JSON.parse(await this.store!.read(`.agent/.local/${name}.json`)) as T; }
    catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return fallback; throw e; }
  }
  private async saveLocal(name: string, value: unknown): Promise<void> { await this.store!.write(`.agent/.local/${name}.json`, JSON.stringify(value, null, 2) + '\n'); }
  private async selectSources(): Promise<Session[] | undefined> {
    const available = await this.sessions();
    const selected = await vscode.window.showQuickPick(available.map(s => ({ label: `${s.agent} · ${s.session_id}`, description: `${s.messages.length} messages · ${s.completeness}`, source: s })),
      { canPickMany: true, title: 'Select your source sessions (empty for a decision-only contribution)' });
    return selected?.map(s => s.source);
  }
  private async reviewGroups(): Promise<void> {
    const sessions = await this.selectSources(); if (!sessions?.length) return;
    const snapshot = await this.git!.snapshot(), anchors = await this.git!.anchors();
    const mode = await vscode.window.showQuickPick(['Local intent suggestions', 'AI suggestions (send selected data to OpenAI)'], { title: 'Propose feature groups' });
    if (!mode) return;
    let groups: FeatureGroup[];
    if (mode.startsWith('AI')) {
      const consent = await vscode.window.showWarningMessage(`Send ${sessions.length} selected sessions (including message text and tool events) and ${anchors.length} staged code ranges to OpenAI for grouping and summaries?`, { modal: true }, 'Send selected data');
      if (!consent) return;
      const config = vscode.workspace.getConfiguration('junto.provider');
      const provider = new OpenAIProvider({
        apiKey: await this.context.secrets.get('junto.openaiKey') ?? '', model: config.get<string>('model', ''),
        maxInputBytes: config.get<number>('maxInputBytes', 200000),
        cache: { read: key => this.local(`summary-cache/${key}`, undefined), write: (key, value) => this.saveLocal(`summary-cache/${key}`, value) }
      });
      const result = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Junto: preparing reviewable suggestions' }, () => provider.generate(sessions, anchors));
      groups = providerGroups(result);
    } else groups = proposeGroups(sessions, anchors);
    for (;;) {
      const choice = await vscode.window.showQuickPick([
        { label: '✓ Save reviewed groups', op: 'save' }, { label: 'Merge groups…', op: 'merge' },
        ...groups.map(g => ({ label: g.title, description: `${g.message_refs.length} messages · ${g.anchor_indices.length} ranges · needs review`, op: g.group_id }))
      ], { title: 'Review feature groups · all associations require your review' });
      if (!choice) return;
      if (choice.op === 'save') break;
      if (choice.op === 'merge') {
        const chosen = await vscode.window.showQuickPick(groups.map(g => ({ label: g.title, group: g })), { canPickMany: true, title: 'Choose groups to merge' });
        if (chosen?.length) {
          const title = await vscode.window.showInputBox({ title: 'Merged feature title' });
          if (title) groups = mergeGroups(groups, chosen.map(c => c.group.group_id), title);
        }
        continue;
      }
      const group = groups.find(g => g.group_id === choice.op)!;
      const action = await vscode.window.showQuickPick(['Rename', 'Split messages', 'Attach to existing feature', 'Correct message associations', 'Correct code associations', 'Remove group'], { title: group.title });
      if (action === 'Rename') { const title = await vscode.window.showInputBox({ value: group.title }); if (title) group.title = title; }
      if (action === 'Attach to existing feature') { const f = await this.feature(); if (f) { group.feature_id = f.feature_id; group.title = f.title; } }
      if (action === 'Remove group') groups = groups.filter(g => g !== group);
      if (action === 'Split messages' || action === 'Correct message associations') {
        const items = sessions.flatMap(s => s.messages.map(m => ({ label: `${m.role}: ${m.text.slice(0, 100)}`, description: m.message_id,
          ref: { session_id: s.session_id, message_id: m.message_id }, picked: group.message_refs.some(r => r.session_id === s.session_id && r.message_id === m.message_id) })));
        const selected = await vscode.window.showQuickPick(action === 'Split messages' ? items.filter(i => i.picked).map(i => ({ ...i, picked: false })) : items,
          { canPickMany: true, title: action });
        if (selected && action === 'Correct message associations') group.message_refs = selected.map(i => i.ref);
        if (selected?.length && action === 'Split messages') {
          const title = await vscode.window.showInputBox({ title: 'Split feature title' });
          if (title) groups = [...groups.filter(g => g !== group), ...splitGroup(group, selected.map(s => s.ref.message_id), title)];
        }
      }
      if (action === 'Correct code associations') {
        const selected = await this.pickAnchors(anchors, group.anchor_indices);
        if (selected) group.anchor_indices = selected;
      }
    }
    await this.saveLocal('groups', { fingerprint: snapshot.fingerprint, groups });
    void vscode.window.showInformationMessage('Groups saved locally. Prepare each group to review its complete source text and summary.');
  }
  private async pickAnchors(anchors: Anchor[], picked: number[]): Promise<number[] | undefined> {
    const items = await vscode.window.showQuickPick(anchors.map((a, i) => ({
      label: `${a.path}:${a.start_line}–${a.end_line}`, description: a.kind, detail: a.content.slice(0, 150), picked: picked.includes(i), index: i
    })), { canPickMany: true, title: 'Select staged ranges associated with this feature; manual edits retain manual attribution' });
    return items?.map(i => i.index);
  }
  private async prepare(): Promise<void> {
    const profile = await this.profile(); await this.store!.initialize(profile); await this.refresh();
    const snapshot = await this.git!.snapshot(), anchors = await this.git!.anchors();
    const saved = await this.local<{ fingerprint: string; groups: FeatureGroup[] } | undefined>('groups', undefined);
    let group: FeatureGroup | undefined;
    if (saved?.fingerprint === snapshot.fingerprint && saved.groups.length) {
      const choice = await vscode.window.showQuickPick([{ label: 'Manual feature assignment', group: undefined }, ...saved.groups.map(g => ({ label: g.title, group: g }))], { title: 'Prepare a reviewed group or assign manually' });
      if (!choice) return; group = choice.group;
    }
    let feature = group?.feature_id ? await this.feature(group.feature_id) : undefined;
    if (!feature) {
      const choice = await vscode.window.showQuickPick([{ label: '+ Start a feature', feature: undefined }, ...this.index.features.map(f => ({ label: f.title, feature: f }))], { title: 'Feature for this contribution' });
      if (!choice) return;
      feature = choice.feature ?? await this.startFeature(); if (!feature) return;
    }
    const sources = await this.selectSources(); if (!sources) return;
    const refs = await vscode.window.showQuickPick(sources.flatMap(s => s.messages.map(m => ({
      label: `${m.role}: ${m.text.slice(0, 100)}`, description: `${s.agent} · ${m.message_id}`,
      ref: { session_id: s.session_id, message_id: m.message_id },
      picked: group ? group.message_refs.some(r => r.session_id === s.session_id && r.message_id === m.message_id) : true
    }))), { canPickMany: true, title: 'Related chat for this feature (the full selected source sessions will also be saved)' });
    if (!refs) return;
    const chosen = await this.pickAnchors(anchors, group?.anchor_indices ?? anchors.map((_, i) => i)); if (!chosen) return;
    const pending = await this.local<{ feature_id: string; contribution_ids: string[]; handoff_id: string }[]>('continuations', []);
    const inherited = pending.find(p => p.feature_id === feature!.feature_id);
    const parents = await vscode.window.showQuickPick(this.index.contributions.filter(c => c.feature_id === feature!.feature_id).map(c => ({
      label: `${this.index.profiles.find(p => p.user_id === c.author_id)?.display_name ?? c.author_id}: ${c.summary.goal}`,
      description: c.contribution_id, contribution: c, picked: inherited?.contribution_ids.includes(c.contribution_id) ?? false
    })), { title: 'Choose actual continuation parents (leave empty for independent work)', canPickMany: true });
    if (!parents) return;
    const changes = await vscode.window.showInputBox({ title: 'What did you add in this contribution?', value: group?.summary ? (JSON.parse(group.summary) as Contribution['summary']).changes : undefined });
    if (changes === undefined) return;
    const c: Contribution = {
      schema_version: 1, kind: 'contribution', contribution_id: id(), feature_id: feature.feature_id, author_id: profile.user_id,
      parent_contribution_ids: parents.map(p => p.contribution.contribution_id), ...(inherited ? { handoff_id: inherited.handoff_id } : {}),
      session_refs: sources.map(s => s.session_id), message_refs: refs.map(r => r.ref),
      base_revision: snapshot.base, staged_fingerprint: snapshot.fingerprint, code_anchors: chosen.map(i => anchors[i]!),
      created_at: new Date().toISOString(), association_status: 'reviewed',
      summary: { ...(group?.summary ? JSON.parse(group.summary) as Contribution['summary'] : {
        goal: feature.description || feature.title, decisions: [], rejected: [], tests: [], remaining: []
      }), changes }
    };
    const reviewPath = `.agent/.local/reviews/${c.contribution_id}.json`;
    await this.store!.write(reviewPath, JSON.stringify({ contribution: c, sessions: sources }, null, 2) + '\n');
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(await this.store!.safePath(reviewPath)));
    await vscode.window.showTextDocument(doc);
    const approved = await vscode.window.showInformationMessage(
      'Review this JSON before sharing: edit summary fields, redact messages/tool details, or remove excluded text. Full selected sessions will be readable by repository members. Save when ready, then choose “Save reviewed history”.',
      'Save reviewed history', 'Cancel');
    if (approved !== 'Save reviewed history') return;
    if (doc.isDirty && !await doc.save()) throw new Error('Review file could not be saved');
    const reviewed = JSON.parse(await this.store!.read(reviewPath)) as { contribution: unknown; sessions: unknown[] };
    const contribution = contributionSchema.parse(reviewed.contribution);
    if (contribution.contribution_id !== c.contribution_id || contribution.feature_id !== c.feature_id || contribution.base_revision !== c.base_revision ||
      contribution.staged_fingerprint !== c.staged_fingerprint) throw new Error('Do not change contribution identity or revision fields in the review');
    const sessions = reviewed.sessions.map(s => sessionSchema.parse(s));
    sessions.forEach(s => s.messages.forEach(m => { m.fingerprint = fingerprint(m.text); }));
    await new HistoryWorkflow(this.store!, this.git!).prepare(contribution, sessions, profile);
    await this.refresh();
    void vscode.window.showInformationMessage('Contribution prepared and its reviewed history staged. Prepare another feature or run Junto: Commit with Feature History.');
  }
  private async commit(): Promise<void> {
    const workflow = new HistoryWorkflow(this.store!, this.git!);
    const state = await workflow.prepared();
    if (!state) { await this.prepare(); if (!await workflow.prepared()) return; }
    const message = await vscode.window.showInputBox({ title: 'Commit staged code with Junto history', prompt: 'Only the current Git index is committed. Existing hooks run normally.' });
    if (!message?.trim()) return;
    const sha = await workflow.commit(message); await this.refresh();
    void vscode.window.showInformationMessage(`History included in local commit ${sha.slice(0, 8)}. Push through your usual Git workflow.`);
  }
  private async discard(): Promise<void> {
    const answer = await vscode.window.showWarningMessage('Unstage and archive the generated, uncommitted contribution records? Code staging and reviewed source sessions are retained.', { modal: true }, 'Discard prepared contributions');
    if (!answer) return;
    await new HistoryWorkflow(this.store!, this.git!).discard(); await this.refresh();
  }
  private async configureProvider(): Promise<void> {
    const model = await vscode.window.showInputBox({ title: 'Optional OpenAI summary provider', prompt: 'Enter a model available to your API account that supports Structured Outputs. No model call is made here.', value: vscode.workspace.getConfiguration('junto.provider').get('model', '') });
    if (!model?.trim()) return;
    const key = await vscode.window.showInputBox({ title: 'OpenAI API key', prompt: 'Stored only in VS Code SecretStorage. Leave blank to keep the existing key.', password: true });
    if (key === undefined) return;
    if (key) await this.context.secrets.store('junto.openaiKey', key);
    await vscode.workspace.getConfiguration('junto.provider').update('model', model, vscode.ConfigurationTarget.Global);
    void vscode.window.showInformationMessage('Summary provider configured. Use Review Feature Groups for an explicit, previewed data selection.');
  }
  private async openCard(featureId?: string): Promise<void> {
    const feature = await this.feature(featureId); if (!feature) return;
    const index = this.index; const current = new Set(this.current);
    const panel = vscode.window.createWebviewPanel('junto.feature', `Junto · ${feature.title}`, vscode.ViewColumn.Beside, { enableScripts: true, localResourceRoots: [] });
    panel.webview.html = cardHtml(feature, index, current);
    const cs = index.contributions.filter(c => c.feature_id === feature.feature_id);
    const sessions = [...new Set(cs.flatMap(c => c.session_refs))];
    const listener = panel.webview.onDidReceiveMessage(async (message: unknown) => {
      try {
        if (!message || typeof message !== 'object') return;
        const m = message as { action?: string; index?: number; contribution?: number };
        if (['codex', 'claude', 'copy', 'terminal'].includes(m.action ?? '')) {
          const cmd = { codex: 'continueCodex', claude: 'continueClaude', copy: 'copyContext', terminal: 'copyCommand' }[m.action as 'codex'];
          await vscode.commands.executeCommand(`junto.${cmd}`, feature.feature_id);
        }
        if (m.action === 'session' && Number.isInteger(m.index)) {
          const s = index.sessions.find(s => s.session_id === sessions[m.index!]);
          if (s) await vscode.window.showTextDocument(vscode.Uri.file(await this.store!.safePath(sessionPath(s))), { preview: true });
        }
        if (m.action === 'code' && Number.isInteger(m.index) && Number.isInteger(m.contribution)) {
          const anchor = cs[m.contribution!]?.code_anchors[m.index!]; if (anchor) await this.openAnchor(anchor);
        }
      } catch (e) { void vscode.window.showErrorMessage(`Junto: ${String(e)}`); }
    });
    panel.onDidDispose(() => listener.dispose());
  }
  private async openAnchor(anchor: Anchor): Promise<void> {
    try {
      const file = await this.store!.safePath(anchor.path);
      const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
      const mapped = mapAnchor(anchor, doc.getText());
      if (mapped.state === 'exact' || mapped.state === 'moved') {
        const editor = await vscode.window.showTextDocument(doc);
        editor.selection = new vscode.Selection(mapped.start - 1, 0, mapped.end - 1, doc.lineAt(mapped.end - 1).text.length);
        editor.revealRange(editor.selection); return;
      }
    } catch { /* Missing/renamed files retain their historical ranges. */ }
    let text = anchor.content;
    if (vscode.workspace.isTrusted && /^[a-f0-9]{40,64}$/.test(anchor.blob)) {
      try { text = await this.git!.git(['cat-file', 'blob', anchor.blob]); } catch { /* Staged blob may not survive a clone after squash. */ }
    }
    const uri = vscode.Uri.from({ scheme: 'junto-history', path: `/${id()}/${path.basename(anchor.path)}` });
    this.historicalDocuments.set(uri.toString(), text);
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri));
    void vscode.window.showInformationMessage('Historical code range. Current code is deleted, missing, or cannot be mapped uniquely.');
  }
  private async continueFeature(target: Target, featureId?: string, mode?: 'copy' | 'terminal'): Promise<void> {
    const feature = await this.feature(featureId); if (!feature) return;
    const selected = await vscode.window.showQuickPick(this.index.contributions.filter(c => c.feature_id === feature.feature_id).map(c => ({
      label: `${this.index.profiles.find(p => p.user_id === c.author_id)?.display_name ?? c.author_id}: ${c.summary.goal}`,
      description: `${c.contribution_id} · ${this.current.has(c.contribution_id) ? 'in HEAD' : 'absent from HEAD'}`,
      picked: this.current.has(c.contribution_id), contribution: c
    })), { title: 'Choose contributions to continue from', canPickMany: true });
    if (!selected?.length) return;
    if (selected.some(s => !this.current.has(s.contribution.contribution_id))) {
      void vscode.window.showWarningMessage('Selected history is absent from HEAD. Commit prepared work, switch/pull/merge the source branch, or choose contributions in the current checkout.'); return;
    }
    const scope = await vscode.window.showQuickPick([
      { label: 'Summary only', value: 'summary' as Scope }, { label: 'Summary + related chat', value: 'related' as Scope },
      { label: 'Summary + full available sessions', value: 'full' as Scope }
    ], { title: 'Choose context scope' });
    if (!scope) return;
    if (mode === 'terminal') {
      const agent = await vscode.window.showQuickPick(['codex', 'claude'], { title: 'Terminal destination' });
      if (!agent) return; target = agent as Target;
    }
    const task = await vscode.window.showInputBox({ title: 'Next task', prompt: 'Optional. Leave blank to ask the agent what to change next.' });
    if (task === undefined) return;
    // Check that selected historical ranges are still present before calling them a baseline.
    let uncertain = 0;
    for (const c of selected.map(s => s.contribution)) for (const a of c.code_anchors) {
      if (a.kind === 'deleted') continue;
      try {
        const mapped = mapAnchor(a, await this.store!.read(a.path));
        if (mapped.state === 'historical' || mapped.state === 'unresolved') uncertain++;
      } catch { uncertain++; }
    }
    if (uncertain) {
      const accept = await vscode.window.showWarningMessage(`${uncertain} selected code range(s) no longer match the checkout. Earlier work may have been superseded. Export as historical context and require the agent to inspect the current code?`, { modal: true }, 'Use as historical context');
      if (!accept) return;
    }
    const handoff = buildHandoff(this.index, feature, selected.map(s => s.contribution), scope.value, target,
      (uncertain ? 'Baseline warning: some selected historical code is absent or superseded. Inspect the checkout before making changes.\n\n' : '') + task);
    await this.store!.write(handoff.file, handoff.text);
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(await this.store!.safePath(handoff.file)));
    await vscode.window.showTextDocument(doc);
    const approved = await vscode.window.showInformationMessage(`Context preview: ${(handoff.bytes / 1024).toFixed(1)} KB · ~${handoff.estimated_tokens.toLocaleString()} tokens. Full selection preserved in a local ignored file. Review, then continue.`, 'Use this context', 'Cancel');
    if (approved !== 'Use this context') return;
    if (doc.isDirty && !await doc.save()) throw new Error('Context preview could not be saved');
    const prompt = await this.store!.read(handoff.file);
    const pending = await this.local<{ feature_id: string; contribution_ids: string[]; handoff_id: string }[]>('continuations', []);
    await this.saveLocal('continuations', [...pending.filter(p => p.feature_id !== feature.feature_id), {
      feature_id: feature.feature_id, contribution_ids: handoff.contribution_ids, handoff_id: handoff.handoff_id
    }]);
    const shell = vscode.workspace.getConfiguration('junto').get<Shell>('shell', 'bash');
    if (mode === 'terminal') {
      await vscode.env.clipboard.writeText(terminalCommand(this.root, handoff, shell));
      void vscode.window.showInformationMessage(`Terminal command copied. ${await cliAvailable(target) ? 'CLI found; authentication is not checked.' : 'CLI missing: install and sign in before running it.'} The local handoff and repository are required.`); return;
    }
    if (mode === 'copy') { await vscode.env.clipboard.writeText(prompt); void vscode.window.showInformationMessage('Selected context copied, including its text. Paste it into your agent conversation.'); return; }
    const result = await deliverContext({
      installed: extensionId => {
        const ext = vscode.extensions.getExtension(extensionId); if (!ext) return undefined;
        const pkg = ext.packageJSON as { version: string; contributes?: { viewsContainers?: Record<string, { id: string }[]> } };
        return { version: pkg.version, viewContainers: Object.values(pkg.contributes?.viewsContainers ?? {}).flat().map(c => c.id) };
      },
      commands: () => Promise.resolve(vscode.commands.getCommands(true)),
      execute: command => Promise.resolve(vscode.commands.executeCommand(command)),
      copy: text => Promise.resolve(vscode.env.clipboard.writeText(text))
    }, target, prompt);
    const available = await cliAvailable(target);
    const choice = await vscode.window.showInformationMessage(
      `${result.state === 'panel-opened-context-copied' ? 'Agent panel opened. ' : ''}Context copied; paste required. ${result.installed ? 'Choose a new chat or append deliberately; existing drafts are preserved.' : available ? 'CLI found; sign-in is not checked.' : 'Extension and CLI missing. Install your chosen agent and sign in.'}`,
      'Copy terminal command', 'Installation guidance');
    if (choice === 'Copy terminal command') await vscode.env.clipboard.writeText(terminalCommand(this.root, handoff, shell));
    if (choice === 'Installation guidance') await vscode.env.openExternal(vscode.Uri.parse(target === 'codex' ? 'https://developers.openai.com/codex/ide/' : 'https://code.claude.com/docs/en/vs-code'));
  }
  dispose(): void {
    this.disposed = true; this.captureChanged.dispose(); clearTimeout(this.captureTimer); this.capture?.dispose();
    this.subscriptions.forEach(d => d.dispose()); this.tree.dispose(); this.markers.dispose(); this.captureMarkers.dispose(); this.status.dispose(); this.output.dispose();
  }
}
export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const junto = new Junto(context); context.subscriptions.push(junto);
  try { await junto.activate(); } catch (e) { void vscode.window.showWarningMessage(`Junto: ${e instanceof Error ? e.message : String(e)}`); }
}
export function deactivate(): void { /* Disposables are owned by the extension context. */ }
