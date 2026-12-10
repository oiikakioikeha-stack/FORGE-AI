import { AnthropicProvider } from './anthropic';
import { GeminiProvider } from './gemini';
import { OllamaProvider } from './ollama';
import { OpenAIProvider } from './openai';
import { ChatMessage, ChatOptions, ChatResult, Provider, ProviderConfig, ProviderError } from './types';

export function createProvider(config: ProviderConfig): Provider {
  switch (config.kind) {
    case 'anthropic':
      return new AnthropicProvider(config);
    case 'gemini':
      return new GeminiProvider(config);
    case 'ollama':
      return new OllamaProvider(config);
    case 'openai':
    case 'openai-compatible':
      return new OpenAIProvider(config);
    default:
      throw new Error(`Tipo de provedor desconhecido: ${(config as ProviderConfig).kind}`);
  }
}

/** Starting point. Model ids are suggestions; the user can edit or add any id in Settings. */
export function defaultProviders(): ProviderConfig[] {
  return [
    {
      id: 'anthropic',
      kind: 'anthropic',
      label: 'Anthropic Claude',
      baseUrl: 'https://api.anthropic.com',
      enabled: true,
      models: [{ id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5' }, { id: 'claude-opus-5-5', label: 'Claude Opus 5.5' }],
    },
    {
      id: 'openai',
      kind: 'openai',
      label: 'OpenAI',
      baseUrl: 'https://api.openai.com/v1',
      enabled: true,
      models: [{ id: 'gpt-4o', label: 'GPT-4o' }],
    },
    {
      id: 'gemini',
      kind: 'gemini',
      label: 'Google Gemini',
      baseUrl: 'https://generativelanguage.googleapis.com',
      enabled: true,
      models: [{ id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro' }],
    },
    {
      id: 'ollama',
      kind: 'ollama',
      label: 'Ollama (local)',
      baseUrl: 'http://127.0.0.1:11434',
      enabled: true,
      models: [{ id: 'qwen2.5-coder:7b', label: 'Qwen2.5 Coder 7B' }],
    },
  ];
}

export interface Selection {
  providerId: string;
  modelId: string;
}

/**
 * Sends a request to the selected model; if that provider fails in a way another provider could
 * fix (network, auth, rate-limit, 5xx), tries the fallback chain in order. The result states which
 * provider actually answered so the UI can display it.
 */
export class ProviderRouter {
  constructor(
    private readonly getProviders: () => ProviderConfig[],
    private readonly factory: (c: ProviderConfig) => Provider = createProvider,
  ) {}

  async chat(
    messages: ChatMessage[],
    primary: Selection,
    fallbacks: Selection[],
    opts: Omit<ChatOptions, 'model'>,
    onFallback?: (from: Selection, to: Selection, reason: string) => void,
  ): Promise<ChatResult> {
    const chain = [primary, ...fallbacks];
    let lastError: unknown;
    for (let i = 0; i < chain.length; i++) {
      const sel = chain[i];
      const cfg = this.getProviders().find((p) => p.id === sel.providerId && p.enabled);
      if (!cfg) {
        lastError = new ProviderError(`Provedor "${sel.providerId}" não está disponível ou está desativado.`, sel.providerId);
        if (i + 1 < chain.length) onFallback?.(sel, chain[i + 1], (lastError as Error).message);
        continue;
      }
      const model = cfg.models.find((m) => m.id === sel.modelId);
      try {
        return await this.factory(cfg).chat(messages, {
          ...opts,
          model: sel.modelId,
          temperature: opts.temperature ?? model?.temperature,
          maxTokens: opts.maxTokens ?? model?.maxTokens,
        });
      } catch (e) {
        if ((e as Error).name === 'AbortError') throw e;
        lastError = e;
        const canTryOthers = !(e instanceof ProviderError) || e.retryableElsewhere;
        if (!canTryOthers || i + 1 >= chain.length) break;
        onFallback?.(sel, chain[i + 1], (e as Error).message);
      }
    }
    throw lastError instanceof Error ? lastError : new Error('Nenhum provedor respondeu.');
  }
}
