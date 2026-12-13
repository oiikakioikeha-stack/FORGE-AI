import { describe, it, expect, afterAll, beforeAll } from 'vitest';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { MODELS, contextFor, customEntry, findModel, recommendModel } from '../src/core/catalog';
import { createZip, crc32, extractZip, readEntry, readZipEntries, safeZipName } from '../src/core/zip';
import { DownloadError, downloadFile, sha256File } from '../src/core/download';
import { SpeedMeter, parseRelease, planModelFiles, rankRuntimeAssets, HfTreeEntry } from '../src/core/engine';
import { approxTokens, fitHistory, replyBudget } from '../src/core/history';
import { OpenAIProvider } from '../src/core/providers/openai';
import { explainExit, diagnoseLog } from '../src/core/server';
// @ts-expect-error módulo JS de apoio aos testes
import { startMockWeb } from './fixtures/mock-web';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-engine-'));
afterAll(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));
let counter = 0;
const newDir = () => {
  const d = path.join(tmpRoot, `t${++counter}`);
  fs.mkdirSync(d, { recursive: true });
  return d;
};

describe('catálogo de modelos', () => {
  it('recomenda o modelo pela quantidade de RAM', () => {
    expect(recommendModel(3).id).toBe('qwen2.5-coder-1.5b');
    expect(recommendModel(5.9).id).toBe('qwen2.5-coder-1.5b');
    expect(recommendModel(6).id).toBe('qwen2.5-coder-3b');
    expect(recommendModel(11.9).id).toBe('qwen2.5-coder-3b');
    expect(recommendModel(12).id).toBe('qwen2.5-coder-7b');
    expect(recommendModel(128).id).toBe('qwen2.5-coder-7b');
  });
  it('tem ids únicos, repositórios válidos e exigências crescentes', () => {
    expect(new Set(MODELS.map((m) => m.id)).size).toBe(MODELS.length);
    for (const m of MODELS) expect(m.repo).toMatch(/^[\w.-]+\/[\w.-]+$/);
    const ram = MODELS.map((m) => m.minRamGB);
    expect([...ram].sort((a, b) => a - b)).toEqual(ram);
    expect(findModel('qwen2.5-coder-7b')?.repo).toBe('Qwen/Qwen2.5-Coder-7B-Instruct-GGUF');
    expect(findModel('nao-existe')).toBeUndefined();
  });
  it('limita o contexto pela RAM', () => {
    expect(contextFor(4)).toBe(4096);
    expect(contextFor(8)).toBe(8192);
    expect(contextFor(16)).toBe(16384);
  });
  it('aceita repositório próprio em vários formatos e recusa lixo', () => {
    expect(customEntry('https://huggingface.co/autor/modelo-GGUF/').repo).toBe('autor/modelo-GGUF');
    expect(customEntry('autor/modelo', 'q5_k_m').quant).toBe('q5_k_m');
    expect(() => customEntry('sem-barra')).toThrow(/autor\/nome/);
    expect(() => customEntry('../../etc/passwd')).toThrow();
  });
});

