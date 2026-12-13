/* eslint-disable */
// "Internet" falsa para os testes: imita a API de releases do GitHub e a API de arquivos do
// Hugging Face (com redirecionamento, Range e quedas de conexão). Nada aqui fala com a rede real.
const http = require('node:http');
const crypto = require('node:crypto');

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

/**
 * opt.tag            etiqueta da versão (padrão "b9999")
 * opt.assets         { [nome]: Buffer }  arquivos do "release"
 * opt.digests        false para omitir o campo digest (como versões antigas da API)
 * opt.models         { [repo]: { [caminho]: Buffer } }  arquivos do repositório de modelos
 * opt.lieSize        { [caminho]: número }  tamanho inventado na listagem (testa falta de espaço)
 * opt.throttleBps    limita a velocidade dos downloads (para testar cancelamento)
 * opt.interrupt      { [caminho]: bytes }  corta a conexão 1 vez após N bytes
 * opt.hangOnce       { [caminho]: bytes }  trava a conexão 1 vez após N bytes
 * opt.ignoreRange    true = responde sempre 200 com o arquivo todo
 * opt.releases       [{ tag, prerelease?, assets: { [nome]: Buffer } }]  (mais nova primeiro) no formato real da API do GitHub:
 *                    /repo/releases/latest = a 1ª que não é pré-lançamento, /repo/releases/tags/:tag, /repo/releases?per_page=N.
 *                    Desde o llama.cpp 1.0 a versão "oficial" (v1.x) vem só com nightly-tag.txt e os programas ficam nas bNNNN.
 * opt.embedLimit    máximo de arquivos dentro do objeto da versão (a API real corta a lista); o resto vem em /repo/releases/:id/assets
 * opt.httpErrors     { [caminho]: status }  responde com esse erro HTTP (ex.: 403 de limite de consultas)
 */
