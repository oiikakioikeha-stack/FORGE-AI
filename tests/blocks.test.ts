import { describe, it, expect } from 'vitest';
import {
  CodeSegment, endsInsideFence, extractFiles, langFromFilename, langLabel, looksLikeFile, mergeContinuation, parseInfo, parseMessage, safePath, suggestFilename, titleFromRequest,
} from '../src/core/blocks';

const code = (s: ReturnType<typeof parseMessage>[number]) => s as CodeSegment;

describe('parseInfo (linha depois das três crases)', () => {
  it('formato pedido ao modelo: linguagem + nome do arquivo', () => {
    expect(parseInfo('python main.py')).toEqual({ lang: 'python', filename: 'main.py' });
    expect(parseInfo('java src/main/java/com/exemplo/MeuMod.java')).toEqual({ lang: 'java', filename: 'src/main/java/com/exemplo/MeuMod.java' });
  });
  it('variações que os modelos usam', () => {
    expect(parseInfo('main.py')).toEqual({ lang: 'python', filename: 'main.py' });
    expect(parseInfo('python:main.py')).toEqual({ lang: 'python', filename: 'main.py' });
    expect(parseInfo('python title="app.py"')).toEqual({ lang: 'python', filename: 'app.py' });
    expect(parseInfo('js filename=index.js {1,3}')).toEqual({ lang: 'javascript', filename: 'index.js' });
    expect(parseInfo('js // index.js')).toEqual({ lang: 'javascript', filename: 'index.js' });
    expect(parseInfo('html <!-- index.html -->')).toEqual({ lang: 'html', filename: 'index.html' });
  });
  it('só a linguagem, apelidos e linguagens desconhecidas', () => {
    expect(parseInfo('')).toEqual({ lang: '', filename: null });
    expect(parseInfo('py')).toEqual({ lang: 'python', filename: null });
    expect(parseInfo('C#')).toEqual({ lang: 'csharp', filename: null });
    expect(parseInfo('c++')).toEqual({ lang: 'cpp', filename: null });
    expect(parseInfo('Dockerfile')).toEqual({ lang: 'dockerfile', filename: null });
    expect(parseInfo('minhalinguagem')).toEqual({ lang: 'minhalinguagem', filename: null });
  });
  it('nunca devolve caminho que escape da pasta', () => {
    expect(parseInfo('python ../../etc/passwd.py').filename).toBe('etc/passwd.py');
    // caminho absoluto do Windows não é aceito como nome de arquivo (e, de qualquer forma, nunca sairia da pasta)
    const abs = parseInfo('python C:\\Users\\x\\app.py').filename;
    expect(abs === null || (!/^[A-Za-z]:|^\/|\.\./.test(abs))).toBe(true);
    const posix = parseInfo('python /etc/cron.d/job.py').filename;
    expect(posix === null || (!/^\/|\.\./.test(posix))).toBe(true);
  });
});

describe('safePath e looksLikeFile', () => {
  it('safePath', () => {
    expect(safePath('./src//a.py')).toBe('src/a.py');
    expect(safePath('/abs/x.py')).toBe('abs/x.py');
    expect(safePath('"a:b?.txt"')).toBe('a_b_.txt');
    expect(safePath('../..')).toBe('');
  });
  it('looksLikeFile', () => {
    for (const ok of ['main.py', 'src/Main.java', 'Dockerfile', 'pom.xml', '.gitignore', 'a-b_c.test.ts']) expect(looksLikeFile(ok), ok).toBe(true);
    for (const no of ['3.14', '1.2.3', 'hello', 'e.g.', '', 'a b.py', 'x'.repeat(200) + '.py']) expect(looksLikeFile(no), no).toBe(false);
  });
  it('linguagem pelo nome do arquivo', () => {
    expect(langFromFilename('src/App.tsx')).toBe('tsx');
    expect(langFromFilename('Dockerfile')).toBe('dockerfile');
    expect(langFromFilename('x.unknown')).toBe('');
    expect(langLabel('csharp')).toBe('C#');
    expect(langLabel('')).toBe('Código');
  });
});

