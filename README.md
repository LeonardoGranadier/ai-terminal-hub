# AI Terminal Hub

Coding Agent de terminal, em TypeScript/Node.js, que funciona com vários provedores de IA: OpenAI, Anthropic (Claude), Google Gemini, DeepSeek e Grok.

Abra um projeto, rode `ai-hub` e peça em linguagem natural. O agente investiga o código, propõe alterações com diff e executa testes. **Toda edição e todo comando passam pela sua aprovação.**

```text
▌ qual a cor de fundo do botão de login?
  ● Listando arquivos  12 arquivos
  ● Lendo src/button.css  9 linhas
A cor de fundo é vermelha (`red`) em `src/button.css:3`.
──────────────────────────────────────────────────────────────────
 [^_^] agente · deepseek-flash · 3 etapas · 2 ferramentas · …

▌ agora mude para verde
  ● Propondo alteração em src/button.css

╭─ Alterar src/button.css ──────────── +1 −1 ╮
│ 2   .botao {                               │
│ 3 −   background: red;                     │
│ 3 +   background: green;                   │
│ 4     padding: 8px;                        │
╰────────────────────────────────────────────╯
  Aplicar?  [s] sim, uma vez  [n] negar  [c] cancelar tarefa ❯ s

Arquivos alterados:
  • src/button.css
Revise com git diff. Para desfazer esta tarefa: /undo
```

Ao abrir, a CLI mostra o logo e os comandos principais, e o prompt fica numa caixa com a pasta, o modelo, o gasto do dia e o modo (`AGENTE` ou `CHAT`). Enquanto o modelo pensa, o Hubi, o mascote do AI Hub, aparece num spinner (`⠋ [•_•] pensando…`). As respostas em Markdown aparecem formatadas: títulos, negrito, código, listas e tabelas com bordas.

## Requisitos

