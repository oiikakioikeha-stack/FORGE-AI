# Forge AI

Aplicativo desktop para Windows: um assistente de engenharia de software com IA, interface escura estilo VS Code, editor de código, terminal, execução controlada de comandos, memória por projeto e suporte a vários provedores de IA (Anthropic Claude, OpenAI, Google Gemini, Ollama/modelos locais e qualquer API compatível com OpenAI).

Tecnologia: **Electron + TypeScript**, SQLite embutido (`node:sqlite`), CodeMirror 6. Não há dependências nativas para compilar.

---

## 1. Instalar e abrir

**Instalador:** execute `ForgeAI-Setup-0.1.0.exe`, escolha a pasta (padrão: `%LOCALAPPDATA%\Programs\Forge AI`, sem precisar de administrador) e conclua. Atalhos são criados no Menu Iniciar e na Área de Trabalho. Abra com dois cliques.

**Portátil:** extraia `ForgeAI-Portable-0.1.0.zip` e execute `Forge AI.exe`.

> O Windows SmartScreen pode avisar "editor desconhecido": o executável **não é assinado digitalmente** (assinar exige um certificado pago). Clique em *Mais informações → Executar assim mesmo*.

## 2. Configuração inicial (primeira vez)

1. Clique em **Abrir projeto…** (topo) e escolha a pasta do seu projeto — ou uma pasta vazia para começar do zero. A IA só enxerga o que estiver dentro dela.
2. Vá em **Configurações → Provedores de IA** e configure ao menos um:
   | Provedor | O que fazer |
   |---|---|
   | Anthropic Claude | Cole a chave de API (console.anthropic.com → API Keys) e clique em *Salvar chave*. |
   | OpenAI | Cole a chave (platform.openai.com → API keys). |
   | Google Gemini | Cole a chave (aistudio.google.com → Get API key). |
   | Ollama (local) | Instale o Ollama (ollama.com), baixe um modelo (`ollama pull qwen2.5-coder:7b`), deixe-o rodando e clique em *Buscar modelos no provedor*. Não precisa de chave nem de internet. |
   | Outro (LM Studio, OpenRouter, vLLM…) | *Adicionar provedor compatível com OpenAI*, informe a URL base (ex.: `http://127.0.0.1:1234/v1`) e, se houver, a chave. |
3. Os nomes de modelo pré-cadastrados são **sugestões**; edite, remova ou adicione qualquer ID (ou use *Buscar modelos no provedor*).
4. Escolha o modelo no seletor do topo. Em *Modelo em uso e fallback* defina a ordem de reserva caso o provedor principal falhe (rede, chave inválida, cota esgotada, erro 5xx).

As chaves são guardadas **criptografadas com o Windows (DPAPI, via `safeStorage`)**, em `%APPDATA%\Forge AI\vault.json`; nunca em texto puro nem no código. Se a criptografia não estiver disponível, o app se recusa a salvar a chave.

O aplicativo **não impõe limite próprio** de mensagens. Valem apenas os limites de contexto, cotas e preços de cada provedor.

## 3. Como usar

- **Conversa:** descreva a tarefa. A IA planeja, escreve arquivos, roda um comando de verificação (teste/compilação), lê os erros e corrige, até o limite de rodadas configurado (padrão 4). Ao final aparece um status honesto:
  - `testado` — um comando de verificação rodou e passou;
  - `analisado` — revisado pela IA, mas sem execução bem-sucedida;
  - `gerado` — apenas escrito.
  Pendências (falhas que a IA não resolveu, alterações recusadas) são listadas.
