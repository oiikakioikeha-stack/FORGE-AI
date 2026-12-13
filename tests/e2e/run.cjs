#!/usr/bin/env node
/* eslint-disable */
// Teste ponta a ponta do Forge AI dentro do Electron de verdade: janela real, IPC real, banco real
// e processo "llama-server" real. A internet e o modelo são FALSOS (tests/fixtures), então isto
// prova que o app funciona de ponta a ponta, mas NÃO prova a qualidade da IA nem o comportamento
// no Windows, nem que os nomes de arquivo do llama.cpp / Hugging Face reais batem.
//
//   npm run build && xvfb-run -a node tests/e2e/run.cjs        (Linux, sem tela)
//   E2E_OUT=pasta  guarda as capturas de tela nessa pasta
//   E2E_APP=caminho  abre este app (ex.: release-0.2.0/win-unpacked/resources/app.asar) em vez da pasta do projeto
const { _electron } = require('playwright');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const { startMockWeb } = require('../fixtures/mock-web');
const { createZip, readZipEntries, readEntry } = require(path.join(ROOT, 'dist', 'core', 'zip'));
const { MODELS } = require(path.join(ROOT, 'dist', 'core', 'catalog'));

const OUT = process.env.E2E_OUT || fs.mkdtempSync(path.join(os.tmpdir(), 'forge-e2e-shots-'));
fs.mkdirSync(OUT, { recursive: true });
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-e2e-'));
const DATA = path.join(WORK, 'dados');
const ENGINE = path.join(WORK, 'motor');
const SAVE = path.join(WORK, 'salvos');
fs.mkdirSync(SAVE, { recursive: true });

// ---- apoio ------------------------------------------------------------------------------------
const results = [];
const errors = [];
let app;
let page;
let web;

const ok = (cond, msg) => {
  if (!cond) throw new Error(msg || 'condição falsa');
};
const eq = (a, b, msg) => {
  if (a !== b) throw new Error(`${msg ? msg + ': ' : ''}esperado ${JSON.stringify(b)}, veio ${JSON.stringify(a)}`);
};
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40);
const shot = (name) => page.screenshot({ path: path.join(OUT, `${name}.png`) });

async function step(name, fn) {
  const t0 = Date.now();
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`PASS  ${name}  (${Date.now() - t0} ms)`);
  } catch (e) {
    results.push({ name, ok: false, err: e.message });
    console.log(`FAIL  ${name}\n      ${String(e.message).split('\n').slice(0, 6).join('\n      ')}`);
    try {
      await shot(`FALHA-${slug(name)}`);
      console.log(`      chip: ${await chip()}`);
    } catch {
      /* sem captura */
    }
    for (const f of ['forge.log', 'llama-server.log']) {
      try {
        const tail = fs.readFileSync(path.join(DATA, 'logs', f), 'utf8').trim().split('\n').slice(-12).join('\n        ');
        console.log(`      ${f}:\n        ${tail}`);
      } catch {
        /* sem registro */
      }
    }
  }
}

const chip = () => page.locator('#ai-chip').innerText();
const waitChip = (re, timeout = 60000) =>
  page.waitForFunction(({ src, flags }) => new RegExp(src, flags).test(document.querySelector('#ai-chip')?.textContent || ''), { src: re.source, flags: re.flags }, { timeout });
