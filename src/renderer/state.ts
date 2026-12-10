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
export interface AgentSettings {
  maxReviewRounds: number;
  selfReview: boolean;
  autoApplyWrites: boolean;
  autoRunSafeCommands: boolean;
  commandTimeoutMs: number;
}
export interface UiSettings { autosave: boolean; autosaveSeconds: number; fontSize: number }
export interface SettingsPayload {
  providers: ProviderCfg[];
  selection: Selection;
  fallbacks: Selection[];
  agent: AgentSettings;
  ui: UiSettings;
  vaultAvailable: boolean;
  lastProject: string | null;
}
export interface TreeNode { name: string; path: string; type: 'file' | 'dir'; children?: TreeNode[] }
export interface Problem { file: string; line: number; column?: number; severity: 'error' | 'warning'; message: string }
export interface Conversation { id: number; title: string; updated_at: number }

export const state = {
  settings: null as unknown as SettingsPayload,
  project: null as { root: string; name: string } | null,
  tree: [] as TreeNode[],
  contextPaths: new Set<string>(),
  problems: [] as Problem[],
  logs: [] as string[],
  hooks: {
    openFile: (_path: string, _line?: number) => {},
    refreshTree: async () => {},
    projectChanged: () => {},
    log: (_line: string) => {},
    setBusy: (_b: boolean) => {},
    updateStatus: () => {},
  },
};

export function log(line: string): void {
  const stamped = `[${new Date().toLocaleTimeString('pt-BR')}] ${line}`;
  state.logs.push(stamped);
  if (state.logs.length > 1000) state.logs.shift();
  state.hooks.log(stamped);
}
