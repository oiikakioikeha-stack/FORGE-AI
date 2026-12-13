#!/usr/bin/env node
/* eslint-disable */
// llama-server FALSO, usado só nos testes. Fala o mínimo do protocolo real: /health (503 enquanto
// "carrega"), /v1/models e /v1/chat/completions com streaming SSE. Não é uma IA: devolve textos fixos.
//
// Variáveis de ambiente que controlam o comportamento:
//   FAKE_LLAMA_LOAD_MS      atraso até /health responder 200 (padrão 150)
//   FAKE_LLAMA_FAIL_NGL=1   sai com erro de memória se -ngl > 0
//   FAKE_LLAMA_GPU_BROKEN=1 se existir o arquivo GPU_BUILD ao lado, sai como "DLL não encontrada"
//   FAKE_LLAMA_EXIT_CODE=N  sai imediatamente com esse código
//   FAKE_LLAMA_OOM=1        sempre sai com mensagem de falta de memória
//   FAKE_LLAMA_TOKEN_MS     atraso entre pedaços da resposta (padrão 4)
//   FAKE_LLAMA_DUMP=arquivo registra argumentos e corpos das requisições (JSON por linha)
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const args = process.argv.slice(2);
const arg = (name, def) => {
  const i = args.indexOf(name);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : def;
};
const port = Number(arg('--port', '0'));
const ngl = Number(arg('-ngl', '0'));
const model = arg('-m', '');
const dump = (obj) => {
  if (process.env.FAKE_LLAMA_DUMP) fs.appendFileSync(process.env.FAKE_LLAMA_DUMP, JSON.stringify(obj) + '\n');
};
dump({ kind: 'start', args, ngl, model, cwd: process.cwd(), gpuBuild: fs.existsSync(path.join(__dirname, 'GPU_BUILD')) });

if (process.env.FAKE_LLAMA_EXIT_CODE) {
  process.stderr.write('fake: saindo por pedido\n');
  process.exit(Number(process.env.FAKE_LLAMA_EXIT_CODE));
}
if (process.env.FAKE_LLAMA_OOM === '1') {
  process.stderr.write('ggml_vulkan: Device memory allocation of size 123456 failed\nllama_model_load: error loading model: unable to allocate CPU buffer\n');
  process.exit(3);
}
if (process.env.FAKE_LLAMA_GPU_BROKEN === '1' && fs.existsSync(path.join(__dirname, 'GPU_BUILD'))) {
  process.exit(0xc0000135);
}
if (process.env.FAKE_LLAMA_FAIL_NGL === '1' && ngl > 0) {
  process.stderr.write('ggml_vulkan: Device memory allocation of size 123456 failed\nllama_model_load: error loading model: unable to allocate Vulkan0 buffer\n');
  process.exit(3);
}
if (model && !fs.existsSync(model)) {
  process.stderr.write('error: failed to load model ' + model + '\n');
  process.exit(1);
}

const loadMs = Number(process.env.FAKE_LLAMA_LOAD_MS ?? 150);
const tokenMs = Number(process.env.FAKE_LLAMA_TOKEN_MS ?? 4);
const readyAt = Date.now() + loadMs;
process.stderr.write(`fake llama-server: ouvindo em ${port}, ngl=${ngl}\n`);

const SNAKE = [
  'Aqui está um jogo da cobrinha simples em Python (usa só a biblioteca padrão):',
  '',
  '```python snake.py',
  'import curses',
  'import random',
  '',
  'def main(stdscr):',
  '    curses.curs_set(0)',
  '    stdscr.timeout(100)',
  '    h, w = stdscr.getmaxyx()',
  '    snake = [(h // 2, w // 2)]',
  '    food = (h // 3, w // 3)',
  '    d = (0, 1)',
  '    while True:',
  '        k = stdscr.getch()',
  '        if k == ord("q"):',
  '            break',
  '        head = (snake[0][0] + d[0], snake[0][1] + d[1])',
  '        snake.insert(0, head)',
  '        if head == food:',
  '            food = (random.randint(1, h - 2), random.randint(1, w - 2))',
  '        else:',
  '            snake.pop()',
  '',
  'curses.wrapper(main)',
  '```',
  '',
  'E um arquivo de dependências:',
  '',
  '```text requirements.txt',
  '# nenhuma dependência externa',
  '```',
  '',
  'Para rodar: `python snake.py` (no Windows, instale antes `pip install windows-curses`).',
].join('\n');

const LONG = 'Vou escrever o arquivo inteiro:\n\n```python grande.py\n' + Array.from({ length: 30 }, (_, i) => `valor_${i} = ${i}`).join('\n');
const CONTINUED = '\nvalor_final = 99\n```\n\nPronto, arquivo completo.';
const SLOW = Array.from({ length: 120 }, (_, i) => `Linha ${i + 1} de uma resposta bem lenta.`).join('\n');

function replyFor(body) {
  const msgs = body.messages || [];
  const last = msgs.filter((m) => m.role === 'user').pop();
  const text = last ? String(last.content) : '';
  if (/Continue exatamente de onde parou/i.test(text)) return { text: CONTINUED, finish: 'stop' };
  if (/LONGO/.test(text)) return { text: LONG, finish: 'length' };
  if (/DEVAGAR/.test(text)) return { text: SLOW, finish: 'stop', slowMs: 70 };
  if (/cobrinha|snake/i.test(text)) return { text: SNAKE, finish: 'stop' };
  return { text: `Recebi ${msgs.length} mensagens. Última: "${text.slice(0, 60)}".`, finish: 'stop' };
}

const server = http.createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/health') {
    if (Date.now() < readyAt) return void res.writeHead(503, { 'content-type': 'application/json' }).end('{"error":{"message":"Loading model","code":503}}');
    return void res.writeHead(200, { 'content-type': 'application/json' }).end('{"status":"ok"}');
  }
  if (req.method === 'GET' && req.url === '/v1/models') {
    return void res.writeHead(200, { 'content-type': 'application/json' }).end('{"data":[{"id":"fake"}]}');
  }
  if (req.method === 'POST' && req.url === '/v1/chat/completions') {
    let data = '';
    req.on('data', (c) => (data += c));
    req.on('end', async () => {
      const body = JSON.parse(data || '{}');
      dump({ kind: 'chat', body });
      const { text, finish, slowMs } = replyFor(body);
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      let closed = false;
      res.on('close', () => (closed = true));
      for (let i = 0; i < text.length && !closed; i += 6) {
        const frame = { choices: [{ index: 0, delta: { content: text.slice(i, i + 6) }, finish_reason: null }] };
        res.write(`data: ${JSON.stringify(frame)}\n\n`);
        await new Promise((r) => setTimeout(r, slowMs ?? tokenMs));
      }
      if (!closed) {
        res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: finish }] })}\n\n`);
        res.write('data: [DONE]\n\n');
        res.end();
      }
    });
    return;
  }
  res.writeHead(404).end();
});
server.listen(port, '127.0.0.1');
process.on('SIGTERM', () => process.exit(0));
