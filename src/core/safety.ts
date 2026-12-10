import * as fs from 'node:fs';
import * as path from 'node:path';

/**
 * Resolves `rel` inside `root` and throws if the result escapes it (.., absolute paths, or symlinks
 * pointing outside). All file access done on behalf of the AI goes through this.
 */
export function resolveInside(root: string, rel: string): string {
  const rootReal = fs.realpathSync(root);
  const target = path.resolve(rootReal, rel);
  const within = (p: string) => p === rootReal || p.startsWith(rootReal + path.sep);
  if (!within(target)) throw new Error(`Acesso negado: "${rel}" está fora da pasta do projeto.`);
  // Resolve the deepest existing ancestor to catch symlink escapes for not-yet-created files.
  let probe = target;
  while (!fs.existsSync(probe)) {
    const parent = path.dirname(probe);
    if (parent === probe) break;
    probe = parent;
  }
  if (fs.existsSync(probe) && !within(fs.realpathSync(probe))) {
    throw new Error(`Acesso negado: "${rel}" aponta para fora da pasta do projeto.`);
  }
  return target;
}

const SENSITIVE_NAMES = [/^\.env(\..*)?$/i, /^id_(rsa|ed25519|ecdsa|dsa)(\.pub)?$/i, /\.(pem|key|pfx|p12|kdbx)$/i, /^credentials(\.json)?$/i, /^\.npmrc$/i, /^\.netrc$/i];

export function isSensitiveFile(file: string): boolean {
  const base = path.basename(file);
  return SENSITIVE_NAMES.some((re) => re.test(base));
}