const waitIdle = (timeout = 60000) => page.waitForFunction(() => !document.querySelector('.send.stop') && !document.querySelector('.msg.assistant.live'), null, { timeout });
async function send(text) {
  await page.locator('.composer-input').fill(text);
  await page.keyboard.press('Enter');
}
async function waitFile(file, timeout = 8000) {
  const t0 = Date.now();
  while (!fs.existsSync(file)) {
    if (Date.now() - t0 > timeout) throw new Error(`arquivo não foi criado: ${file}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}
const stubSave = (file) => app.evaluate(({ dialog }, f) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: f }); }, file);
const stubOpen = (file) => app.evaluate(({ dialog }, f) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] }); }, file);

// O Chromium cria um socket Unix dentro de TMPDIR e o caminho não pode passar de ~107 caracteres.
// Se o TMPDIR for comprido (comum em ambientes de CI), o Electron usa uma pasta curta dentro do projeto.
const SHORT_TMP = os.tmpdir().length > 50 ? path.join(ROOT, '.e2e-tmp') : null;

async function launch(extraEnv = {}) {
  if (SHORT_TMP) fs.mkdirSync(SHORT_TMP, { recursive: true });
  app = await _electron.launch({
    executablePath: path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron'),
    args: ['--no-sandbox', '--disable-gpu', process.env.E2E_APP || ROOT],
    cwd: ROOT,
    env: {
      ...process.env,
      FORGE_USER_DATA: DATA,
      FORGE_ENGINE_DIR: ENGINE,
      FORGE_LLAMA_RELEASE_URL: web.releaseUrl,
      FORGE_HF_BASE: web.hfBase,
      FORGE_RAM_GB: '16',
      ELECTRON_DISABLE_SECURITY_WARNINGS: '1',
      ...(SHORT_TMP ? { TMPDIR: SHORT_TMP } : {}),
      ...extraEnv,
    },
    timeout: 60000,
  });
  page = await app.firstWindow();
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`[console] ${m.text()}`);
  });
  page.on('pageerror', (e) => errors.push(`[pageerror] ${e.message}`));
  await page.waitForSelector('#app', { timeout: 30000 });
}
const quit = async () => {
  await app.close();
};

// ---- roteiro ----------------------------------------------------------------------------------
(async () => {
  const FAKE = fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'fake-llama-server.js'));
  const gguf = (mb) => Buffer.concat([Buffer.from('GGUF'), crypto.randomBytes(mb * 1024 * 1024)]);
  const models = {};
  for (const m of MODELS) models[m.repo] = { [`${m.repo.split('/')[1].replace(/-GGUF$/i, '').toLowerCase()}-q4_k_m.gguf`]: gguf(6) };
  const assets = { 'llama-b9999-bin-ubuntu-x64.zip': createZip([{ name: 'build/bin/llama-server', data: FAKE }, { name: 'build/bin/libfake.so', data: 'x' }]) };
  // Formato do llama.cpp 1.x: a versão "oficial" (a que /releases/latest devolve) não traz programas, só um nightly-tag.txt
  // que aponta para a build (bNNNN) onde eles estão. Foi isso que quebrou a instalação 0.2.0 no Windows.
  const releases = [
    { tag: 'v1.1.1', assets: { 'nightly-tag.txt': Buffer.from('b9999\n') } },
    { tag: 'b9999', prerelease: true, assets },
  ];
  web = await startMockWeb({ releases, models, throttleBps: 1_500_000 });
  console.log(`capturas em: ${OUT}\ndados do teste em: ${WORK}\n`);

  // ===== o motor não é encontrado (o caso que quebrou a 0.2.0 no Windows) =====
  // A versão "oficial" só aponta para uma build que não tem pacote para este sistema.
  const noEngine = await startMockWeb({
    releases: [
      { tag: 'v1.1.1', assets: { 'nightly-tag.txt': Buffer.from('b1234\n') } },
      { tag: 'b1234', prerelease: true, assets: { 'llama-b1234-bin-macos-arm64.zip': Buffer.from('x') } },
    ],
    models,
  });
  await launch({ FORGE_LLAMA_RELEASE_URL: noEngine.releaseUrl });
  await step('0. se o motor não for encontrado: frase curta na tela e o relatório em "Detalhes técnicos"', async () => {
    await page.getByRole('heading', { name: 'Vamos instalar a IA no seu computador' }).waitFor({ timeout: 20000 });
    await page.getByRole('button', { name: /Instalar a IA/ }).click();
    const box = page.locator('.setup .notice.bad');
    await box.waitFor({ timeout: 20000 });
    eq(await box.locator('b').first().innerText(), 'A instalação não terminou');
    const msg = await box.locator('p').first().innerText();
    ok(msg.length < 400, `frase longa demais (${msg.length} caracteres): ${msg}`);
    ok(/linux\/x64/.test(msg) && /Copiar detalhes/.test(msg), `frase da tela: ${msg}`);
    ok(!/mais tarde|nightly-tag|\|/.test(msg), `frase com detalhe técnico: ${msg}`);
    await box.locator('summary').click();
    const tech = await box.locator('pre').innerText();
    ok(/Versão mais recente \(v1\.1\.1\)/.test(tech) && /aponta para b1234/.test(tech) && /llama-b1234-bin-macos-arm64\.zip/.test(tech), `relatório: ${tech}`);
    ok(await box.getByRole('button', { name: /Copiar detalhes/ }).isVisible(), 'botão para copiar os detalhes');
    await shot('00-motor-nao-encontrado');
    ok(await page.getByRole('button', { name: /Instalar a IA/ }).isEnabled(), 'dá para tentar de novo');
  });
  await quit();
  await noEngine.close();

  await launch();

  // ===== primeira abertura =====
  await step('1. primeira abertura mostra a instalação da IA (sem pedir chave nem pasta)', async () => {
    await page.getByRole('heading', { name: 'Vamos instalar a IA no seu computador' }).waitFor({ timeout: 20000 });
    eq(await page.locator('#title').innerText(), 'Instalação da IA');
    ok(await page.locator('input[name=model][value="qwen2.5-coder-7b"]').isChecked(), 'com 16 GB o recomendado é o 7B');
    ok(/IA não instalada/.test(await chip()), `chip: ${await chip()}`);
    eq(await page.locator('input[type=password]').count(), 0, 'campos de senha/chave');
    eq(await page.locator('.opt').count(), 4, 'quantidade de modelos');
    await shot('01-instalacao');
  });

  await step('2. instalar: barra de progresso, cancelar e retomar de onde parou', async () => {
    await page.getByRole('button', { name: /Instalar a IA/ }).click();
    await page.locator('.bar[role=progressbar]').waitFor({ timeout: 10000 });
    await page.waitForFunction(() => {
      const v = Number(document.querySelector('.bar')?.getAttribute('aria-valuenow'));
      return /Baixando o modelo/.test(document.querySelector('.prog-title')?.textContent || '') && v >= 15 && v <= 90;
    }, null, { timeout: 40000 });
    ok(/Etapa \d de \d/.test(await page.locator('.prog-step').innerText()), 'texto da etapa');
    ok(/MB/.test(await page.locator('.prog-nums').innerText()), 'bytes baixados aparecem');
    await shot('02-progresso');
    await page.getByRole('button', { name: 'Cancelar' }).click();
    await page.getByText('Instalação cancelada').waitFor({ timeout: 15000 });
    ok(await page.getByRole('button', { name: /Instalar a IA/ }).isVisible(), 'botão de instalar volta');
    await shot('03-cancelado');
    await page.getByRole('button', { name: /Instalar a IA/ }).click();
    await page.waitForSelector('#view-chat.active', { timeout: 90000 });
    ok(web.log.some((e) => e.range && /\/cdn\//.test(e.path)), 'o download do modelo foi retomado com Range');
    const hit = (p) => web.log.some((e) => e.path.split('?')[0] === p);
    ok(hit('/repo/releases/latest') && hit('/dl/v1.1.1/nightly-tag.txt') && hit('/repo/releases/tags/b9999'), 'o motor foi buscado pelo nightly-tag.txt até a build com os programas');
    ok(hit('/dl/b9999/llama-b9999-bin-ubuntu-x64.zip'), 'o pacote do motor veio da build apontada');
  });

  await step('3. IA pronta e tela de conversa vazia com exemplos', async () => {
    await waitChip(/IA pronta/, 60000);
    eq(await page.locator('.starter').count(), 6, 'exemplos');
    ok(await page.locator('.composer-input').isVisible());
    eq(await page.locator('#title').innerText(), 'Nova conversa');
    ok(fs.existsSync(path.join(ENGINE, 'state.json')), 'estado do motor gravado');
    await shot('04-chat-vazio');
  });

  // ===== conversa =====
  await step('4. pedir um jogo: a resposta vem em arquivos, com cores e botões', async () => {
    await page.locator('.starter', { hasText: 'Jogo da cobrinha' }).click();
    ok((await page.locator('.composer-input').inputValue()).includes('cobrinha'), 'exemplo preencheu a caixa');
    await page.keyboard.press('Enter');
    await page.locator('.msg.user .bubble').first().waitFor({ timeout: 5000 });
    await page.locator('.codeblock').nth(1).waitFor({ timeout: 30000 });
    await waitIdle();
    eq(await page.locator('.codeblock').count(), 2, 'blocos de código');
    eq((await page.locator('.cb-file').allInnerTexts()).join(','), 'snake.py,requirements.txt', 'nomes dos arquivos');
    const first = page.locator('.codeblock').first();
    ok((await first.locator('.tok-keyword').count()) > 0, 'palavras-chave coloridas');
    ok((await first.locator('.tok-string').count()) > 0, 'textos coloridos');
    ok(await page.getByRole('button', { name: /Salvar tudo \(2 arquivos/ }).isVisible(), 'botão Salvar tudo');
    eq(await page.locator('.msg.assistant .meta').first().innerText(), 'Qwen2.5 Coder 7B (local)', 'modelo mostrado');
    ok((await page.locator('#title').innerText()).startsWith('Crie um jogo da cobrinha'), 'título da conversa');
    eq(await page.locator('.conv').count(), 1, 'conversas na lateral');
    eq(await page.locator('.conv-group').first().innerText(), 'Hoje');
    await shot('05-resposta-com-codigo');
  });

  await step('5. copiar, salvar um arquivo e salvar tudo em .zip', async () => {
    const first = page.locator('.codeblock').first();
    await first.getByRole('button', { name: /Copiar/ }).click();
    await page.getByText('Código copiado.').waitFor({ timeout: 5000 });
    const clip = await app.evaluate(({ clipboard }) => clipboard.readText());
    ok(clip.startsWith('import curses') && clip.includes('curses.wrapper(main)'), `área de transferência: ${clip.slice(0, 30)}`);

    const f1 = path.join(SAVE, 'snake.py');
    await stubSave(f1);
    await first.getByRole('button', { name: /Salvar/ }).click();
    await waitFile(f1);
    const txt = fs.readFileSync(f1, 'utf8');
    ok(txt.startsWith('import curses') && txt.endsWith('curses.wrapper(main)\n'), 'conteúdo do arquivo salvo');

    const zipFile = path.join(SAVE, 'projeto.zip');
    await stubSave(zipFile);
    await page.getByRole('button', { name: /Salvar tudo/ }).click();
    await waitFile(zipFile);
    const buf = fs.readFileSync(zipFile);
    const entries = readZipEntries(buf);
    eq(entries.map((e) => e.name).join(','), 'snake.py,requirements.txt', 'arquivos no zip');
    eq(readEntry(buf, entries[0]).toString('utf8'), txt, 'conteúdo no zip');
  });

  await step('6. resposta cortada: aviso, "Continuar" e junção sem duplicar', async () => {
    await send('Escreva o arquivo LONGO inteiro');
    await page.locator('#view-chat .notice.warn', { hasText: 'cortada' }).waitFor({ timeout: 30000 });
    ok((await page.locator('.cb-cut').count()) >= 1, 'bloco marcado como incompleto');
    await shot('06-resposta-cortada');
    await page.getByRole('button', { name: /Continuar de onde parou/ }).click();
    await page.waitForFunction(() => !document.querySelector('#view-chat .notice.warn') && !document.querySelector('.send.stop'), null, { timeout: 30000 });
    const last = page.locator('.msg.assistant').last();
    const text = await last.innerText();
    ok(text.includes('valor_29 = 29') && text.includes('valor_final = 99') && text.includes('Pronto, arquivo completo.'), 'texto emendado');
    eq(await last.locator('.codeblock').count(), 1, 'um bloco só depois de emendar');
    eq(await last.locator('.cb-cut').count(), 0, 'sem marca de incompleto');
    eq(await page.locator('.msg.assistant').count(), 2, 'a continuação não vira outra mensagem');
    eq(await page.locator('.msg.user').count(), 2, 'o pedido de continuar não aparece como mensagem do usuário');
  });

  await step('7. parar a resposta no meio: o texto parcial fica salvo', async () => {
    await send('Responda DEVAGAR por favor');
    await page.waitForFunction(() => (document.querySelector('.msg.assistant.live .body')?.textContent || '').includes('Linha 3'), null, { timeout: 25000 });
    ok(await page.locator('.send.stop').isVisible(), 'botão vira Parar');
    eq(await page.locator('.msg.assistant.live .avatar.forging').count(), 1, 'avatar "forjando"');
    await shot('07-escrevendo');
    await page.locator('.send.stop').click();
    await waitIdle(15000);
    const t = await page.locator('.msg.assistant').last().innerText();
    ok(t.includes('Linha 1 de uma') && !t.includes('Linha 120'), 'texto parcial mantido');
    await page.locator('#view-chat .notice.warn', { hasText: 'interrompida' }).waitFor({ timeout: 5000 });
  });

  await step('8. nova conversa (Ctrl+N) e voltar para a anterior pelo histórico', async () => {
    await page.keyboard.press('Control+n');
    await page.locator('.starter').first().waitFor({ timeout: 5000 });
    eq(await page.locator('#title').innerText(), 'Nova conversa');
    await page.locator('.conv-open').first().click();
    await page.locator('.msg.user').nth(2).waitFor({ timeout: 5000 });
    eq(await page.locator('.msg.user').count(), 3, 'mensagens do usuário');
    ok((await page.locator('.codeblock .tok-keyword').count()) > 0, 'código continua colorido');
  });

  // ===== reabrir o app =====
  await quit();
  await launch();

  await step('9. ao reabrir: a IA carrega sozinha (sem pedir instalação) e as conversas continuam', async () => {
    await waitChip(/IA pronta/, 60000);
    ok(!(await page.locator('#view-setup').evaluate((el) => el.classList.contains('active'))), 'não mostra a instalação');
    eq(await page.locator('.conv').count(), 1, 'conversa salva');
    await page.locator('.conv-open').first().click();
    await page.locator('.msg.user').nth(2).waitFor({ timeout: 5000 });
    eq(await page.locator('.codeblock').count(), 3, 'blocos de código salvos');
    await shot('08-reaberto');
  });

  await step('10. configurações: modelos, só processador, importar .gguf, modo online e volta', async () => {
    await page.locator('#open-settings').click();
    await page.locator('.settings h2').waitFor({ timeout: 5000 });
    await page.locator('.rows .badge.good', { hasText: 'em uso' }).waitFor({ timeout: 5000 });
    ok(/Qwen2\.5 Coder 7B/.test(await page.locator('.rows .row-item').first().innerText()), 'modelo em uso listado');
    await shot('09-configuracoes');

    await page.locator('.adv summary').click();
    await page.getByLabel(/Usar só o processador/).check();
    await page.waitForFunction(async () => (await window.forge.invoke('local:info')).data.cpuOnly === true, null, { timeout: 10000 });
    await waitChip(/IA pronta/, 30000);
    ok(await page.locator('.adv').evaluate((el) => el.open), 'opções avançadas continuam abertas depois de redesenhar');

    const gg = path.join(SAVE, 'meu-modelo.gguf');
    fs.writeFileSync(gg, Buffer.concat([Buffer.from('GGUF'), crypto.randomBytes(2048)]));
    await stubOpen(gg);
    await page.getByRole('button', { name: /Usar um arquivo \.gguf meu/ }).click();
    await page.getByText('adicionado', { exact: false }).first().waitFor({ timeout: 10000 });
    await page.waitForFunction(() => document.querySelectorAll('.rows .row-item').length === 2, null, { timeout: 10000 });
    ok(/arquivo seu/.test(await page.locator('.rows').innerText()), 'modelo importado marcado');
    await waitChip(/IA pronta/, 30000);

    await page.locator('.row-item', { hasText: 'meu-modelo' }).getByRole('button', { name: 'Tirar da lista' }).click();
    await page.locator('.modal .btn.danger').click();
    await page.waitForFunction(() => document.querySelectorAll('.rows .row-item').length === 1, null, { timeout: 10000 });
    ok(fs.existsSync(gg), 'o arquivo do usuário não é apagado');

    await page.getByLabel(/Online, com a minha chave/).check();
    await page.locator('.prov').first().waitFor({ timeout: 5000 });
    ok(/Online:/.test(await chip()), `chip no modo online: ${await chip()}`);
    await shot('10-configuracoes-online');
    await page.getByLabel(/Neste computador/).check();
    await waitChip(/IA pronta/, 30000);
    eq(await page.locator('.prov').count(), 0, 'provedores escondidos no modo local');
  });

  await step('11. apagar uma conversa pede confirmação', async () => {
    await page.locator('#open-settings').click();
    await page.locator('.conv').first().hover();
    await page.locator('.conv-del').first().click();
    await page.locator('.modal .btn.danger').click();
    await page.locator('.conv-empty').waitFor({ timeout: 5000 });
    eq(await page.locator('.conv').count(), 0);
    await page.locator('.starter').first().waitFor({ timeout: 5000 });
  });

  // ===== parar enquanto a IA ainda carrega =====
  await quit();
  await launch({ FAKE_LLAMA_LOAD_MS: '9000' });

  await step('12. "Parar" funciona também enquanto a IA ainda está carregando', async () => {
    await page.locator('.starter').first().waitFor({ timeout: 20000 });
    await waitChip(/Carregando a IA/, 10000);
    await send('Oi!');
    await page.locator('.send.stop').waitFor({ timeout: 5000 });
    await page.locator('.msg.assistant.live').getByText('Carregando a IA no seu computador', { exact: false }).waitFor({ timeout: 5000 });
    const t0 = Date.now();
    await page.locator('.send.stop').click();
    await waitIdle(5000);
    ok(Date.now() - t0 < 4000, `parou em ${Date.now() - t0} ms (o carregamento ainda ia demorar ~9 s)`);
    eq(await page.locator('#view-chat .notice.bad').count(), 0, 'parar não é erro');
    eq(await page.locator('.msg.assistant').count(), 0, 'nada foi gravado como resposta');
    ok(/Carregando a IA/.test(await chip()), `a IA segue carregando em segundo plano (chip: ${await chip()})`);
    await waitChip(/IA pronta/, 30000);
    await send('Agora sim, oi de novo');
    await page.locator('.msg.assistant', { hasText: 'Recebi' }).waitFor({ timeout: 20000 });
  });

  // ===== falha ao iniciar a IA =====
  await quit();
  await launch({ FAKE_LLAMA_OOM: '1' });

  await step('13. se a IA não inicia: aviso claro, erro na conversa e "Tentar de novo"', async () => {
    await page.locator('#banner .notice.bad').waitFor({ timeout: 60000 });
    ok(/mem/i.test(await page.locator('#banner').innerText()), `texto do aviso: ${await page.locator('#banner').innerText()}`);
    ok(/Problema com a IA/.test(await chip()), `chip: ${await chip()}`);
    await shot('11-erro-ia');
    await send('Oi, tudo bem?');
    await page.locator('.msg.notice-row .notice.bad', { hasText: 'Não consegui responder' }).waitFor({ timeout: 60000 });
    await app.evaluate(() => { delete process.env.FAKE_LLAMA_OOM; });
    await page.locator('.msg.notice-row').getByRole('button', { name: /Tentar de novo/ }).click();
    await page.locator('.msg.assistant', { hasText: 'Recebi 2 mensagens' }).waitFor({ timeout: 60000 });
    await waitChip(/IA pronta/, 30000);
    ok(await page.locator('#banner').evaluate((el) => el.hidden), 'aviso some depois que a IA volta');
    eq(await page.locator('.msg.user').count(), 1, 'a pergunta não foi duplicada ao tentar de novo');
  });

  await quit();

  await step('14. nenhum processo do motor de IA ficou para trás', async () => {
    let left = '';
    try {
      left = execFileSync('pgrep', ['-af', ENGINE], { encoding: 'utf8' });
    } catch {
      left = ''; // pgrep sai com 1 quando não acha nada
    }
    eq(left.trim(), '', 'processos restantes');
  });

  await step('15. nenhum erro no console da interface durante todo o roteiro', async () => {
    eq(errors.join('\n'), '', 'erros de console');
  });

  await web.close();
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} passos passaram. Capturas: ${OUT}`);
  if (!process.env.E2E_KEEP) fs.rmSync(WORK, { recursive: true, force: true });
  if (SHORT_TMP) fs.rmSync(SHORT_TMP, { recursive: true, force: true });
  process.exit(failed.length ? 1 : 0);
})().catch(async (e) => {
  console.error('ERRO FATAL no roteiro:', e);
  try {
    await shot('FALHA-fatal');
    await app?.close();
  } catch {
    /* ignorar */
  }
  try {
    await web?.close();
  } catch {
    /* ignorar */
  }
  process.exit(2);
});
