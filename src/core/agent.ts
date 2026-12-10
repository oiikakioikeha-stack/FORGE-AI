import { ChatMessage } from './providers/types';
import { Project } from './project';
import { classifyCommand, redactSecrets } from './safety';
import { RunResult } from './runner';

/** Verification level, kept separate on purpose so a report never claims more than was done. */
export type Verification = 'gerado' | 'analisado' | 'testado';

export interface AgentSettings {
  /** Max rounds of "fix what failed / review again". Prevents endless loops. */
  maxReviewRounds: number;
  /** Ask the model to critique its own output once when nothing failed. */
  selfReview: boolean;
  /** Apply file writes without asking (a backup is always made first). */
  autoApplyWrites: boolean;
  /** Run allow-listed test/build commands without asking. */
  autoRunSafeCommands: boolean;
  commandTimeoutMs: number;
}

export const DEFAULT_AGENT_SETTINGS: AgentSettings = {
  maxReviewRounds: 4,
  selfReview: true,
  autoApplyWrites: false,
  autoRunSafeCommands: true,
  commandTimeoutMs: 120_000,
};

export type ApprovalRequest =
  | { kind: 'write'; path: string; content: string; isNew: boolean }
  | { kind: 'run'; command: string; reason: string };

export interface AgentDeps {
  project: Project;
  settings: AgentSettings;
  /** Sends the conversation to the selected model (with provider fallback handled outside). */
  chat: (messages: ChatMessage[], onToken?: (t: string) => void) => Promise<{ text: string; provider: string; model: string }>;
  run: (command: string, timeoutMs: number) => Promise<RunResult>;
  approve: (req: ApprovalRequest) => Promise<boolean>;
  onEvent?: (e: AgentEvent) => void;
  signal?: AbortSignal;
}

export type AgentEvent =
  | { type: 'status'; text: string }
  | { type: 'token'; text: string }
  | { type: 'file'; path: string; applied: boolean }
  | { type: 'command'; command: string; result?: RunResult; skipped?: string }
  | { type: 'model'; provider: string; model: string };

export interface CommandRecord {
  command: string;
  exitCode: number | null;
  timedOut: boolean;
  skipped?: string;
}

export interface AgentReport {
  answer: string;
  filesWritten: string[];
  filesDeclined: string[];
  commands: CommandRecord[];
  verification: Verification;
  rounds: number;
  unresolved: string[];
}

export interface ParsedActions {
  prose: string;
  files: { path: string; content: string }[];
  commands: string[];
}

/**
 * Action protocol (provider-agnostic plain text):
 *   <forge:file path="src/a.py"> ...full file content... </forge:file>
 *   <forge:run> command </forge:run>
 */
export function parseActions(text: string): ParsedActions {
  const files: ParsedActions['files'] = [];
  const commands: string[] = [];
  let prose = text.replace(/<forge:file\s+path="([^"]+)"\s*>\r?\n?([\s\S]*?)\r?\n?<\/forge:file>/g, (_m, p: string, body: string) => {
    files.push({ path: p.trim(), content: body });
    return '';
  });
  prose = prose.replace(/<forge:run>([\s\S]*?)<\/forge:run>/g, (_m, c: string) => {
    const cmd = c.trim();
    if (cmd) commands.push(cmd);
    return '';
  });
  return { prose: prose.trim(), files, commands };
}

