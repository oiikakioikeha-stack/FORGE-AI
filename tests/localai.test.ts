import { describe, it, expect, afterAll, afterEach, beforeAll, beforeEach, vi } from 'vitest';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { MODELS, customEntry } from '../src/core/catalog';
import { EngineManager, InstallProgress } from '../src/core/engine';
import { LlamaServer, LlamaStartError } from '../src/core/server';
import { LocalAI, LocalNotReadyError, LocalStatus } from '../src/core/localai';
import { OpenAIProvider } from '../src/core/providers/openai';
import { createZip } from '../src/core/zip';
// @ts-expect-error módulo JS de apoio aos testes
import { startMockWeb } from './fixtures/mock-web';

vi.setConfig({ testTimeout: 40_000, hookTimeout: 40_000 });

const FAKE = fs.readFileSync(path.join(__dirname, 'fixtures', 'fake-llama-server.js'));
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-localai-'));
let n = 0;
const newDir = () => {
  const d = path.join(tmpRoot, `t${++n}`);
  fs.mkdirSync(d, { recursive: true });
  return d;
};

const gguf = (kb: number) => Buffer.concat([Buffer.from('GGUF'), crypto.randomBytes(kb * 1024)]);
const M1 = MODELS[0];
const M2 = MODELS[1];
const modelFiles = {
  [M1.repo]: { 'qwen2.5-coder-1.5b-instruct-q4_k_m.gguf': gguf(400) },
  [M2.repo]: { 'qwen2.5-coder-3b-instruct-q4_k_m.gguf': gguf(300) },
  'lie/model-GGUF': { 'huge-q4_k_m.gguf': gguf(10) },
};
const assets = {
  'llama-b9999-bin-ubuntu-x64.zip': createZip([
    { name: 'build/bin/llama-server', data: FAKE },
    { name: 'build/bin/libfake.so', data: 'x' },
  ]),
  'llama-b9999-bin-ubuntu-vulkan-x64.zip': createZip([
    { name: 'build/bin/llama-server', data: FAKE },
    { name: 'build/bin/GPU_BUILD', data: 'x' },
  ]),
};

