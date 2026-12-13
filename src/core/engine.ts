import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { ModelEntry } from './catalog';
import { DownloadError, downloadFile } from './download';
import { extractZip } from './zip';

export const DEFAULT_RELEASE_URL = 'https://api.github.com/repos/ggml-org/llama.cpp/releases/latest';
export const DEFAULT_HF_BASE = 'https://huggingface.co';
const MB = 1024 * 1024;
const SAFETY_MARGIN = 300 * MB;

export type RuntimeKind = 'gpu' | 'cpu';

// ------------------------------------------------------------------------------------------------
// Resolvedores puros (testáveis sem rede). Nada aqui assume um nome de arquivo fixo: o que existe
// de fato na versão publicada é que decide.
// ------------------------------------------------------------------------------------------------
export interface ReleaseAsset {
  name: string;
  url: string;
  size: number;
  sha256?: string;
}
export interface ReleaseInfo {
  tag: string;
  assets: ReleaseAsset[];
  /** Número da versão na API do GitHub (serve para pedir a lista completa de arquivos). */
  id?: number;
}

function parseAsset(a: unknown): ReleaseAsset | null {
  const x = a as Record<string, unknown> | null;
  if (!x || typeof x.name !== 'string' || typeof x.browser_download_url !== 'string') return null;
  const digest = typeof x.digest === 'string' && /^sha256:[0-9a-f]{64}$/i.test(x.digest) ? x.digest.slice(7).toLowerCase() : undefined;
  return { name: x.name, url: x.browser_download_url, size: typeof x.size === 'number' ? x.size : 0, sha256: digest };
}

export function parseRelease(json: unknown): ReleaseInfo {
  const j = json as { tag_name?: unknown; assets?: unknown; id?: unknown } | null;
  if (!j || typeof j.tag_name !== 'string' || !Array.isArray(j.assets)) {
    throw new Error('Resposta inesperada ao consultar as versões do llama.cpp no GitHub.');
  }
  const assets = (j.assets as unknown[]).map(parseAsset).filter((a): a is ReleaseAsset => a !== null);
  return { tag: j.tag_name, assets, id: typeof j.id === 'number' ? j.id : undefined };
}

/** "https://api.github.com/repos/o/r/releases/latest" -> "https://api.github.com/repos/o/r/releases" (null se a URL for de outro tipo). */
export function releasesApi(latestUrl: string): string | null {
  const m = /^(.*\/releases)\/latest\/?$/.exec(latestUrl);
  return m ? m[1] : null;
}
/** Etiqueta aceitável vinda de um arquivo de texto remoto (nunca vira caminho ou comando). */
const SAFE_TAG = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/;
const GITHUB_HOSTS = /(^|\.)github\.com$|(^|\.)githubusercontent\.com$/i;

/**
 * Não deu para descobrir qual motor baixar. `message` é curta e vai para a tela;
 * `report` diz o que foi consultado e vai em "Detalhes técnicos" (para quem for investigar).
 */
export class EngineLookupError extends Error {
  constructor(message: string, readonly report: string) {
    super(message);
    this.name = 'EngineLookupError';
  }
}
/** O relatório de um erro (o que foi consultado), se ele tiver um. */
export function reportOf(e: unknown): string {
  const r = (e as { report?: unknown } | null)?.report;
  return typeof r === 'string' ? r : '';
}
/** "o GitHub" -> "ao GitHub" (para "Não consegui conectar ao GitHub"). */
const toward = (who: string): string => (who.startsWith('o ') ? `ao ${who.slice(2)}` : `a ${who}`);
/** "o GitHub" -> "O GitHub" (começo de frase). */
const sentence = (who: string): string => who.charAt(0).toUpperCase() + who.slice(1);

