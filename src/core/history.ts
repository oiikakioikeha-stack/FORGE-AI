import { ChatMessage } from './providers/types';

/** Estimativa grosseira (código costuma render ~3 caracteres por token). Só serve para não estourar o contexto. */
export function approxTokens(s: string): number {
  return Math.ceil(s.length / 3);
}

/** Quantos tokens reservar para a resposta, dado o contexto do servidor. */
export function replyBudget(ctx: number): number {
  return Math.max(256, Math.min(4096, Math.floor(ctx / 2)));
}

function clip(text: string, maxTokens: number): string {
  const maxChars = Math.max(200, maxTokens * 3);
  if (text.length <= maxChars) return text;
  const head = Math.floor(maxChars * 0.6);
  const tail = maxChars - head;
  return `${text.slice(0, head)}\n\n[… trecho omitido porque o texto é maior que a memória da IA local …]\n\n${text.slice(text.length - tail)}`;
}

/**
 * Mantém a mensagem de sistema e as conversas mais recentes que cabem no contexto.
 * Sempre preserva a última mensagem (cortando o meio dela se for gigante) e começa por uma do usuário.
 */
export function fitHistory(system: ChatMessage, turns: ChatMessage[], ctx: number, reply: number): { messages: ChatMessage[]; dropped: number } {
  const budget = Math.max(512, ctx - reply - approxTokens(system.content) - 64);
  const kept: ChatMessage[] = [];
  let used = 0;
  for (let i = turns.length - 1; i >= 0; i--) {
    const m = turns[i];
    const cost = approxTokens(m.content) + 6;
    if (kept.length === 0) {
      const c = cost > budget ? { ...m, content: clip(m.content, budget - 6) } : m;
      kept.unshift(c);
      used += Math.min(cost, budget);
      continue;
    }
    if (used + cost > budget) break;
    kept.unshift(m);
    used += cost;
  }
  while (kept.length > 1 && kept[0].role !== 'user') kept.shift();
  return { messages: [system, ...kept], dropped: turns.length - kept.length };
}
