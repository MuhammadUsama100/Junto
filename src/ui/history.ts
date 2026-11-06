import * as vscode from 'vscode';
import * as path from 'node:path';
import { Feature, HistoryIndex } from '../domain/model';
import { mapAnchor } from '../mapping/anchors';
import { stripeSvg } from './marker';
import { CapturedSession } from '../capture/service';
export class HistoryTree implements vscode.TreeDataProvider<vscode.TreeItem> {
  private event = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.event.event;
  private index?: HistoryIndex;
  private captures: CapturedSession[] = [];
  private status = 'Starting capture…';
  updateCapture(captures: CapturedSession[], status: string): void { this.captures = captures; this.status = status; this.event.fire(); }
  update(index: HistoryIndex): void { this.index = index; this.event.fire(); }
  getTreeItem(element: vscode.TreeItem): vscode.TreeItem { return element; }
  getChildren(): vscode.TreeItem[] {
    const status = new vscode.TreeItem(this.status);
    status.iconPath = new vscode.ThemeIcon('pulse');
    status.command = { command: 'junto.diagnostics', title: 'Capture diagnostics' };
    const local = this.captures.map(c => {
      const item = new vscode.TreeItem(c.title);
      item.description = `${c.session.agent} · ${c.session.messages.length} messages · local`;
      item.tooltip = 'Captured automatically. Open to read the conversation or review it for shared history.';
      item.iconPath = new vscode.ThemeIcon('comment-discussion');
      item.command = { command: 'junto.openCaptured', title: 'Open captured conversation', arguments: [c.key] };
      return item;
    });
    const saved = this.index?.features.map(f => {
      const cs = this.index!.contributions.filter(c => c.feature_id === f.feature_id);
      const item = new vscode.TreeItem(f.title);
      item.description = `${cs.length} contributions · ${new Set(cs.map(c => c.author_id)).size} people`;
      item.tooltip = f.description; item.iconPath = new vscode.ThemeIcon('git-merge');
      item.command = { command: 'junto.open', title: 'Open feature history', arguments: [f.feature_id] };
      return item;
    }) ?? [];
    return [status, ...local, ...saved];
  }
  dispose(): void { this.event.dispose(); }
}
export class HistoryDecorations implements vscode.CodeLensProvider, vscode.Disposable {
  private types: vscode.TextEditorDecorationType[] = [];
  private event = new vscode.EventEmitter<void>();
  readonly onDidChangeCodeLenses = this.event.event;
  private root = '';
  private index?: HistoryIndex;
  private current = new Set<string>();
  private lenses = new Map<string, vscode.CodeLens[]>();
  setIndex(root: string, index: HistoryIndex, current: Set<string>): void {
    this.root = root; this.index = index; this.current = current; this.render();
  }
  render(): void {
    this.types.forEach(t => t.dispose()); this.types = []; this.lenses.clear();
    if (!this.index) return;
    for (const editor of vscode.window.visibleTextEditors) {
      if (editor.document.uri.scheme !== 'file') continue;
      const relative = path.relative(this.root, editor.document.uri.fsPath).split(path.sep).join('/');
      const text = editor.document.getText();
      const documentLenses: vscode.CodeLens[] = [];
      for (const feature of this.index.features) {
        const all = this.index.contributions.filter(c => c.feature_id === feature.feature_id && this.current.has(c.contribution_id));
        const users = [...new Set(all.map(c => c.author_id))];
        const colors = users.map(u => this.index!.profiles.find(p => p.user_id === u)?.color ?? '#8B8B8B');
        const ranges = all.flatMap(c => c.code_anchors.filter(a => a.path === relative).map(a => ({ anchor: a, contribution: c, mapping: mapAnchor(a, text) })))
          .filter(x => x.mapping.state === 'exact' || x.mapping.state === 'moved');
        if (!ranges.length) continue;
        const svg = stripeSvg(colors, vscode.workspace.getConfiguration('junto').get<number>('markerStripeLimit', 6));
        const decoration = vscode.window.createTextEditorDecorationType({
          gutterIconPath: vscode.Uri.parse(`data:image/svg+xml,${encodeURIComponent(svg)}`), gutterIconSize: 'contain',
          isWholeLine: true, rangeBehavior: vscode.DecorationRangeBehavior.ClosedClosed
        });
        this.types.push(decoration);
        const options: vscode.DecorationOptions[] = [];
        for (const { mapping, contribution, anchor } of ranges) {
          const hover = new vscode.MarkdownString();
          hover.appendText(`${feature.title} · ${users.length} contributors\n\nRange: ${this.index.profiles.find(p => p.user_id === contribution.author_id)?.display_name ?? contribution.author_id} · ${anchor.evidence} association · ${mapping.state}\n\n`);
          hover.appendMarkdown(`[Open feature history](command:junto.open?${encodeURIComponent(JSON.stringify([feature.feature_id]))})`);
          hover.isTrusted = { enabledCommands: ['junto.open'] };
          for (let line = mapping.start - 1; line < Math.min(mapping.end, editor.document.lineCount); line++)
            options.push({ range: new vscode.Range(line, 0, line, 0), hoverMessage: hover });
        }
        editor.setDecorations(decoration, options);
        const first = Math.min(...ranges.map(r => r.mapping.start)) - 1;
        documentLenses.push(new vscode.CodeLens(new vscode.Range(first, 0, first, 0), this.command(feature, users.length)));
      }
      this.lenses.set(editor.document.uri.toString(), documentLenses);
    }
    this.event.fire();
  }
  private command(feature: Feature, count: number): vscode.Command {
    return { command: 'junto.open', title: `Junto · ${feature.title} · ${count} contributor${count === 1 ? '' : 's'} · Open history`, arguments: [feature.feature_id] };
  }
  provideCodeLenses(document: vscode.TextDocument): vscode.CodeLens[] { return this.lenses.get(document.uri.toString()) ?? []; }
  dispose(): void { this.types.forEach(t => t.dispose()); this.event.dispose(); }
}
