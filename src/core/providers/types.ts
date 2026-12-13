export type Role = 'system' | 'user' | 'assistant';

export interface ChatMessage {
  role: Role;
  content: string;
}

export interface ChatOptions {
  model: string;
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
  /** Called with each text fragment as it arrives. */
  onToken?: (text: string) => void;
}

export interface ChatResult {
  text: string;
  provider: string;
  model: string;
  /** Why generation stopped, when the provider says so (e.g. "stop", "length"). "length" = cut off. */
  finishReason?: string;
}

export type ProviderKind = 'anthropic' | 'openai' | 'gemini' | 'ollama' | 'openai-compatible';

export interface ProviderConfig {
  id: string;
  kind: ProviderKind;
  label: string;
  baseUrl: string;
  /** Resolved at call time from the credential vault; never stored in plain text. */
  apiKey?: string;
  models: ModelConfig[];
  enabled: boolean;
}

export interface ModelConfig {
  id: string;
  label?: string;
  temperature?: number;
  maxTokens?: number;
}

export class ProviderError extends Error {
  constructor(
    message: string,
    public readonly provider: string,
    public readonly status?: number,
    /** true when trying another provider could help (network, 5xx, 429, auth). */
    public readonly retryableElsewhere: boolean = true,
  ) {
    super(message);
    this.name = 'ProviderError';
  }
}

export interface Provider {
  readonly config: ProviderConfig;
  chat(messages: ChatMessage[], opts: ChatOptions): Promise<ChatResult>;
  listModels?(): Promise<string[]>;
}