describe('zip', () => {
  it('cria e lê de volta (nomes com acento, binário e pastas)', () => {
    const bin = crypto.randomBytes(5000);
    const zip = createZip([
      { name: 'pasta/ação.txt', data: 'olá, mundo' },
      { name: 'dados.bin', data: bin },
      { name: 'vazio.txt', data: '' },
    ]);
    const entries = readZipEntries(zip);
    expect(entries.map((e) => e.name)).toEqual(['pasta/ação.txt', 'dados.bin', 'vazio.txt']);
    expect(readEntry(zip, entries[0]).toString('utf8')).toBe('olá, mundo');
    expect(readEntry(zip, entries[1]).equals(bin)).toBe(true);
    expect(readEntry(zip, entries[2]).length).toBe(0);
  });

  it('detecta dados corrompidos pelo CRC', () => {
    const zip = createZip([{ name: 'a.txt', data: 'conteúdo importante' }]);
    const i = zip.indexOf('importante');
    zip[i] ^= 0xff;
    expect(() => readEntry(zip, readZipEntries(zip)[0])).toThrow(/Checksum inválido/);
  });

  it('recusa arquivo que não é ZIP', () => {
    expect(() => readZipEntries(Buffer.from('isto não é um zip, só texto qualquer com mais de vinte e dois bytes'))).toThrow(/ZIP inválido/);
  });

  it('o CRC próprio bate com o do zlib', () => {
    expect(crc32(Buffer.from('123456789'))).toBe(0xcbf43926);
  });

  it('safeZipName remove "..", unidades e barras invertidas', () => {
    expect(safeZipName('../../etc/passwd')).toBe('etc/passwd');
    expect(safeZipName('C:\\Users\\x\\a.txt')).toBe('Users/x/a.txt');
    expect(safeZipName('')).toBe('arquivo.txt');
  });

  it('extractZip recusa entradas que escapam da pasta (zip-slip)', () => {
    const zip = createZip([{ name: 'aa/evil.txt', data: 'x' }]);
    const bad = Buffer.from(zip.toString('latin1').split('aa/evil.txt').join('../evil.txt'), 'latin1');
    expect(readZipEntries(bad)[0].name).toBe('../evil.txt');
    const dest = newDir();
    const f = path.join(dest, 'bad.zip');
    fs.writeFileSync(f, bad);
    const out = path.join(dest, 'out', 'inner');
    expect(() => extractZip(f, out)).toThrow(/insegura/);
    expect(fs.existsSync(path.join(dest, 'out', 'evil.txt'))).toBe(false);
  });

  const py = spawnSync('python3', ['-I', '-c', 'import zipfile']);
  it.skipIf(py.status !== 0)('lê um ZIP real com compressão deflate e permissões Unix (criado pelo Python)', () => {
    const dir = newDir();
    const file = path.join(dir, 'real.zip');
    const script = [
      'import sys, zipfile',
      'out = sys.argv[1]',
      'with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:',
      '    z.writestr("build/bin/llama-server", b"binario\\n" * 4000)',
      '    zi = zipfile.ZipInfo("build/bin/run.sh"); zi.external_attr = 0o755 << 16; zi.compress_type = zipfile.ZIP_DEFLATED',
      '    z.writestr(zi, b"#!/bin/sh\\necho oi\\n" * 100)',
      '    z.writestr("docs/ação.txt", "olá mundo\\n" * 50)',
    ].join('\n');
    expect(spawnSync('python3', ['-I', '-c', script, file]).status).toBe(0);
    expect(readZipEntries(fs.readFileSync(file)).some((e) => e.method === 8)).toBe(true);
    const out = path.join(dir, 'extraido');
    const written = extractZip(file, out);
    expect(written.length).toBe(3);
    expect(fs.readFileSync(path.join(out, 'build/bin/llama-server'), 'utf8')).toBe('binario\n'.repeat(4000));
    expect(fs.readFileSync(path.join(out, 'docs/ação.txt'), 'utf8')).toBe('olá mundo\n'.repeat(50));
    expect(fs.statSync(path.join(out, 'build/bin/run.sh')).mode & 0o111).not.toBe(0);
    expect(fs.statSync(path.join(out, 'build/bin/llama-server')).mode & 0o111).toBe(0);
  });
});