type Variant = 'vulkan' | 'cpu' | 'avx2' | 'avx' | 'avx512' | 'noavx' | 'openblas' | 'plain';
function variantOf(name: string): Variant {
  if (/vulkan/i.test(name)) return 'vulkan';
  if (/avx512/i.test(name)) return 'avx512';
  if (/avx2/i.test(name)) return 'avx2';
  if (/noavx/i.test(name)) return 'noavx';
  if (/[-_]avx[-_.]/i.test(name)) return 'avx';
  if (/openblas/i.test(name)) return 'openblas';
  if (/[-_]cpu[-_.]/i.test(name)) return 'cpu';
  return 'plain';
}
const SCORE: Record<RuntimeKind, Record<Variant, number>> = {
  gpu: { vulkan: 100, cpu: 60, avx2: 55, plain: 50, avx: 40, openblas: 35, avx512: 30, noavx: 20 },
  cpu: { cpu: 100, avx2: 90, plain: 80, avx: 70, openblas: 60, noavx: 50, avx512: 40, vulkan: 1 },
};
// Pacotes que dependem de SDKs/drivers de fabricante que o app não instala.
const VENDOR_RUNTIME = /cudart|cuda|hip|rocm|sycl|opencl|kompute|musa|cann|openvino|android|xcframework/i;

/** Pacotes .zip compatíveis, do melhor para o pior. Vazio = nada serve neste sistema. */
export function rankRuntimeAssets(assets: ReleaseAsset[], o: { platform: NodeJS.Platform; arch: string; kind: RuntimeKind }): ReleaseAsset[] {
  const osRe = o.platform === 'win32' ? /(^|[-_.])win(dows)?([-_.]|$)/i : o.platform === 'darwin' ? /(macos|darwin)/i : /(ubuntu|linux)/i;
  const archRe = o.arch === 'arm64' ? /(arm64|aarch64)/i : /(x64|x86_64|amd64)/i;
  return assets
    .filter((a) => /\.zip$/i.test(a.name) && osRe.test(a.name) && archRe.test(a.name) && !VENDOR_RUNTIME.test(a.name))
    .map((a) => ({ a, s: SCORE[o.kind][variantOf(a.name)] }))
    .sort((x, y) => y.s - x.s || x.a.name.localeCompare(y.a.name))
    .map((x) => x.a);
}

export interface HfTreeEntry {
  type?: string;
  path: string;
  size?: number;
  lfs?: { oid?: string; size?: number };
}
export interface ModelFile {
  path: string;
  /** Nome do arquivo no disco (sem pastas). */
  file: string;
  url: string;
  size: number;
  sha256?: string;
}
export interface ModelPlan {
  files: ModelFile[];
  /** Arquivo que o llama-server recebe em -m (o 1º, se o modelo vier em partes). */
  main: string;
  totalBytes: number;
}

const SHARD = /^(.*)-(\d{5})-of-(\d{5})\.gguf$/i;

export function planModelFiles(tree: HfTreeEntry[], entry: Pick<ModelEntry, 'repo' | 'quant'>, hfBase = DEFAULT_HF_BASE): ModelPlan {
  const q = entry.quant.toLowerCase();
  const candidates = tree.filter(
    (e) => (e.type ?? 'file') === 'file' && /\.gguf$/i.test(e.path) && e.path.toLowerCase().includes(q) && !/mmproj|imatrix/i.test(e.path),
  );
  if (!candidates.length) throw new Error(`Não encontrei um arquivo .gguf "${entry.quant}" no repositório ${entry.repo}.`);

  interface Group { base: string; expected: number; parts: Map<number, HfTreeEntry> }
  const groups = new Map<string, Group>();
  for (const e of candidates) {
    const m = SHARD.exec(e.path);
    const base = m ? m[1] : e.path.replace(/\.gguf$/i, '');
    const g = groups.get(base) ?? { base, expected: m ? Number(m[3]) : 1, parts: new Map() };
    g.parts.set(m ? Number(m[2]) : 1, e);
    groups.set(base, g);
  }
  const complete = [...groups.values()].filter((g) => g.parts.size === g.expected);
  if (!complete.length) throw new Error(`Os arquivos de ${entry.repo} estão incompletos (faltam partes do modelo).`);
  // Vários candidatos: o nome mais curto costuma ser a variante padrão (sem sufixos como "-imat").
  complete.sort((a, b) => a.base.length - b.base.length || a.base.localeCompare(b.base));
  const g = complete[0];

  const files: ModelFile[] = [...g.parts.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, e]) => ({
      path: e.path,
      file: path.posix.basename(e.path),
      url: `${hfBase.replace(/\/+$/, '')}/${entry.repo}/resolve/main/${e.path.split('/').map(encodeURIComponent).join('/')}`,
      size: e.lfs?.size ?? e.size ?? 0,
      sha256: e.lfs?.oid && /^[0-9a-f]{64}$/i.test(e.lfs.oid) ? e.lfs.oid.toLowerCase() : undefined,
    }));
  return { files, main: files[0].file, totalBytes: files.reduce((s, f) => s + f.size, 0) };
}

