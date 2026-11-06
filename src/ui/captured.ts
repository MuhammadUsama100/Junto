import * as vscode from 'vscode';
import * as path from 'node:path';
import { CapturedSession } from '../capture/service';
import { matchEdit } from '../capture/edits';
export class CaptureDecorations implements vscode.CodeLensProvider, vscode.Disposable {
  private event = new vscode.EventEmitter<void>();
  readonly onDidChangeCodeLenses = this.event.event;
  private captures: CapturedSession[] = [];
  private root = '';
  private pending?: ReturnType<typeof setTimeout>;
  private decoration = vscode.window.createTextEditorDecorationType({
    isWholeLine: true, overviewRulerColor: new vscode.ThemeColor('charts.purple'),
    borderColor: new vscode.ThemeColor('charts.purple'), borderStyle: 'solid', borderWidth: '0 0 0 2px'
  });
  update(root: string, captures: CapturedSession[]): void { this.root = root; this.captures = captures; this.render(); }
  scheduleRender(): void { clearTimeout(this.pending); this.pending = setTimeout(() => this.render(), 200); }
  provideCodeLenses(document: vscode.TextDocument): vscode.CodeLens[] {
    if (document.uri.scheme !== 'file') return [];
    const relative = path.relative(this.root, document.uri.fsPath).split(path.sep).join('/');
    const content = document.getText();
    return this.captures.flatMap(c => {
      const edits = c.edits.filter(h => h.path === relative);
      if (!edits.length) return [];
      const matches = edits.flatMap(h => { const m = matchEdit(h, content); return m ? [m] : []; });
      const line = matches.length ? Math.min(...matches.map(m => m.start)) - 1 : 0;
      return [new vscode.CodeLens(new vscode.Range(line, 0, line, 0), {
        command: 'junto.openCaptured',
        title: `Junto · ${c.session.agent} · ${c.title} · Local chat${matches.length ? '' : ' (historical edit; range unavailable)'}`,
        arguments: [c.key]
      })];
    });
  }
  render(): void {
    for (const editor of vscode.window.visibleTextEditors) {
      if (editor.document.uri.scheme !== 'file') continue;
      const relative = path.relative(this.root, editor.document.uri.fsPath).split(path.sep).join('/');
      const content = editor.document.getText();
      const options: vscode.DecorationOptions[] = [];
      for (const capture of this.captures) for (const edit of capture.edits.filter(h => h.path === relative)) {
        const match = matchEdit(edit, content); if (!match) continue;
        const hover = new vscode.MarkdownString();
        hover.appendText(`${capture.session.agent} · local conversation · matching edit text\n\n`);
        hover.appendMarkdown(`[Open captured chat](command:junto.openCaptured?${encodeURIComponent(JSON.stringify([capture.key]))})`);
        hover.isTrusted = { enabledCommands: ['junto.openCaptured'] };
        options.push({ range: new vscode.Range(match.start - 1, 0, match.end - 1, 0), hoverMessage: hover });
      }
      editor.setDecorations(this.decoration, options);
    }
    this.event.fire();
  }
  dispose(): void { clearTimeout(this.pending); this.decoration.dispose(); this.event.dispose(); }
}
