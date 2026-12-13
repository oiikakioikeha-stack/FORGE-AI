// Tipos que espelham o que o processo principal devolve (src/main/main.ts).
export type LocalPhase = 'not-installed' | 'installing' | 'installed' | 'starting' | 'ready' | 'error';

export interface InstallProgress {
  stage: 'runtime' | 'model';
  step: number;
  steps: number;
  phase: 'lookup' | 'download' | 'verify' | 'extract';
  label: string;
  done: number;
  total: number;
  speedBps: number;
  etaSec: number | null;
}
export interface LocalStatus {
  phase: LocalPhase;
  progress?: InstallProgress;
  detail?: string;
  technical?: string;
  model?: string;
  mode?: 'gpu' | 'cpu';
  ctx?: number;
}
export interface CatalogModel { id: string; label: string; approxGB: number; minRamGB: number; speed: string; quality: string }
export interface InstalledModel { id: string; label: string; repo: string; sizeBytes: number; external: boolean }
export interface LocalInfo {
  status: LocalStatus;
  ramGB: number;
  platform: string;
  recommendedId: string;
  catalog: CatalogModel[];
  installed: InstalledModel[];
  activeId: string | null;
  diskBytes: number;
  runtimes: { kind: 'gpu' | 'cpu'; tag: string; asset: string }[];
  launch: { kind: 'gpu' | 'cpu'; ngl: number } | null;
  cpuOnly: boolean;
  engineDir: string;
}

export interface ModelCfg { id: string; label?: string; temperature?: number; maxTokens?: number }
export interface ProviderCfg {
  id: string;
  kind: 'anthropic' | 'openai' | 'gemini' | 'ollama' | 'openai-compatible';
  label: string;
  baseUrl: string;
  models: ModelCfg[];
  enabled: boolean;
  hasKey?: boolean;
}
export interface Selection { providerId: string; modelId: string }
export interface Settings {
  mode: 'local' | 'online';
  providers: ProviderCfg[];
  selection: Selection;
  fallbacks: Selection[];
  vaultAvailable: boolean;
}
export interface Conversation { id: number; title: string; updated_at: number }
export interface Msg {
  id: number;
  role: 'user' | 'assistant' | 'system';
  content: string;
  model: string | null;
  created_at: number;
  finish: string | null;
}
export interface AppInfo { version: string; dataDir: string; engineDir: string; logFile: string; engineLog: string; platform: string }

export type View = 'chat' | 'setup' | 'settings';

export const state = {
  local: null as unknown as LocalInfo,
  settings: null as unknown as Settings,
  view: 'chat' as View,
  conversations: [] as Conversation[],
  currentId: null as number | null,
};

type Handler = (data?: any) => void;
const handlers = new Map<string, Set<Handler>>();
/** Mensagens internas entre as telas (ex.: "o status da IA mudou"). */
export const bus = {
  on(event: string, fn: Handler): void {
    if (!handlers.has(event)) handlers.set(event, new Set());
    handlers.get(event)!.add(fn);
  },
  emit(event: string, data?: unknown): void {
    handlers.get(event)?.forEach((fn) => fn(data));
  },
};

export type Dot = 'idle' | 'good' | 'warn' | 'bad' | 'busy';

/** Texto curto (e ponto de cor) que descreve a situação da IA local. */
export function describeLocal(s: LocalStatus): { dot: Dot; text: string; title: string } {
  switch (s.phase) {
    case 'ready':
      return { dot: 'good', text: 'IA pronta', title: `${s.model ?? 'IA local'}: ${s.mode === 'gpu' ? 'usando a placa de vídeo' : 'usando o processador'}, memória de conversa de ${s.ctx ?? '?'} tokens` };
    case 'starting':
      return { dot: 'warn', text: 'Carregando a IA…', title: s.detail ?? 'Carregando a IA na memória' };
    case 'installing': {
      const p = s.progress;
      const pct = p && p.phase === 'download' && p.total > 0 ? ` ${Math.floor((p.done / p.total) * 100)}%` : '';
      return { dot: 'busy', text: `Instalando a IA…${pct}`, title: p?.label ?? 'Instalando a IA' };
    }
    case 'installed':
      return { dot: 'idle', text: 'IA instalada', title: s.detail ?? 'A IA é carregada na memória quando você envia uma mensagem' };
    case 'error':
      return { dot: 'bad', text: 'Problema com a IA', title: s.detail ?? 'A IA não conseguiu iniciar' };
    default:
      return { dot: 'idle', text: 'IA não instalada', title: 'Clique para instalar' };
  }
}
