# Instalador do Forge AI 0.2.0

Baixe **`ForgeAI-Setup-0.2.0.exe`** (Windows 10/11, 64 bits) e execute.

- Se o Windows avisar "O Windows protegeu o seu PC", clique em *Mais informações* e depois em *Executar assim mesmo*: o programa não tem assinatura digital.
- Na primeira abertura, escolha o modelo de IA e clique em **Instalar a IA**. Isso precisa de internet e baixa de 1 a 9 GB (motor + modelo). Depois de instalada, a IA funciona sem internet, sem conta e sem chave de API.

SHA-256 do instalador:

```
994a6bfecf01217f35e93d6975301e73e60a02fa42132cc12c976025d2773747
```

PowerShell: `Get-FileHash ForgeAI-Setup-0.2.0.exe`

## O que ainda não foi verificado

- O instalador foi gerado em Linux e **ainda não foi executado em um Windows real** (instalar, atualizar, desinstalar).
- O download real do motor (llama.cpp, GitHub) e do modelo (Hugging Face) **não pôde ser testado** onde o app foi construído; foi testado contra servidores simulados. Se algo falhar, o app mostra o motivo e os detalhes técnicos.
- A qualidade e a velocidade dos modelos reais não foram medidas.

Para reduzir o tamanho (limite de 100 MB do GitHub), o instalador inclui apenas os idiomas pt-BR e en-US do Chromium; a interface do Forge AI é toda em português.

`ForgeAI-Setup-0.1.0.exe` é a versão antiga (exigia chave de API e pasta de projeto) e fica aqui só como histórico. Use a 0.2.0.
