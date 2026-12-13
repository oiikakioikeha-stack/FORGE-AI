# Instalador do Forge AI 0.2.1

Baixe **`ForgeAI-Setup-0.2.1.exe`** (Windows 10/11, 64 bits) e execute.

- Se o Windows avisar "O Windows protegeu o seu PC", clique em *Mais informações* e depois em *Executar assim mesmo*: o programa não tem assinatura digital.
- Na primeira abertura, escolha o modelo de IA e clique em **Instalar a IA**. Isso precisa de internet e baixa de 1 a 9 GB (motor + modelo). Depois de instalada, a IA funciona sem internet, sem conta e sem chave de API.
- Se a 0.2.0 já estiver instalada, feche o Forge AI e execute o instalador novo: ele foi feito para atualizar no mesmo lugar e não mexe nas suas conversas nem na IA já baixada. Atualizar por cima também não foi testado em um Windows real.

SHA-256 do instalador:

```
0a9102ec116f3681d6dd86d5c640b38e127501d8504f277b47995fcde1924754
```

PowerShell: `Get-FileHash ForgeAI-Setup-0.2.1.exe`

## O que mudou na 0.2.1

A 0.2.0 **não conseguia instalar a IA**: parava na primeira etapa com "A versão v1.1.1 do llama.cpp não traz um pacote .zip para win32/x64". O motivo: desde a versão 1.0 do llama.cpp, a versão "oficial" no GitHub não traz mais os programas; ela só tem um arquivo `nightly-tag.txt` que aponta para a build (`bNNNN`) onde os programas estão. O Forge AI agora segue esse apontamento e, se ele não existir, procura nas versões recentes a primeira que tenha um pacote para o seu sistema.

Se mesmo assim a instalação falhar, a tela mostra uma frase curta e, em **Detalhes técnicos**, um relatório do que foi consultado, com o botão **Copiar detalhes**. Esse relatório mostra exatamente o que o GitHub devolveu.

## O que ainda não foi verificado

- O instalador foi gerado em Linux e **ainda não foi executado em um Windows real** (instalar, atualizar, desinstalar).
- O download real do motor (llama.cpp, GitHub) e do modelo (Hugging Face) **continua sem teste contra os servidores de verdade**: foi testado contra servidores simulados. O formato novo do llama.cpp foi reproduzido a partir de páginas públicas, e a lista de arquivos do modelo Qwen2.5 Coder 7B (dois arquivos, ~4,7 GB) foi conferida numa página pública do Hugging Face. A 0.2.0 já tinha passado em todos os testes simulados e mesmo assim falhou no Windows; por isso, trate esta versão também como não comprovada até a instalação funcionar no seu computador.
- A qualidade e a velocidade dos modelos reais não foram medidas.

Para reduzir o tamanho (limite de 100 MB do GitHub), o instalador inclui apenas os idiomas pt-BR e en-US do Chromium; a interface do Forge AI é toda em português.

`ForgeAI-Setup-0.1.0.exe` é a versão antiga (exigia chave de API e pasta de projeto) e fica aqui só como histórico. O instalador da 0.2.0 foi removido porque não conseguia instalar a IA. Use a 0.2.1.