describe('downloader', () => {
  const data = crypto.randomBytes(900_000);
  const sha = crypto.createHash('sha256').update(data).digest('hex');
  let web: Awaited<ReturnType<typeof startMockWeb>>;
  let slow: Awaited<ReturnType<typeof startMockWeb>>;
  let noRange: Awaited<ReturnType<typeof startMockWeb>>;
  const names = ['ok.bin', 'cut.bin', 'hang.bin', 'part.bin', 'sizebig.bin', 'sizesmall.bin', 'badhash.bin', 'slow.bin', 'norange.bin'];
  beforeAll(async () => {
    const assets = Object.fromEntries(names.map((n) => [n, data]));
    web = await startMockWeb({ assets, interrupt: { 'cut.bin': 350_000 }, hangOnce: { 'hang.bin': 200_000 } });
    slow = await startMockWeb({ assets: { 'slow.bin': data }, throttleBps: 200_000 });
    noRange = await startMockWeb({ assets: { 'norange.bin': data }, ignoreRange: true });
  });
  afterAll(async () => {
    await web.close();
    await slow.close();
    await noRange.close();
  });
  const fast = { retryBaseMs: 10, stallMs: 5000 };

  it('baixa, confere o SHA-256 e só então dá o nome final', async () => {
    const dest = path.join(newDir(), 'ok.bin');
    const seen: string[] = [];
    let last = { done: 0, total: 0 };
    await downloadFile({
      url: `${web.base}/dl/ok.bin`, dest, expectedSize: data.length, expectedSha256: sha, ...fast,
      onProgress: (p) => { if (!seen.includes(p.phase)) seen.push(p.phase); if (p.phase === 'download') last = p; },
    });
    expect(fs.readFileSync(dest).equals(data)).toBe(true);
    expect(fs.existsSync(dest + '.part')).toBe(false);
    expect(seen).toEqual(['download', 'verify']);
    expect(last.done).toBe(data.length);
  });

  it('descarta o arquivo quando o SHA-256 não confere', async () => {
    const dest = path.join(newDir(), 'badhash.bin');
    const err = await downloadFile({ url: `${web.base}/dl/badhash.bin`, dest, expectedSha256: '0'.repeat(64), ...fast }).catch((e) => e);
    expect(err).toBeInstanceOf(DownloadError);
    expect(err.code).toBe('hash');
    expect(fs.existsSync(dest)).toBe(false);
    expect(fs.existsSync(dest + '.part')).toBe(false);
  });

  it('retoma com Range depois que a conexão cai no meio', async () => {
    const dest = path.join(newDir(), 'cut.bin');
    await downloadFile({ url: `${web.base}/dl/cut.bin`, dest, expectedSize: data.length, expectedSha256: sha, ...fast });
    expect(fs.readFileSync(dest).equals(data)).toBe(true);
    const reqs = web.log.filter((r: { path: string }) => r.path === '/dl/cut.bin');
    expect(reqs.length).toBeGreaterThanOrEqual(2);
    expect(reqs[0].range).toBeNull(); // a 1ª requisição pede o arquivo inteiro…
    const resumed = reqs.slice(1).filter((r: { range: string | null }) => r.range && /^bytes=[1-9]\d*-$/.test(r.range));
    expect(resumed.length).toBeGreaterThanOrEqual(1); // …e a seguinte continua de onde parou
  });

  it('retoma de um .part que já existia (ex.: app fechado no meio do download)', async () => {
    const dir = newDir();
    const dest = path.join(dir, 'part.bin');
    fs.writeFileSync(dest + '.part', data.subarray(0, 400_000));
    await downloadFile({ url: `${web.base}/dl/part.bin`, dest, expectedSize: data.length, expectedSha256: sha, ...fast });
    expect(fs.readFileSync(dest).equals(data)).toBe(true);
    const mine = web.log.filter((r: { path: string }) => r.path === '/dl/part.bin');
    expect(mine).toHaveLength(1);
    expect(mine[0].range).toBe('bytes=400000-');
  });

  it('recomeça do zero quando o servidor ignora o Range', async () => {
    const dir = newDir();
    const dest = path.join(dir, 'norange.bin');
    fs.writeFileSync(dest + '.part', data.subarray(0, 123_456));
    await downloadFile({ url: `${noRange.base}/dl/norange.bin`, dest, expectedSize: data.length, expectedSha256: sha, ...fast });
    expect(fs.readFileSync(dest).equals(data)).toBe(true);
  });

  it('detecta conexão travada e retoma', async () => {
    const dest = path.join(newDir(), 'hang.bin');
    const t0 = Date.now();
    await downloadFile({ url: `${web.base}/dl/hang.bin`, dest, expectedSize: data.length, expectedSha256: sha, retryBaseMs: 10, stallMs: 400 });
    expect(fs.readFileSync(dest).equals(data)).toBe(true);
    expect(Date.now() - t0).toBeLessThan(8000);
  });

  it('não insiste em erro HTTP definitivo (404)', async () => {
    const dest = path.join(newDir(), 'x.bin');
    const before = web.log.length;
    const err = await downloadFile({ url: `${web.base}/dl/nao-existe.bin`, dest, ...fast }).catch((e) => e);
    expect(err.code).toBe('http');
    expect(err.status).toBe(404);
    expect(web.log.length - before).toBe(1);
  });

  it('recusa arquivo maior que o esperado', async () => {
    const dest = path.join(newDir(), 'sizesmall.bin');
    const err = await downloadFile({ url: `${web.base}/dl/sizesmall.bin`, dest, expectedSize: data.length - 10, ...fast }).catch((e) => e);
    expect(err.code).toBe('size');
    expect(fs.existsSync(dest)).toBe(false);
  });

  it('falha de forma clara quando o arquivo vem menor que o esperado', async () => {
    const dest = path.join(newDir(), 'sizebig.bin');
    const err = await downloadFile({ url: `${web.base}/dl/sizebig.bin`, dest, expectedSize: data.length + 10, retries: 1, ...fast }).catch((e) => e);
    expect(err).toBeInstanceOf(DownloadError);
    expect(fs.existsSync(dest)).toBe(false);
  });

  it('pode ser cancelado, e o que já veio fica para a próxima vez', async () => {
    const dest = path.join(newDir(), 'slow.bin');
    const ctl = new AbortController();
    const err = await downloadFile({
      url: `${slow.base}/dl/slow.bin`, dest, expectedSize: data.length, signal: ctl.signal, ...fast,
      onProgress: (p) => { if (p.done > 100_000) ctl.abort(); },
    }).catch((e) => e);
    expect(err.code).toBe('aborted');
    expect(fs.existsSync(dest)).toBe(false);
    const partial = fs.statSync(dest + '.part').size;
    expect(partial).toBeGreaterThan(0);
    expect(partial).toBeLessThan(data.length);
    // continuar de onde parou
    await downloadFile({ url: `${slow.base}/dl/slow.bin`, dest, expectedSize: data.length, expectedSha256: sha, ...fast });
    expect(fs.readFileSync(dest).equals(data)).toBe(true);
    expect(slow.log.some((r: { range: string | null }) => r.range === `bytes=${partial}-`)).toBe(true);
  });

  it('pula o download se o arquivo final já existe com o tamanho certo', async () => {
    const dir = newDir();
    const dest = path.join(dir, 'ok.bin');
    fs.writeFileSync(dest, data);
    const before = web.log.length;
    await downloadFile({ url: `${web.base}/dl/ok.bin`, dest, expectedSize: data.length, ...fast });
    expect(web.log.length).toBe(before);
  });

  it('sha256File calcula o mesmo valor que o crypto', async () => {
    const f = path.join(newDir(), 'h.bin');
    fs.writeFileSync(f, data);
    expect(await sha256File(f)).toBe(sha);
  });
});