/** Velocidade média numa janela curta (suaviza picos). */
export class SpeedMeter {
  private samples: { t: number; b: number }[] = [];
  constructor(private readonly windowMs = 6000) {}
  push(bytes: number, now = Date.now()): void {
    this.samples.push({ t: now, b: bytes });
    while (this.samples.length > 2 && now - this.samples[0].t > this.windowMs) this.samples.shift();
  }
  bps(): number {
    if (this.samples.length < 2) return 0;
    const a = this.samples[0];
    const z = this.samples[this.samples.length - 1];
    const dt = (z.t - a.t) / 1000;
    return dt > 0 ? Math.max(0, (z.b - a.b) / dt) : 0;
  }
}

export function freeBytes(dir: string): number | null {
  try {
    const s = fs.statfsSync(dir);
    return Number(s.bavail) * Number(s.bsize);
  } catch {
    return null;
  }
}

export function findExecutable(dir: string, names: string[]): string | null {
  const want = new Set(names.map((n) => n.toLowerCase()));
  let best: { file: string; depth: number } | null = null;
  const walk = (d: string, depth: number) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full, depth + 1);
      else if (want.has(e.name.toLowerCase()) && (!best || depth < best.depth)) best = { file: full, depth };
    }
  };
  walk(dir, 0);
  return (best as { file: string } | null)?.file ?? null;
}

// ------------------------------------------------------------------------------------------------
// Gerenciador: instala/remove o motor (llama-server) e os modelos, e guarda o que está instalado.
// ------------------------------------------------------------------------------------------------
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

export interface RuntimeInfo {
  kind: RuntimeKind;
  tag: string;
  asset: string;
  /** Caminho do llama-server relativo à pasta do motor. */
  exe: string;
}
export interface InstalledModel {
  id: string;
  label: string;
  repo: string;
  quant: string;
  /** Arquivos na pasta do modelo (ou, se external, o caminho absoluto do .gguf). */
  files: string[];
  main: string;
  sizeBytes: number;
  installedAt: string;
  /** Arquivo do próprio usuário: o app só aponta para ele e nunca o apaga. */
  external?: boolean;
}
export interface EngineState {
  runtimes: Partial<Record<RuntimeKind, RuntimeInfo>>;
  models: InstalledModel[];
  active?: string;
  /** Última combinação que realmente iniciou, para não repetir tentativas que falham. */
  launch?: { kind: RuntimeKind; ngl: number };
}

export interface EngineOptions {
  releaseUrl?: string;
  hfBase?: string;
  platform?: NodeJS.Platform;
  arch?: string;
  fetchImpl?: typeof fetch;
}

export class EngineManager {
  readonly root: string;
  private readonly releaseUrl: string;
  private readonly hfBase: string;
  private readonly platform: NodeJS.Platform;
  private readonly arch: string;
  private readonly f: typeof fetch;
  private readonly allowLocalHttp: boolean;
  private state: EngineState = { runtimes: {}, models: [] };

  constructor(root: string, o: EngineOptions = {}) {
    this.root = path.resolve(root);
    this.releaseUrl = o.releaseUrl ?? DEFAULT_RELEASE_URL;
    this.hfBase = (o.hfBase ?? DEFAULT_HF_BASE).replace(/\/+$/, '');
    this.platform = o.platform ?? process.platform;
    this.arch = o.arch ?? process.arch;
    this.f = o.fetchImpl ?? fetch;
    // Só um teste/desenvolvedor troca as URLs; nesse caso, http local é aceito.
    this.allowLocalHttp = this.releaseUrl !== DEFAULT_RELEASE_URL || this.hfBase !== DEFAULT_HF_BASE;
    fs.mkdirSync(this.root, { recursive: true });
    this.load();
  }

