import { DatabaseSync } from 'node:sqlite';
import * as fs from 'node:fs';
import * as path from 'node:path';

export interface ConversationRow {
  id: number;
  project: string;
  title: string;
  created_at: number;
  updated_at: number;
}

export interface MessageRow {
  id: number;
  conversation_id: number;
  role: 'user' | 'assistant' | 'system';
  content: string;
  model: string | null;
  created_at: number;
  /** Como a resposta terminou: "stop" (normal), "length" (cortada pelo limite) ou "cancelled" (interrompida). */
  finish: string | null;
}

export interface NoteRow {
  id: number;
  project: string;
  text: string;
  created_at: number;
}

/**
 * Local SQLite store. Every table carries a `project` key and every query filters on it, so one
 * project's conversations and knowledge are never returned for another.
 */
export class Store {
  private db: DatabaseSync;

  constructor(file: string) {
    if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS conversations(
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project TEXT NOT NULL,
        title TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_conv_project ON conversations(project, updated_at DESC);
      CREATE TABLE IF NOT EXISTS messages(
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        model TEXT,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_msg_conv ON messages(conversation_id, id);
      CREATE TABLE IF NOT EXISTS notes(
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project TEXT NOT NULL,
        text TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_notes_project ON notes(project);
      CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
    `);
    this.db.exec('PRAGMA foreign_keys = ON;');
    // Bancos criados pela versão 0.1 não têm a coluna "finish".
    const cols = this.db.prepare('PRAGMA table_info(messages)').all() as unknown as { name: string }[];
    if (!cols.some((c) => c.name === 'finish')) this.db.exec('ALTER TABLE messages ADD COLUMN finish TEXT');
  }

  close(): void {
    this.db.close();
  }

  // ---- conversations -------------------------------------------------------
  createConversation(project: string, title: string): number {
    const now = Date.now();
    const r = this.db
      .prepare('INSERT INTO conversations(project,title,created_at,updated_at) VALUES(?,?,?,?)')
      .run(project, title, now, now);
    return Number(r.lastInsertRowid);
  }

  listConversations(project: string): ConversationRow[] {
    return this.db
      .prepare('SELECT * FROM conversations WHERE project = ? ORDER BY updated_at DESC')
      .all(project) as unknown as ConversationRow[];
  }

  renameConversation(project: string, id: number, title: string): void {
    this.db.prepare('UPDATE conversations SET title = ? WHERE id = ? AND project = ?').run(title, id, project);
  }

  deleteConversation(project: string, id: number): void {
    this.db.prepare('DELETE FROM conversations WHERE id = ? AND project = ?').run(id, project);
  }

  addMessage(project: string, conversationId: number, role: MessageRow['role'], content: string, model?: string, finish?: string): number {
    const owns = this.db.prepare('SELECT 1 FROM conversations WHERE id = ? AND project = ?').get(conversationId, project);
    if (!owns) throw new Error('Conversa não pertence a este projeto.');
    const now = Date.now();
    const r = this.db
      .prepare('INSERT INTO messages(conversation_id,role,content,model,created_at,finish) VALUES(?,?,?,?,?,?)')
      .run(conversationId, role, content, model ?? null, now, finish ?? null);
    this.db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').run(now, conversationId);
    return Number(r.lastInsertRowid);
  }

  /** Troca o texto (e o motivo do fim) de uma mensagem existente, ex.: ao anexar a continuação de uma resposta cortada. */
  updateMessage(project: string, conversationId: number, messageId: number, content: string, finish?: string): void {
    const owns = this.db.prepare('SELECT 1 FROM conversations WHERE id = ? AND project = ?').get(conversationId, project);
    if (!owns) throw new Error('Conversa não pertence a este projeto.');
    this.db.prepare('UPDATE messages SET content = ?, finish = ? WHERE id = ? AND conversation_id = ?').run(content, finish ?? null, messageId, conversationId);
    this.db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').run(Date.now(), conversationId);
  }

  getMessages(project: string, conversationId: number): MessageRow[] {
    return this.db
      .prepare(
        `SELECT m.* FROM messages m JOIN conversations c ON c.id = m.conversation_id
         WHERE c.id = ? AND c.project = ? ORDER BY m.id`,
      )
      .all(conversationId, project) as unknown as MessageRow[];
  }

  // ---- per-project knowledge ---------------------------------------------
  addNote(project: string, text: string): number {
    const r = this.db.prepare('INSERT INTO notes(project,text,created_at) VALUES(?,?,?)').run(project, text, Date.now());
    return Number(r.lastInsertRowid);
  }

  listNotes(project: string): NoteRow[] {
    return this.db.prepare('SELECT * FROM notes WHERE project = ? ORDER BY id').all(project) as unknown as NoteRow[];
  }

  deleteNote(project: string, id: number): void {
    this.db.prepare('DELETE FROM notes WHERE id = ? AND project = ?').run(id, project);
  }

  /** Simple relevance: notes sharing the most words with the query, within the same project only. */
  relevantNotes(project: string, query: string, limit = 5): NoteRow[] {
    const words = new Set(query.toLowerCase().match(/[\p{L}\p{N}_]{3,}/gu) ?? []);
    if (!words.size) return [];
    return this.listNotes(project)
      .map((n) => ({ n, score: (n.text.toLowerCase().match(/[\p{L}\p{N}_]{3,}/gu) ?? []).filter((w) => words.has(w)).length }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map((x) => x.n);
  }

  // ---- settings ----------------------------------------------------------
  getSetting<T>(key: string, fallback: T): T {
    const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
    if (!row) return fallback;
    try {
      return JSON.parse(row.value) as T;
    } catch {
      return fallback;
    }
  }

  setSetting(key: string, value: unknown): void {
    this.db
      .prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, JSON.stringify(value));
  }

  // ---- user data control -------------------------------------------------
  exportAll(): unknown {
    return {
      exportedAt: new Date().toISOString(),
      conversations: this.db.prepare('SELECT * FROM conversations').all(),
      messages: this.db.prepare('SELECT * FROM messages').all(),
      notes: this.db.prepare('SELECT * FROM notes').all(),
    };
  }

  deleteAllData(): void {
    this.db.exec('DELETE FROM messages; DELETE FROM conversations; DELETE FROM notes;');
  }

  deleteProjectData(project: string): void {
    this.db.prepare('DELETE FROM conversations WHERE project = ?').run(project);
    this.db.prepare('DELETE FROM notes WHERE project = ?').run(project);
  }
}