describe('parseMessage', () => {
  it('separa texto e blocos, na ordem', () => {
    const segs = parseMessage('Aqui está:\n\n```python snake.py\nprint(1)\n```\n\nPara rodar: `python snake.py`.\n\n```bash\npip install x\n```');
    expect(segs.map((s) => s.type)).toEqual(['text', 'code', 'text', 'code']);
    expect(code(segs[1])).toMatchObject({ lang: 'python', filename: 'snake.py', code: 'print(1)', closed: true });
    expect(code(segs[3])).toMatchObject({ lang: 'bash', filename: null, code: 'pip install x' });
  });

  it('bloco ainda sendo escrito fica aberto', () => {
    const segs = parseMessage('Vou criar:\n```java Main.java\npublic class Main {\n  void a() {');
    expect(code(segs[1])).toMatchObject({ lang: 'java', filename: 'Main.java', closed: false });
    expect(code(segs[1]).code).toBe('public class Main {\n  void a() {');
  });

  it('aceita ~~~, CRLF e cerca de 4 crases contendo 3', () => {
    const a = parseMessage('~~~python\nx = 1\n~~~');
    expect(code(a[0])).toMatchObject({ lang: 'python', code: 'x = 1', closed: true });
    const b = parseMessage('```python\r\nx = 1\r\n```\r\ntexto');
    expect(code(b[0]).code).toBe('x = 1');
    expect(b[1]).toEqual({ type: 'text', text: 'texto' });
    const c = parseMessage('````markdown README.md\n# T\n```bash\nls\n```\n````');
    expect(c).toHaveLength(1);
    expect(code(c[0])).toMatchObject({ filename: 'README.md', closed: true });
    expect(code(c[0]).code).toBe('# T\n```bash\nls\n```');
  });

  it('texto sem código vira um único segmento', () => {
    expect(parseMessage('Só uma resposta.')).toEqual([{ type: 'text', text: 'Só uma resposta.' }]);
    expect(parseMessage('')).toEqual([]);
  });

  it('descobre o nome do arquivo pelo título logo acima do bloco', () => {
    const cases: [string, string][] = [
      ['**main.py**\n```python\nx=1\n```', 'main.py'],
      ['### `src/app.py`\n\n```python\nx=1\n```', 'src/app.py'],
      ['#### Arquivo: utils.py\n```python\nx=1\n```', 'utils.py'],
      ['Crie o arquivo `config.json` com este conteúdo:\n```json\n{}\n```', 'config.json'],
      ['index.html:\n```html\n<p>x</p>\n```', 'index.html'],
      ['1. `main.js`\n```javascript\nx\n```', 'main.js'],
    ];
    for (const [src, name] of cases) expect(code(parseMessage(src).find((s) => s.type === 'code')!).filename, src).toBe(name);
  });

  it('não confunde comandos nem frases ambíguas com nome de arquivo', () => {
    // arquivo citado antes de um bloco de shell: o bloco é o comando, não o arquivo
    expect(code(parseMessage('Instale o `requirements.txt`:\n```bash\npip install -r requirements.txt\n```')[1]).filename).toBeNull();
    // dois arquivos na mesma frase: ambíguo
    expect(code(parseMessage('Edite `a.py` e `b.py`:\n```python\nx=1\n```')[1]).filename).toBeNull();
    // extensão incompatível com a linguagem do bloco
    expect(code(parseMessage('**dados.csv**\n```python\nx=1\n```')[1]).filename).toBeNull();
    // frase longa sem marcação
    expect(code(parseMessage('Agora vamos ver como o arquivo main.py funciona em detalhes para você entender:\n```python\nx=1\n```')[1]).filename).toBeNull();
  });

  it('descobre o nome pelo comentário da primeira linha', () => {
    expect(code(parseMessage('```python\n# app.py\nprint(1)\n```')[0]).filename).toBe('app.py');
    expect(code(parseMessage('```java\n// File: src/Main.java\nclass Main {}\n```')[0]).filename).toBe('src/Main.java');
    expect(code(parseMessage('```html\n<!-- index.html -->\n<p/>\n```')[0]).filename).toBe('index.html');
    expect(code(parseMessage('```python\n# dados.csv\nx=1\n```')[0]).filename).toBeNull(); // extensão não combina
    expect(code(parseMessage('```python\n# apenas um comentário\nx=1\n```')[0]).filename).toBeNull();
  });

  it('nome explícito vale mais que as inferências', () => {
    const s = parseMessage('**outro.py**\n```python certo.py\n# errado.py\nx=1\n```');
    expect(code(s[1]).filename).toBe('certo.py');
  });
});

describe('endsInsideFence', () => {
  it('detecta bloco aberto', () => {
    expect(endsInsideFence('a\n```python\nx')).toBe(true);
    expect(endsInsideFence('a\n```python\nx\n```')).toBe(false);
    expect(endsInsideFence('````md\n```\nx\n```')).toBe(true);
    expect(endsInsideFence('sem cercas')).toBe(false);
  });
});