export function buildSystemPrompt(project: Project, contextFiles: { path: string; content: string }[], notes: string[]): string {
  const tree = flattenTree(project.tree(4, 300)).slice(0, 300).join('\n');
  const ctx = contextFiles
    .map((f) => `### ${f.path}\n\`\`\`\n${redactSecrets(f.content).slice(0, 60_000)}\n\`\`\``)
    .join('\n\n');
  return [
    'Você é um engenheiro de software sênior trabalhando dentro do aplicativo Forge AI, no projeto abaixo.',
    'Responda no idioma do usuário. Priorize correção e confiabilidade a velocidade.',
    '',
    'PROTOCOLO DE AÇÕES (use exatamente estas tags quando precisar mexer no projeto):',
    '- Para criar ou substituir um arquivo, escreva o conteúdo COMPLETO: <forge:file path="caminho/relativo.ext">conteúdo</forge:file>',
    '- Para executar um comando de teste/compilação na pasta do projeto: <forge:run>comando</forge:run>',
    'Caminhos são sempre relativos à raiz do projeto. Nunca use caminhos absolutos nem "..".',
    'Não escreva segredos (senhas, chaves de API) em arquivos. Não proponha comandos destrutivos.',
    'Depois de criar código, rode um comando que o valide (teste, compilação ou execução) quando possível.',
    'Você receberá a saída dos comandos e deve corrigir erros. Se não conseguir resolver, diga claramente o que ficou pendente.',
    'Nunca afirme que algo foi testado se nenhum comando foi executado e retornou sucesso.',
    '',
    `Projeto: ${project.name}`,
    'Estrutura (parcial):',
    tree || '(vazio)',
    notes.length ? `\nConhecimento deste projeto:\n${notes.map((n) => `- ${n}`).join('\n')}` : '',
    ctx ? `\nArquivos fornecidos como contexto:\n${ctx}` : '',
  ].join('\n');
}

function flattenTree(nodes: ReturnType<Project['tree']>): string[] {
  const out: string[] = [];
  const walk = (ns: typeof nodes) => {
    for (const n of ns) {
      out.push(n.type === 'dir' ? `${n.path}/` : n.path);
      if (n.children) walk(n.children);
    }
  };
  walk(nodes);
  return out;
}

function formatRun(command: string, r: RunResult): string {
  const out = [r.stdout, r.stderr].filter(Boolean).join('\n').trim();
  const tail = out.length > 6000 ? `[... saída cortada ...]\n${out.slice(-6000)}` : out;
  return `Resultado de \`${command}\`: ${r.timedOut ? 'TEMPO ESGOTADO' : `código de saída ${r.exitCode}`}\n${tail || '(sem saída)'}`;
}

/**
 * Multi-step loop: plan/generate → apply (with approval + backup) → run → feed errors back →
 * (optional) self-review → stop. Bounded by `maxReviewRounds`; whatever is still failing at the end
 * is reported as unresolved rather than hidden.
 */