const SECRET_PATTERNS: [RegExp, string][] = [
  [/sk-ant-[A-Za-z0-9_\-]{20,}/g, '[CHAVE-ANTHROPIC-OCULTA]'],
  [/sk-(?:proj-)?[A-Za-z0-9_\-]{32,}/g, '[CHAVE-OPENAI-OCULTA]'],
  [/AIza[0-9A-Za-z_\-]{35}/g, '[CHAVE-GOOGLE-OCULTA]'],
  [/gh[pousr]_[A-Za-z0-9]{36,}/g, '[TOKEN-GITHUB-OCULTO]'],
  [/AKIA[0-9A-Z]{16}/g, '[CHAVE-AWS-OCULTA]'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[CHAVE-PRIVADA-OCULTA]'],
  [/((?:password|passwd|senha|secret|token|api[_-]?key)\s*[:=]\s*)(["']?)[^\s"',;]{6,}\2/gi, '$1[OCULTO]'],
];

/** Removes things that look like credentials before text is sent to a model or written to logs. */
export function redactSecrets(text: string): string {
  return SECRET_PATTERNS.reduce((acc, [re, repl]) => acc.replace(re, repl), text);
}

export type CommandVerdict =
  | { level: 'blocked'; reason: string }
  | { level: 'approval'; reason: string }
  | { level: 'safe'; reason: string };

const BLOCKED: [RegExp, string][] = [
  [/\brm\s+(-[a-z]*r[a-z]*f|-[a-z]*f[a-z]*r)\b/i, 'remoção recursiva forçada (rm -rf)'],
  [/\brm\s+-[a-z]*r[a-z]*\s+(\/|~|\$HOME|\*)/i, 'remoção recursiva em local amplo'],
  [/\b(del|erase)\b[^\n]*\/[sq]\b/i, 'exclusão em massa (del /s)'],
  [/\brd\b[^\n]*\/s\b|\brmdir\b[^\n]*\/s\b/i, 'remoção recursiva de pastas (rd /s)'],
  [/Remove-Item\b[^\n]*-Recurse/i, 'Remove-Item -Recurse'],
  [/\bformat\s+[a-z]:/i, 'formatação de disco'],
  [/\b(diskpart|mkfs(\.\w+)?|fdisk|dd\s+if=)/i, 'operação de disco de baixo nível'],
  [/\b(shutdown|reboot|halt|poweroff)\b/i, 'desligar/reiniciar o computador'],
  [/\breg\s+(add|delete|import)\b|\bRemove-ItemProperty\b|\bSet-ItemProperty\b[^\n]*HK/i, 'alteração do registro do Windows'],
  [/\b(net\s+user|net\s+localgroup|icacls|takeown|chmod\s+-R\s+777|chown\s+-R)\b/i, 'alteração de usuários/permissões do sistema'],
  [/\b(curl|wget|iwr|Invoke-WebRequest|irm|Invoke-RestMethod)\b[^\n|]*\|\s*(sh|bash|zsh|iex|Invoke-Expression|python\d?|node|powershell|pwsh)\b/i, 'baixar e executar script remoto'],
  [/\b(iex|Invoke-Expression)\b/i, 'execução dinâmica de texto (Invoke-Expression)'],
  [/:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/, 'fork bomb'],
  [/\b(git\s+push\s+[^\n]*--force|git\s+reset\s+--hard|git\s+clean\s+-[a-z]*f)/i, 'operação Git destrutiva'],
  [/(>|>>)\s*\/?(etc|boot|windows|system32)/i, 'escrita em diretório do sistema'],
];

const SAFE_PREFIXES: RegExp[] = [
  /^(python3?|py)\s+-m\s+(pytest|unittest|compileall|py_compile|mypy|ruff|flake8|black\s+--check)\b/i,
  /^(python3?|py)\s+[\w./\\-]+\.py(\s|$)/i,
  /^pytest\b/i,
  /^node\s+[\w./\\-]+\.(c|m)?js(\s|$)/i,
  /^npm\s+(test|run\s+(test|lint|build|typecheck|check))\b/i,
  /^npx\s+(--no-install\s+)?(tsc|vitest|jest|eslint)\b/i,
  /^(tsc|vitest|jest|eslint)\b/i,
  /^dotnet\s+(build|test)\b/i,
  /^cargo\s+(build|test|check|clippy|fmt\s+--check)\b/i,
  /^go\s+(build|test|vet)\b/i,
  /^(gcc|g\+\+|clang|clang\+\+|javac)\b/i,
  /^(mvn|gradle)\s+(test|compile|build)\b/i,
  /^git\s+(status|diff|log|show|branch)\b/i,
];

/**
 * Classifies a shell command. This is a policy filter (defense in depth), not an OS sandbox: it
 * blocks known-destructive patterns, auto-approves a short allow-list of build/test commands, and
 * sends everything else to the user for explicit approval.
 */
export function classifyCommand(command: string): CommandVerdict {
  const cmd = command.trim();
  if (!cmd) return { level: 'blocked', reason: 'comando vazio' };
  for (const [re, reason] of BLOCKED) {
    if (re.test(cmd)) return { level: 'blocked', reason };
  }
  // Chained/redirected commands are never auto-approved, even if the first part is allow-listed.
  const chained = /[;&|`]|\$\(|>>?|<\(/.test(cmd);
  if (!chained && SAFE_PREFIXES.some((re) => re.test(cmd))) {
    return { level: 'safe', reason: 'comando de teste/compilação conhecido' };
  }
  const installs = /\b(npm|pnpm|yarn)\s+(i|install|add)\b|\bpip3?\s+install\b|\bwinget\b|\bchoco\b|\bapt(-get)?\b|\bcargo\s+install\b|\bgo\s+install\b/i;
  if (installs.test(cmd)) return { level: 'approval', reason: 'instala pacotes no computador' };
  if (chained) return { level: 'approval', reason: 'combina vários comandos ou redireciona saída' };
  return { level: 'approval', reason: 'comando fora da lista de comandos seguros' };
}

/** Environment passed to child processes: drops anything that looks like a credential. */
export function scrubbedEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(env)) {
    if (/(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|AUTH)/i.test(k)) continue;
    out[k] = v;
  }
  return out;
}
