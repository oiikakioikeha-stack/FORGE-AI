import { basicSetup, EditorView } from 'codemirror';
import { EditorState, Extension } from '@codemirror/state';
import { keymap } from '@codemirror/view';
import { indentWithTab } from '@codemirror/commands';
import { StreamLanguage } from '@codemirror/language';
import { oneDark } from '@codemirror/theme-one-dark';
import { javascript } from '@codemirror/lang-javascript';
import { python } from '@codemirror/lang-python';
import { html } from '@codemirror/lang-html';
import { css } from '@codemirror/lang-css';
import { json } from '@codemirror/lang-json';
import { java } from '@codemirror/lang-java';
import { cpp } from '@codemirror/lang-cpp';
import { rust } from '@codemirror/lang-rust';
import { sql } from '@codemirror/lang-sql';
import { php } from '@codemirror/lang-php';
import { markdown } from '@codemirror/lang-markdown';
import { lua } from '@codemirror/legacy-modes/mode/lua';
import { go } from '@codemirror/legacy-modes/mode/go';
import { powerShell } from '@codemirror/legacy-modes/mode/powershell';
import { shell } from '@codemirror/legacy-modes/mode/shell';
import { csharp } from '@codemirror/legacy-modes/mode/clike';

function languageFor(file: string): Extension {
  const ext = file.toLowerCase().split('.').pop() ?? '';
  switch (ext) {
    case 'js': case 'mjs': case 'cjs': case 'jsx': return javascript({ jsx: true });
    case 'ts': case 'tsx': return javascript({ typescript: true, jsx: true });
    case 'py': case 'pyw': return python();
    case 'html': case 'htm': return html();
    case 'css': return css();
    case 'json': return json();
    case 'java': return java();
    case 'c': case 'h': case 'cpp': case 'cc': case 'hpp': case 'cxx': return cpp();
    case 'rs': return rust();
    case 'sql': return sql();
    case 'php': return php();
    case 'md': return markdown();
    case 'lua': return StreamLanguage.define(lua);
    case 'go': return StreamLanguage.define(go);
    case 'ps1': case 'psm1': return StreamLanguage.define(powerShell);
    case 'sh': case 'bash': return StreamLanguage.define(shell);
    case 'cs': return StreamLanguage.define(csharp);
    default: return [];
  }
}

export interface Tab {
  path: string;
  state: EditorState;
  saved: string; // content on disk as last read/written
}

export class CodeEditor {
  private view: EditorView;
  private tabs = new Map<string, Tab>();
  current: string | null = null;
  onChange: () => void = () => {};
  onSave: (path: string) => void = () => {};

  constructor(private host: HTMLElement, private fontSize: () => number) {
    this.view = new EditorView({ parent: host, state: this.makeState('', '') });
  }

  private theme(): Extension {
    return EditorView.theme({
      '&': { fontSize: `${this.fontSize()}px`, backgroundColor: '#121418' },
      '.cm-gutters': { backgroundColor: '#121418', borderRight: '1px solid #2a2f39' },
      '.cm-content': { fontFamily: '"Cascadia Code","JetBrains Mono",Consolas,monospace' },
    });
  }

  private makeState(path: string, doc: string): EditorState {
    return EditorState.create({
      doc,
      extensions: [
        basicSetup,
        oneDark,
        this.theme(),
        languageFor(path),
        keymap.of([
          indentWithTab,
          { key: 'Mod-s', preventDefault: true, run: () => { if (this.current) this.onSave(this.current); return true; } },
        ]),
        EditorView.updateListener.of((u) => {
          if (u.docChanged) this.onChange();
        }),
      ],
    });
  }

  open(path: string, content: string): void {
    this.stash();
    let tab = this.tabs.get(path);
    if (!tab) {
      tab = { path, state: this.makeState(path, content), saved: content };
      this.tabs.set(path, tab);
    }
    this.current = path;
    this.view.setState(tab.state);
  }

  private stash(): void {
    if (!this.current) return;
    const t = this.tabs.get(this.current);
    if (t) t.state = this.view.state;
  }

  switchTo(path: string): void {
    if (!this.tabs.has(path)) return;
    this.stash();
    this.current = path;
    this.view.setState(this.tabs.get(path)!.state);
    this.view.focus();
  }

  close(path: string): string | null {
    this.stash();
    this.tabs.delete(path);
    if (this.current === path) {
      const next = [...this.tabs.keys()].pop() ?? null;
      this.current = next;
      if (next) this.view.setState(this.tabs.get(next)!.state);
      else this.view.setState(this.makeState('', ''));
    }
    return this.current;
  }

  paths(): string[] {
    return [...this.tabs.keys()];
  }

  text(path = this.current): string {
    if (!path) return '';
    if (path === this.current) return this.view.state.doc.toString();
    return this.tabs.get(path)?.state.doc.toString() ?? '';
  }

  isDirty(path: string): boolean {
    const t = this.tabs.get(path);
    return !!t && this.text(path) !== t.saved;
  }

  markSaved(path: string, content: string): void {
    const t = this.tabs.get(path);
    if (t) t.saved = content;
  }

  /** Replaces the document of an open tab (used after restore / external change). */
  replace(path: string, content: string): void {
    const t = this.tabs.get(path);
    if (!t) return;
    t.saved = content;
    if (path === this.current) this.view.dispatch({ changes: { from: 0, to: this.view.state.doc.length, insert: content } });
    else t.state = this.makeState(path, content);
  }

  goTo(line: number): void {
    const doc = this.view.state.doc;
    const ln = doc.line(Math.max(1, Math.min(line, doc.lines)));
    this.view.dispatch({ selection: { anchor: ln.from }, effects: EditorView.scrollIntoView(ln.from, { y: 'center' }) });
    this.view.focus();
  }
}