describe('escolha do pacote do llama.cpp', () => {
  // Nomes no formato que o projeto usa nas versões publicadas (simulados aqui; o app lê a lista real em tempo de execução).
  const mk = (names: string[]) => names.map((name) => ({ name, url: 'https://github.com/ggml-org/llama.cpp/releases/download/b9999/' + name, size: 1 }));
  const NEW = mk([
    'llama-b9999-bin-win-cpu-x64.zip', 'llama-b9999-bin-win-vulkan-x64.zip', 'llama-b9999-bin-win-cuda-12.4-x64.zip',
    'cudart-llama-bin-win-cuda-12.4-x64.zip', 'llama-b9999-bin-win-hip-radeon-x64.zip', 'llama-b9999-bin-win-sycl-x64.zip',
    'llama-b9999-bin-win-opencl-adreno-arm64.zip', 'llama-b9999-bin-win-cpu-arm64.zip', 'llama-b9999-bin-ubuntu-x64.zip',
    'llama-b9999-bin-ubuntu-x64.tar.gz', 'llama-b9999-bin-macos-arm64.zip', 'llama-b9999-xcframework.zip',
  ]);
  const OLD = mk([
    'llama-b3000-bin-win-avx-x64.zip', 'llama-b3000-bin-win-avx2-x64.zip', 'llama-b3000-bin-win-avx512-x64.zip',
    'llama-b3000-bin-win-noavx-x64.zip', 'llama-b3000-bin-win-openblas-x64.zip', 'llama-b3000-bin-win-vulkan-x64.zip',
    'llama-b3000-bin-win-cuda-cu12.2.0-x64.zip',
  ]);
  const names = (l: { name: string }[]) => l.map((a) => a.name);

  it('Windows x64: prefere Vulkan para GPU e o pacote de CPU para modo só-processador', () => {
    expect(rankRuntimeAssets(NEW, { platform: 'win32', arch: 'x64', kind: 'gpu' })[0].name).toBe('llama-b9999-bin-win-vulkan-x64.zip');
    expect(rankRuntimeAssets(NEW, { platform: 'win32', arch: 'x64', kind: 'cpu' })[0].name).toBe('llama-b9999-bin-win-cpu-x64.zip');
  });
  it('nunca escolhe pacotes que dependem de SDK de fabricante, de outro sistema ou de outra arquitetura', () => {
    const all = names(rankRuntimeAssets(NEW, { platform: 'win32', arch: 'x64', kind: 'gpu' }));
    expect(all).toEqual(['llama-b9999-bin-win-vulkan-x64.zip', 'llama-b9999-bin-win-cpu-x64.zip']);
  });
  it('Windows ARM64 e Linux têm suas próprias escolhas (e .tar.gz é ignorado)', () => {
    expect(names(rankRuntimeAssets(NEW, { platform: 'win32', arch: 'arm64', kind: 'cpu' }))).toEqual(['llama-b9999-bin-win-cpu-arm64.zip']);
    expect(names(rankRuntimeAssets(NEW, { platform: 'linux', arch: 'x64', kind: 'cpu' }))).toEqual(['llama-b9999-bin-ubuntu-x64.zip']);
    expect(rankRuntimeAssets(mk(['llama-b1-bin-ubuntu-x64.tar.gz']), { platform: 'linux', arch: 'x64', kind: 'cpu' })).toEqual([]);
  });
  it('nomes antigos: AVX2 antes de AVX512 (que trava em CPUs sem AVX-512)', () => {
    const cpu = names(rankRuntimeAssets(OLD, { platform: 'win32', arch: 'x64', kind: 'cpu' }));
    expect(cpu[0]).toBe('llama-b3000-bin-win-avx2-x64.zip');
    expect(cpu.indexOf('llama-b3000-bin-win-avx512-x64.zip')).toBeGreaterThan(cpu.indexOf('llama-b3000-bin-win-avx-x64.zip'));
    expect(cpu.some((n) => /cuda/.test(n))).toBe(false);
    expect(rankRuntimeAssets(OLD, { platform: 'win32', arch: 'x64', kind: 'gpu' })[0].name).toBe('llama-b3000-bin-win-vulkan-x64.zip');
  });
  it('lista vazia quando nada serve', () => {
    expect(rankRuntimeAssets([], { platform: 'win32', arch: 'x64', kind: 'gpu' })).toEqual([]);
  });

  it('parseRelease lê assets e o digest sha256 quando existe', () => {
    const sha = 'a'.repeat(64);
    const r = parseRelease({
      tag_name: 'b123',
      assets: [
        { name: 'a.zip', size: 10, browser_download_url: 'https://x/a.zip', digest: `sha256:${sha}` },
        { name: 'b.zip', size: 5, browser_download_url: 'https://x/b.zip', digest: 'md5:zzz' },
        { name: 'c.zip', size: 5 },
      ],
    });
    expect(r.tag).toBe('b123');
    expect(r.assets).toHaveLength(2);
    expect(r.assets[0].sha256).toBe(sha);
    expect(r.assets[1].sha256).toBeUndefined();
    expect(() => parseRelease({ nada: 1 })).toThrow(/inesperada/);
    expect(() => parseRelease(null)).toThrow();
  });
});

