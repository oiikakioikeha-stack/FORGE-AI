/**
 * Modelos de código que o Forge AI sabe instalar. Os arquivos .gguf são localizados no
 * Hugging Face na hora da instalação (nomes e checksums vêm da API do repositório), então só o
 * nome do repositório precisa estar certo. Para trocar de modelo no futuro, edite esta lista.
 */
export interface ModelEntry {
  id: string;
  label: string;
  /** Repositório no Hugging Face que contém os arquivos .gguf. */
  repo: string;
  /** Trecho do nome do arquivo que identifica a quantização (sem diferenciar maiúsculas). */
  quant: string;
  /** Tamanho aproximado do download, só para exibir. */
  approxGB: number;
  /** Memória RAM total mínima sugerida. */
  minRamGB: number;
  speed: 'muito rápido' | 'rápido' | 'médio' | 'lento';
  quality: string;
}

export const MODELS: ModelEntry[] = [
  {
    id: 'qwen2.5-coder-1.5b',
    label: 'Qwen2.5 Coder 1.5B',
    repo: 'Qwen/Qwen2.5-Coder-1.5B-Instruct-GGUF',
    quant: 'q4_k_m',
    approxGB: 1.1,
    minRamGB: 4,
    speed: 'muito rápido',
    quality: 'Básico: bom para trechos curtos e dúvidas simples.',
  },
  {
    id: 'qwen2.5-coder-3b',
    label: 'Qwen2.5 Coder 3B',
    repo: 'Qwen/Qwen2.5-Coder-3B-Instruct-GGUF',
    quant: 'q4_k_m',
    approxGB: 2.1,
    minRamGB: 6,
    speed: 'rápido',
    quality: 'Bom para scripts e programas pequenos.',
  },
  {
    id: 'qwen2.5-coder-7b',
    label: 'Qwen2.5 Coder 7B',
    repo: 'Qwen/Qwen2.5-Coder-7B-Instruct-GGUF',
    quant: 'q4_k_m',
    approxGB: 4.7,
    minRamGB: 10,
    speed: 'médio',
    quality: 'Melhor equilíbrio: jogos simples, mods, APIs e interfaces.',
  },
  {
    id: 'qwen2.5-coder-14b',
    label: 'Qwen2.5 Coder 14B',
    repo: 'Qwen/Qwen2.5-Coder-14B-Instruct-GGUF',
    quant: 'q4_k_m',
    approxGB: 9,
    minRamGB: 18,
    speed: 'lento',
    quality: 'Mais capaz em projetos maiores; lento sem placa de vídeo boa.',
  },
];

/** Modelo sugerido para a quantidade de RAM do computador. */
export function recommendModel(totalRamGB: number): ModelEntry {
  if (totalRamGB < 6) return MODELS[0];
  if (totalRamGB < 12) return MODELS[1];
  return MODELS[2];
}

/** Janela de contexto (tokens) usada ao iniciar o servidor, limitada pela RAM. */
export function contextFor(totalRamGB: number): number {
  if (totalRamGB >= 16) return 16384;
  if (totalRamGB >= 8) return 8192;
  return 4096;
}

export function findModel(id: string): ModelEntry | undefined {
  return MODELS.find((m) => m.id === id);
}

/** Entrada para um repositório informado pelo usuário (opção avançada). */
export function customEntry(repo: string, quant = 'q4_k_m'): ModelEntry {
  const clean = repo.trim().replace(/^https?:\/\/huggingface\.co\//i, '').replace(/\/+$/, '');
  if (!/^[\w.-]+\/[\w.-]+$/.test(clean)) throw new Error('Informe o repositório no formato "autor/nome", por exemplo Qwen/Qwen2.5-Coder-7B-Instruct-GGUF.');
  const slug = clean.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  return { id: `custom-${slug}`, label: clean.split('/')[1], repo: clean, quant: quant.trim() || 'q4_k_m', approxGB: 0, minRamGB: 0, speed: 'médio', quality: 'Modelo personalizado.' };
}