describe('extractFiles (Salvar tudo)', () => {
  it('usa os blocos com nome, na ordem, ignorando comandos e blocos abertos', () => {
    const files = extractFiles(parseMessage('```python a.py\nA\n```\n```bash\npip install x\n```\n```json package.json\n{}\n```\n```python b.py\nB'));
    expect(files.map((f) => f.name)).toEqual(['a.py', 'package.json']);
    expect(files[0].content).toBe('A\n');
  });
  it('se o mesmo arquivo aparece duas vezes, fica a versão mais recente (na posição da primeira)', () => {
    const files = extractFiles(parseMessage('```python a.py\nv1\n```\n```python b.py\nB\n```\n```python a.py\nv2\n```'));
    expect(files.map((f) => [f.name, f.content])).toEqual([['a.py', 'v2\n'], ['b.py', 'B\n']]);
  });
  it('sem nomes, dá nomes pela linguagem e pula comandos de terminal', () => {
    const files = extractFiles(parseMessage('```python\nA\n```\n```bash\nls\n```\n```python\nB\n```\n```javascript\nC\n```'));
    expect(files.map((f) => f.name)).toEqual(['codigo.py', 'codigo-2.py', 'codigo-3.js']);
  });
  it('nada para salvar → lista vazia', () => {
    expect(extractFiles(parseMessage('só texto'))).toEqual([]);
    expect(extractFiles(parseMessage('```bash\nls\n```'))).toEqual([]);
  });
  it('suggestFilename', () => {
    const seg = (o: Partial<CodeSegment>): CodeSegment => ({ type: 'code', lang: '', filename: null, code: 'x', closed: true, ...o });
    expect(suggestFilename(seg({ filename: 'src/a/B.java', lang: 'java' }))).toBe('B.java');
    expect(suggestFilename(seg({ lang: 'dockerfile' }))).toBe('Dockerfile');
    expect(suggestFilename(seg({ lang: 'rust' }))).toBe('codigo.rs');
    expect(suggestFilename(seg({ lang: 'csharp' }), 3)).toBe('codigo-3.cs');
    expect(suggestFilename(seg({}))).toBe('codigo.txt');
  });
});

describe('mergeContinuation (botão Continuar)', () => {
  it('junta e fecha o bloco', () => {
    const prev = 'Arquivo:\n\n```python grande.py\nvalor_1 = 1\nvalor_2 = 2\n';
    const merged = mergeContinuation(prev, 'valor_3 = 3\n```\n\nPronto.');
    expect(merged).toBe(prev + 'valor_3 = 3\n```\n\nPronto.');
    const segs = parseMessage(merged);
    expect(code(segs[1])).toMatchObject({ closed: true, filename: 'grande.py' });
    expect(code(segs[1]).code.split('\n')).toEqual(['valor_1 = 1', 'valor_2 = 2', 'valor_3 = 3']);
  });
  it('descarta a cerca de abertura repetida pela IA', () => {
    const prev = '```python a.py\nx = 1\ny = 2';
    const merged = mergeContinuation(prev, '```python a.py\nz = 3\n```');
    expect(merged).toBe('```python a.py\nx = 1\ny = 2\nz = 3\n```');
  });
  it('não descarta a cerca de fechamento', () => {
    expect(mergeContinuation('```python a.py\nx = 1', '\n```\nfim')).toBe('```python a.py\nx = 1\n```\nfim');
  });
  it('não duplica a última linha quando a IA a repete', () => {
    const merged = mergeContinuation('```js\nconst a = 1;\nconst b = soma(a, 2);', 'const b = soma(a, 2);\nconsole.log(b);\n```');
    expect(merged).toBe('```js\nconst a = 1;\nconst b = soma(a, 2);\nconsole.log(b);\n```');
  });
  it('insere quebra de linha quando faltava; não duplica quando já havia', () => {
    expect(mergeContinuation('linha 1', 'linha 2')).toBe('linha 1\nlinha 2');
    expect(mergeContinuation('linha 1\n', 'linha 2')).toBe('linha 1\nlinha 2');
    expect(mergeContinuation('linha 1\n', '\n\nlinha 2')).toBe('linha 1\nlinha 2');
    expect(mergeContinuation('texto', '')).toBe('texto');
  });
  it('texto normal (fora de bloco) simplesmente continua', () => {
    expect(mergeContinuation('Primeiro parágrafo.', 'Segundo parágrafo.')).toBe('Primeiro parágrafo.\nSegundo parágrafo.');
  });
});

describe('titleFromRequest (título da conversa)', () => {
  it('pedido curto vira o próprio título, sem quebras de linha', () => {
    expect(titleFromRequest('  faça um jogo\n da cobrinha  ')).toBe('faça um jogo da cobrinha');
  });
  it('pedido comprido é cortado numa palavra inteira e termina com reticências', () => {
    const t = titleFromRequest('Crie um jogo da cobrinha (snake) em Python com pontuação, níveis e música de fundo');
    expect(t).toBe('Crie um jogo da cobrinha (snake) em Python com…'); // "pontuação," não cabia inteira
    expect(t.length).toBeLessThanOrEqual(57);
  });
  it('não deixa pontuação pendurada antes das reticências', () => {
    expect(titleFromRequest('Faça um mod de Minecraft que adiciona espadas novas, com receitas, texturas e sons', 40)).toBe('Faça um mod de Minecraft que adiciona…');
  });
  it('palavra gigante sem espaços ainda é cortada no limite', () => {
    const t = titleFromRequest('a'.repeat(200));
    expect(t).toBe('a'.repeat(56) + '…');
  });
  it('vazio vira "Nova conversa"', () => {
    expect(titleFromRequest('   \n ')).toBe('Nova conversa');
  });
});