describe('escolha dos arquivos do modelo', () => {
  const sha = (c: string) => c.repeat(64).slice(0, 64);
  const f = (p: string, size = 1000, oid = sha('a')): HfTreeEntry => ({ type: 'file', path: p, size, lfs: { oid, size } });
  const entry = { repo: 'Qwen/Qwen2.5-Coder-7B-Instruct-GGUF', quant: 'q4_k_m' };

  it('escolhe o arquivo da quantização pedida e ignora o resto', () => {
    const plan = planModelFiles(
      [f('README.md'), f('qwen2.5-coder-7b-instruct-q2_k.gguf'), f('qwen2.5-coder-7b-instruct-q4_k_m.gguf', 4_700_000_000, sha('b')), f('qwen2.5-coder-7b-instruct-q8_0.gguf'), { type: 'directory', path: 'q4_k_m' }],
      entry,
    );
    expect(plan.files).toHaveLength(1);
    expect(plan.main).toBe('qwen2.5-coder-7b-instruct-q4_k_m.gguf');
    expect(plan.files[0].sha256).toBe(sha('b'));
    expect(plan.totalBytes).toBe(4_700_000_000);
    expect(plan.files[0].url).toBe('https://huggingface.co/Qwen/Qwen2.5-Coder-7B-Instruct-GGUF/resolve/main/qwen2.5-coder-7b-instruct-q4_k_m.gguf');
  });

  it('modelos em partes: baixa todas, em ordem, e usa a primeira em -m', () => {
    const plan = planModelFiles(
      [f('m-q4_k_m-00002-of-00003.gguf', 20), f('m-q4_k_m-00003-of-00003.gguf', 30), f('m-q4_k_m-00001-of-00003.gguf', 10)],
      entry,
    );
    expect(plan.files.map((x) => x.file)).toEqual(['m-q4_k_m-00001-of-00003.gguf', 'm-q4_k_m-00002-of-00003.gguf', 'm-q4_k_m-00003-of-00003.gguf']);
    expect(plan.main).toBe('m-q4_k_m-00001-of-00003.gguf');
    expect(plan.totalBytes).toBe(60);
  });

  it('recusa conjunto incompleto de partes', () => {
    expect(() => planModelFiles([f('m-q4_k_m-00001-of-00003.gguf'), f('m-q4_k_m-00003-of-00003.gguf')], entry)).toThrow(/incompletos/);
  });

  it('ignora mmproj/imatrix e prefere o nome mais curto', () => {
    const plan = planModelFiles([f('mmproj-q4_k_m.gguf'), f('m-imatrix-q4_k_m.gguf'), f('m-q4_k_m-imat.gguf'), f('m-q4_k_m.gguf')], entry);
    expect(plan.main).toBe('m-q4_k_m.gguf');
  });

  it('subpastas e caracteres especiais ficam codificados na URL; o arquivo vai para a pasta do modelo', () => {
    const plan = planModelFiles([f('Q4_K_M/modelo com espaço-q4_k_m.gguf')], entry, 'http://127.0.0.1:9/');
    expect(plan.files[0].url).toBe('http://127.0.0.1:9/Qwen/Qwen2.5-Coder-7B-Instruct-GGUF/resolve/main/Q4_K_M/modelo%20com%20espa%C3%A7o-q4_k_m.gguf');
    expect(plan.files[0].file).toBe('modelo com espaço-q4_k_m.gguf');
  });

  it('erro claro quando não há arquivo da quantização', () => {
    expect(() => planModelFiles([f('m-q8_0.gguf')], entry)).toThrow(/q4_k_m/);
  });

  it('sem LFS, só tamanho (sem checksum)', () => {
    const plan = planModelFiles([{ type: 'file', path: 'm-q4_k_m.gguf', size: 77 }], entry);
    expect(plan.files[0].size).toBe(77);
    expect(plan.files[0].sha256).toBeUndefined();
  });
});