  // ---- estado -------------------------------------------------------------------------------
  private statePath(): string {
    return path.join(this.root, 'state.json');
  }
  private load(): void {
    try {
      const raw = JSON.parse(fs.readFileSync(this.statePath(), 'utf8')) as Partial<EngineState>;
      this.state = {
        runtimes: raw.runtimes && typeof raw.runtimes === 'object' ? raw.runtimes : {},
        models: Array.isArray(raw.models) ? raw.models : [],
        active: typeof raw.active === 'string' ? raw.active : undefined,
        launch: raw.launch,
      };
    } catch {
      this.state = { runtimes: {}, models: [] };
    }
    this.prune();
  }
  private save(): void {
    const tmp = this.statePath() + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2));
    fs.renameSync(tmp, this.statePath());
  }
  /** Esquece o que não existe mais em disco (o usuário pode ter apagado arquivos à mão). */
  private prune(): void {
    for (const k of Object.keys(this.state.runtimes) as RuntimeKind[]) {
      const r = this.state.runtimes[k];
      if (!r || !fs.existsSync(path.join(this.root, r.exe))) delete this.state.runtimes[k];
    }
    this.state.models = this.state.models.filter((m) => fs.existsSync(this.modelFile(m)));
    if (this.state.active && !this.state.models.some((m) => m.id === this.state.active)) this.state.active = this.state.models[0]?.id;
  }

  modelFile(m: InstalledModel): string {
    return m.external ? m.main : path.join(this.root, 'models', m.id, m.main);
  }
  runtimeExe(kind: RuntimeKind): string | null {
    const r = this.state.runtimes[kind];
    if (!r) return null;
    const p = path.join(this.root, r.exe);
    return fs.existsSync(p) ? p : null;
  }
  runtimeInfo(kind: RuntimeKind): RuntimeInfo | null {
    return this.state.runtimes[kind] ?? null;
  }
  models(): InstalledModel[] {
    return [...this.state.models];
  }
  activeModel(): { model: InstalledModel; file: string } | null {
    const m = this.state.models.find((x) => x.id === this.state.active) ?? this.state.models[0];
    return m ? { model: m, file: this.modelFile(m) } : null;
  }
  launchPref(): { kind: RuntimeKind; ngl: number } | undefined {
    return this.state.launch;
  }
  setLaunchPref(v: { kind: RuntimeKind; ngl: number } | undefined): void {
    this.state.launch = v;
    this.save();
  }
  setActive(id: string): void {
    if (!this.state.models.some((m) => m.id === id)) throw new Error('Esse modelo não está instalado.');
    this.state.active = id;
    this.save();
  }
  diskBytes(): number {
    return this.state.models.filter((m) => !m.external).reduce((s, m) => s + m.sizeBytes, 0);
  }

  // ---- rede ---------------------------------------------------------------------------------
  private assertUrl(u: string, hosts?: RegExp): void {
    const url = new URL(u);
    const local = this.allowLocalHttp && (url.hostname === '127.0.0.1' || url.hostname === 'localhost');
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) throw new Error(`Endereço recusado (não é HTTPS): ${url.host}`);
    if (hosts && !local && !hosts.test(url.hostname)) throw new Error(`Endereço de download inesperado: ${url.hostname}`);
  }

  private async getJson(url: string, who: string, signal?: AbortSignal): Promise<unknown> {
    this.assertUrl(url);
    if (signal?.aborted) throw new DownloadError('Cancelado.', 'aborted');
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 30_000);
    const onAbort = () => ctl.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      let res: Response;
      try {
        res = await this.f(url, { headers: { accept: 'application/json', 'user-agent': 'ForgeAI' }, signal: ctl.signal });
      } catch (e) {
        if (signal?.aborted) throw new DownloadError('Cancelado.', 'aborted');
        throw new Error(`Não consegui conectar ${toward(who)} (${(e as Error).message}). Verifique sua internet, firewall ou antivírus.`);
      }
      if (!res.ok) {
        const hint = res.status === 403 || res.status === 429 ? ' Muitas consultas seguidas; tente de novo em alguns minutos.' : '';
        throw new Error(`${sentence(who)} respondeu HTTP ${res.status}.${hint}`);
      }
      try {
        return await res.json();
      } catch {
        throw new Error(`${sentence(who)} devolveu uma resposta ilegível.`);
      }
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  }

  /** Baixa um arquivo de texto pequeno (no máximo `maxBytes`). */
  private async getText(url: string, who: string, signal: AbortSignal | undefined, maxBytes: number, hosts?: RegExp): Promise<string> {
    this.assertUrl(url, hosts);
    if (signal?.aborted) throw new DownloadError('Cancelado.', 'aborted');
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 30_000);
    const onAbort = () => ctl.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      let res: Response;
      try {
        res = await this.f(url, { headers: { 'user-agent': 'ForgeAI' }, signal: ctl.signal });
      } catch (e) {
        if (signal?.aborted) throw new DownloadError('Cancelado.', 'aborted');
        throw new Error(`Não consegui conectar ${toward(who)} (${(e as Error).message}). Verifique sua internet, firewall ou antivírus.`);
      }
      if (!res.ok) throw new Error(`${sentence(who)} respondeu HTTP ${res.status}.`);
      const chunks: Buffer[] = [];
      let total = 0;
      const reader = res.body?.getReader();
      if (!reader) return '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.length;
        if (total > maxBytes) {
          void reader.cancel().catch(() => undefined);
          throw new Error(`${sentence(who)} devolveu um arquivo maior que o esperado.`);
        }
        chunks.push(Buffer.from(value));
      }
      return Buffer.concat(chunks).toString('utf8');
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  }

  // ---- instalação ---------------------------------------------------------------------------
  /**
   * Descobre qual pacote do llama.cpp baixar.
   * Desde a versão 1.0 do llama.cpp, a versão "oficial" (vX.Y.Z, a que /releases/latest devolve) NÃO traz programas:
   * só um nightly-tag.txt que diz qual build (bNNNN) contém os pacotes. Por isso, em ordem:
   *   1. a versão mais recente, se ela mesma tiver o pacote (formato antigo);
   *   2. a build apontada pelo nightly-tag.txt (a que a equipe do llama.cpp validou para aquela versão);
   *   3. a primeira, entre as versões recentes, que tenha um pacote para este sistema.
   */
  private async findRuntimePackage(kind: RuntimeKind, signal?: AbortSignal): Promise<{ tag: string; asset: ReleaseAsset }> {
    const who = 'o GitHub';
    const sys = { platform: this.platform, arch: this.arch, kind };
    const cancelled = (e: unknown) => e instanceof DownloadError && e.code === 'aborted';
    const notes: string[] = [];
    let netFailed = false;
    let firstNetError = '';
    const failedNet = (e: unknown, what: string) => {
      netFailed = true;
      if (!firstNetError) firstNetError = (e as Error).message;
      notes.push(`${what}: ${(e as Error).message}`);
    };
    // Nomes dos arquivos que a versão publicou: se o formato mudar de novo, é isso que mostra como.
    const listing = (rel: ReleaseInfo): string => {
      const names = rel.assets.map((a) => a.name);
      if (!names.length) return 'sem arquivos';
      return `${names.length} arquivo(s): ${names.slice(0, 25).join(', ')}${names.length > 25 ? `, … (mais ${names.length - 25})` : ''}`;
    };
    const best = (rel: ReleaseInfo): { tag: string; asset: ReleaseAsset } | null => {
      const asset = rankRuntimeAssets(rel.assets, sys)[0];
      return asset ? { tag: rel.tag, asset } : null;
    };
    const api = releasesApi(this.releaseUrl);
    // A lista de arquivos que vem dentro da versão pode vir cortada (a API só inclui os primeiros); a lista completa é paginada.
    // Só vale pedir quando a versão tem muitos arquivos e nenhum serve.
    const bestExpanded = async (rel: ReleaseInfo): Promise<{ tag: string; asset: ReleaseAsset } | null> => {
      const hit = best(rel);
      if (hit || !api || rel.id === undefined || rel.assets.length < 20) return hit;
      const all: ReleaseAsset[] = [];
      try {
        for (let page = 1; page <= 5; page++) {
          const part = await this.getJson(`${api}/${rel.id}/assets?per_page=100&page=${page}`, who, signal);
          if (!Array.isArray(part)) break;
          for (const a of part) {
            const asset = parseAsset(a);
            if (asset) all.push(asset);
          }
          if (part.length < 100) break;
        }
      } catch (e) {
        if (cancelled(e)) throw e;
        return null; // sem a lista completa, segue para o próximo plano
      }
      return best({ ...rel, assets: all });
    };

    const latest = parseRelease(await this.getJson(this.releaseUrl, who, signal));
    const direct = await bestExpanded(latest);
    if (direct) return direct;

    const pointer = latest.assets.find((a) => a.name === 'nightly-tag.txt');
    notes.push(`Versão mais recente (${latest.tag}): ${listing(latest)}`);

    const seen = new Set<string>([latest.tag]);
    if (api) {
      if (pointer) {
        try {
          const text = (await this.getText(pointer.url, who, signal, 200, GITHUB_HOSTS)).trim();
          if (!SAFE_TAG.test(text)) {
            notes.push(`O nightly-tag.txt de ${latest.tag} tem um conteúdo inesperado: ${JSON.stringify(text.slice(0, 60))}`);
          } else {
            seen.add(text);
            notes.push(`O nightly-tag.txt de ${latest.tag} aponta para ${text}`);
            const rel = parseRelease(await this.getJson(`${api}/tags/${encodeURIComponent(text)}`, who, signal));
            const hit = await bestExpanded(rel);
            if (hit) return hit;
            notes.push(`Build ${text}: ${listing(rel)}`);
          }
        } catch (e) {
          if (cancelled(e)) throw e;
          failedNet(e, `Build apontada por ${latest.tag}`);
        }
      }
      try {
        const list = await this.getJson(`${api}?per_page=30`, who, signal);
        const looked: string[] = [];
        for (const item of Array.isArray(list) ? list : []) {
          let rel: ReleaseInfo;
          try {
            rel = parseRelease(item);
          } catch {
            continue;
          }
          if (seen.has(rel.tag) || (item as { draft?: boolean }).draft === true) continue;
          seen.add(rel.tag);
          looked.push(rel.tag);
          const hit = await bestExpanded(rel);
          if (hit) return hit;
        }
        notes.push(
          looked.length
            ? `Lista de versões recentes: olhei ${looked.length} (${looked.slice(0, 12).join(', ')}${looked.length > 12 ? ', …' : ''}) e nenhuma tem pacote para ${this.platform}/${this.arch}`
            : 'Lista de versões recentes: nada além do que já tinha sido olhado',
        );
      } catch (e) {
        if (cancelled(e)) throw e;
        failedNet(e, 'Lista de versões recentes');
      }
    }

    const report = [`Sistema: ${this.platform}/${this.arch}; motor ${kind === 'gpu' ? 'com placa de vídeo' : 'só processador'}.`, ...notes].join('\n');
    if (netFailed) {
      throw new EngineLookupError(`Consultei o GitHub, mas não consegui descobrir qual motor de IA baixar. ${firstNetError}`, report);
    }
    throw new EngineLookupError(
      `Não achei, nas versões recentes do llama.cpp, um motor de IA para ${this.platform}/${this.arch}. É provável que o llama.cpp tenha mudado a forma de publicar os arquivos e o Forge AI precise de uma atualização. Abra “Detalhes técnicos” abaixo, use “Copiar detalhes” e envie para quem mantém o app.`,
      report,
    );
  }

  /** Instala o motor (se faltar) e o modelo. Pode ser cancelado e retomado depois. */
  async install(entry: ModelEntry, kind: RuntimeKind, onProgress: (p: InstallProgress) => void, signal?: AbortSignal): Promise<InstalledModel> {
    const needRuntime = !this.runtimeExe(kind);
    const steps = needRuntime ? 2 : 1;
    if (needRuntime) await this.installRuntime(kind, (p) => onProgress({ ...p, step: 1, steps }), signal);
    return this.installModel(entry, (p) => onProgress({ ...p, step: needRuntime ? 2 : 1, steps }), signal);
  }

  async installRuntime(kind: RuntimeKind, onProgress: (p: InstallProgress) => void, signal?: AbortSignal): Promise<RuntimeInfo> {
    const base = { stage: 'runtime' as const, step: 1, steps: 1, speedBps: 0, etaSec: null };
    onProgress({ ...base, phase: 'lookup', label: 'Procurando a versão mais recente do motor de IA…', done: 0, total: 0 });
    const { tag, asset } = await this.findRuntimePackage(kind, signal);
    this.assertUrl(asset.url, GITHUB_HOSTS);

    const zip = path.join(this.root, 'downloads', asset.name);
    const meter = new SpeedMeter();
    await downloadFile({
      url: asset.url,
      dest: zip,
      expectedSize: asset.size || undefined,
      expectedSha256: asset.sha256,
      signal,
      fetchImpl: this.f,
      onProgress: (p) => {
        if (p.phase === 'download') meter.push(p.done);
        const bps = meter.bps();
        onProgress({
          ...base,
          phase: p.phase,
          label: p.phase === 'verify' ? 'Verificando o motor de IA…' : `Baixando o motor de IA (llama.cpp ${tag})`,
          done: p.done,
          total: p.total,
          speedBps: bps,
          etaSec: bps > 0 && p.total > p.done ? (p.total - p.done) / bps : null,
        });
      },
    });

    onProgress({ ...base, phase: 'extract', label: 'Instalando o motor de IA…', done: 0, total: 0 });
    const safeTag = tag.replace(/[^\w.-]+/g, '_');
    const dir = path.join(this.root, `runtime-${kind}-${safeTag}`);
    if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true }); // sobra de uma extração interrompida
    extractZip(zip, dir);
    const exe = findExecutable(dir, this.platform === 'win32' ? ['llama-server.exe'] : ['llama-server']);
    if (!exe) throw new Error('O pacote baixado não contém o llama-server. Tente instalar novamente.');
    if (this.platform !== 'win32') fs.chmodSync(exe, 0o755);
    const info: RuntimeInfo = { kind, tag, asset: asset.name, exe: path.relative(this.root, exe) };
    this.state.runtimes[kind] = info;
    this.save();
    try {
      fs.unlinkSync(zip);
    } catch {
      /* o zip é só um intermediário */
    }
    return info;
  }

  async installModel(entry: ModelEntry, onProgress: (p: InstallProgress) => void, signal?: AbortSignal): Promise<InstalledModel> {
    const base = { stage: 'model' as const, step: 1, steps: 1, speedBps: 0, etaSec: null };
    onProgress({ ...base, phase: 'lookup', label: `Procurando o modelo ${entry.label}…`, done: 0, total: 0 });
    const tree = await this.getJson(`${this.hfBase}/api/models/${entry.repo}/tree/main?recursive=true`, 'o Hugging Face', signal);
    if (!Array.isArray(tree)) throw new Error('O Hugging Face devolveu uma lista de arquivos inesperada.');
    const plan = planModelFiles(tree as HfTreeEntry[], entry, this.hfBase);
    for (const f of plan.files) this.assertUrl(f.url);

    const dir = path.join(this.root, 'models', entry.id);
    fs.mkdirSync(dir, { recursive: true });
    const already = plan.files.reduce((s, f) => {
      const p = path.join(dir, f.file);
      try {
        return s + fs.statSync(fs.existsSync(p) ? p : p + '.part').size;
      } catch {
        return s;
      }
    }, 0);
    const free = freeBytes(dir);
    const need = Math.max(0, plan.totalBytes - already) + SAFETY_MARGIN;
    if (free !== null && free < need) {
      throw new Error(`Espaço livre insuficiente no disco: o modelo precisa de cerca de ${(need / 1024 ** 3).toFixed(1)} GB e há ${(free / 1024 ** 3).toFixed(1)} GB livres.`);
    }

    const meter = new SpeedMeter();
    let offset = 0;
    let verified = 0;
    for (const f of plan.files) {
      await downloadFile({
        url: f.url,
        dest: path.join(dir, f.file),
        expectedSize: f.size || undefined,
        expectedSha256: f.sha256,
        signal,
        fetchImpl: this.f,
        onProgress: (p) => {
          if (p.phase === 'download') meter.push(offset + p.done);
          const bps = meter.bps();
          const done = p.phase === 'download' ? offset + p.done : verified + p.done;
          const total = plan.totalBytes || p.total;
          onProgress({
            ...base,
            phase: p.phase,
            label: p.phase === 'verify' ? 'Verificando a integridade do modelo…' : `Baixando o modelo ${entry.label}`,
            done,
            total,
            speedBps: bps,
            etaSec: p.phase === 'download' && bps > 0 && total > done ? (total - done) / bps : null,
          });
        },
      });
      offset += f.size;
      verified += f.size;
    }

    const model: InstalledModel = {
      id: entry.id,
      label: entry.label,
      repo: entry.repo,
      quant: entry.quant,
      files: plan.files.map((f) => f.file),
      main: plan.main,
      sizeBytes: plan.files.reduce((s, f) => s + (f.size || fs.statSync(path.join(dir, f.file)).size), 0),
      installedAt: new Date().toISOString(),
    };
    this.state.models = [...this.state.models.filter((m) => m.id !== model.id), model];
    this.state.active = model.id;
    this.save();
    return model;
  }

  /** Usa um .gguf que o usuário já tem, sem copiá-lo. */
  importModel(file: string): InstalledModel {
    const abs = path.resolve(file);
    if (!/\.gguf$/i.test(abs)) throw new Error('Escolha um arquivo com extensão .gguf.');
    let st: fs.Stats;
    try {
      st = fs.statSync(abs);
    } catch {
      throw new Error('Não consegui abrir esse arquivo.');
    }
    if (!st.isFile()) throw new Error('Isso não é um arquivo.');
    const fd = fs.openSync(abs, 'r');
    const magic = Buffer.alloc(4);
    try {
      fs.readSync(fd, magic, 0, 4, 0);
    } finally {
      fs.closeSync(fd);
    }
    if (magic.toString('latin1') !== 'GGUF') throw new Error('Esse arquivo não parece ser um modelo GGUF válido.');
    const name = path.basename(abs).replace(/\.gguf$/i, '');
    const id = `import-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40)}-${createHash('sha1').update(abs).digest('hex').slice(0, 6)}`;
    const model: InstalledModel = { id, label: name, repo: '', quant: '', files: [abs], main: abs, sizeBytes: st.size, installedAt: new Date().toISOString(), external: true };
    this.state.models = [...this.state.models.filter((m) => m.id !== id), model];
    this.state.active = id;
    this.save();
    return model;
  }

  removeModel(id: string): void {
    const m = this.state.models.find((x) => x.id === id);
    if (!m) return;
    if (!m.external) {
      const dir = path.resolve(this.root, 'models', m.id);
      const modelsRoot = path.resolve(this.root, 'models') + path.sep;
      if (dir.startsWith(modelsRoot)) fs.rmSync(dir, { recursive: true, force: true });
    }
    this.state.models = this.state.models.filter((x) => x.id !== id);
    if (this.state.active === id) this.state.active = this.state.models[0]?.id;
    this.save();
  }

  /** Apaga tudo o que foi baixado (modelos, motores, restos de download) e zera o estado. */
  wipe(): void {
    for (const sub of ['models', 'downloads']) fs.rmSync(path.join(this.root, sub), { recursive: true, force: true });
    for (const e of fs.readdirSync(this.root, { withFileTypes: true })) {
      if (e.isDirectory() && e.name.startsWith('runtime-')) fs.rmSync(path.join(this.root, e.name), { recursive: true, force: true });
    }
    this.state = { runtimes: {}, models: [] };
    this.save();
  }

  /** Remove o motor para que a próxima instalação baixe a versão mais recente. */
  removeRuntime(kind: RuntimeKind): void {
    const r = this.state.runtimes[kind];
    if (!r) return;
    const dir = path.resolve(this.root, r.exe.split(/[\\/]/)[0]);
    if (dir.startsWith(this.root + path.sep) && path.basename(dir).startsWith('runtime-')) fs.rmSync(dir, { recursive: true, force: true });
    delete this.state.runtimes[kind];
    this.state.launch = undefined;
    this.save();
  }
}
