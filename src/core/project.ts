import * as fs from 'node:fs';
import * as path from 'node:path';
import { isSensitiveFile, resolveInside } from './safety';

export interface TreeNode {
  name: string;
  path: string; // relative to project root, forward slashes
  type: 'file' | 'dir';
  children?: TreeNode[];
}

export interface SearchHit {
  path: string;
  line: number;
  text: string;
}

export interface BackupEntry {
  id: string;
  file: string;
  at: number;
}

const IGNORED_DIRS = new Set(['node_modules', '.git', '.forge', 'dist', 'build', '__pycache__', '.venv', 'venv', 'target', 'bin', 'obj', '.idea', '.vs']);
const MAX_FILE_BYTES = 1_500_000;

const toPosix = (p: string) => p.split(path.sep).join('/');

function looksBinary(buf: Buffer): boolean {
  const n = Math.min(buf.length, 4096);
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true;
  return false;
}

/** All operations are confined to `root`. Writes snapshot the previous content first. */
export class Project {
  readonly root: string;
  private readonly backupDir: string;

  constructor(root: string) {
    this.root = fs.realpathSync(root);
    this.backupDir = path.join(this.root, '.forge', 'backups');
  }

  get name(): string {
    return path.basename(this.root);
  }

  tree(maxDepth = 6, maxEntries = 5000): TreeNode[] {
    let count = 0;
    const walk = (dir: string, depth: number): TreeNode[] => {
      if (depth > maxDepth || count > maxEntries) return [];
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return [];
      }
      entries.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
      const out: TreeNode[] = [];
      for (const e of entries) {
        if (e.isSymbolicLink()) continue;
        if (e.isDirectory() && IGNORED_DIRS.has(e.name)) continue;
        count++;
        const full = path.join(dir, e.name);
        const rel = toPosix(path.relative(this.root, full));
        if (e.isDirectory()) out.push({ name: e.name, path: rel, type: 'dir', children: walk(full, depth + 1) });
        else out.push({ name: e.name, path: rel, type: 'file' });
      }
      return out;
    };
    return walk(this.root, 0);
  }

  readFile(rel: string): string {
    const full = resolveInside(this.root, rel);
    const st = fs.statSync(full);
    if (!st.isFile()) throw new Error(`"${rel}" não é um arquivo.`);
    if (st.size > MAX_FILE_BYTES) throw new Error(`"${rel}" é grande demais para abrir (${Math.round(st.size / 1024)} KB).`);
    const buf = fs.readFileSync(full);
    if (looksBinary(buf)) throw new Error(`"${rel}" parece ser um arquivo binário.`);
    return buf.toString('utf8');
  }

  /** True when the file may be sent to a model as context (not a secrets file). */
  canShareWithModel(rel: string): boolean {
    return !isSensitiveFile(rel);
  }

  writeFile(rel: string, content: string): void {
    const full = resolveInside(this.root, rel);
    if (fs.existsSync(full) && fs.statSync(full).isFile()) this.backup(rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    const tmp = full + '.forge-tmp';
    fs.writeFileSync(tmp, content, 'utf8');
    fs.renameSync(tmp, full);
  }

  /** Moves to a recoverable trash folder instead of deleting. */
  trash(rel: string): void {
    const full = resolveInside(this.root, rel);
    if (full === this.root) throw new Error('Não é possível remover a raiz do projeto.');
    const dest = path.join(this.root, '.forge', 'trash', `${Date.now()}-${toPosix(rel).replace(/\//g, '__')}`);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.renameSync(full, dest);
  }

  search(query: string, opts: { caseSensitive?: boolean; maxHits?: number } = {}): SearchHit[] {
    const maxHits = opts.maxHits ?? 200;
    const needle = opts.caseSensitive ? query : query.toLowerCase();
    const hits: SearchHit[] = [];
    if (!needle) return hits;
    const visit = (nodes: TreeNode[]) => {
      for (const n of nodes) {
        if (hits.length >= maxHits) return;
        if (n.type === 'dir') {
          visit(n.children ?? []);
          continue;
        }
        let text: string;
        try {
          text = this.readFile(n.path);
        } catch {
          continue;
        }
        const lines = text.split(/\r?\n/);
        for (let i = 0; i < lines.length && hits.length < maxHits; i++) {
          const hay = opts.caseSensitive ? lines[i] : lines[i].toLowerCase();
          if (hay.includes(needle)) hits.push({ path: n.path, line: i + 1, text: lines[i].trim().slice(0, 200) });
        }
      }
    };
    visit(this.tree());
    return hits;
  }

  // ---- version history ----------------------------------------------------
  private backup(rel: string): void {
    const full = resolveInside(this.root, rel);
    const id = `${Date.now()}`;
    const dest = path.join(this.backupDir, toPosix(rel).replace(/\//g, '__'), id);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(full, dest);
  }

  history(rel: string): BackupEntry[] {
    const dir = path.join(this.backupDir, toPosix(rel).replace(/\//g, '__'));
    if (!fs.existsSync(dir)) return [];
    return fs
      .readdirSync(dir)
      .map((id) => ({ id, file: rel, at: Number(id) }))
      .sort((a, b) => b.at - a.at);
  }

  readBackup(rel: string, id: string): string {
    if (!/^\d+$/.test(id)) throw new Error('Identificador de versão inválido.');
    return fs.readFileSync(path.join(this.backupDir, toPosix(rel).replace(/\//g, '__'), id), 'utf8');
  }

  /** Restores a previous version (the current content is itself backed up first). */
  restore(rel: string, id: string): void {
    this.writeFile(rel, this.readBackup(rel, id));
  }
}

/** Minimal line diff (LCS) used by the version-comparison view. */
export function diffLines(a: string, b: string): { type: 'same' | 'add' | 'del'; text: string }[] {
  const A = a.split('\n');
  const B = b.split('\n');
  const n = A.length;
  const m = B.length;
  if (n * m > 4_000_000) {
    return [...A.map((t) => ({ type: 'del' as const, text: t })), ...B.map((t) => ({ type: 'add' as const, text: t }))];
  }
  const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = A[i] === B[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const out: { type: 'same' | 'add' | 'del'; text: string }[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (A[i] === B[j]) {
      out.push({ type: 'same', text: A[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) out.push({ type: 'del', text: A[i++] });
    else out.push({ type: 'add', text: B[j++] });
  }
  while (i < n) out.push({ type: 'del', text: A[i++] });
  while (j < m) out.push({ type: 'add', text: B[j++] });
  return out;
}