async function startMockWeb(opt = {}) {
  const log = [];
  const interruptedOnce = new Set();
  const hungOnce = new Set();
  const tokens = new Map();
  let base = '';

  const serve = (req, res, buf, key) => {
    let start = 0;
    const range = /^bytes=(\d+)-/.exec(req.headers.range || '');
    let status = 200;
    const headers = { 'content-type': 'application/octet-stream', 'accept-ranges': 'bytes' };
    if (range && !opt.ignoreRange) {
      start = Number(range[1]);
      if (start >= buf.length) return void res.writeHead(416, { 'content-range': `bytes */${buf.length}` }).end();
      status = 206;
      headers['content-range'] = `bytes ${start}-${buf.length - 1}/${buf.length}`;
    }
    const body = buf.subarray(start);
    headers['content-length'] = String(body.length);
    res.writeHead(status, headers);

    const cut = opt.interrupt && opt.interrupt[key] !== undefined && !interruptedOnce.has(key) ? opt.interrupt[key] : null;
    const hang = opt.hangOnce && opt.hangOnce[key] !== undefined && !hungOnce.has(key) ? opt.hangOnce[key] : null;
    const limit = cut ?? hang;
    if (cut !== null) interruptedOnce.add(key);
    if (hang !== null) hungOnce.add(key);

    const chunk = opt.throttleBps ? Math.max(1, Math.floor(opt.throttleBps / 20)) : 64 * 1024;
    let pos = 0;
    let closed = false;
    res.on('close', () => (closed = true));
    const step = () => {
      if (closed) return;
      if (limit !== null && pos >= limit) {
        if (cut !== null) return void setTimeout(() => res.destroy(), 40); // dá tempo de o que já foi escrito sair
        return; // travado: não envia mais nada e não fecha
      }
      const end = Math.min(body.length, pos + chunk, limit !== null ? limit : Infinity);
      if (pos >= body.length) return void res.end();
      res.write(body.subarray(pos, end));
      pos = end;
      if (pos >= body.length) return void res.end();
      setTimeout(step, opt.throttleBps ? 50 : 0);
    };
    step();
  };

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    log.push({ path: url.pathname + url.search, range: req.headers.range || null, ua: req.headers['user-agent'] || null });
    const p = url.pathname;

    if (opt.httpErrors && opt.httpErrors[p]) return void res.writeHead(opt.httpErrors[p], { 'content-type': 'application/json' }).end('{"message":"erro simulado"}');

    if (opt.releases) {
      const assetsOf = (r) =>
        Object.keys(r.assets).map((name) => ({
          name,
          size: r.assets[name].length,
          browser_download_url: `${base}/dl/${encodeURIComponent(r.tag)}/${encodeURIComponent(name)}`,
          ...(opt.digests === false ? {} : { digest: 'sha256:' + sha256(r.assets[name]) }),
        }));
      const asJson = (r) => ({
        id: 1000 + opt.releases.indexOf(r),
        tag_name: r.tag,
        prerelease: !!r.prerelease,
        draft: false,
        assets: assetsOf(r).slice(0, opt.embedLimit || Infinity),
      });
      const listAssets = /^\/repo\/releases\/(\d+)\/assets$/.exec(p);
      if (listAssets) {
        const r = opt.releases[Number(listAssets[1]) - 1000];
        if (!r) return void res.writeHead(404, { 'content-type': 'application/json' }).end('{"message":"Not Found"}');
        const per = Math.min(100, Math.max(1, Number(url.searchParams.get('per_page')) || 30));
        const page = Math.max(1, Number(url.searchParams.get('page')) || 1);
        return void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(assetsOf(r).slice((page - 1) * per, page * per)));
      }
      const json = (code, body) => void res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(body));
      if (p === '/repo/releases/latest') {
        const r = opt.releases.find((x) => !x.prerelease);
        return r ? json(200, asJson(r)) : json(404, { message: 'Not Found' });
      }
      const byTag = /^\/repo\/releases\/tags\/(.+)$/.exec(p);
      if (byTag) {
        const r = opt.releases.find((x) => x.tag === decodeURIComponent(byTag[1]));
        return r ? json(200, asJson(r)) : json(404, { message: 'Not Found' });
      }
      if (p === '/repo/releases') {
        const n = Math.max(1, Number(url.searchParams.get('per_page')) || 30);
        return json(200, opt.releases.slice(0, n).map(asJson));
      }
      const dl = /^\/dl\/([^/]+)\/(.+)$/.exec(p);
      if (dl) {
        const r = opt.releases.find((x) => x.tag === decodeURIComponent(dl[1]));
        const buf = r && r.assets[decodeURIComponent(dl[2])];
        if (!buf) return void res.writeHead(404).end();
        return serve(req, res, buf, decodeURIComponent(dl[2]));
      }
    }

    if (p === '/release') {
      const names = Object.keys(opt.assets || {});
      const body = {
        tag_name: opt.tag || 'b9999',
        assets: names.map((name) => ({
          name,
          size: opt.assets[name].length,
          browser_download_url: `${base}/dl/${encodeURIComponent(name)}`,
          ...(opt.digests === false ? {} : { digest: 'sha256:' + sha256(opt.assets[name]) }),
        })),
      };
      return void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    }
    if (p.startsWith('/dl/')) {
      const name = decodeURIComponent(p.slice(4));
      const buf = opt.assets && opt.assets[name];
      if (!buf) return void res.writeHead(404).end();
      return serve(req, res, buf, name);
    }
    const tree = /^\/api\/models\/(.+)\/tree\/main$/.exec(p);
    if (tree) {
      const files = (opt.models || {})[tree[1]];
      if (!files) return void res.writeHead(404).end('{"error":"Repository not found"}');
      const entries = Object.keys(files).map((path) => {
        const size = (opt.lieSize && opt.lieSize[path]) ?? files[path].length;
        return { type: 'file', oid: sha256(Buffer.from(path)).slice(0, 40), size, path, lfs: { oid: sha256(files[path]), size, pointerSize: 134 } };
      });
      entries.push({ type: 'file', oid: 'abc', size: 1200, path: 'README.md' });
      return void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(entries));
    }
    const resolve = /^\/(.+?\/.+?)\/resolve\/main\/(.+)$/.exec(p);
    if (resolve) {
      // como o Hugging Face: primeiro um redirecionamento para uma "CDN"
      const repo = decodeURIComponent(resolve[1]);
      const file = decodeURIComponent(resolve[2]);
      if (!((opt.models || {})[repo] || {})[file]) return void res.writeHead(404).end();
      const token = crypto.randomBytes(6).toString('hex');
      tokens.set(token, { repo, file });
      return void res.writeHead(302, { location: `${base}/cdn/${token}` }).end();
    }
    const cdn = /^\/cdn\/(\w+)$/.exec(p);
    if (cdn) {
      const t = tokens.get(cdn[1]);
      if (!t) return void res.writeHead(404).end();
      return serve(req, res, opt.models[t.repo][t.file], t.file);
    }
    res.writeHead(404).end();
  });

  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  return {
    base,
    releaseUrl: opt.releases ? `${base}/repo/releases/latest` : `${base}/release`,
    hfBase: base,
    log,
    close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(() => r()); }),
  };
}

module.exports = { startMockWeb, sha256 };