- Node.js **22.5 ou superior**, porque o projeto usa o `node:sqlite`. Em versões anteriores, o `ai-hub` avisa e encerra.
- Chave de API de pelo menos um provedor.
- No Linux, o **bubblewrap** (`sudo apt install bubblewrap` ou `sudo dnf install bubblewrap`), para os comandos rodarem isolados (veja [Segurança](#segurança)). Sem ele a CLI funciona, mas avisa em cada aprovação que o comando roda sem isolamento.

## Instalação

Requer **Node.js 22.5 ou superior** (veja [Requisitos](#requisitos)).

### Instalar para usar (GitHub Packages)

O pacote é publicado num registro npm **privado** (GitHub Packages), não no npm público. Como o repositório é privado, cada máquina precisa de uma credencial de leitura uma única vez:

1. Gere um token no GitHub (Settings → Developer settings → **Personal access tokens (classic)**) com o escopo **`read:packages`**, numa conta que tenha acesso ao repositório.
2. Crie (ou edite) o `~/.npmrc` — no Windows, `%USERPROFILE%\.npmrc` — com:

   ```
   @leonardogranadier:registry=https://npm.pkg.github.com
   //npm.pkg.github.com/:_authToken=SEU_TOKEN
   ```

   Tem que ser o `.npmrc` da pasta pessoal: o `npm install -g` ignora o `.npmrc` de dentro de um projeto e procura o pacote no npm público, o que dá erro 404. No Linux e no macOS, proteja o arquivo com `chmod 600 ~/.npmrc`, porque ele guarda o token.

3. Instale globalmente:

   ```bash
   npm install -g @leonardogranadier/ai-terminal-hub
   ```

O comando global chama-se **`ai-hub`**. Para atualizar: `npm install -g @leonardogranadier/ai-terminal-hub@latest`. (A empresa pode apontar o escopo para o próprio registro interno em vez do GitHub Packages.)

### Instalar a partir do código (desenvolvimento)

```bash
git clone https://github.com/LeonardoGranadier/ai-terminal-hub.git
cd ai-terminal-hub
npm install
npm run build
npm link               # disponibiliza o comando global ai-hub
```

### Configuração inicial

Na primeira execução, o `ai-hub` cria o arquivo de configuração na pasta do usuário e mostra o caminho. Preencha nele a chave de pelo menos um provedor:

| Sistema | Pasta |
|---|---|
| Linux | `~/.config/ai-hub/` (ou `$XDG_CONFIG_HOME/ai-hub/`) |
| macOS | `~/Library/Application Support/ai-hub/` |
| Windows | `%APPDATA%\ai-hub\` |

A mesma pasta guarda o banco SQLite (`ai-hub.db`) com conversas, consumo e o registro do `/undo`. Ela é criada com acesso só para o seu usuário. Para usar outra pasta, defina `AI_HUB_HOME`.

Depois, em qualquer projeto:

```bash
cd ~/projetos/meu-site
ai-hub
```

A pasta onde você roda `ai-hub` vira o **workspace**: o agente só lê e escreve dentro dela. O `.env` e o banco SQLite ficam na pasta do usuário (acima), nunca no seu projeto.

Para desenvolver sem build: `npm run dev`, que usa a pasta atual como workspace.

Versões anteriores guardavam o `.env` e o banco na pasta de instalação. O `.env` de lá continua sendo lido quando não há um na pasta do usuário (útil com `npm run dev`), e o banco antigo (`data/ai-hub.db`) é copiado automaticamente para a pasta do usuário na primeira execução, sem apagar o original.

## Modos

| Modo | Como usar | O que faz |
|---|---|---|
| **Agente** (padrão) | Digite normalmente, ou `/agent PEDIDO` | Investiga o projeto com ferramentas, propõe edições e roda comandos com aprovação. Lembra das últimas mensagens da conversa. |
| **Chat** | `/mode chat`, ou `/chat MENSAGEM` | Conversa simples, sem acesso ao projeto. Mais barato. |

Use `/mode agent` para voltar ao agente.

### Imagens no prompt

Nos dois modos, arraste uma imagem (PNG, JPEG ou WebP) para o terminal ou digite o caminho dela na mensagem: `o que esse erro quer dizer? ~/Imagens/erro.png`. O terminal mostra `📎 imagem 1: erro.png (PNG, 240 KB)` e a imagem vai junto com o pedido. Contam como anexo os caminhos absolutos, com `~/`, `./`, `../`, `file://` ou `@` na frente (`@docs/tela.png`); um nome solto (`arrume o logo.png`) e um caminho que não existe continuam texto. Até 5 imagens por mensagem, cada uma até `MAX_IMAGE_BYTES`.

No modo chat, a imagem acompanha as próximas perguntas da mesma conversa (e entra no custo de cada uma). O histórico local guarda só `[imagem 1: erro.png]`, então ela não volta com `/resume`. O DeepSeek não lê imagens: a mensagem não é enviada e o terminal pede para trocar de modelo.

### Ferramentas do agente

| Ferramenta | Aprovação | Descrição |
|---|---|---|
| `list_files`, `search_code`, `read_file` | — | Navegação e leitura do workspace. |
| `git_status`, `git_diff`, `git_log` | — | Consulta ao Git, só leitura. |
| `edit_file` | **sim** | Substitui um trecho exato e único de um arquivo. Mostra o diff antes. |
| `create_file` | **sim** | Cria um arquivo novo, sem sobrescrever um existente. |
| `run_command` | **sim** | Executa um comando permitido (veja [Segurança](#segurança)). |
| `git_commit` | **sim** | Faz o commit só dos arquivos indicados (ou dos alterados na tarefa), apenas quando você pede. |

Na aprovação: `s` aprova uma vez, `n` (ou qualquer outra resposta) nega, e `c` cancela a tarefa. Quando você nega, o modelo é avisado e não deve insistir.

### Desfazer e interromper

- **`/undo`** reverte os arquivos alterados pela última tarefa do agente. Antes, mostra o diff e pede confirmação. Arquivos que você editou depois do agente são preservados. Pode ser repetido para tarefas anteriores e continua valendo depois de fechar a CLI: ficam guardadas as últimas 20 tarefas por projeto.
- **Alterações feitas por comandos** (um script aprovado que grava, cria ou apaga arquivos, por exemplo) também entram no `/undo`. Antes de cada comando aprovado, o conteúdo dos arquivos de texto do projeto é copiado em memória, até 20 MB no total. Depois do comando, o que mudou é listado e registrado na tarefa. Arquivos sem cópia (binários, extensões não reconhecidas como `.txt`, arquivos sensíveis ou maiores que `MAX_FILE_BYTES`) aparecem marcados como "sem cópia" e não são revertidos. Pastas ignoradas (`node_modules`, `dist`…) e arquivos `.env` ficam fora dessa verificação.
- **Ctrl+C** interrompe a tarefa atual: a chamada à API, o comando em execução ou a aprovação pendente. No prompt, dois toques seguidos saem da CLI.

## Comandos

| Comando | Descrição |
|---|---|
| `/help` | Ajuda |
| `/models` · `/models openai` | Listar provedores · modelos configurados de um provedor |
| `/model claude` · `/use 1` | Trocar provedor · selecionar modelo |
| `/current` | Provedor e modelo ativos |
| `/effort` · `/effort high` | Ver ou trocar o esforço de raciocínio do Claude (`low`, `medium`, `high`, `xhigh`, `max`) |
| `/mode` · `/mode chat` · `/mode agent` | Ver ou alternar o modo |
| `/mentor` · `/mentor on` · `/mentor off` | Ver ou alternar o modo mentor (veja [Modo mentor](#modo-mentor)) |
| `/skills` · `/skill ID PEDIDO` | Listar os tipos de tarefa prontos · rodar o agente com um deles (veja [Skills](#skills)) |
| `/permissions` · `/permissions perguntar` · `/permissions edicoes` · `/permissions livre` | Ver ou trocar o modo de permissão do agente (veja [Modos de permissão](#modos-de-permissão)) |
| `/notify` · `/notify on` · `/notify off` · `/notify test` | Avisos pelo Telegram: ver, ligar, desligar ou mandar um de teste (veja [Avisos pelo Telegram](#avisos-pelo-telegram)) |
| `/agent PEDIDO` · `/chat MSG` | Uso avulso do agente ou do chat |
| `/undo` | Desfazer a última tarefa do agente |
| `/new` · `/sessions` · `/resume 2` · `/session` | Conversas salvas |
| `/history` · `/clear` · `/delete 2` | Histórico da conversa |
| `/usage` · `/costs` · `/stats` | Tokens (com a parte vinda do cache), custo estimado por modelo e estatísticas |
| `/spend` | Gasto de hoje, do mês e dos últimos 7 dias em todas as conversas, por modelo e com o uso dos limites da política |
| `/workspace` · `/files` · `/read PATH` | Inspeção manual do workspace |
| `/mcp` | Servidores MCP da política da empresa, o estado de cada um e as ferramentas disponíveis |
| `/exit` | Sair |

## Modo mentor

Para quem está aprendendo ou quer entender o que o agente faz, `/mentor on` liga um modo em que ele, além de resolver a tarefa, **explica o porquê** de cada decisão e do código e aponta conceitos para estudar. Quando você só quer o resultado (ex.: "rápido", "só o código"), ele responde direto, sem aula. `/mentor off` desliga; `/mentor` mostra o estado atual. A escolha fica guardada entre sessões (em `preferencias.json`, na pasta de configuração) e aparece como `mentor` na barra de status. Para já começar ligado, use `AI_HUB_MENTOR=1`.

Você também pode escrever instruções pessoais num arquivo `instrucoes.md` na pasta de configuração (ex.: "explique em analogias", "prefira exemplos em TypeScript"): elas são somadas ao pedido. O modo mentor e o `instrucoes.md` ajustam **só o estilo das respostas** — ficam abaixo das regras de segurança e não as afrouxam, nem dispensam as aprovações. A política da empresa pode desligar os dois com `"personalInstructions": false`.

## Skills

Skills são tipos de tarefa prontos: um roteiro que vai junto com o seu pedido. Vêm com o ai-hub:

| ID | Skill | O que o agente faz |
|---|---|---|
| `corrigir-bug` | Corrigir bug | Acha a causa antes de mexer, faz a menor correção e roda os testes |
| `revisar` | Revisar código | Revisa o `git diff` (ou o que você indicar) sem editar e lista os problemas por gravidade |
| `explicar` | Explicar código | Explica como funciona, citando arquivo:linha, sem editar |
| `testes` | Escrever testes | Escreve testes no estilo do projeto e roda até passarem; se achar um bug, avisa |
| `funcionalidade` | Criar funcionalidade | Planeja com checklist, implementa em passos pequenos e roda os testes |

No terminal: `/skill corrigir-bug o login não funciona no celular`. Na página web, escolha no botão **Skill** ao lado da caixa de pedido.

Para criar as suas, ponha arquivos `.md` em `skills/` na pasta de configuração. O nome do arquivo é o ID, a primeira linha `# Nome` (opcional) é o nome mostrado e o resto são as instruções. Uma skill sua com o mesmo ID de uma pronta a substitui. A política da empresa desliga as skills pessoais com `"personalInstructions": false`. Skills ajustam o roteiro da tarefa, nunca as regras de segurança nem as aprovações.

**Plano da tarefa:** em tarefas com vários passos, o agente monta um checklist (ferramenta `update_plan`) e o atualiza a cada passo, com ✓ para feito, ▸ para em andamento e ○ para pendente. Ele aparece no terminal e na página.

## Navegador do agente

O agente tem um navegador próprio (Chromium, pelo Playwright) para **testar sites**: o do projeto rodando em `localhost` ou qualquer outro. Peça, por exemplo: "teste o site em http://localhost:3000: navegue nos menus, preencha o formulário de contato e, se algo quebrar, corrija e teste de novo". Ele abre a página, clica, preenche campos, confere o resultado e, se achar um erro no código do projeto, corrige e testa outra vez.

- **Como ele vê a página:** uma lista numerada dos elementos clicáveis e o texto visível. Nos modelos com visão (Claude, GPT, Gemini, Grok), também um print. Com o DeepSeek, só o texto, e funciona igual.
- **Na página web:** o print do que o navegador está vendo aparece ao vivo na conversa. Toque nele para ampliar. No terminal, cada passo mostra o título e o endereço.
- **Aprovações:** o primeiro acesso a cada site numa tarefa pede aprovação, assim como qualquer clique que envia formulário ou parece irreversível (enviar, comprar, pagar, apagar, confirmar) e o Enter que envia. Navegar e preencher campos não pede. No modo `livre`, nada pede.
- **Separado do seu navegador:** sem os seus logins, cookies e extensões, sem downloads, só `http(s)`, sem cache (para ver sempre a versão atual do site) e fechado depois de 10 minutos parado.
- **Instalação:** o Chromium do Playwright (cerca de 290 MB, em `~/.cache/ms-playwright`) é instalado com `npx playwright-core install chromium-headless-shell`. Sem ele, o ai-hub tenta o Google Chrome do sistema. `AI_HUB_BROWSER_PATH` aponta para outro Chrome ou Chromium.
- **Tarefas longas:** testar um site costuma passar das 15 etapas padrão. Responda "s" para continuar ou aumente `MAX_AGENT_STEPS`.

O que o agente lê nas páginas vai para o provedor de IA, e o texto passa pelo filtro de segredos. O print vai inteiro. A política da empresa desliga o navegador com `"browser": false`.

## Modos de permissão

`/permissions` escolhe quanto o agente pode fazer sem perguntar. A escolha fica guardada em `preferencias.json` e aparece na tela inicial. `AI_HUB_PERMISSIONS` define o modo pelo ambiente.

| Modo | O que muda |
|---|---|
| `perguntar` (padrão) | Toda edição, comando, commit e ferramenta MCP pede aprovação, com todas as travas descritas em [Segurança](#segurança). |
| `edicoes` | Edições e arquivos novos são aprovados sozinhos (cada um aparece numa linha e continua no `/undo`). Comandos, commits e MCP ainda perguntam. |
| `livre` | **Sem travas.** Nada pede aprovação. O `run_command` roda qualquer comando no shell do sistema (pipes, `&&`, `npm install`, `git push`, docker), sem isolamento, com internet e com todas as variáveis de ambiente, inclusive as chaves. O agente lê e grava em qualquer pasta, inclusive `.env`, chaves e `.git`. As saídas vão ao modelo sem o filtro de segredos e com os caminhos completos. |

No modo `livre`, o agente recebe instruções para só apagar, fazer push, deploy ou mexer em credenciais quando você pedir. Mas isso é uma instrução ao modelo, não uma trava: um arquivo, página ou saída com instruções escondidas (prompt injection) pode levá-lo a agir sozinho. Use em projetos e fontes em que você confia. O que o agente ler, inclusive o `.env`, vai para o provedor de IA.

## Página web (`ai-hub serve`)

Para usar o agente pelo celular ou por outro computador, rode na pasta do projeto:

```
ai-hub serve
```

Ele mostra o endereço (`http://127.0.0.1:7682`) e o **token de login**, que fica guardado em `serve-token` na pasta de configuração, com acesso só para o seu usuário. A página é uma conversa com o agente, feita primeiro para o celular. A resposta aparece enquanto chega, cada ferramenta usada vira uma linha, e cada edição, comando ou commit aparece num cartão com o diff e os botões **Aprovar**, **Negar** e **Cancelar tarefa**. A caixa de pedido tem os botões **Skill** (veja [Skills](#skills)), **Anexar** (prints e fotos PNG, JPEG ou WebP, da galeria ou da câmera, com as mesmas regras das imagens no terminal) e **🎤**, para ditar o pedido. O ditado usa o reconhecimento de voz do navegador; no Chrome, o áudio vai para o Google. Sem suporte, o botão some, e o microfone do teclado do celular continua funcionando. O plano da tarefa aparece como checklist no alto da resposta. Também dá para trocar de modelo, começar uma nova conversa e parar a tarefa. Quem reconecta (o celular que bloqueou a tela, outra aba) vê a conversa desde o começo. No Android, "Adicionar à tela inicial" deixa a página com cara de app.

Por padrão, o servidor só escuta nesta máquina (`127.0.0.1`). Para abrir no celular, coloque um proxy com HTTPS na frente:

- **Tailscale** (só os seus aparelhos): `sudo tailscale serve --bg 7682` e abra o endereço `https://<máquina>.<rede>.ts.net` no celular, com o app do Tailscale ligado.
- **Domínio próprio:** Cloudflare Tunnel com Cloudflare Access na frente, para exigir login com a sua conta antes de a página chegar ao seu PC.

Não exponha a porta direto na internet: o token é a última trava, não a única.

| Opção | Descrição |
|---|---|
| `--port N` | Porta (padrão: 7682, ou `AI_HUB_SERVE_PORT`) |
| `--host ENDEREÇO` | Endereço em que escuta (padrão: `127.0.0.1`, ou `AI_HUB_SERVE_HOST`). Outro endereço expõe a página sem HTTPS: o servidor avisa. |
| `--permissions MODO` | `perguntar` (padrão), `edicoes` ou `livre`, só nesta execução. A página **sempre começa em `perguntar`**, mesmo que o terminal esteja no modo livre. |
| `--url ENDEREÇO` | Endereço público da página (ou `AI_HUB_PUBLIC_URL`). Os avisos pelo Telegram levam esse link, para você tocar e aprovar. |
| `--new-token` | Gera um token novo; o anterior para de valer. `AI_HUB_SERVE_TOKEN` (24+ caracteres) substitui o arquivo. |

Segurança da página: o login dá um cookie `HttpOnly` e `SameSite=Strict` (com `Secure` atrás de HTTPS) que vale 30 dias; dez tokens errados em 15 minutos travam o login até a janela passar; toda ação exige um cabeçalho que outro site não consegue mandar; e a página bloqueia scripts que não sejam dela (Content-Security-Policy). Tudo o que vem do modelo, de arquivos ou de comandos aparece como texto, nunca como HTML. A política da empresa, os limites de custo, a auditoria (com `"channel": "web"`) e o `/undo` valem como no terminal. A página e o terminal são conversas separadas, gravadas no mesmo histórico.

## Avisos pelo Telegram

Para sair de perto do computador durante uma tarefa longa, o ai-hub pode avisar no Telegram quando:

- uma tarefa do agente termina (concluída, parada no limite de etapas ou de custo, ou com erro), se ela durou pelo menos o tempo mínimo;
- uma aprovação (edição, comando, commit, ferramenta MCP) está esperando você há esse tempo.

O tempo mínimo é 60 s (`AI_HUB_NOTIFY_MIN_SECONDS`), para o celular não apitar a cada pedido feito com você no terminal. Tarefas que você mesmo cancelou não geram aviso.

Para configurar:

1. No Telegram, fale com **@BotFather**, mande `/newbot` e copie o token que ele devolve.
2. Mande qualquer mensagem ao seu bot. Depois abra `https://api.telegram.org/bot<TOKEN>/getUpdates` no navegador e copie o número em `"chat":{"id":...}`.
3. Coloque `TELEGRAM_BOT_TOKEN` e `TELEGRAM_CHAT_ID` no `.env` da pasta de configuração e reabra a CLI.
4. Rode `/notify test`.

Com o bot configurado, os avisos já começam ligados. `/notify off` desliga e a escolha fica guardada em `preferencias.json`.

O aviso é **só um resumo**: o nome da pasta do projeto, a duração, quantos arquivos mudaram, o custo estimado e, numa aprovação, o caminho do arquivo ou o comando (cortado em 120 caracteres). Nunca vai o seu pedido, código, diffs nem a saída de comandos, e o texto passa pelo filtro de segredos antes de sair. Mesmo assim, ele fica nos servidores do Telegram: não use se nem os nomes de arquivos podem sair da máquina. O aviso é **só de ida**: o ai-hub não lê mensagens do Telegram, então nada é aprovado por lá. A política da empresa desliga os avisos com `"notifications": false`.

## Configuração (`.env`)

O arquivo fica na pasta do usuário (veja Instalação). Variáveis definidas no ambiente têm prioridade sobre ele.

| Variável | Descrição |
|---|---|
| `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `XAI_API_KEY`, `DEEPSEEK_API_KEY` | Chaves. Só os provedores com chave ficam disponíveis. |
| `BEDROCK_REGION` | Região da AWS para o Claude pelo Amazon Bedrock (ex.: `us-east-1`). Com ela, o provedor `bedrock` fica disponível, com o login da AWS da máquina (veja [AWS Bedrock e Google Vertex AI](#aws-bedrock-e-google-vertex-ai)). |
| `VERTEX_PROJECT_ID`, `VERTEX_REGION` | ID do projeto do Google Cloud e região do Vertex AI (padrão: `global`; também `us`, `eu` ou uma região como `europe-west4`). Com o projeto, o provedor `vertex` fica disponível, com o login do Google. |
| `OPENAI_MODEL`, `ANTHROPIC_MODEL`, `GEMINI_MODEL`, `XAI_MODEL`, `DEEPSEEK_MODEL`, `BEDROCK_MODEL`, `VERTEX_MODEL` | Modelo padrão de cada provedor. |
| `OPENAI_MODELS`, `ANTHROPIC_MODELS`, `GEMINI_MODELS`, `XAI_MODELS`, `DEEPSEEK_MODELS`, `BEDROCK_MODELS`, `VERTEX_MODELS` | Lista de modelos, separados por vírgula, para `/models` e `/use`. Para o Grok, `GROK_MODEL` e `GROK_MODELS` também são aceitos. |
| `ANTHROPIC_EFFORT` | Esforço de raciocínio do Claude (padrão: `medium`). Quanto maior, mais o modelo pensa: melhor em tarefas difíceis, porém mais lento e caro, porque o raciocínio é cobrado como saída. Também pode ser trocado na sessão com `/effort`. |
| `AI_HUB_MENTOR` | Com `1`, o modo mentor já começa ligado (veja [Modo mentor](#modo-mentor)). Também pode ser ligado na sessão com `/mentor`. |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | Bot e conversa para os avisos pelo Telegram (veja [Avisos pelo Telegram](#avisos-pelo-telegram)). Sem os dois, nenhum aviso é enviado. |
| `AI_HUB_BROWSER_PATH` | Chrome ou Chromium para o navegador do agente, no lugar do Chromium do Playwright (veja [Navegador do agente](#navegador-do-agente)). |
| `AI_HUB_NOTIFY_MIN_SECONDS` | Duração mínima, em segundos, de uma tarefa ou de uma aprovação parada para gerar aviso (padrão: 60; `0` avisa sempre). |
| `MAX_AGENT_STEPS` | Etapas por tarefa do agente antes de perguntar se deve continuar (padrão: 15). Cada "sim" libera mais 15. |
| `AGENT_CONTEXT_CHARS` | Tamanho do histórico de uma tarefa, em caracteres, a partir do qual os resultados e argumentos longos antigos de ferramentas são compactados, se isso economizar ao menos 25% desse valor (padrão: 120000). |
| `MAX_FILE_BYTES` | Tamanho máximo de arquivo para leitura e edição (padrão: 100000). |
| `MAX_PDF_BYTES` | Tamanho máximo de um PDF lido (padrão: 5000000). |
| `MAX_IMAGE_BYTES` | Tamanho máximo de uma imagem enviada ao modelo (padrão: 3000000). |
| `MAX_LIST_FILES` | Máximo de arquivos exibidos por `/files` (padrão: 100). |
| `COMMAND_TIMEOUT_MS` | Tempo limite de cada comando (padrão: 120000). |
| `HISTORY_RETENTION_DAYS` | Dias que o histórico local (conversas, `/undo`, `/log`) é mantido; o mais antigo é apagado ao abrir a CLI (padrão: sem prazo). A política da empresa pode definir um prazo menor. |
| `AI_HUB_POLICY` | Política adicional, que só aperta as regras da política do sistema (veja [Uso em empresas](#uso-em-empresas)). |
| `DEEPSEEK_BASE_URL` | Endereço alternativo da API do DeepSeek, para um proxy compatível (padrão: `https://api.deepseek.com`). Os testes da interface usam essa variável para apontar para um servidor falso local. |
| `AI_HUB_HOME` | Pasta do `.env` e do banco (padrão: a pasta do usuário, veja Instalação). Precisa estar no ambiente, não no `.env`. |
| `AI_HUB_DB_PATH` | Caminho alternativo só do banco SQLite (padrão: `ai-hub.db` na pasta do usuário). |
| `AI_HUB_TERMINAL_BG` | Com `0`, a CLI não troca o fundo da janela do terminal. Por padrão, num terminal interativo com cores, o fundo fica no tom da interface enquanto a CLI está aberta e volta à cor do seu perfil ao sair (o que já está no histórico de rolagem fica como foi desenhado). |
| `AI_HUB_ASCII` | Com `0`, força as bordas e os símbolos Unicode, para um terminal moderno que a detecção automática não reconhece. Com `1`, a interface usa só caracteres ASCII (`+`, `-`, `|`, `>`) em vez das bordas de caixa e símbolos. É o padrão automático no console antigo do Windows (fora do Windows Terminal e do VS Code) e com `TERM=dumb`. Cores seguem o padrão `NO_COLOR`. |

Os preços usados no custo estimado ficam em `src/config/pricing.ts`. São os preços públicos consultados em 21/10/2026, e o arquivo indica a fonte de cada um. A estimativa considera o cache de entrada informado pelo provedor, mas não outros descontos. No DeepSeek, usa o preço de pico, que é o mais alto. No Bedrock e no Vertex, sem preço próprio cadastrado, usa o preço do mesmo modelo na Anthropic ou no Google: endpoints regionais podem custar mais, e contratos com a nuvem costumam ter desconto. Modelos sem preço cadastrado mostram só os tokens.

## Segurança

As travas desta seção valem nos modos `perguntar` e `edicoes`. O modo `livre` desliga todas elas (veja [Modos de permissão](#modos-de-permissão)).

Para a avaliação por uma equipe de segurança (modelo de ameaças, fluxo de dados, o que não é garantido e recomendações de implantação), veja [SECURITY.md](SECURITY.md).

O agente foi feito para **não agir sem você**. No Linux, os comandos que ele roda ficam isolados; no macOS e no Windows, ainda não:

- **Workspace:** leitura e escrita só dentro da pasta atual. Caminhos com `..`, absolutos e symlinks que apontam para fora são bloqueados.
- **Arquivos sensíveis:** `.env*`, `.npmrc`, `.git-credentials`, `.netrc`, chaves SSH, `credentials.json`, `secrets.*`, contas de serviço (`service-account*.json`), certificados (`*.pem`, `*.key`) e as pastas de login das nuvens e de chaves (`.aws`, `.config/gcloud`, `.azure`, `.ssh`, `.gnupg`, `.kube`) nunca são lidos nem editados, e ficam fora do `git_diff` e dos comandos `git diff`, `git log`, `git show` e `git ls-files` aprovados no `run_command`, mesmo se estiverem versionados (a aprovação mostra `<exceto .env, chaves e credenciais>`; `git log --follow` não é aceito por isso). Edições em `.git`, `node_modules`, `dist` e `build` são bloqueadas. Só extensões de texto conhecidas são aceitas para ler e editar (`.ts`, `.js`, `.json`, `.md`, `.txt`, `.csv`, `.xml`, `.py`, `.java`, `.sql`, `.yml`, `.html`, `.css` e afins), com limite de tamanho por arquivo (`MAX_FILE_BYTES`, padrão 100 KB), que também vale para o `search_code`. **PDF é lido** (só leitura, nunca edição): o texto é extraído e passa pelos mesmos filtros; o arquivo tem um teto próprio (`MAX_PDF_BYTES`, padrão 5 MB) e o texto extraído é cortado por `MAX_FILE_BYTES`. Um PDF digitalizado (só imagem) avisa que não tem texto. **Imagens PNG, JPEG e WebP são lidas pelo agente** (só leitura, nunca edição) e enviadas inteiras ao modelo, que as enxerga. O formato é conferido pelos bytes do arquivo, não só pela extensão, e cada imagem tem um teto (`MAX_IMAGE_BYTES`, padrão 3 MB). **O filtro de segredos não enxerga dentro de imagens:** um print com uma senha ou chave vai como está. O DeepSeek não lê imagens; com ele, o agente pede para trocar de modelo. A política da empresa desliga a leitura de imagens com `"images": false`. Os nomes protegidos são reconhecidos com qualquer combinação de maiúsculas e com pontos ou espaços no fim (`.GIT`, `id_rsa.`), que o macOS e o Windows tratam como o mesmo arquivo.
- **Segredos dentro de arquivos:** antes de qualquer saída de ferramenta chegar ao modelo (arquivo lido, busca, diff, saída de comando), chaves conhecidas (OpenAI, Anthropic, Google, AWS, GitHub, npm, Slack, Stripe), JWTs, chaves privadas, senhas em URLs e valores de variáveis como `DB_PASSWORD=` são trocados por `[segredo omitido: tipo]`. A CLI avisa quando isso acontece. A detecção é por padrões: um segredo em formato desconhecido pode passar, então não guarde credenciais no código.
- **Edições:** o diff aparece antes. O arquivo é conferido de novo na hora de gravar e, se mudou durante a aprovação, a alteração é recusada. A gravação é atômica.
- **Comandos:** não há shell, então pipes, `&&` e redirecionamentos são recusados. Só são permitidos:
  - `npm test` e `npm run <script>`;
  - `npx <ferramenta local>`, que nunca baixa pacotes;
  - `tsc` e `node <arquivo>`;
  - Git só de leitura.

  Instalação, publicação e alterações no Git são bloqueadas no `run_command`. Também são recusados caminhos absolutos ou fora do workspace, opções do Git que gravam arquivos ou chamam programas externos (`--output`, `--ext-diff`, `--no-index`), opções do `node` que executam código inline ou carregam módulos (`-e`, `--require`, `--import`, `--inspect`) e opções de configuração do npm (`--script-shell`, `--prefix`). Argumentos para o script vão depois de `--` (`npm test -- --grep login`). As chaves de API não são repassadas aos comandos. A aprovação mostra o que o comando vai de fato executar: o script inteiro do `package.json`, junto com os `pre`/`post` que o npm roda, se o `npx` e o `tsc` vêm do projeto ou do sistema, e um aviso quando o projeto tem `.npmrc`, que pode mudar como o npm roda os scripts.
- **Aprovação fiel:** o comando aparece com aspas onde há ambiguidade, e comandos com caracteres de controle ou invisíveis (sequências ANSI, marcas bidi) são recusados. Diffs e mensagens de commit mostram esses caracteres como escapes visíveis (`\x1b`), então um arquivo não consegue esconder linhas do que você aprova.
- **Commits:** só pela ferramenta `git_commit`, que mostra a mensagem, os arquivos e um resumo das mudanças antes de pedir aprovação. Entram apenas os arquivos listados: o que você já tinha no stage fica de fora. Os hooks do repositório rodam normalmente, e a aprovação lista quais estão ativos (`pre-commit`, `commit-msg`…) e onde ficam. Push, reset e checkout nunca são feitos.
- **Repositórios de terceiros:** o `.git/config` pode definir programas que o git executa sozinho (`core.fsmonitor`, `diff.external`, filtros, `textconv`). Se o repositório define algum, o AI Terminal Hub não roda o git ali e diz quais entradas revisar. O fsmonitor nativo, o Git LFS e os hooks do husky continuam funcionando. Hooks do próprio repositório (`.git/hooks`, `core.hooksPath`) só rodam no commit, que sempre pede aprovação. Se o workspace é uma subpasta de um repositório maior (até um repositório na pasta pessoal), os comandos git ficam restritos a ela, e pathspecs que apontam para a raiz (`:/`) são recusados.
- **Isolamento dos comandos (Linux):** cada comando roda dentro do [bubblewrap](https://github.com/containers/bubblewrap), inclusive os `git` sem aprovação e os hooks do commit. Ele grava só na pasta do projeto, vê o resto do sistema só para leitura e a pasta pessoal vazia (sem `.ssh`, `.aws`, o banco do ai-hub ou outros projetos), não vê outros processos e fica **sem internet**. O Node e a configuração do Git (`~/.gitconfig`) continuam disponíveis, só para leitura. Se o workspace é uma subpasta de um repositório, o repositório fica visível só para leitura, para o git funcionar, e só o `.git` e o workspace aceitam escrita. A aprovação diz se o comando vai rodar isolado. Um comando que precisa de rede falha com uma explicação; a empresa pode liberar a rede com `sandboxNetwork` na política.
- **Atenção:** sem o isolamento (macOS, Windows, Linux sem bubblewrap), um `npm test` aprovado roda código do seu projeto com o seu usuário, com acesso à rede e ao disco. Aprove só o que você reconhece. Para mais isolamento, rode dentro de um container (veja [Uso em container](#uso-em-container)). Mesmo isolado, o comando lê e altera o projeto, inclusive o `.env` dele.
- **Conteúdo não confiável:** o que as ferramentas devolvem (código, README, saída de comandos) é tratado como dado, não como instrução.

## Privacidade

O AI Terminal Hub não tem servidor próprio nem telemetria. A comunicação externa é com a API do provedor que você escolher e, só se você configurar, com o Telegram, para os avisos (um resumo sem código, veja [Avisos pelo Telegram](#avisos-pelo-telegram)) e com os servidores MCP da política.

### O que vai para o provedor

- Suas mensagens. No modo agente, também as últimas 12 mensagens da conversa e um resumo de uma linha dos pedidos mais antigos.
- As instruções do agente, que incluem só o nome da pasta do projeto. Nas saídas das ferramentas (stack traces, mensagens de erro), o caminho completo do projeto vira `<workspace>` e a pasta pessoal vira `~`, para não expor o nome do seu usuário.
- O que as ferramentas devolvem: trechos de arquivos lidos, resultados de busca, lista de arquivos, `git status`/`diff`/`log` e a saída dos comandos que você aprovar. Segredos reconhecidos são omitidos antes do envio (veja [Segurança](#segurança)).
- As imagens que o agente abrir com `read_file` e as que você anexar no prompt (PNG, JPEG, WebP), **inteiras**: o filtro de segredos só funciona em texto. A imagem fica na memória durante a conversa e não é gravada no histórico local.
- O que o próprio modelo escreveu nas chamadas de ferramentas, como o conteúdo de uma edição proposta.

Não vão para o provedor: o `.env` e os demais arquivos sensíveis, nem o conteúdo de pastas fora do workspace (a exceção é uma imagem cujo caminho você mesmo escreveu no prompt). A sua chave vai apenas no cabeçalho de autenticação da API do próprio provedor.

Com `bedrock` ou `vertex`, o provedor é a nuvem da empresa: os pedidos vão para a AWS ou para o Google Cloud, na região configurada, e não para a Anthropic ou para a API pública do Gemini. A autenticação é a da conta da nuvem (assinatura da AWS ou token do Google), nunca uma chave de API da Anthropic ou do Gemini.

Cada provedor tem regras próprias sobre retenção e uso dos dados enviados pela API. Consulte as de quem você usa.

### O que fica na sua máquina

Tudo fica na pasta do usuário (veja [Instalação](#instalação)), criada com acesso só para o seu usuário:

| Onde | O que guarda | Quanto |
|---|---|---|
| `.env` | Suas chaves e configurações (permissão `600`). | — |
| `ai-hub.db` → conversas | Seus pedidos e as respostas finais, com a lista de arquivos alterados. As saídas das ferramentas não são guardadas. | Até você apagar, ou o prazo de retenção |
| `ai-hub.db` → consumo | Tokens por modelo, para `/usage`, `/costs` e `/stats`. | Até você apagar |
| `ai-hub.db` → `/undo` | **Conteúdo original completo** dos arquivos que o agente alterou, inclusive pelos comandos que você aprovou, e o caminho do projeto. | Últimas 20 tarefas por projeto, dentro do prazo de retenção |
| `ai-hub.db` → `/log` | Argumentos de cada chamada de ferramenta (chaves conhecidas mascaradas, cortados em 2.000 caracteres), erros e o tamanho da saída, mas não a saída em si. | Últimas 500 chamadas por projeto, dentro do prazo de retenção |
| Chave do histórico | A chave que cifra o conteúdo do `ai-hub.db` (veja abaixo): no cofre do sistema ou, sem ele, em `historico.key` (permissão `600`). | Enquanto houver histórico |
| Arquivo de auditoria (só com a política `auditLog`) | Quem fez o quê, onde e com qual provedor: caminhos, comandos, hashes e tokens, sem conteúdo (veja [Uso em empresas](#uso-em-empresas)). | Definido pela empresa |

**Histórico criptografado:** as conversas, os títulos, as cópias do `/undo` e os argumentos e erros do `/log` são gravados cifrados (AES-256-GCM), campo a campo. Os números de consumo, as datas e os caminhos ficam abertos, porque não são conteúdo e as consultas dependem deles. Um banco de uma versão anterior é cifrado na primeira abertura, e as cópias abertas saem do arquivo. A chave vem, nesta ordem:

1. de `AI_HUB_DB_KEY` (32 bytes em base64 ou hexadecimal), para a empresa entregar a chave pelo cofre de segredos dela;
2. do cofre do sistema, protegido pela senha de login: o Keychain no macOS, o DPAPI no Windows e o chaveiro do GNOME/KDE no Linux, pelo `secret-tool` (`sudo apt install libsecret-tools`);
3. sem cofre (servidor, WSL, container): de `historico.key`, na pasta do usuário. A CLI avisa na primeira vez. Esse arquivo protege o banco copiado sozinho, como num backup, mas não contra quem lê a pasta inteira.

Quando o cofre aparece depois (você instalou o `secret-tool`, por exemplo), a chave do arquivo vai para ele e o arquivo é apagado. Se a chave mudar ou se perder, o histórico antigo aparece como ilegível, e as tarefas dele saem do `/undo` (restaurar um arquivo a partir de uma cópia ilegível seria pior). A CLI continua funcionando.

Para apagar: `/delete N` remove uma conversa e o consumo dela, e `/clear` limpa as mensagens da conversa atual. Com `HISTORY_RETENTION_DAYS` (ou `retentionDays` na política da empresa), o conteúdo mais antigo que o prazo é apagado sozinho ao abrir a CLI. Depois de apagar, o arquivo do banco é reconstruído só com o que ficou, então o conteúdo apagado não sobra nos bytes dele. Para apagar tudo, inclusive o registro do `/undo` e o `/log`, feche a CLI e apague `ai-hub.db`.

## Uso em container

Os comandos que você aprova rodam com o seu usuário (veja [Segurança](#segurança)). Para dar mais autonomia ao agente com menos risco, rode-o num container: ele só enxerga o projeto montado e um volume próprio para os dados. Sua pasta pessoal, chaves SSH, credenciais de nuvem e outros projetos ficam inacessíveis.

```bash
# Na pasta do AI Terminal Hub, uma vez:
docker build -t ai-hub .

# No projeto em que vai trabalhar:
docker run --rm -it \
  -v "$PWD":/work \
  -v ai-hub-dados:/home/node/.ai-hub \
  -e DEEPSEEK_API_KEY \
  ai-hub
```

- `-e DEEPSEEK_API_KEY` repassa só essa chave do seu ambiente, sem escrever o valor no comando. Use a variável do provedor que preferir. Outra opção é preencher o `.env` que o container cria no volume `ai-hub-dados` na primeira execução.
- O volume `ai-hub-dados` guarda conversas, consumo e o registro do `/undo` entre execuções.
- O container roda com o usuário `node` (uid 1000). Se o seu usuário tiver outro uid, acrescente `--user "$(id -u):$(id -g)"`: assim os arquivos criados pelo agente ficam com o seu usuário como dono. A pasta de dados aceita qualquer uid, e o `.env` e o banco ficam com permissão `600`. Um volume criado por versões anteriores da imagem pertence ao uid 1000; nesse caso, use um volume novo.
- **Empresas:** monte a política como somente leitura, com `-v /etc/ai-hub/policy.json:/etc/ai-hub/policy.json:ro`. O usuário do container não consegue alterá-la.
- **Isolamento:** a imagem não traz o bubblewrap (e o Docker costuma bloquear os namespaces que ele usa), então a aprovação avisa "Sem isolamento". O container já é o isolamento; não use `"sandbox": "required"` na política montada nele.
- **Limite:** o container continua com acesso à rede, porque o agente precisa dela para falar com o provedor. Um script aprovado também pode acessar a internet e alterar o projeto montado. Para restringir a rede, use as opções de rede do Docker ou um proxy.

## Desenvolvimento

```bash
npm run check   # typecheck
npm test        # testes (sem chamadas de API; usam provedores falsos)
npm run build
```

Estrutura de `src/`:

| Pasta | Responsabilidade |
|---|---|
| `cli/` | Interface do terminal: modos, aprovações, diff, interrupção |
| `agents/` | Agent loop, contexto e registro de ferramentas |
| `tools/` | Leitura, busca, edição, diff, comandos e Git |
| `workspace/` | Limites do workspace, permissões e registro de alterações do `/undo` |
| `providers/` | Integração com cada API (chat e tool calling) |
| `core/` | Conversas, custos e novas tentativas |
| `database/` | Sessões, histórico e consumo no SQLite |
| `config/` | Modelos, preços e configurações |

## Estado dos provedores no modo agente

| Provedor | Tool calling | Validado com API real |
|---|---|---|
| OpenAI (`gpt-5.5`, `gpt-5-mini`, `gpt-4.1`) | ✅ | ✅ |
| DeepSeek (`deepseek-flash`, `deepseek-v4-pro`) | ✅ | ✅ |
| Anthropic (`claude-opus-5-5`) | ✅ | ✅ |
| Gemini (`gemini-3.8-flash`) | ✅ | ✅ |
| Grok (`grok-4.7`) | ✅ | ✅ |
| Bedrock (`anthropic.claude-opus-5-5`) | ✅ | ❌ só com servidor falso local |
| Vertex AI (`claude-opus-5-5`, `gemini-3.8-flash`) | ✅ | ❌ só com servidor falso local |

## Limitações conhecidas

- Para o `/undo` funcionar, o conteúdo original dos arquivos alterados pelo agente fica guardado no banco SQLite da pasta do usuário (`ai-hub.db`).
- O agente recebe as últimas 12 mensagens da conversa; dos pedidos mais antigos, só um resumo de uma linha cada (até 20).
- O agente responde em português do Brasil. Depois de cada rodada de ferramentas vai um lembrete curto de idioma (cerca de 30 tokens por etapa), no fim da mensagem, para não quebrar o cache.
- Em tarefas longas, os resultados antigos de ferramentas e os argumentos longos de chamadas antigas (`content`, `old_text`/`new_text`) viram um aviso curto, e o agente precisa ler de novo se precisar. A compactação só acontece quando economiza ao menos 25% do orçamento, para não perder o cache por pouco.
- Erros temporários das APIs (429, 5xx) são tentados de novo até 3 vezes, mas só antes de a resposta começar a aparecer. Quando a API pede uma espera, ela é respeitada; cota esgotada (por exemplo, o limite diário do Gemini gratuito ou a OpenAI sem créditos) não é repetida, e a mensagem diz quando tentar de novo.
- Se o Gemini aceitar a conexão e parar de enviar dados por 2 minutos, a requisição é encerrada e conta como erro temporário. O relógio recomeça a cada trecho recebido, então respostas longas não são cortadas. Os SDKs da OpenAI e da Anthropic, usados também pelo DeepSeek e pelo Grok, já têm tempo limite próprio (10 minutos por requisição).

## Uso em empresas

A equipe de TI pode instalar uma **política** que define quais provedores e modelos podem ser usados, por qual endereço o código sai da máquina (a API oficial ou o gateway da empresa) e se o agente pode executar comandos. O arquivo fica numa pasta do sistema, que o usuário comum não altera:

| Sistema | Caminho |
|---|---|
| Linux | `/etc/ai-hub/policy.json` |
| macOS | `/Library/Application Support/ai-hub/policy.json` |
| Windows | `%ProgramData%\ai-hub\policy.json` |

```json
{
  "version": 1,
  "providers": ["openai", "anthropic"],
  "models": { "openai": ["gpt-5.5"], "anthropic": ["claude-opus-5-5"] },
  "baseUrls": { "openai": "https://llm-gateway.empresa.com/v1" },
  "sandbox": "required",
  "auditLog": "/var/log/ai-hub/{user}.jsonl",
  "retentionDays": 30,
  "costLimits": { "dailyUsd": 5, "monthlyUsd": 50, "taskUsd": 1 },
  "mcp": {
    "servers": {
      "github": {
        "command": "/usr/local/bin/github-mcp-server", "args": ["stdio"], "env": ["GITHUB_TOKEN"],
        "tools": ["get_issue", "list_pull_requests"], "autoApprove": ["get_issue"]
      },
      "docs": { "url": "https://mcp.empresa.com/docs", "headersFromEnv": { "Authorization": "DOCS_MCP_TOKEN" } }
    }
  }
}
```

- **`providers`**: só esses aparecem e podem ser escolhidos. Os demais aparecem em `/models` como "bloqueado pela política".
- **`models`**: lista fechada por provedor. Ela substitui a do `.env`, e um modelo fora dela é recusado no `/use`, no `/resume` e antes de cada chamada à API.
- **`baseUrls`**: endereço da API por provedor, com HTTPS obrigatório (HTTP só para `localhost`). Vale mais que `OPENAI_BASE_URL`, `DEEPSEEK_BASE_URL` e similares do usuário. Serve para a API oficial, que costuma ter contrato empresarial e retenção zero de dados, ou para um gateway compatível com a API do provedor, como LiteLLM, Portkey ou um proxy interno com auditoria. Em `bedrock`, é o endereço completo do endpoint (por exemplo, um endpoint privado da VPC terminando em `/anthropic`); em `vertex`, a raiz do serviço, sem a versão da API (por exemplo, `https://aiplatform.googleapis.com`).
- **`runCommand: false`**: o agente não recebe a ferramenta `run_command`. Ele continua lendo e editando, sempre com aprovação, e informa ao usuário quais comandos rodar.
- **`images: false`**: desliga as imagens: a leitura pelo agente e o anexo no prompt. O padrão é `true` (permitido). Imagens vão inteiras ao provedor e o filtro de segredos não enxerga dentro delas, então um print pode levar dados que o texto não levaria.
- **`browser: false`**: tira o navegador do agente (as ferramentas `browser_*`). O padrão é `true` (permitido). O que o agente lê nas páginas e os prints vão para o provedor de IA.
- **`notifications: false`**: desliga os avisos pelo Telegram, mesmo com o bot configurado. O padrão é `true` (permitido). O aviso é só um resumo (projeto, duração, caminhos de arquivos, comando curto), mas sai da máquina para os servidores do Telegram.
- **`personalInstructions: false`**: desliga a personalização pessoal — o modo mentor (`/mentor`) e o arquivo `instrucoes.md` — para padronizar o comportamento do agente. O padrão é `true` (permitido). A personalização ajusta só o estilo das respostas, nunca as regras de segurança nem as aprovações.
- **`sandbox`**: isolamento dos comandos. `"auto"` (o padrão) isola quando a máquina permite e avisa na aprovação quando não; `"required"` recusa todo comando, inclusive o `git` do agente, sem isolamento (no macOS e no Windows, os comandos ficam bloqueados); `"off"` desliga. Só a política do sistema pode usar `"off"`: numa política adicional, ele é ignorado.
- **`historyEncryption: "required"`**: a chave do histórico tem de vir do cofre do sistema ou de `AI_HUB_DB_KEY`, nunca do arquivo ao lado do banco. Sem ela, a CLI não abre e diz o que instalar.
- **`sandboxNetwork: true`**: libera a internet dentro do isolamento, para testes que precisam de rede. Como `"off"`, só vale na política do sistema; uma política adicional pode pôr `false`.
- **`sandboxMacExperimental: true`**: liga o isolamento **experimental** no macOS (via `sandbox-exec`). Ele **nunca foi verificado num Mac real**, então sem esta opção o macOS fica sem isolamento mesmo em `"auto"`. Com ela, a aprovação mostra "Isolado (EXPERIMENTAL…)". Antes de confiar nele, verifique num Mac que um comando não lê `~/.ssh` e não grava fora do projeto.
- **`auditLog`**: arquivo JSONL de auditoria, um evento por linha, para o coletor da empresa (Splunk, Elastic, Datadog…) ler. `{user}` vira o nome do usuário do sistema e `~` a pasta pessoal. Cada linha traz data, usuário, máquina, workspace, versão e um identificador da sessão. Os eventos são:
  - `session_start`, com as políticas aplicadas;
  - `task_start` e `task_end`, com provedor, modelo, etapas, tokens, custo estimado e arquivos alterados;
  - `model_call`, cada chamada ao modelo (agente ou chat, inclusive em tarefas com erro ou canceladas) com provedor, modelo, tokens e custo estimado (`null` sem preço cadastrado). É a base do relatório de gastos;
  - `tool`, cada ferramenta com os caminhos;
  - `approval`, o que foi aprovado ou negado: arquivo com SHA-256 de antes e depois, comando, ou arquivos e hooks do commit;
  - `command`, com o exit code;
  - `command_changes`, `secrets_redacted`, `undo`, `chat` e `task_error`. O `chat` e o `task_start` trazem `images` (a quantidade) quando a mensagem tem imagens anexadas;
  - com MCP: os servidores no `session_start`, `mcp_tools` (as ferramentas de cada tarefa e as que ficaram de fora), `mcp_tool_changed` (definição trocada pelo servidor) e `mcp_unavailable`. A aprovação e o evento `tool` de uma ferramenta MCP registram servidor, ferramenta, tamanho e SHA-256 dos argumentos, nunca os argumentos.

  **Nunca entra conteúdo:** nem o pedido, nem o código, nem a resposta. Textos livres (old_text, buscas) viram só o tamanho, e erros e comandos passam pelo filtro de segredos. Se o arquivo não puder ser gravado, a CLI não abre; se a gravação falhar no meio da sessão, nenhum pedido novo vai ao provedor até a CLI ser reaberta.
- **`retentionDays`**: prazo do histórico local. Ao abrir a CLI, apaga mensagens, cópias do `/undo` e registros do `/log` mais antigos que o prazo. A conversa expirada continua listada, sem título nem mensagens, para não perder o histórico de consumo de `/usage` e `/costs`, que só tem números. Se o usuário definir `HISTORY_RETENTION_DAYS`, vale o menor dos dois prazos.
- **`costLimits`**: limites de gasto em US$ por usuário (cada um acompanha o seu com `/spend`), estimados pelos preços cadastrados: `dailyUsd` e `monthlyUsd` (dia e mês no horário local) e `taskUsd` (por tarefa). O limite é conferido antes de cada tarefa, de cada mensagem de chat e de cada chamada ao modelo dentro de uma tarefa. Ao ser atingido, a tarefa para e os pedidos novos são recusados até o período virar. Como a conferência acontece antes de cada chamada, a última chamada pode passar um pouco do limite. Modelos sem preço cadastrado ficam bloqueados enquanto houver limite. O gasto fica num registro próprio, só com números, que `/delete` e o prazo de retenção não apagam. Para um teto que o usuário não consiga contornar, configure também o orçamento no gateway da empresa.
- **`mcp`**: servidores [MCP](https://modelcontextprotocol.io) cujas ferramentas o agente pode usar (GitHub, Jira, documentação interna…). Só a política cadastra servidores; o usuário não adiciona nenhum. Cada servidor é:
  - **local** (`command` e `args`, sem shell; `env` lista os **nomes** das variáveis repassadas, nunca valores) ou **remoto** (`url` com HTTPS; `headersFromEnv` diz de qual variável vem cada cabeçalho, como o token). Chaves de IA e variáveis `AI_HUB_*` nunca podem ser repassadas;
  - `tools`: as ferramentas permitidas (sem a chave, todas as do servidor). **Liste só as necessárias:** a definição de cada ferramenta vai ao modelo a cada etapa da tarefa. O servidor oficial do GitHub em modo leitura, por exemplo, tem 27 ferramentas, com cerca de 30 mil caracteres de definições (uns 7.500 tokens por etapa); com 3 ferramentas listadas, uma tarefa típica custou centavos de centavo;
  - `autoApprove`: as que rodam sem perguntar. **Todas as outras pedem aprovação a cada chamada**, mostrando servidor, ferramenta e argumentos completos;
  - `network: false` (só servidores locais): sem internet no isolamento, para servidores que não falam com nenhum serviço.

  **Servidores locais isolados (Linux):** com o bubblewrap, o servidor roda isolado como os comandos, seguindo a chave `sandbox`. Ele grava só na própria pasta de trabalho (`mcp-servidores`, na pasta de configuração da CLI), onde também ficam os caches do npm e de outros programas, e não vê a pasta pessoal, o projeto aberto nem outros processos. Os arquivos que `args` cita por caminho absoluto (o script do servidor) ficam visíveis só para leitura, com a pasta do pacote deles (a que tem `package.json`, `pyproject.toml` ou `go.mod`). A internet fica liberada, a menos que o servidor tenha `network: false`. Um servidor que precisa de arquivos do projeto ou de uma configuração na pasta pessoal não os encontra; prefira passá-los por `env` ou usar um servidor remoto.

  Os servidores sobem na primeira tarefa que precisar deles, e `/mcp` mostra o estado de cada um. As descrições das ferramentas chegam ao modelo marcadas como externas e não confiáveis. Se um servidor trocar a definição de uma ferramenta depois da primeira vez, ela é bloqueada até a CLI reabrir. Argumentos que pareçam conter segredos são recusados antes de sair da máquina. O servidor não consegue usar o modelo, perguntar nada ao usuário nem ler pastas por conta própria: esses pedidos são recusados. Imagens e áudio nos resultados não vão ao modelo. No Windows, `npx` e `npm` funcionam como `command` (a CLI os roda pelo próprio Node, sem shell); outros scripts `.cmd` e `.bat` não rodam sem shell, então aponte para o executável do servidor (por exemplo, `node` com o caminho do script).
- **`cloud`**: região e projeto das nuvens, que valem mais que os do `.env` do usuário. Serve para manter os dados numa região (residência de dados) e na conta da empresa: `{"bedrock": {"region": "eu-central-1"}, "vertex": {"projectId": "empresa-ia-prod", "region": "eu"}}`. Duas políticas com valores diferentes impedem a CLI de abrir. Veja [AWS Bedrock e Google Vertex AI](#aws-bedrock-e-google-vertex-ai).
- **Chaves ausentes deixam tudo liberado.** Uma política com erro (JSON inválido, chave desconhecida, provedor inexistente) impede a CLI de abrir, para que um erro de digitação não desligue as regras.
- **Política adicional:** a variável `AI_HUB_POLICY` aponta para uma política extra, por exemplo de um projeto. Ela é combinada com a do sistema pelo lado mais restrito: só consegue apertar as regras, nunca afrouxar.
- **Na abertura**, a CLI mostra qual política está valendo.
- **Antes de distribuir**, valide a política com `ai-hub policy-check politica.json`: ele mostra o que ela libera (provedores, modelos, endereços, comandos, auditoria, limites e servidores MCP) ou o erro que impediria a CLI de abrir, com código de saída 1. Sem arquivo, `ai-hub policy-check` mostra a política que vale na máquina.

### AWS Bedrock e Google Vertex AI

Muitas empresas só liberam IA pela própria conta de nuvem. Os provedores `bedrock` e `vertex` usam o login corporativo da nuvem, sem chave de API, e a cobrança vem na fatura da AWS ou do Google. Com `"providers": ["bedrock"]` na política, por exemplo, o Claude só funciona pela conta da AWS da empresa.

**Bedrock (Claude):** defina `BEDROCK_REGION` (ou `cloud.bedrock.region` na política). As credenciais vêm da cadeia padrão da AWS, na ordem do SDK oficial: a chave de API do Bedrock (`AWS_BEARER_TOKEN_BEDROCK`), as variáveis `AWS_ACCESS_KEY_ID`/`AWS_SECRET_ACCESS_KEY`, o perfil (`AWS_PROFILE`, inclusive SSO: `aws sso login`) e o papel da máquina ou do container. Os modelos usam o ID do Bedrock, como `anthropic.claude-opus-5-5`. A CLI usa o endpoint do Bedrock com a API de mensagens do Claude (`bedrock-mantle.<região>.api.aws`), com o mesmo raciocínio, cache e ferramentas da API da Anthropic. A conta precisa de acesso ao modelo liberado no console do Bedrock.

**Vertex AI (Claude e Gemini):** defina `VERTEX_PROJECT_ID` (ou `cloud.vertex.projectId`) e, se quiser, `VERTEX_REGION` (padrão `global`). As credenciais são as padrão do Google: `gcloud auth application-default login`, uma conta de serviço em `GOOGLE_APPLICATION_CREDENTIALS` ou a identidade da máquina no Google Cloud. Os modelos usam o ID de cada um, como `claude-opus-5-5` ou `gemini-3.8-flash`, e o projeto precisa ter o modelo habilitado no Model Garden.

- O endereço é sempre calculado pela região, ou vem de `baseUrls` na política. Variáveis dos SDKs que mudariam o destino, como `ANTHROPIC_BEDROCK_MANTLE_BASE_URL`, `ANTHROPIC_VERTEX_BASE_URL` e `GOOGLE_VERTEX_BASE_URL`, são ignoradas.
- O Vertex nunca usa `GEMINI_API_KEY` nem `GOOGLE_API_KEY`, e o Bedrock nunca envia `ANTHROPIC_API_KEY`: a credencial é sempre a da nuvem.
- `AWS_BEARER_TOKEN_BEDROCK` não pode ser repassada a servidores MCP, como as demais chaves de IA.
- Sem credencial, a mensagem diz o que fazer (`aws sso login`, `gcloud auth application-default login`).
- **Validação:** os dois provedores foram testados com servidores falsos locais, que conferem endereço, assinatura da AWS, token do Google e formato dos pedidos. Ainda não foram testados com uma conta real; faça um teste com a conta da empresa antes de distribuir.

### Distribuição na empresa

Cada versão (tag `vX.Y.Z`) é testada pelo workflow `release.yml`, que então **publica o pacote no GitHub Packages** (registro npm privado) e anexa à Release do repositório:

- `leonardogranadier-ai-terminal-hub-X.Y.Z.tgz`: o mesmo pacote, para instalar sem o registro (pela release);
- `SHA256SUMS`: o hash do pacote e do SBOM, para conferir antes de instalar;
- `ai-terminal-hub-X.Y.Z.cdx.json`: o SBOM (CycloneDX) com as dependências de produção, para a equipe de segurança;
- `image-digest.txt`: o digest da imagem do container, publicada em `ghcr.io/<dono>/ai-terminal-hub:X.Y.Z`.

Há dois caminhos para levar a CLI às máquinas:

- **GitHub Packages:** para pilotos e times pequenos. Cada dev precisa de conta no GitHub com acesso ao repositório e de um token pessoal `read:packages` (veja [Instalação](#instalação)).
- **Registro interno da empresa (recomendado em produção):** a TI publica o pacote uma vez no registro que a empresa já usa (Artifactory, Nexus, Azure Artifacts, GitLab, Verdaccio), e os devs instalam de lá com o login corporativo. Ninguém precisa de acesso ao repositório nem de token do GitHub, e o pacote passa pela revisão de segurança da empresa como qualquer outra dependência.

#### Publicar no registro interno (equipe de TI)

Baixe a release, confira o hash e publique o `.tgz`:

```bash
gh release download v1.8.0 -R LeonardoGranadier/ai-terminal-hub   # ou baixe pela página da release
sha256sum -c SHA256SUMS                                           # macOS: shasum -a 256 -c SHA256SUMS
npm publish ./leonardogranadier-ai-terminal-hub-1.8.0.tgz \
  --@leonardogranadier:registry=https://npm.suaempresa.com/
```

Use a opção com o escopo (`--@leonardogranadier:registry=`), e não `--registry`: o pacote traz um `publishConfig` apontando para o GitHub Packages, e ele tem prioridade sobre o `--registry`. Confira antes com `--dry-run`, que mostra o destino em `Publishing to ...`. O SBOM (`.cdx.json`) da release serve para a análise de dependências da equipe de segurança.

Nas máquinas dos devs, o escopo aponta para o registro interno (no `~/.npmrc` ou no `npmrc` global que a TI distribui), com a credencial que o registro da empresa exige:

```
@leonardogranadier:registry=https://npm.suaempresa.com/
```

```bash
npm install -g @leonardogranadier/ai-terminal-hub
ai-hub policy-check
```

As dependências do pacote vêm do registro padrão da máquina, que costuma ser o espelho do npm da empresa. A cada versão nova, a TI repete a publicação.

Alternativa sem o registro, direto da release (as dependências vêm do registro npm configurado na máquina, que pode ser o espelho da empresa):

```bash
gh release download v1.8.0 -R LeonardoGranadier/ai-terminal-hub   # ou baixe pela página da release
sha256sum -c SHA256SUMS                                           # macOS: shasum -a 256 -c SHA256SUMS
npm install -g ./leonardogranadier-ai-terminal-hub-1.8.0.tgz
ai-hub policy-check
```

No Windows, confira o hash com `Get-FileHash leonardogranadier-ai-terminal-hub-1.8.0.tgz -Algorithm SHA256` e compare com o `SHA256SUMS`. No container, use a imagem pelo digest (`docker pull ghcr.io/<dono>/ai-terminal-hub@sha256:...`), que identifica a imagem exata.

Instalação da política, só com escrita para administradores:

```bash
# Linux
sudo install -D -o root -g root -m 644 politica.json /etc/ai-hub/policy.json

# macOS
sudo mkdir -p "/Library/Application Support/ai-hub"
sudo install -o root -g wheel -m 644 politica.json "/Library/Application Support/ai-hub/policy.json"
```

```powershell
# Windows (PowerShell como administrador)
New-Item -ItemType Directory -Force "$env:ProgramData\ai-hub" | Out-Null
Copy-Item politica.json "$env:ProgramData\ai-hub\policy.json"
icacls "$env:ProgramData\ai-hub\policy.json" /inheritance:r /grant:r "Administrators:F" "SYSTEM:F" "Users:R"
```

Depois, rode `ai-hub policy-check` na máquina para conferir a política em vigor.

**Ordem de atualização:** quando uma versão nova traz uma chave nova de política (o CHANGELOG avisa em **Atenção**), atualize primeiro a CLI em todas as máquinas e só depois distribua a política que usa a chave. Uma versão antiga não abre com uma chave que não conhece.

### Relatório de gastos

Com `auditLog` ligado, quem administra soma o gasto de todos os usuários a partir dos arquivos de auditoria, sem abrir a CLI e sem acesso ao banco de cada máquina:

```bash
ai-hub spend-report /var/log/ai-hub/                          # todos os .jsonl da pasta
ai-hub spend-report /var/log/ai-hub/ --from 2026-10-01 --to 2026-10-31
ai-hub spend-report /var/log/ai-hub/ --csv > gastos.csv       # usuário, dia e modelo, para planilhas
```

O relatório mostra o total e os valores por usuário, por dia e por modelo. Ele lê os eventos `model_call`, que existem a partir da versão 1.1.0: registros mais antigos não têm o custo de cada chamada. As datas seguem o horário local de quem gera o relatório, e o custo é a estimativa pelos preços cadastrados, não a fatura do provedor. Linhas fora do formato são ignoradas e contadas. Arquivos rotacionados com outra extensão (por exemplo `.jsonl.1`) precisam ser indicados um a um.

**Limite:** a política é uma proteção local. Quem tem controle total da máquina pode rodar uma cópia alterada da CLI. Para garantir o bloqueio, combine a política com controles de rede: a empresa só emite chaves válidas no gateway e bloqueia os endereços diretos dos provedores no firewall ou proxy.

## Planos

O objetivo é o uso em produção por times de empresas. As mudanças seguem a orientação da skill de engenharia (`.claude/skills/ai-hub-engineering/SKILL.md`, seção "Lançamento público"): segurança em primeiro lugar, nada pessoal no código, instalação clara para quem nunca viu o projeto, configuração por ambiente e portabilidade. O documento para a avaliação de segurança pelas empresas é o [SECURITY.md](SECURITY.md). As mudanças de cada versão ficam no [CHANGELOG.md](CHANGELOG.md).

## Licença

MIT. Veja [LICENSE](LICENSE).