- **Código:** explorador, editor com realce de sintaxe e numeração de linhas (Python, JS/TS, C/C++, C#, Java, HTML/CSS, PHP, Lua, Rust, Go, SQL, PowerShell, Bash, JSON, Markdown), abas, pesquisa no projeto, histórico de versões com comparação e restauração, salvamento automático configurável, terminal integrado, painel de testes (detecta `npm test`, `pytest`, `dotnet test`, `cargo test`, `go test`…), painel de problemas (clique abre o arquivo na linha) e logs.
- **Contexto:** no explorador, o clipe (`+ contexto`) escolhe os arquivos que serão enviados ao modelo.
- **Memória:** conversas ficam salvas por projeto; em *Configurações → Memória e dados* há uma base de conhecimento por projeto (fatos que a IA deve lembrar). Dados de um projeto nunca aparecem em outro. Você pode **exportar** tudo em JSON, **apagar** um projeto ou **apagar tudo** (inclusive chaves).

## 4. Segurança — o que é e o que NÃO é

O que o app faz:
- Todo acesso a arquivos pela IA é confinado à pasta do projeto (bloqueia `..`, caminhos absolutos e links simbólicos para fora).
- Antes de sobrescrever um arquivo é feita cópia em `.forge/backups`; remoções vão para `.forge/trash` (recuperável). A gravação pela IA exige sua aprovação, com diff (pode ser desligada nas configurações; o backup continua).
- Comandos: destrutivos (`rm -rf`, `del /s`, `format`, registro do Windows, desligar, `curl | sh`, `git reset --hard`…) são **sempre bloqueados**; testes/compilações conhecidos rodam direto; qualquer outro comando, instalação de pacotes ou comando encadeado (`&&`, `;`, `|`, `>`) **pede sua aprovação**.
- Os comandos rodam na pasta do projeto, com limite de tempo, limite de saída e **sem as variáveis de ambiente que pareçam credenciais**. Chaves/tokens detectados são ocultados antes de irem a um modelo ou a um log. Arquivos como `.env`, `*.pem`, `id_rsa` nunca são enviados como contexto.
- A janela usa `contextIsolation`, `sandbox`, CSP restritiva e bloqueia navegação externa.

O que **não** é: a execução **não roda em contêiner/VM**. É um filtro de política + confirmação, não um isolamento de sistema operacional. Um comando que você aprovar tem as permissões da sua conta do Windows. Se precisa de isolamento forte, rode projetos não confiáveis dentro de uma VM ou do Windows Sandbox.

## 5. Atualizar

Não há atualização automática (exigiria um servidor de publicação). Para atualizar, execute o instalador da versão nova **por cima** da antiga: ele mantém a pasta, os atalhos, suas conversas, configurações e chaves (ficam em `%APPDATA%\Forge AI`, separados do programa). Feche o Forge AI antes. A versão portátil se atualiza substituindo a pasta.

**Desinstalar:** *Configurações do Windows → Aplicativos* (ou `Desinstalar.exe` na pasta do programa). Ele pergunta se você também quer apagar seus dados.

## 6. Compilar novamente

Requisitos: Node.js 22 ou superior (usa `node:sqlite`), npm. Em Windows:

```bat
npm install
npm test              :: 51 testes automatizados do núcleo
npm run typecheck
npm start             :: compila e abre o app em modo de desenvolvimento
npm run dist          :: gera release\ForgeAI-Setup-0.1.0.exe e a versão portátil (electron-builder)
```

Em Linux/macOS o `electron-builder` precisa do **Wine** para gerar o instalador NSIS. Alternativa sem Wine usada nesta entrega:

```bash
npm run build && npx electron-builder --win --x64 --dir      # gera release/win-unpacked (com ícone e metadados)
# instalador NSIS direto (makensis baixado pelo electron-builder em ~/.cache/electron-builder/nsis-*):
NSISDIR=<pasta nsis> $NSISDIR/linux/makensis -DVERSION=0.1.0 -DAPPDIR=$PWD/release/win-unpacked \
  -DOUTFILE=$PWD/release/ForgeAI-Setup-0.1.0.exe -DICON=$PWD/build/icon.ico -DSIZE_KB=$(du -sk release/win-unpacked | cut -f1) build/installer.nsi
```

## 7. Estrutura do código

```
src/core/providers/   anthropic, openai (e compatíveis), gemini, ollama, registry (fallback)
src/core/agent.ts     ciclo planejar → gravar → executar → corrigir → autocrítica (com limite de rodadas)
src/core/safety.ts    política de comandos, confinamento de caminhos, ocultação de segredos
src/core/runner.ts    execução com timeout, limite de saída e ambiente limpo
src/core/project.ts   árvore, leitura/gravação com backup, busca, histórico, diff
src/core/db.ts        SQLite: conversas, mensagens, notas por projeto, exportação/apagamento
src/core/vault.ts     cofre de chaves (criptografia injetada: DPAPI no app)
src/core/diagnostics.ts  extrai erros (Python, gcc, tsc, MSBuild, rustc, Go) e detecta comando de teste
src/main/             processo principal do Electron (IPC, janela, aprovações)
src/renderer/         interface (chat, código, configurações)
tests/                testes automatizados
build/                ícone e script do instalador
```

## 8. Limitações conhecidas (leia)

- O instalador e o `.exe` foram **gerados em Linux e não foram executados em um Windows real**. Foi testado o mesmo código do pacote (`app.asar`) rodando em Electron/Linux. O instalador NSIS foi compilado sem erros, mas sua execução no Windows (instalar, atualizar, desinstalar) **ainda precisa ser verificada por você**.
- Os adaptadores de Anthropic, Gemini, OpenAI e Ollama foram testados contra servidores simulados que imitam o formato documentado de cada API; **não foram testados contra os serviços reais** (não havia chaves). Se algum provedor mudar o formato, ajuste o arquivo correspondente em `src/core/providers/`.
- Os IDs de modelo pré-cadastrados podem ficar desatualizados; use *Buscar modelos* ou edite.
- O ciclo de revisão depende da qualidade do modelo escolhido; modelos locais pequenos seguem pior o protocolo de ações (`<forge:file>`, `<forge:run>`).
- Windows: a lista de comandos "seguros" assume ferramentas no `PATH` (Python, Node, .NET, etc.).