export async function runAgent(history: ChatMessage[], deps: AgentDeps, system: string): Promise<AgentReport> {
  const { project, settings, onEvent } = deps;
  const convo: ChatMessage[] = [{ role: 'system', content: system }, ...history];
  const filesWritten = new Set<string>();
  const filesDeclined: string[] = [];
  const commands: CommandRecord[] = [];
  let lastProse = '';
  let rounds = 0;
  let reviewed = false;
  let lastFailure: string | null = null;

  const checkAbort = () => {
    if (deps.signal?.aborted) throw Object.assign(new Error('Cancelado pelo usuário.'), { name: 'AbortError' });
  };

  for (;;) {
    checkAbort();
    onEvent?.({ type: 'status', text: rounds === 0 ? 'Pensando na solução...' : `Rodada de revisão ${rounds}/${settings.maxReviewRounds}...` });
    const res = await deps.chat(convo, (t) => onEvent?.({ type: 'token', text: t }));
    onEvent?.({ type: 'model', provider: res.provider, model: res.model });
    const actions = parseActions(res.text);
    if (actions.prose) lastProse = actions.prose;
    convo.push({ role: 'assistant', content: res.text });

    const feedback: string[] = [];
    let failedThisRound = false;

    for (const f of actions.files) {
      checkAbort();
      let isNew = true;
      try {
        project.readFile(f.path);
        isNew = false;
      } catch {
        /* new file, or unreadable: treated as new */
      }
      let ok = settings.autoApplyWrites;
      if (!ok) ok = await deps.approve({ kind: 'write', path: f.path, content: f.content, isNew });
      if (!ok) {
        filesDeclined.push(f.path);
        feedback.push(`O usuário NÃO aprovou a escrita de ${f.path}.`);
        onEvent?.({ type: 'file', path: f.path, applied: false });
        continue;
      }
      try {
        project.writeFile(f.path, f.content);
        filesWritten.add(f.path);
        onEvent?.({ type: 'file', path: f.path, applied: true });
        feedback.push(`Arquivo ${f.path} gravado.`);
      } catch (e) {
        failedThisRound = true;
        feedback.push(`Falha ao gravar ${f.path}: ${(e as Error).message}`);
      }
    }

    for (const cmd of actions.commands) {
      checkAbort();
      const verdict = classifyCommand(cmd);
      if (verdict.level === 'blocked') {
        commands.push({ command: cmd, exitCode: null, timedOut: false, skipped: `bloqueado: ${verdict.reason}` });
        onEvent?.({ type: 'command', command: cmd, skipped: `bloqueado (${verdict.reason})` });
        feedback.push(`Comando \`${cmd}\` BLOQUEADO pela política de segurança (${verdict.reason}). Use outra abordagem.`);
        continue;
      }
      const auto = verdict.level === 'safe' && settings.autoRunSafeCommands;
      if (!auto && !(await deps.approve({ kind: 'run', command: cmd, reason: verdict.reason }))) {
        commands.push({ command: cmd, exitCode: null, timedOut: false, skipped: 'recusado pelo usuário' });
        onEvent?.({ type: 'command', command: cmd, skipped: 'recusado pelo usuário' });
        feedback.push(`O usuário NÃO autorizou executar \`${cmd}\`.`);
        continue;
      }
      onEvent?.({ type: 'status', text: `Executando: ${cmd}` });
      const result = await deps.run(cmd, settings.commandTimeoutMs);
      commands.push({ command: cmd, exitCode: result.exitCode, timedOut: result.timedOut });
      onEvent?.({ type: 'command', command: cmd, result });
      feedback.push(formatRun(cmd, result));
      if (result.exitCode !== 0) {
        failedThisRound = true;
        lastFailure = `\`${cmd}\` terminou com ${result.timedOut ? 'tempo esgotado' : `código ${result.exitCode}`}`;
      } else {
        lastFailure = null;
      }
    }

    const didSomething = actions.files.length > 0 || actions.commands.length > 0;

    if (!didSomething) break;

    if (failedThisRound) {
      if (rounds >= settings.maxReviewRounds) break;
      rounds++;
      convo.push({ role: 'user', content: `${feedback.join('\n\n')}\n\nCorrija os problemas acima e rode a verificação novamente.` });
      continue;
    }

    // Nothing failed. Offer one self-review pass if enabled and code was written.
    if (settings.selfReview && !reviewed && filesWritten.size > 0 && rounds < settings.maxReviewRounds) {
      reviewed = true;
      rounds++;
      convo.push({
        role: 'user',
        content: `${feedback.join('\n\n')}\n\nFaça uma revisão crítica do que você acabou de produzir: procure erros de lógica, casos de borda, problemas de segurança e requisitos esquecidos. Se encontrar algo, corrija (arquivo completo) e valide de novo. Se estiver tudo certo, responda apenas com o resumo final, sem novas ações.`,
      });
      continue;
    }

    // Give the model the last results so it can write a closing summary without new actions.
    if (feedback.length && commands.length) {
      convo.push({ role: 'user', content: `${feedback.join('\n\n')}\n\nResuma o resultado final sem novas ações.` });
      const closing = await deps.chat(convo, (t) => onEvent?.({ type: 'token', text: t }));
      const p = parseActions(closing.text).prose;
      if (p) lastProse = p;
    }
    break;
  }

  const ran = commands.filter((c) => !c.skipped);
  const lastRun = ran[ran.length - 1];
  const verification: Verification =
    lastRun && lastRun.exitCode === 0 && !lastRun.timedOut ? 'testado' : filesWritten.size > 0 && rounds > 0 ? 'analisado' : 'gerado';

  const unresolved: string[] = [];
  if (lastFailure) unresolved.push(`Última verificação falhou: ${lastFailure}`);
  for (const f of filesDeclined) unresolved.push(`Alteração não aprovada: ${f}`);
  for (const c of commands) if (c.skipped) unresolved.push(`Comando não executado (${c.skipped}): ${c.command}`);

  return { answer: lastProse, filesWritten: [...filesWritten], filesDeclined, commands, verification, rounds, unresolved };
}