describe('velocidade de download', () => {
  it('média em janela curta', () => {
    const m = new SpeedMeter(5000);
    m.push(0, 1000);
    m.push(1_000_000, 2000);
    m.push(3_000_000, 3000);
    expect(Math.round(m.bps())).toBe(1_500_000);
    m.push(3_000_000, 20_000); // parou de chegar: as amostras antigas saem da janela
    expect(m.bps()).toBe(0);
  });
});

describe('diagnóstico de falhas do motor', () => {
  it('traduz códigos de saída do Windows', () => {
    expect(explainExit(3221225781)).toMatch(/Visual C\+\+/);
    expect(explainExit(-1073741515)).toMatch(/Visual C\+\+/); // mesmo código, visto como inteiro com sinal
    expect(explainExit(3221225501)).toMatch(/AVX2/);
    expect(explainExit(3221225477)).toMatch(/somente o processador/);
    expect(explainExit(1)).toBeNull();
    expect(explainExit(null)).toBeNull();
  });
  it('reconhece causas conhecidas no registro', () => {
    expect(diagnoseLog('ggml_vulkan: Device memory allocation of size 1 failed\nunable to allocate Vulkan0 buffer')).toMatch(/Memória insuficiente/);
    expect(diagnoseLog('llama_model_load: error loading model: unknown model architecture: qwen99')).toMatch(/não conseguiu carregar/);
    expect(diagnoseLog('error: unknown argument: --foo')).toMatch(/parâmetros/);
    expect(diagnoseLog('tudo certo')).toBeNull();
  });
});