let web: Awaited<ReturnType<typeof startMockWeb>>;
beforeAll(async () => {
  web = await startMockWeb({ assets, models: modelFiles, lieSize: { 'huge-q4_k_m.gguf': 5e15 } });
});
afterAll(async () => {
  await web.close();
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

const FLAGS = ['FAKE_LLAMA_FAIL_NGL', 'FAKE_LLAMA_GPU_BROKEN', 'FAKE_LLAMA_EXIT_CODE', 'FAKE_LLAMA_LOAD_MS', 'FAKE_LLAMA_DUMP', 'FAKE_LLAMA_TOKEN_MS', 'FAKE_LLAMA_OOM'];
let dump = '';
const starts = () =>
  (fs.existsSync(dump) ? fs.readFileSync(dump, 'utf8').trim().split('\n').filter(Boolean) : []).map((l) => JSON.parse(l)).filter((e) => e.kind === 'start') as { ngl: number; gpuBuild: boolean; args: string[] }[];
const chats = () =>
  (fs.existsSync(dump) ? fs.readFileSync(dump, 'utf8').trim().split('\n').filter(Boolean) : []).map((l) => JSON.parse(l)).filter((e) => e.kind === 'chat') as { body: any }[];

const cleanup: (() => Promise<void> | void)[] = [];
beforeEach(() => {
  dump = path.join(newDir(), 'dump.jsonl');
  process.env.FAKE_LLAMA_DUMP = dump;
});
afterEach(async () => {
  for (const f of FLAGS) delete process.env[f];
  while (cleanup.length) await cleanup.pop()!();
});

const mkEngine = (root = newDir()) => new EngineManager(root, { releaseUrl: web.releaseUrl, hfBase: web.hfBase, platform: 'linux', arch: 'x64' });
function mkAI(opts: { platform?: NodeJS.Platform; cpuOnly?: boolean; engine?: EngineManager; startTimeoutMs?: number } = {}) {
  const engine = opts.engine ?? mkEngine();
  const ai = new LocalAI({ engine, totalRamGB: 16, platform: opts.platform ?? 'linux', cpuOnly: () => opts.cpuOnly ?? false, logDir: path.join(engine.root, 'logs'), startTimeoutMs: opts.startTimeoutMs });
  cleanup.push(() => ai.stop());
  return { engine, ai };
}
const chat = async (ai: LocalAI, text: string) => {
  const cfg = await ai.ensureReady();
  return new OpenAIProvider(cfg).chat([{ role: 'user', content: text }], { model: 'local', maxTokens: 100 });
};

describe('EngineManager (contra a "internet" falsa)', () => {
  it('instala motor + modelo, informa o progresso das duas etapas e guarda o estado', async () => {
    const engine = mkEngine();
    const events: InstallProgress[] = [];
    const model = await engine.install(M1, 'cpu', (p) => events.push(p));

    expect(events.every((e) => e.steps === 2)).toBe(true);
    expect(events.filter((e) => e.stage === 'runtime').every((e) => e.step === 1)).toBe(true);
    expect(events.filter((e) => e.stage === 'model').every((e) => e.step === 2)).toBe(true);
    const phases = (stage: string) => [...new Set(events.filter((e) => e.stage === stage).map((e) => e.phase))];
    expect(phases('runtime')).toEqual(['lookup', 'download', 'verify', 'extract']);
    expect(phases('model')).toEqual(['lookup', 'download', 'verify']);
    const lastDl = events.filter((e) => e.stage === 'model' && e.phase === 'download').pop()!;
    expect(lastDl.done).toBe(lastDl.total);
    expect(lastDl.total).toBe(model.sizeBytes);

    const exe = engine.runtimeExe('cpu')!;
    expect(exe).toMatch(/build[\\/]bin[\\/]llama-server$/);
    expect(fs.statSync(exe).mode & 0o111).not.toBe(0); // executável
    expect(engine.activeModel()!.model.id).toBe(M1.id);
    expect(fs.existsSync(engine.activeModel()!.file)).toBe(true);
    expect(fs.existsSync(path.join(engine.root, 'downloads', 'llama-b9999-bin-ubuntu-x64.zip'))).toBe(false); // zip intermediário apagado
    // as requisições identificam o app
    expect(web.log.find((r: { path: string }) => r.path === '/release')?.ua).toBe('ForgeAI');

    // um novo gerenciador sobre a mesma pasta enxerga a instalação
    const again = mkEngine(engine.root);
    expect(again.activeModel()!.model.id).toBe(M1.id);
    expect(again.runtimeExe('cpu')).toBe(exe);
  });

  it('instalar de novo não baixa nada outra vez', async () => {
    const engine = mkEngine();
    await engine.install(M1, 'cpu', () => undefined);
    const heavy = () => web.log.filter((r: { path: string }) => r.path.startsWith('/dl/') || r.path.startsWith('/cdn/')).length;
    const before = heavy();
    const events: InstallProgress[] = [];
    await engine.install(M1, 'cpu', (p) => events.push(p));
    expect(heavy()).toBe(before);
    expect(events.every((e) => e.steps === 1)).toBe(true);
  });

  it('esquece arquivos que o usuário apagou à mão', async () => {
    const engine = mkEngine();
    await engine.install(M1, 'cpu', () => undefined);
    fs.unlinkSync(engine.activeModel()!.file);
    expect(mkEngine(engine.root).activeModel()).toBeNull();
  });

  it('remove modelo (apaga os arquivos) e escolhe outro como ativo', async () => {
    const engine = mkEngine();
    await engine.install(M1, 'cpu', () => undefined);
    await engine.installModel(M2, () => undefined);
    expect(engine.activeModel()!.model.id).toBe(M2.id);
    const dir2 = path.dirname(engine.activeModel()!.file);
    engine.removeModel(M2.id);
    expect(fs.existsSync(dir2)).toBe(false);
    expect(engine.activeModel()!.model.id).toBe(M1.id);
    engine.setActive(M1.id);
    expect(() => engine.setActive('nao-existe')).toThrow(/não está instalado/);
  });

  it('importa um .gguf do usuário sem copiar e sem nunca apagá-lo', () => {
    const engine = mkEngine();
    const dir = newDir();
    const good = path.join(dir, 'Meu Modelo-Q4.gguf');
    fs.writeFileSync(good, gguf(8));
    const m = engine.importModel(good);
    expect(m.external).toBe(true);
    expect(engine.activeModel()!.file).toBe(good);
    engine.removeModel(m.id);
    expect(fs.existsSync(good)).toBe(true);

    const fake = path.join(dir, 'falso.gguf');
    fs.writeFileSync(fake, 'isto nao e um modelo');
    expect(() => engine.importModel(fake)).toThrow(/GGUF válido/);
    const txt = path.join(dir, 'a.txt');
    fs.writeFileSync(txt, 'x');
    expect(() => engine.importModel(txt)).toThrow(/\.gguf/);
    expect(() => engine.importModel(path.join(dir, 'nao-existe.gguf'))).toThrow(/abrir/);
  });

  it('recusa instalar quando falta espaço em disco, antes de baixar', async () => {
    const engine = mkEngine();
    const before = web.log.length;
    await expect(engine.installModel(customEntry('lie/model-GGUF'), () => undefined)).rejects.toThrow(/Espaço livre insuficiente/);
    expect(web.log.slice(before).some((r: { path: string }) => r.path.startsWith('/cdn/'))).toBe(false);
  });

  it('explica falhas de rede e de servidor em português', async () => {
    const off = new EngineManager(newDir(), { releaseUrl: 'http://127.0.0.1:1/release', hfBase: 'http://127.0.0.1:1', platform: 'linux', arch: 'x64' });
    await expect(off.installRuntime('cpu', () => undefined)).rejects.toThrow(/Não consegui conectar/);
    const notFound = new EngineManager(newDir(), { releaseUrl: `${web.base}/nada`, hfBase: web.hfBase, platform: 'linux', arch: 'x64' });
    await expect(notFound.installRuntime('cpu', () => undefined)).rejects.toThrow(/HTTP 404/);
    await expect(mkEngine().installModel(customEntry('quem/nao-existe'), () => undefined)).rejects.toThrow(/HTTP 404/);
    await expect(mkEngine().installModel({ ...M1, quant: 'q9_zz' }, () => undefined)).rejects.toThrow(/q9_zz/);
  });

  it('recusa endereços de download que não são HTTPS ou não são do GitHub', async () => {
    const release = (url: string) => ({ ok: true, status: 200, json: async () => ({ tag_name: 'b1', assets: [{ name: 'llama-b1-bin-ubuntu-x64.zip', size: 1, browser_download_url: url }] }) });
    for (const [url, msg] of [['http://github.com/x.zip', /não é HTTPS/], ['https://evil.example/x.zip', /inesperado/]] as const) {
      const f = (async () => release(url)) as unknown as typeof fetch;
      const e = new EngineManager(newDir(), { platform: 'linux', arch: 'x64', fetchImpl: f }); // URLs padrão
      await expect(e.installRuntime('cpu', () => undefined)).rejects.toThrow(msg);
    }
  });

  it('avisa quando o pacote baixado não contém o llama-server', async () => {
    const empty = await startMockWeb({ assets: { 'llama-b1-bin-ubuntu-x64.zip': createZip([{ name: 'LEIA-ME.txt', data: 'oi' }]) } });
    cleanup.push(() => empty.close());
    const e = new EngineManager(newDir(), { releaseUrl: empty.releaseUrl, hfBase: empty.hfBase, platform: 'linux', arch: 'x64' });
    await expect(e.installRuntime('cpu', () => undefined)).rejects.toThrow(/não contém o llama-server/);
    expect(e.runtimeExe('cpu')).toBeNull();
  });

  it('funciona também com versões da API que não trazem o campo digest', async () => {
    const old = await startMockWeb({ assets, digests: false });
    cleanup.push(() => old.close());
    const e = new EngineManager(newDir(), { releaseUrl: old.releaseUrl, hfBase: old.hfBase, platform: 'linux', arch: 'x64' });
    await e.installRuntime('cpu', () => undefined);
    expect(e.runtimeExe('cpu')).not.toBeNull();
  });
});

describe('LlamaServer', () => {
  const setup = async () => {
    const engine = mkEngine();
    await engine.install(M1, 'cpu', () => undefined);
    return { exe: engine.runtimeExe('cpu')!, model: engine.activeModel()!.file };
  };

  it('inicia, espera o modelo carregar (503 → 200), conversa por streaming e encerra o processo', async () => {
    process.env.FAKE_LLAMA_LOAD_MS = '700';
    const { exe, model } = await setup();
    const s = new LlamaServer();
    cleanup.push(() => s.stop());
    const t0 = Date.now();
    await s.start({ exe, model, ctx: 4096, ngl: 0, extraArgs: ['-np', '1'] });
    expect(Date.now() - t0).toBeGreaterThanOrEqual(600); // esperou o /health ficar OK
    expect(s.state).toBe('ready');
    expect((await fetch(`${s.baseUrl}/health`)).status).toBe(200);

    const tokens: string[] = [];
    const r = await new OpenAIProvider({ id: 'l', kind: 'openai-compatible', label: 'L', baseUrl: `${s.baseUrl}/v1`, enabled: true, models: [] }).chat(
      [{ role: 'user', content: 'faça uma cobrinha' }], { model: 'local', onToken: (t) => tokens.push(t) },
    );
    expect(tokens.length).toBeGreaterThan(5); // chegou aos poucos
    expect(r.text).toContain('```python snake.py');
    expect(r.finishReason).toBe('stop');

    const args = starts()[0].args;
    expect(args).toEqual(expect.arrayContaining(['-m', model, '--host', '127.0.0.1', '-c', '4096', '-ngl', '0', '-np', '1']));
    const pid = s.pid!;
    await s.stop();
    expect(s.state).toBe('stopped');
    expect(() => process.kill(pid, 0)).toThrow(); // o processo realmente saiu
  });

  it('falha com o código de saída e o registro quando o motor morre ao iniciar', async () => {
    const { exe, model } = await setup();
    process.env.FAKE_LLAMA_EXIT_CODE = '42'; // (no Linux o código de saída tem 8 bits; a tradução dos códigos do Windows é testada em explainExit)
    const s = new LlamaServer();
    const err = (await s.start({ exe, model, ctx: 2048, ngl: 0 }).catch((e) => e)) as LlamaStartError;
    expect(err).toBeInstanceOf(LlamaStartError);
    expect(err.exitCode).toBe(42);
    expect(err.logTail).toContain('saindo por pedido');
    expect(s.state).toBe('stopped');
  });

  it('erro claro quando o executável não existe', async () => {
    const { model } = await setup();
    const err = (await new LlamaServer().start({ exe: path.join(newDir(), 'nao-existe'), model, ctx: 2048, ngl: 0 }).catch((e) => e)) as LlamaStartError;
    expect(err).toBeInstanceOf(LlamaStartError);
    expect(err.message).toMatch(/Não consegui iniciar/);
  });

  it('pode ser cancelado enquanto carrega e não deixa processo para trás', async () => {
    process.env.FAKE_LLAMA_LOAD_MS = '20000';
    const { exe, model } = await setup();
    const s = new LlamaServer();
    cleanup.push(() => s.stop());
    const ctl = new AbortController();
    const p = s.start({ exe, model, ctx: 2048, ngl: 0 }, ctl.signal).catch((e) => e);
    await new Promise((r) => setTimeout(r, 500));
    const pid = s.pid!;
    expect(pid).toBeGreaterThan(0);
    ctl.abort();
    expect(((await p) as Error).name).toBe('AbortError');
    expect(s.state).toBe('stopped');
    expect(() => process.kill(pid, 0)).toThrow();
  });

  it('stop() no meio do carregamento falha o start com AbortError (não com erro do motor) e espera o processo sair', async () => {
    process.env.FAKE_LLAMA_LOAD_MS = '20000';
    const { exe, model } = await setup();
    const s = new LlamaServer();
    cleanup.push(() => s.stop());
    const p = s.start({ exe, model, ctx: 2048, ngl: 0 }).catch((e) => e);
    await vi.waitFor(() => expect(s.pid).toBeGreaterThan(0));
    const pid = s.pid!;
    // duas chamadas ao mesmo tempo: as duas só voltam depois que o processo realmente saiu
    await Promise.all([s.stop(), s.stop()]);
    expect(() => process.kill(pid, 0)).toThrow();
    const err = (await p) as Error;
    expect(err).not.toBeInstanceOf(LlamaStartError);
    expect(err.name).toBe('AbortError');
    expect(s.state).toBe('stopped');
    expect(s.pid).toBeUndefined();
  });

  it('um start() novo não é derrubado pela limpeza do start() que ele substituiu', async () => {
    process.env.FAKE_LLAMA_LOAD_MS = '1200';
    const { exe, model } = await setup();
    const s = new LlamaServer();
    cleanup.push(() => s.stop());
    const first = s.start({ exe, model, ctx: 2048, ngl: 0 }).catch((e) => e);
    await vi.waitFor(() => expect(s.pid).toBeGreaterThan(0));
    const second = s.start({ exe, model, ctx: 2048, ngl: 0 }); // chama stop() por dentro e assume o lugar
    expect(((await first) as Error).name).toBe('AbortError');
    await second;
    expect(s.state).toBe('ready');
    expect((await fetch(`${s.baseUrl}/health`)).status).toBe(200);
  });

  it('desiste se o modelo demora demais para carregar', async () => {
    process.env.FAKE_LLAMA_LOAD_MS = '20000';
    const { exe, model } = await setup();
    const s = new LlamaServer();
    const err = (await s.start({ exe, model, ctx: 2048, ngl: 0, healthTimeoutMs: 800 }).catch((e) => e)) as Error;
    expect(err.message).toMatch(/demorou demais/);
    expect(s.state).toBe('stopped');
  });

  it('avisa quando o processo morre sozinho depois de pronto', async () => {
    const { exe, model } = await setup();
    const s = new LlamaServer();
    cleanup.push(() => s.stop());
    const exited = new Promise<number | null>((r) => (s.onUnexpectedExit = r));
    await s.start({ exe, model, ctx: 2048, ngl: 0 });
    process.kill(s.pid!, 'SIGKILL');
    await exited;
    expect(s.state).toBe('stopped');
  });
});

describe('LocalAI', () => {
  it('antes de instalar, pedir a IA dá um erro específico (não um erro genérico)', async () => {
    const { ai } = mkAI();
    expect(ai.status().phase).toBe('not-installed');
    await expect(ai.ensureReady()).rejects.toBeInstanceOf(LocalNotReadyError);
    await expect(ai.start()).rejects.toBeInstanceOf(LocalNotReadyError);
  });

  it('instala, inicia sob demanda e conversa; o status passa por installing → installed → starting → ready', async () => {
    const { ai } = mkAI();
    const phases: string[] = [];
    ai.onStatus((s) => { if (phases[phases.length - 1] !== s.phase) phases.push(s.phase); });
    expect(await ai.install(M1)).toBe(true);
    expect(ai.status().phase).toBe('installed');
    const r = await chat(ai, 'quero uma cobrinha em python');
    expect(r.text).toContain('```python snake.py');
    expect(phases).toEqual(['installing', 'installed', 'starting', 'ready']);
    expect(ai.status()).toMatchObject({ phase: 'ready', model: M1.label, mode: 'cpu', ctx: 16384 });
    // o pedido de geração saiu com o limite de resposta calculado a partir do contexto
    expect((ai.providerConfig().models[0].maxTokens)).toBe(4096);
    expect(chats()).toHaveLength(1);
    expect(chats()[0].body.max_tokens).toBe(100);
  });

  it('start() chamado várias vezes ao mesmo tempo inicia um único processo', async () => {
    const { ai } = mkAI();
    await ai.install(M1);
    await Promise.all([ai.start(), ai.start(), ai.ensureReady()]);
    expect(starts()).toHaveLength(1);
    await ai.start(); // já pronto: nada acontece
    expect(starts()).toHaveLength(1);
  });

  it('GPU falha por falta de memória → tenta de novo só com o processador e lembra o que funcionou', async () => {
    process.env.FAKE_LLAMA_FAIL_NGL = '1';
    const { ai, engine } = mkAI({ platform: 'win32' }); // pede o motor "gpu"
    await ai.install(M1);
    expect(engine.runtimeInfo('gpu')?.asset).toBe('llama-b9999-bin-ubuntu-vulkan-x64.zip');
    await ai.start();
    expect(starts().map((s) => s.ngl)).toEqual([99, 0]);
    expect(ai.status()).toMatchObject({ phase: 'ready', mode: 'cpu' });
    expect(engine.launchPref()).toEqual({ kind: 'gpu', ngl: 0 });

    await ai.stop();
    fs.writeFileSync(dump, '');
    await ai.start();
    expect(starts().map((s) => s.ngl)).toEqual([0]); // não repete a tentativa que já sabemos que falha
  });

  it('GPU funcionando → usa a placa de vídeo', async () => {
    const { ai, engine } = mkAI({ platform: 'win32' });
    await ai.install(M1);
    await ai.start();
    expect(starts().map((s) => s.ngl)).toEqual([99]);
    expect(ai.status()).toMatchObject({ phase: 'ready', mode: 'gpu' });
    expect(engine.launchPref()).toEqual({ kind: 'gpu', ngl: 99 });
  });

  it('"somente o processador" nunca pede a placa de vídeo', async () => {
    const { ai } = mkAI({ platform: 'win32', cpuOnly: true });
    await ai.install(M1);
    // com cpuOnly o app instala o motor "cpu" (pacote comum)
    await ai.start();
    expect(starts().map((s) => s.ngl)).toEqual([0]);
    expect(starts()[0].gpuBuild).toBe(false);
    expect(ai.status().mode).toBe('cpu');
  });

  it('motor de GPU nem abre (DLL ausente) → baixa o motor comum automaticamente e funciona', async () => {
    process.env.FAKE_LLAMA_GPU_BROKEN = '1';
    const { ai, engine } = mkAI({ platform: 'win32' });
    await ai.install(M1);
    expect(engine.runtimeExe('cpu')).toBeNull();
    await ai.start();
    expect(starts().map((s) => [s.ngl, s.gpuBuild])).toEqual([[99, true], [0, true], [0, false]]);
    expect(engine.runtimeExe('cpu')).not.toBeNull();
    expect(ai.status()).toMatchObject({ phase: 'ready', mode: 'cpu' });
    expect(engine.launchPref()).toEqual({ kind: 'cpu', ngl: 0 });
  });

  it('tudo falha → status de erro com a causa em português (lida no registro do motor) e o registro técnico', async () => {
    const { ai } = mkAI({ platform: 'win32' }); // motor de GPU instalado: tenta GPU, GPU sem placa e depois o motor comum
    await ai.install(M1);
    process.env.FAKE_LLAMA_OOM = '1';
    await expect(ai.start()).rejects.toThrow(/Memória insuficiente/);
    const s = ai.status();
    expect(s.phase).toBe('error');
    expect(s.detail).toMatch(/Memória insuficiente/);
    expect(s.technical).toContain('unable to allocate');
    expect(starts().map((x) => x.ngl)).toEqual([99, 0, 0]); // as três tentativas foram feitas
    // depois de corrigido o problema, dá para tentar de novo sem reinstalar
    delete process.env.FAKE_LLAMA_OOM;
    await ai.start();
    expect(ai.status().phase).toBe('ready');
  });

  it('se o motor cair depois de pronto, a próxima mensagem o reinicia', async () => {
    const { ai } = mkAI();
    await ai.install(M1);
    await ai.start();
    const first = starts().length;
    const pid = ai.pid()!;
    expect(pid).toBeGreaterThan(0);
    process.kill(pid, 'SIGKILL');
    await vi.waitFor(() => expect(ai.status().phase).toBe('installed'), { timeout: 5000 });
    expect(ai.status().detail).toMatch(/parou/);
    const r = await chat(ai, 'oi');
    expect(r.text).toMatch(/Recebi/);
    expect(starts().length).toBe(first + 1);
  });

  describe('parar ou trocar a IA enquanto ela ainda está carregando', () => {
    const alive = (pid: number) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    /** Começa a carregar e só devolve quando o processo do motor já existe (e ainda não ficou pronto). */
    const startLoading = async (ai: LocalAI) => {
      process.env.FAKE_LLAMA_LOAD_MS = '3000';
      const outcome = ai.start().then(() => 'ok' as const, (e: Error) => e);
      await vi.waitFor(() => expect(ai.pid()).toBeGreaterThan(0));
      expect(ai.status().phase).toBe('starting');
      return { outcome, pid: ai.pid()! };
    };

    it('stop() cancela o carregamento (AbortError), não deixa processo, volta para "instalada" e depois dá para iniciar', async () => {
      const { ai } = mkAI();
      await ai.install(M1);
      const { outcome, pid } = await startLoading(ai);
      const t0 = Date.now();
      await ai.stop();
      expect(Date.now() - t0).toBeLessThan(2500); // não esperou o modelo terminar de carregar
      const r = await outcome;
      expect(r).toBeInstanceOf(Error);
      expect((r as Error).name).toBe('AbortError');
      expect(alive(pid)).toBe(false);
      expect(ai.pid()).toBeUndefined();
      expect(ai.status().phase).toBe('installed');
      expect(starts()).toHaveLength(1);

      delete process.env.FAKE_LLAMA_LOAD_MS;
      await ai.start();
      expect(ai.status().phase).toBe('ready');
      expect(starts()).toHaveLength(2);
      expect((await chat(ai, 'oi')).text).toMatch(/Recebi/);
    });

    it('parar durante a tentativa com placa de vídeo não dispara as outras tentativas da escada', async () => {
      const { ai } = mkAI({ platform: 'win32' }); // escada: gpu/99 → gpu/0 → cpu/0
      await ai.install(M1);
      const { outcome } = await startLoading(ai);
      await ai.stop();
      expect(((await outcome) as Error).name).toBe('AbortError');
      await new Promise((r) => setTimeout(r, 500)); // tempo para uma tentativa indevida aparecer
      expect(starts().map((x) => x.ngl)).toEqual([99]);
      expect(ai.pid()).toBeUndefined();
      expect(ai.status().phase).toBe('installed');
    });

    it('trocar de modelo no meio do carregamento: o antigo é cancelado e sobe o novo', async () => {
      const { ai, engine } = mkAI();
      await ai.install(M1);
      await engine.installModel(M2, () => undefined); // o M2 fica ativo
      const { outcome, pid } = await startLoading(ai);
      expect(starts()[0].args[1]).toContain(M2.id);
      await ai.switchModel(M1.id);
      expect(((await outcome) as Error).name).toBe('AbortError');
      expect(alive(pid)).toBe(false);
      expect(ai.status().phase).toBe('installed');

      delete process.env.FAKE_LLAMA_LOAD_MS;
      await ai.start();
      expect(ai.status()).toMatchObject({ phase: 'ready', model: M1.label });
      expect(starts()).toHaveLength(2);
      expect(starts()[1].args[1]).toContain(M1.id);
    });

    it('importar um .gguf no meio do carregamento cancela o antigo e usa o arquivo importado', async () => {
      const { ai } = mkAI();
      await ai.install(M1);
      const { outcome, pid } = await startLoading(ai);
      const own = path.join(newDir(), 'meu-modelo.gguf');
      fs.writeFileSync(own, gguf(16));
      await ai.importModel(own);
      expect(((await outcome) as Error).name).toBe('AbortError');
      expect(alive(pid)).toBe(false);

      delete process.env.FAKE_LLAMA_LOAD_MS;
      await ai.start();
      expect(starts().at(-1)!.args[1]).toBe(own);
      expect(ai.status()).toMatchObject({ phase: 'ready', model: 'meu-modelo' });
    });

    it('remover o modelo que está carregando cancela o carregamento antes de apagar os arquivos', async () => {
      const { ai, engine } = mkAI();
      await ai.install(M1);
      const { outcome, pid } = await startLoading(ai);
      await ai.removeModel(M1.id);
      expect(((await outcome) as Error).name).toBe('AbortError');
      expect(alive(pid)).toBe(false);
      expect(ai.status().phase).toBe('not-installed');
      expect(engine.activeModel()).toBeNull();
    });

    it('"reinstalar o motor" e "remover tudo" no meio do carregamento também deixam tudo parado e consistente', async () => {
      const { ai, engine } = mkAI();
      await ai.install(M1);
      let { outcome, pid } = await startLoading(ai);
      await ai.resetRuntime();
      expect(((await outcome) as Error).name).toBe('AbortError');
      expect(alive(pid)).toBe(false);
      expect(engine.runtimeExe('cpu')).toBeNull();
      expect(ai.status().phase).toBe('installed');

      delete process.env.FAKE_LLAMA_LOAD_MS;
      await ai.start(); // baixa o motor de novo e sobe
      expect(ai.status().phase).toBe('ready');

      await ai.stop();
      ({ outcome, pid } = await startLoading(ai));
      await ai.wipe();
      expect(((await outcome) as Error).name).toBe('AbortError');
      expect(alive(pid)).toBe(false);
      expect(ai.status().phase).toBe('not-installed');
    });

    it('quem chegou junto no mesmo carregamento recebe o mesmo cancelamento, e uma instalação por cima não deixa nada rodando', async () => {
      const { ai } = mkAI();
      await ai.install(M1);
      const { outcome, pid } = await startLoading(ai);
      const other = ai.ensureReady().then(() => 'ok' as const, (e: Error) => e);
      expect(await ai.install(M1)).toBe(true); // install() para o que estiver rodando antes de começar
      expect(((await outcome) as Error).name).toBe('AbortError');
      expect(((await other) as Error).name).toBe('AbortError');
      expect(alive(pid)).toBe(false);
      expect(ai.pid()).toBeUndefined();
      expect(ai.status().phase).toBe('installed');
    });
  });

  it('cancelar a instalação preserva o que já foi baixado e a próxima tentativa continua de onde parou', async () => {
    const slow = await startMockWeb({ assets, models: { [M1.repo]: { 'qwen2.5-coder-1.5b-instruct-q4_k_m.gguf': gguf(1200) } }, throttleBps: 600_000 });
    cleanup.push(() => slow.close());
    const engine = new EngineManager(newDir(), { releaseUrl: slow.releaseUrl, hfBase: slow.hfBase, platform: 'linux', arch: 'x64' });
    const { ai } = mkAI({ engine });
    const off = ai.onStatus((s) => {
      if (s.phase === 'installing' && s.progress?.stage === 'model' && s.progress.phase === 'download' && s.progress.done > 150_000) {
        off(); // só cancela uma vez
        ai.cancelInstall();
      }
    });
    expect(await ai.install(M1)).toBe(false);
    expect(ai.status().phase).toBe('not-installed');
    expect(ai.status().detail).toMatch(/cancelada/);
    expect(engine.runtimeExe('cpu')).not.toBeNull(); // o motor já tinha terminado
    expect(engine.activeModel()).toBeNull();
    const part = path.join(engine.root, 'models', M1.id, 'qwen2.5-coder-1.5b-instruct-q4_k_m.gguf.part');
    const partial = fs.statSync(part).size;
    expect(partial).toBeGreaterThan(0);

    expect(await ai.install(M1)).toBe(true);
    expect(slow.log.some((r: { range: string | null }) => r.range === `bytes=${partial}-`)).toBe(true);
    expect(ai.status().phase).toBe('installed');
  });

  it('falha de instalação vira status de erro legível (e dá para tentar de novo)', async () => {
    const ai = new LocalAI({ engine: new EngineManager(newDir(), { releaseUrl: `${web.base}/nada`, hfBase: web.hfBase, platform: 'linux', arch: 'x64' }), totalRamGB: 8 });
    expect(await ai.install(M1)).toBe(false);
    expect(ai.status().phase).toBe('error');
    expect(ai.status().detail).toMatch(/HTTP 404/);
    expect(ai.isInstalling()).toBe(false);
  });

  it('troca e remove modelos', async () => {
    const { ai, engine } = mkAI();
    await ai.install(M1);
    await engine.installModel(M2, () => undefined);
    await ai.start();
    expect(ai.status().model).toBe(M2.label);
    await ai.switchModel(M1.id);
    expect(ai.status().phase).toBe('installed');
    await ai.start();
    expect(ai.status().model).toBe(M1.label);
    expect(starts().at(-1)!.args[1]).toContain(M1.id);
    await ai.removeModel(M1.id);
    expect(engine.activeModel()!.model.id).toBe(M2.id);
    await ai.removeModel(M2.id);
    expect(ai.status().phase).toBe('not-installed');
  });

  it('"reinstalar o motor" no Windows baixa de novo o motor com placa de vídeo (e não só o comum)', async () => {
    const { ai, engine } = mkAI({ platform: 'win32' });
    await ai.install(M1);
    await ai.start();
    await ai.resetRuntime();
    expect(engine.runtimeExe('gpu')).toBeNull();
    expect(ai.status().phase).toBe('installed');
    await ai.start();
    expect(engine.runtimeExe('gpu')).not.toBeNull();
    expect(engine.runtimeExe('cpu')).toBeNull();
    expect(ai.status()).toMatchObject({ phase: 'ready', mode: 'gpu' });
  });

  it('sem internet e sem motor instalado, o erro mostrado é a própria causa', async () => {
    const engine = mkEngine();
    await engine.install(M1, 'cpu', () => undefined);
    const { ai } = mkAI({ engine: new EngineManager(engine.root, { releaseUrl: 'http://127.0.0.1:1/release', hfBase: 'http://127.0.0.1:1', platform: 'linux', arch: 'x64' }) });
    await ai.resetRuntime();
    await expect(ai.start()).rejects.toThrow(/Não consegui conectar/);
    expect(ai.status()).toMatchObject({ phase: 'error' });
    expect(ai.status().detail).toMatch(/Não consegui conectar/);
  });

  it('importa um .gguf próprio, troca para ele e não o apaga ao remover', async () => {
    const { ai, engine } = mkAI();
    await ai.install(M1);
    await ai.start();
    const own = path.join(newDir(), 'meu-modelo.gguf');
    fs.writeFileSync(own, gguf(16));
    await ai.importModel(own);
    expect(ai.status().phase).toBe('installed'); // o servidor foi parado para trocar de modelo
    await ai.start();
    expect(starts().at(-1)!.args[1]).toBe(own);
    expect(ai.status().model).toBe('meu-modelo');
    await ai.removeModel(engine.activeModel()!.model.id);
    expect(fs.existsSync(own)).toBe(true);
    await expect(ai.importModel(path.join(newDir(), 'nao-existe.gguf'))).rejects.toThrow();
  });

  it('remover tudo apaga motor e modelos baixados e deixa os arquivos do usuário em paz', async () => {
    const { ai, engine } = mkAI();
    await ai.install(M1);
    const own = path.join(newDir(), 'meu.gguf');
    fs.writeFileSync(own, gguf(4));
    await ai.importModel(own);
    await ai.start();
    await ai.wipe();
    expect(ai.status().phase).toBe('not-installed');
    expect(fs.existsSync(path.join(engine.root, 'models'))).toBe(false);
    expect(fs.readdirSync(engine.root).filter((n) => n.startsWith('runtime-'))).toEqual([]);
    expect(fs.existsSync(own)).toBe(true);
    expect(mkEngine(engine.root).activeModel()).toBeNull();
  });

  it('janela de contexto acompanha a RAM', async () => {
    const mk = (ram: number) => new LocalAI({ engine: mkEngine(), totalRamGB: ram });
    const a = mk(4);
    await a.install(M1);
    cleanup.push(() => a.stop());
    await a.start();
    expect(a.contextSize()).toBe(4096);
    expect(a.providerConfig().models[0].maxTokens).toBe(2048);
  });
});

// Tipos usados só para garantir que o contrato público se mantém
const _status: LocalStatus = { phase: 'ready' };
void _status;
