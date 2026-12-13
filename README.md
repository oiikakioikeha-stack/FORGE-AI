# Forge AI

Uma IA de programação que **conversa em português e escreve o código que você pedir**, em qualquer linguagem: jogos, mods (por exemplo, de Minecraft), sites, scripts, automações, bots, APIs e programas de desktop. Roda **no seu próprio computador**, sem conta, **sem chave de API** e sem precisar escolher pasta de projeto.

O código aparece no chat, com cores por linguagem, e você pode **copiar**, **salvar cada arquivo** ou **salvar tudo num .zip** com um clique.

Tecnologia: **Electron + TypeScript**, SQLite embutido (`node:sqlite`), IA local com o [llama.cpp](https://github.com/ggml-org/llama.cpp) (`llama-server`) e modelos Qwen2.5-Coder em formato GGUF.

> **Leia a seção 8.** Esta versão foi gerada e testada em Linux. O instalador e o `.exe` **ainda não foram executados em um Windows de verdade**, e o download real da IA (GitHub e Hugging Face) **não pôde ser testado** onde o app foi construído.

---

## 1. Instalar e abrir

1. Execute `ForgeAI-Setup-0.2.1.exe`, escolha a pasta (padrão: `%LOCALAPPDATA%\Programs\Forge AI`, não precisa de administrador) e conclua. Atalhos são criados no Menu Iniciar e na Área de Trabalho.
2. O Windows SmartScreen pode avisar "O Windows protegeu o seu PC": o executável **não tem assinatura digital** (assinar exige um certificado pago). Clique em *Mais informações → Executar assim mesmo*.
3. Na **primeira abertura** o Forge AI mostra a tela *Vamos instalar a IA no seu computador*. Escolha o modelo (já vem marcado o que combina com a memória do seu PC) e clique em **Instalar a IA**. Ele baixa duas coisas:
   - o **motor** que executa a IA (`llama-server`, do projeto llama.cpp, pacote oficial publicado no GitHub; desde o llama.cpp 1.0 a versão "oficial" não traz programas e só aponta, num arquivo `nightly-tag.txt`, para a build `bNNNN` que os contém, e o app segue esse apontamento);
   - o **modelo** (arquivo `.gguf`, do Hugging Face), conferido por SHA-256 e tamanho.
4. Há barra de progresso com velocidade e tempo restante. Dá para **cancelar e retomar de onde parou** (os downloads continuam do ponto em que estavam). Depois de instalado, o Forge AI **funciona sem internet**.

Requisitos sugeridos: Windows 10/11 de 64 bits, 8 GB de memória ou mais (4 GB funciona só com o modelo menor), espaço livre igual ao tamanho do modelo mais algumas centenas de MB, processador recente (AVX2). Placa de vídeo é opcional: se houver uma compatível com Vulkan, o app tenta usá-la e, se não der certo, volta sozinho para o processador.

## 2. Usar

- Escreva o que quer no campo de baixo e aperte **Enter** (Shift+Enter quebra a linha). Os exemplos da tela inicial mostram pedidos típicos: jogo da cobrinha em Python, mod Fabric para Minecraft, API em Node, script em C# para Unity, script em Luau para Roblox, página de loja em HTML.
- **Parar** interrompe a resposta (o que já foi escrito fica salvo). Se a resposta foi cortada pelo limite de tamanho ou interrompida, aparece **Continuar de onde parou**, e o texto novo é emendado na mesma mensagem.
- Em cada bloco de código: **Copiar** e **Salvar** (escolhe onde gravar). Quando a resposta tem 2 ou mais arquivos aparece **Salvar tudo (.zip)**, e **Copiar resposta** copia o texto inteiro.
- As conversas ficam no menu da esquerda, agrupadas por data (Hoje, Ontem…). **Ctrl+N** abre uma conversa nova. Apagar uma conversa pede confirmação.
- O Forge AI **não executa** o código que escreve: ele só mostra. Rode e teste você mesmo antes de usar; o modelo pode errar, principalmente em APIs que mudam muito (como mods de Minecraft entre versões).

### Para obter respostas melhores

- Diga a linguagem, a versão e o objetivo (por exemplo, "mod Fabric para Minecraft 1.20.1 que adiciona uma espada de fogo").
- Peça por partes quando o projeto for grande: primeiro a estrutura, depois cada arquivo. Modelos locais pequenos se perdem em pedidos enormes.
- Se uma resposta trouxer erro ao rodar, cole a mensagem de erro na conversa e peça a correção.

## 3. Modelos

| Modelo | Download | Memória sugerida | Para quê |
|---|---|---|---|
| Qwen2.5 Coder 1.5B | ~1,1 GB | 4 GB | Trechos curtos e dúvidas simples (muito rápido). |
| Qwen2.5 Coder 3B | ~2,1 GB | 6 GB | Scripts e programas pequenos (rápido). |
| Qwen2.5 Coder 7B | ~4,7 GB | 10 GB | Melhor equilíbrio: jogos simples, mods, APIs e interfaces (médio). |
| Qwen2.5 Coder 14B | ~9 GB | 18 GB | Projetos maiores (lento sem uma boa placa de vídeo). |

Seja realista: um modelo que roda no seu computador é **bem menos capaz** que os grandes serviços online (Claude, GPT, Gemini). Ele serve para a maioria dos scripts, jogos e sites simples, mas erra mais e escreve menos código por resposta. O tamanho da conversa que a IA "enxerga" depende da memória do PC (4.096, 8.192 ou 16.384 tokens); conversas longas têm as mensagens mais antigas omitidas automaticamente.

A primeira mensagem depois de abrir o app pode demorar enquanto o modelo é carregado na memória (a IA começa a carregar sozinha ao abrir o programa). A velocidade de escrita depende do processador e da placa de vídeo.

## 4. Configurações

- **IA neste computador:** estado do motor, modelos instalados (usar, tirar da lista), adicionar outro modelo do catálogo e **Usar um arquivo .gguf meu** (o arquivo não é copiado nem apagado).
- **Opções avançadas:** *Usar só o processador* (não usa a placa de vídeo; útil se a IA travar ao carregar), instalar um modelo de outro repositório do Hugging Face, reinstalar o motor, abrir a pasta/registro do motor e **remover toda a IA baixada**.
- **Modo online (opcional):** em vez da IA local, usar um serviço com a **sua** chave (Anthropic, OpenAI, Gemini, Ollama ou qualquer API compatível com OpenAI). Nesse modo o texto da conversa é enviado ao provedor escolhido, o motor local é descarregado da memória, e é possível definir provedores reserva. As chaves são guardadas **criptografadas pelo Windows (DPAPI, via `safeStorage`)** em `%APPDATA%\Forge AI\vault.json`; se a criptografia não estiver disponível, o app se recusa a salvar a chave. Nada disso é necessário para usar o app.
- **Dados:** exportar conversas (JSON), apagar conversas, apagar chaves, abrir a pasta de dados.

Onde ficam os arquivos: conversas e configurações em `%APPDATA%\Forge AI`; motor e modelos em `%LOCALAPPDATA%\Forge AI\engine` (vários GB, fora da pasta que o Windows sincroniza em rede); registros de diagnóstico em `%APPDATA%\Forge AI\logs` (`forge.log` e `llama-server.log`).

## 5. Privacidade e segurança

- No modo local, **nada do que você escreve sai do computador**. A internet é usada apenas para baixar o motor (GitHub) e o modelo (Hugging Face), quando você clica em instalar.
- A interface roda com `contextIsolation`, `sandbox`, política de conteúdo restritiva (`connect-src 'none'`: a tela não faz requisições de rede; tudo passa pelo processo principal) e bloqueia navegação externa. O servidor da IA escuta apenas em `127.0.0.1`, numa porta livre escolhida na hora.
- O app **não executa** código gerado pela IA. (A versão 0.1 tinha editor, terminal e execução de comandos com política de segurança; esses módulos continuam no código-fonte, com testes, mas **não estão ligados** a esta versão.)
- Os downloads são conferidos por tamanho e por SHA-256: o do modelo vem do próprio Hugging Face; o do motor, quando o GitHub informa o checksum (senão, só pelo tamanho). O extrator de `.zip` rejeita caminhos que saiam da pasta de destino.

## 6. Atualizar e desinstalar

- **Atualizar:** execute o instalador novo **por cima** (feche o Forge AI antes). Conversas, configurações e a IA já baixada são mantidas.
- **Desinstalar:** *Configurações do Windows → Aplicativos* (ou `Desinstalar.exe` na pasta do programa). Ele pergunta se você também quer apagar **suas conversas/configurações** e, separadamente, **a IA baixada** (vários GB). Arquivos `.gguf` que você mesmo escolheu nunca são apagados.

## 7. Compilar e testar

Requisitos: Node.js 22 ou superior (usa `node:sqlite`), npm.

```bat
npm install
npm test              :: 187 testes automatizados (núcleo, IA local, blocos de código, banco)
npm run typecheck
npm start             :: compila e abre o app em modo de desenvolvimento
npm run dist          :: gera release\ForgeAI-Setup-0.2.1.exe e a versão portátil (electron-builder)
```

Teste ponta a ponta (abre o app de verdade e percorre 16 passos: instalação com progresso/cancelar/retomar, conversa, copiar/salvar/.zip, continuar, parar, reabrir, configurações, falhas). Em Linux precisa de `xvfb`:

```bash
xvfb-run -a npm run e2e        # no Windows: npm run e2e. Capturas de tela em $E2E_OUT (padrão: pasta temporária)
```

Esse roteiro usa um **servidor de downloads falso** e um **`llama-server` falso** (`tests/fixtures/`): ele valida o app, o instalador de IA e a comunicação, mas **não a qualidade nem a velocidade de nenhum modelo real**.

Em Linux/macOS o `electron-builder` precisa do **Wine** para gerar o instalador NSIS. Alternativa sem Wine, usada nesta entrega:

```bash
npm run build && npx electron-builder --win --x64 --dir --config.directories.output=release-0.2.1
# instalador NSIS direto (makensis baixado pelo electron-builder em ~/.cache/electron-builder/nsis-*):
NSISDIR=<pasta nsis> $NSISDIR/linux/makensis -DVERSION=0.2.1 -DAPPDIR=$PWD/release-0.2.1/win-unpacked \
  -DOUTFILE=$PWD/release-0.2.1/ForgeAI-Setup-0.2.1.exe -DICON=$PWD/build/icon.ico \
  -DSIZE_KB=$(du -sk release-0.2.1/win-unpacked | cut -f1) build/installer.nsi
```

Variáveis de ambiente só para desenvolvimento e testes: `FORGE_USER_DATA`, `FORGE_ENGINE_DIR`, `FORGE_LLAMA_RELEASE_URL`, `FORGE_HF_BASE`, `FORGE_RAM_GB`.

### Estrutura do código

```
src/core/catalog.ts   modelos oferecidos, recomendação por memória, tamanho do contexto
src/core/engine.ts    instala motor (llama.cpp) e modelos; progresso, retomada, SHA-256, espaço em disco
src/core/download.ts  download com retomada (Range), verificação e cancelamento
src/core/zip.ts       leitura/escrita de .zip (extração segura; "Salvar tudo")
src/core/server.ts    processo do llama-server (porta livre, espera o modelo carregar, parada segura)
src/core/localai.ts   estado da IA local: instalar, iniciar (GPU → processador), trocar/remover modelos
src/core/prompt.ts    instruções fixas enviadas à IA
src/core/history.ts   ajusta o histórico à janela de contexto
src/core/blocks.ts    separa texto e blocos de código, nomes de arquivo, junção de "Continuar"
src/core/providers/   modo online: anthropic, openai (e compatíveis, inclusive o servidor local), gemini, ollama
src/core/db.ts        SQLite: conversas e mensagens
src/core/vault.ts     cofre de chaves (criptografia injetada: DPAPI no app)
src/core/agent.ts, project.ts, runner.ts, safety.ts, diagnostics.ts   módulos da versão 0.1 (não ligados a esta versão)
src/main/             processo principal do Electron (janela, IPC, arquivos, área de transferência)
src/renderer/         interface (conversa, instalação da IA, configurações, realce de sintaxe)
tests/                testes automatizados, servidores falsos e roteiro ponta a ponta
build/                ícone e script do instalador
```

## 8. Limitações conhecidas (leia)

- **Nada disto foi executado em um Windows real.** O instalador e o `.exe` foram gerados em Linux; o mesmo código do pacote foi testado rodando em Electron/Linux. O instalador NSIS compila sem erros, mas instalar, atualizar e desinstalar no Windows **ainda precisa ser verificado por você**.
- **O download real da IA não foi testado.** O app procura o pacote do motor nas versões do llama.cpp e o modelo no Hugging Face, e escolhe os arquivos pelos nomes. No ambiente onde foi construído esses sites eram inacessíveis, então tudo foi testado contra servidores simulados. A **0.2.0 falhou exatamente aqui** no primeiro teste real (o llama.cpp 1.x mudou a forma de publicar o motor e os servidores simulados daquela versão ainda imitavam o formato antigo). A **0.2.1** segue o formato novo, descrito em páginas públicas e reproduzido nos testes, mas isso **continua sem prova contra o GitHub e o Hugging Face de verdade**. Se os nomes dos pacotes ou os parâmetros do `llama-server` mudarem de novo, a instalação ou a inicialização pode falhar: o app mostra uma frase curta e, em *Detalhes técnicos*, um relatório do que foi consultado (com botão *Copiar detalhes*), e dá para usar *Usar um arquivo .gguf meu* e *Reinstalar o motor*.
- **Qualidade e velocidade dos modelos reais não foram medidas.** Ver a seção 3.
- O motor do llama.cpp para Windows pode exigir o **Microsoft Visual C++ Redistributable (x64)** e, para a placa de vídeo, um driver com **Vulkan** atualizado; processadores muito antigos (sem AVX2) podem não conseguir iniciar. O app reconhece esses casos quando o Windows informa o erro e sugere o que fazer, mas isso também não foi testado em Windows.
- Os adaptadores do **modo online** (Anthropic, OpenAI, Gemini, Ollama) foram testados só contra servidores simulados que imitam o formato documentado de cada API, nunca contra os serviços reais. Os IDs de modelo pré-cadastrados podem ficar desatualizados; edite-os nas configurações.
- O **instalador não é assinado** (aviso do SmartScreen) e, para caber no limite de 100 MB do GitHub, inclui só os idiomas pt-BR e en-US do Chromium; a interface do Forge AI é toda em português.
- Não há atualização automática.