describe('histórico dentro da janela de contexto', () => {
  const sys = { role: 'system' as const, content: 'S'.repeat(300) };
  const turn = (role: 'user' | 'assistant', n: number) => ({ role, content: `${role}${n} ` + 'x'.repeat(600) });

  it('mantém tudo quando cabe', () => {
    const turns = [turn('user', 1), turn('assistant', 1), turn('user', 2)];
    const r = fitHistory(sys, turns, 8192, 2048);
    expect(r.messages).toHaveLength(4);
    expect(r.dropped).toBe(0);
    expect(r.messages[0]).toEqual(sys);
  });

  it('descarta as conversas mais antigas, mantém as recentes e começa por uma mensagem do usuário', () => {
    const turns = Array.from({ length: 40 }, (_, i) => turn(i % 2 === 0 ? 'user' : 'assistant', i));
    turns.push(turn('user', 99));
    const r = fitHistory(sys, turns, 2048, 512);
    expect(r.dropped).toBeGreaterThan(0);
    expect(r.messages[0].role).toBe('system');
    expect(r.messages[1].role).toBe('user');
    expect(r.messages[r.messages.length - 1].content.startsWith('user99')).toBe(true);
    const total = r.messages.reduce((s, m) => s + approxTokens(m.content), 0);
    expect(total).toBeLessThanOrEqual(2048 - 512);
  });

  it('corta o meio de uma mensagem gigante em vez de perdê-la', () => {
    const big = 'INÍCIO ' + 'a'.repeat(100_000) + ' FIM';
    const r = fitHistory(sys, [{ role: 'user', content: big }], 4096, 1024);
    const c = r.messages[1].content;
    expect(c.length).toBeLessThan(big.length);
    expect(c.startsWith('INÍCIO')).toBe(true);
    expect(c.endsWith('FIM')).toBe(true);
    expect(c).toContain('trecho omitido');
  });

  it('reserva espaço de resposta proporcional ao contexto', () => {
    expect(replyBudget(4096)).toBe(2048);
    expect(replyBudget(8192)).toBe(4096);
    expect(replyBudget(32768)).toBe(4096);
    expect(replyBudget(100)).toBe(256);
  });
});

describe('adaptador OpenAI-compatível (servidor local)', () => {
  let server: http.Server;
  let base = '';
  const bodies: Record<string, unknown>[] = [];
  beforeAll(async () => {
    server = http.createServer((req, res) => {
      let d = '';
      req.on('data', (c) => (d += c));
      req.on('end', () => {
        bodies.push(JSON.parse(d));
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Olá' }, finish_reason: null }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: ' mundo' }, finish_reason: null }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'length' }] })}\n\n`);
        res.end('data: [DONE]\n\n');
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`;
  });
  afterAll(() => server.close());

  const cfg = (kind: 'openai' | 'openai-compatible') => ({ id: 'x', kind, label: 'X', baseUrl: base, apiKey: kind === 'openai' ? 'k' : undefined, enabled: true, models: [] });

  it('servidores compatíveis recebem max_tokens e a resposta informa que foi cortada', async () => {
    const r = await new OpenAIProvider(cfg('openai-compatible')).chat([{ role: 'user', content: 'oi' }], { model: 'm', maxTokens: 123 });
    expect(r.text).toBe('Olá mundo');
    expect(r.finishReason).toBe('length');
    const b = bodies[bodies.length - 1];
    expect(b.max_tokens).toBe(123);
    expect(b.max_completion_tokens).toBeUndefined();
  });

  it('a OpenAI oficial continua recebendo max_completion_tokens', async () => {
    await new OpenAIProvider(cfg('openai')).chat([{ role: 'user', content: 'oi' }], { model: 'm', maxTokens: 77 });
    const b = bodies[bodies.length - 1];
    expect(b.max_completion_tokens).toBe(77);
    expect(b.max_tokens).toBeUndefined();
  });
});
