# Changelog

As mudanças de cada versão do AI Terminal Hub. O formato segue o [Keep a Changelog](https://keepachangelog.com/pt-BR/1.1.0/), e as versões seguem o [Versionamento Semântico](https://semver.org/lang/pt-BR/). Mudanças na política da empresa, no registro de auditoria ou no banco local que exijam ação de quem administra a ferramenta aparecem destacadas em **Atenção**.

## [Não lançado]

### Adicionado

- **Avisos pelo Telegram:** com `TELEGRAM_BOT_TOKEN` e `TELEGRAM_CHAT_ID` no `.env`, o ai-hub avisa no Telegram quando uma tarefa do agente termina (concluída, parada no limite ou com erro) e quando uma aprovação fica esperando. Só avisa o que passa de `AI_HUB_NOTIFY_MIN_SECONDS` (padrão 60 s). O aviso é um resumo (projeto, duração, arquivos alterados, custo estimado, caminho ou comando curto da aprovação), nunca código, e passa pelo filtro de segredos. É só de ida: nada é aprovado pelo Telegram. Novo comando `/notify` (`on`, `off`, `test`).

- **Modos de permissão:** `/permissions` (ou `AI_HUB_PERMISSIONS`) escolhe entre `perguntar` (padrão, como antes), `edicoes` (edições aprovadas sozinhas) e `livre`. O `livre` tira todas as travas: nada pede aprovação, o `run_command` roda qualquer comando no shell sem isolamento e com o ambiente completo, o agente lê e grava em qualquer pasta, inclusive `.env` e chaves, e as saídas vão ao modelo sem o filtro de segredos. A escolha fica guardada entre sessões.

- **Página web (`ai-hub serve`):** o agente numa página para usar pelo celular, com a resposta ao vivo, as ferramentas usadas, cartões de aprovação com o diff e os botões Aprovar, Negar e Cancelar, troca de modelo, nova conversa e parar. Escuta só em `127.0.0.1` por padrão, para ficar atrás do Tailscale Serve ou do Cloudflare Tunnel; login por token (`serve-token`), cookie `HttpOnly`/`SameSite=Strict`, trava depois de 10 erros, Content-Security-Policy estrita. Começa sempre no modo `perguntar`. Com `--url`, os avisos pelo Telegram levam o link da página.

- **Navegador do agente:** ferramentas `browser_open`, `browser_click`, `browser_type`, `browser_press` e `browser_screenshot`, com um Chromium sem interface (Playwright) separado do navegador do usuário. O agente testa sites (inclusive o do projeto em `localhost`), preenche formulários e, se achar um erro, corrige o código e testa de novo. O primeiro acesso a cada site e as ações irreversíveis pedem aprovação. Na página web, o print do navegador aparece ao vivo. Dependência nova: `playwright-core` 1.65.1 (Apache-2.0); o Chromium é instalado à parte com `npx playwright-core install chromium-headless-shell`.
- **Skills:** tipos de tarefa prontos (`corrigir-bug`, `revisar`, `explicar`, `testes`, `funcionalidade`) e as suas, como arquivos `.md` em `skills/` na pasta de configuração. No terminal, `/skills` e `/skill ID PEDIDO`; na página, o botão Skill.
- **Plano da tarefa:** nova ferramenta `update_plan`. Em tarefas com vários passos, o agente mostra e atualiza um checklist, no terminal e na página.
- **Página web:** anexar imagens (galeria ou câmera) e ditar o pedido pelo microfone.

### Atenção

- **Política:** nova chave `browser` (padrão `true`); com `false`, o agente não recebe as ferramentas do navegador. A auditoria registra as aprovações do navegador com `kind: "browser"`, a ação e o endereço.
- **Política:** `"personalInstructions": false` também desliga as skills pessoais (as que vêm com o ai-hub continuam).
- **Página web:** a auditoria ganha os eventos `serve_start` e `serve_end`, e os eventos das tarefas feitas pela página levam `"channel": "web"`. O pacote passa a incluir a pasta `web/`.
- **Modo livre:** com ele, as garantias do SECURITY.md não valem. A auditoria registra cada troca de modo (evento `permissions`) e marca as aprovações automáticas com o campo `auto`.
- **Política:** nova chave `notifications` (padrão `true`). Com `false`, os avisos ficam desligados mesmo com o bot configurado. Os avisos levam nomes de arquivos e comandos curtos para os servidores do Telegram.
- **Auditoria:** novo evento `notify`, só com o tipo do aviso e se o envio deu certo.

## [1.10.0] - 2026-11-05

Imagens anexadas direto no prompt, nos modos chat e agente. A segurança e o isolamento não mudam em relação à 1.9.1: valem as mesmas regras de imagens (formato pelos bytes, `MAX_IMAGE_BYTES`, chave de política `images`).

### Adicionado

- **Imagens no prompt:** nos modos chat e agente, arraste uma imagem (PNG, JPEG, WebP) para o terminal ou escreva o caminho dela na mensagem, e ela vai junto com o pedido. Valem caminhos absolutos ou com `~/`, `./`, `../`, `file://` ou `@`; nomes soltos e caminhos inexistentes continuam texto. Até 5 imagens por mensagem, com as mesmas regras do `read_file` (formato conferido pelos bytes, `MAX_IMAGE_BYTES`, chave de política `images`). No chat, a imagem acompanha as próximas perguntas da conversa; o histórico local guarda só `[imagem 1: nome.png]`. Com o DeepSeek, que não lê imagens, a mensagem não sai. O registro de auditoria ganha o campo `images` (a quantidade) nos eventos `chat` e `task_start`.

## [1.9.1] - 2026-11-04

Correções: o erro de sobrecarga do Gemini aparece na hora, e o negrito em tabelas não deixa mais `**` à mostra. A segurança e o isolamento não mudam em relação à 1.9.0.

### Corrigido

- **Gemini sobrecarregado:** quando o Gemini mandava o erro (como o 503 de sobrecarga) dentro do streaming, o ai-hub não o reconhecia: ficava esperando os 120 s do tempo limite ou mostrava uma resposta vazia. Agora o erro aparece na hora, com a mensagem do Google, e os erros temporários voltam a ter nova tentativa automática. A correção veio com a atualização do SDK do Google (`@google/genai`) da 1.52 para a 2.32, que também atende o Vertex AI.
- **Negrito em tabelas:** um texto em negrito (ou tachado) numa célula que precisava quebrar em várias linhas aparecia com os `**` à mostra. Agora a formatação continua em cada linha da célula.

## [1.9.0] - 2026-11-01

O agente passa a enxergar imagens (prints, mockups, diagramas) nos provedores com visão. No Linux, o isolamento não muda em relação à 1.8.0.

### Adicionado

- **Leitura de imagens:** no modo agente, o `read_file` abre PNG, JPEG e WebP e envia a imagem ao modelo, que a enxerga (um print de erro, um mockup, um diagrama). Funciona com Claude (inclusive pelo Bedrock e pelo Vertex), GPT, Gemini e Grok; com o DeepSeek, que não lê imagens, o agente pede para trocar de modelo. O formato é conferido pelos bytes do arquivo, cada imagem tem um teto (`MAX_IMAGE_BYTES`, padrão 3 MB) e imagens são só leitura. A imagem não é gravada no histórico local, e as antigas são as primeiras a sair do contexto em tarefas longas. O `/read` mostra só o formato e o tamanho.

### Atenção

- **Nova chave de política `images`** (padrão `true`). Imagens vão inteiras ao provedor e o filtro de segredos não enxerga dentro delas; quem não quiser enviar prints e imagens do projeto desliga com `"images": false`. Atualize a CLI em todas as máquinas antes de distribuir uma política com essa chave: versões anteriores não abrem com uma chave que não conhecem.

## [1.8.0] - 2026-10-29

Leitura de PDF e modo mentor para quem está aprendendo. No Linux, a segurança e o isolamento não mudam em relação à 1.7.0.

### Adicionado

- **Modo mentor:** `/mentor` liga/desliga (e guarda a escolha entre sessões) um modo em que o agente, além de resolver a tarefa, explica o porquê das decisões e aponta o que estudar — voltando a ser direto quando você pede só o resultado. Instruções pessoais extras podem ir num arquivo `instrucoes.md` na pasta de configuração. Ambos entram abaixo das regras de segurança, sem afrouxá-las, e a política da empresa pode desligá-los com `"personalInstructions": false` (padrão: permitido). Também pode vir ligado por padrão com `AI_HUB_MENTOR=1`.
- **Leitura de PDF:** o `read_file` e o `/read` agora abrem PDFs, extraindo o texto com o `unpdf` (JavaScript puro, carregado só quando um PDF é lido). Só o texto vai ao modelo, passando pelo filtro de segredos; o arquivo tem um teto (`MAX_PDF_BYTES`, padrão 5 MB) e o texto extraído é cortado por `MAX_FILE_BYTES`. PDF é só leitura (não se edita). Um PDF digitalizado (só imagem) avisa que não tem texto extraível.
- **Mais extensões de texto aceitas:** `.txt`, `.csv` e `.xml`, para ler e editar.

## [1.7.0] - 2026-10-27

Instalação com uma linha pelo GitHub Packages e isolamento experimental no macOS. No Linux, nada muda em relação à 1.6.1.

### Adicionado

- **Instalação pelo GitHub Packages:** o pacote passa a ser publicado num registro npm privado a cada versão, e instala com uma linha: `npm install -g @leonardogranadier/ai-terminal-hub` (o comando continua `ai-hub`). O pacote ganhou escopo (`@leonardogranadier/ai-terminal-hub`) e o `.tgz` da release agora se chama `leonardogranadier-ai-terminal-hub-X.Y.Z.tgz`. A release ainda traz o `.tgz`, o SBOM, o `SHA256SUMS` e o digest da imagem. O README explica o passo da credencial (`~/.npmrc` com um token de `read:packages`).
- **Isolamento experimental no macOS** (`sandbox-exec`), ligado por `"sandboxMacExperimental": true` na política. **Nunca foi verificado num Mac real** (desenvolvido sem acesso a um): sem a opção, o macOS fica sem isolamento mesmo em `"auto"`, e com ela a aprovação avisa "EXPERIMENTAL". O SECURITY.md traz o checklist de verificação num Mac. No Linux nada muda.

## [1.6.1] - 2026-10-27

Correções de uma quarta revisão de segurança, focada nas mudanças da 1.6.0. **Recomendado atualizar.**

### Segurança (quarta revisão)

Correções de uma revisão de segurança das mudanças da 1.6.0 (isolamento e histórico cifrado). **Recomendado atualizar.**

- **Escape do isolamento por um repositório de terceiros:** um arquivo `.git` com `gitdir:` apontando para fora do projeto fazia o isolamento montar aquela pasta com escrita, inclusive a pasta pessoal. Agora só é montado, e só com escrita, um gitdir que seja um repositório de verdade (tem `HEAD`) e não seja uma pasta larga como a pessoal.
- **Comando isolado plantava um hook do Git:** de dentro da caixa dava para gravar em `.git/hooks` e `.git/config` do projeto, e o código rodaria depois, fora da caixa, no próximo `git` do usuário. Agora esses arquivos ficam só para leitura dentro do isolamento; o commit continua funcionando.
- **Histórico dividido em duas chaves:** numa abertura sem acesso ao cofre (sessão SSH sem o chaveiro, chave apagada, `AI_HUB_DB_KEY` trocada), a CLI criava uma chave nova em silêncio e passava a gravar com ela, deixando o histórico antigo ilegível. Agora, se a chave não lê o histórico já cifrado, a CLI **não abre** e explica como recuperar a chave ou recomeçar; não mexe no banco.
- **Servidores MCP locais compartilhavam a pasta de trabalho:** no isolamento, um servidor podia ler ou trocar os arquivos de outro. Agora cada servidor tem a própria subpasta.

### Corrigido

- **O painel de aprovação de comandos se contradizia:** mostrava "Isolado: …" e, logo abaixo, a frase antiga "Scripts do projeto rodam com o seu usuário, sem sandbox". Agora a frase acompanha o isolamento. Achado num teste de uso real com o playground.

## [1.6.0] - 2026-10-27

Isolamento dos comandos e dos servidores MCP no Linux, histórico local criptografado e uma correção na retenção. **Leia a seção Atenção antes de atualizar:** o banco local é cifrado na primeira abertura e não volta a abrir numa versão anterior.

### Adicionado

- **Comandos isolados no Linux:** cada comando (`npm test`, `node arquivo.js`, os `git` do agente e os hooks do commit) roda dentro do bubblewrap. Ele grava só na pasta do projeto, vê o resto do sistema só para leitura e a pasta pessoal vazia (sem `.ssh`, `.aws`, o banco do ai-hub ou outros projetos), não vê outros processos e fica sem internet. A aprovação mostra se o comando vai rodar isolado, e a auditoria registra (`isolated` no evento de aprovação). Um comando que falha por falta de rede vem com a explicação. Requer o pacote `bubblewrap`; sem ele, a CLI funciona como antes e avisa em cada aprovação. macOS e Windows ainda não têm isolamento.
- **Servidores MCP locais isolados no Linux**, da mesma forma: gravam só na própria pasta de trabalho (onde ficam também os caches do npm e de outros programas), não veem a pasta pessoal, o projeto nem outros processos, e enxergam só para leitura o script que a política cita nos `args`. Têm internet, a menos que a política diga `"network": false` para o servidor. Com `"sandbox": "required"` e sem bubblewrap, não sobem.
- **Histórico local criptografado:** conversas, títulos, cópias do `/undo` e argumentos e erros do `/log` são gravados cifrados (AES-256-GCM). A chave vem de `AI_HUB_DB_KEY`, do cofre do sistema (Keychain no macOS, DPAPI no Windows, `secret-tool` no Linux) ou, sem cofre, de um arquivo só do usuário. Bancos de versões anteriores são cifrados na primeira abertura, e as cópias abertas saem do arquivo. Com a chave trocada, o histórico antigo aparece como ilegível e sai do `/undo`.
- **Chave `historyEncryption` na política:** com `"required"`, a CLI só abre com a chave no cofre do sistema ou em `AI_HUB_DB_KEY`.
- **Chaves `sandbox` e `sandboxNetwork` na política:** `"auto"` (padrão), `"required"` (sem isolamento, nenhum comando roda) ou `"off"`, e a rede dentro do isolamento. `"off"` e a rede liberada só valem na política do sistema. O `policy-check` mostra o isolamento e se ele funciona na máquina.

### Corrigido

- **O prazo de retenção deixava parte do conteúdo apagado no arquivo do banco.** O `secure_delete` zera os registros apagados, mas não as sobras de páginas que o SQLite reorganiza: numa cópia de um banco real, 27 de 86 valores apagados continuavam legíveis nos bytes do arquivo. Agora o banco é reconstruído (`VACUUM`) depois da retenção, do `/delete` e do `/clear`.

### Atenção

- Com o isolamento, comandos que usam a internet (um teste que baixa algo, por exemplo) passam a falhar no Linux com bubblewrap. Libere com `"sandboxNetwork": true` na política do sistema, se for o caso.
- Servidores MCP locais que leem arquivos do projeto ou uma configuração da pasta pessoal deixam de encontrá-los no Linux com bubblewrap. Passe a configuração por `env` ou use um servidor remoto.
- **O banco local passa a ser cifrado na primeira abertura**, e uma versão anterior não lê o conteúdo cifrado (as conversas apareceriam como texto `enc1:...`). Não volte para uma versão anterior depois de atualizar.
- **Guarde a chave do histórico:** sem ela (cofre apagado, `historico.key` perdido, `AI_HUB_DB_KEY` trocada), o histórico antigo fica ilegível.
- A política aceita as chaves `sandbox`, `sandboxNetwork`, `historyEncryption` e `network` nos servidores MCP. Uma versão anterior não abre com elas: atualize a CLI em todas as máquinas antes de distribuir uma política que as use.

## [1.5.0] - 2026-10-26

### Adicionado

- **Claude pelo Amazon Bedrock e Claude e Gemini pelo Google Vertex AI** (provedores `bedrock` e `vertex`), com o login corporativo da nuvem em vez de chave de API: a cadeia padrão de credenciais da AWS (SSO, perfil, papel da máquina, chave do Bedrock) e as credenciais padrão do Google (`gcloud auth application-default login`, conta de serviço, identidade da máquina). Configuração: `BEDROCK_REGION`, `VERTEX_PROJECT_ID` e `VERTEX_REGION`. Usa os SDKs oficiais da Anthropic para as duas nuvens; o da AWS só é carregado quando o Bedrock é usado. Testado com servidores falsos locais; o teste com conta real ainda está pendente.
- **Chave `cloud` na política**, para a empresa fixar a região do Bedrock e o projeto e a região do Vertex (residência de dados). O `policy-check` mostra esses valores.
- Credenciais da AWS, chaves do Bedrock e tokens do Google entram no filtro de segredos, e `AWS_BEARER_TOKEN_BEDROCK` não pode ser repassada a servidores MCP.

### Segurança (terceira revisão)

- **Pastas de login das nuvens e de chaves bloqueadas** (`.aws`, `.config/gcloud`, `.azure`, `.ssh`, `.gnupg`, `.kube`): com o `ai-hub` aberto na pasta pessoal, o agente conseguia ler o cache do SSO da AWS e o login do Google, que são `.json` comuns com tokens. Também ficam fora do `git_diff` e dos comandos `git` aprovados.
- O filtro de segredos reconhece o arquivo de credenciais da AWS (`aws_secret_access_key = ...`), os tokens de renovação do Google (`1//0...`) e os campos `refresh_token`, `SessionToken` e `SecretAccessKey` em JSON.

### Corrigido

- Gemini pelo Vertex com `GEMINI_API_KEY` no `.env`: o SDK do Google imprimia, a cada pedido, um aviso em inglês no meio da tela.

### Alterado

- **`@anthropic-ai/sdk` de 0.71 para 0.133**, exigido pelos SDKs do Bedrock e do Vertex. Versões novas instaladas só com publicação de pelo menos duas semanas.

### Atenção

- A política aceita os provedores `bedrock` e `vertex` e a chave `cloud`. Uma versão anterior não abre com elas: atualize a CLI em todas as máquinas antes de distribuir uma política que as use.

## [1.4.3] - 2026-10-25

Correções de uma segunda revisão de segurança, realce de sintaxe e melhorias na entrada por pipe e no MCP do Windows. **Recomendado atualizar.**

### Adicionado

- **Realce de sintaxe nos blocos de código das respostas** (palavras-chave, textos, números e comentários) para JavaScript/TypeScript, Python, shell, SQL, JSON, CSS e a família de C, Java, Go, Rust e parecidos. É próprio, sem dependência nova, e só acrescenta cores: o texto que aparece é o mesmo.
- **Servidores MCP com `npx` ou `npm` no Windows:** a CLI os roda pelo próprio Node, sem shell. Outros scripts `.cmd` e `.bat` são recusados com a orientação de apontar para o executável.

### Segurança

Correções de uma segunda revisão de segurança independente, focada nas mudanças das versões 1.4.1 e 1.4.2. **Recomendado atualizar.**

- **Segredos em chaves de objetos aninhados iam a servidores MCP** (regressão da 1.4.1). Agora cada chave é conferida em qualquer nível, e tudo abaixo de um campo com nome sensível (`password`, `api_key`, `client_secret`…) conta como segredo, inclusive em listas e objetos.
- **Um servidor MCP remoto podia esgotar as conexões da CLI** mandando milhares de pedidos numa resposta (regressão da 1.4.1). Agora no máximo 16 respostas a pedidos do servidor ficam em andamento, com tempo limite; acima disso, os pedidos são ignorados.
- **Fechar o terminal deixava servidores MCP rodando** (regressão da 1.4.2). Agora fechar a janela (SIGHUP) ou um SIGTERM encerra a CLI normalmente, com a limpeza dos servidores, mesmo sem o fundo do tema.
- **`validateArgs` aceitava chaves herdadas** como `constructor` ou `__proto__` com qualquer valor (regressão da 1.4.1). E a auditoria grava só o tamanho de argumentos que são objetos ou listas.
- **O filtro de caracteres invisíveis** passa a usar as propriedades Unicode `Default_Ignorable_Code_Point` e `Cf` inteiras, e a exceção de emoji ficou estrita (um único U+FE0F logo depois do emoji, ZWJ só entre dois emoji), fechando um canal escondido em emoji.
- **Cores na saída de comandos:** ficam só as cores de texto cromáticas básicas. Saem preto, branco, cinza, as de 256 cores e RGB (inclusive a cor exata do fundo do tema), inverso, esmaecido e piscante.
- **O redesenho das respostas** não superestima mais emoji com tom de pele nem sequências com ZWJ.
- **Uma mudança só de fim de linha** (CRLF para LF, ou a quebra no fim do arquivo) aparecia como "(sem alterações)" na aprovação. Agora aparece como tal, com o selo "só fim de linha".
- **O leitor de SSE do MCP** processa cada pedaço uma vez (antes, era quadrático) e limita um evento a 1 MB.
- **Robustez do MCP:** o limite da fila de escrita vale só para respostas (um pedido grande e legítimo não derruba mais o servidor); o erro de uma ferramenta MCP vai à auditoria só como tamanho; e um `enum` vai exatamente como o servidor definiu, ou é omitido se tiver texto invisível ou longo demais.

### Corrigido

- **Com a entrada por pipe** (scripts), linhas que chegavam com o agente ocupado se perdiam. Agora esperam a vez, em ordem, e aparecem depois da pergunta que responderam. Num terminal interativo nada muda: uma linha digitada antes da hora não responde uma aprovação que a pessoa ainda não viu.

## [1.4.2] - 2026-10-25

Reforços de segurança e robustez, principalmente para quem usa servidores MCP. **Recomendado atualizar.**

### Segurança

Reforços a partir das suspeitas que a revisão de segurança deixou em aberto.

- **Servidor MCP local que inunda pedidos sem ler o stdin** fazia as respostas da CLI acumularem na memória sem limite. Agora a fila de escrita para cada servidor tem até 1 MB; acima disso, o servidor é encerrado como "não está lendo o que recebe". O nome do método repetido na resposta "não suportado" também é encurtado.
- **Um servidor MCP que terminasse no meio de uma escrita derrubava a CLI** (erro `EPIPE` sem tratamento no stdin dele). Agora isso encerra só a conexão com o servidor.
- **Processos criados por um servidor MCP sobreviviam a ele** (o `npx`, por exemplo, deixa o servidor real como neto). Agora cada servidor roda no próprio grupo de processos (Linux e macOS) e o encerramento atinge o grupo inteiro; no Windows, a árvore, pelo `taskkill`. Isso vale também quando a CLI sai à força (segundo Ctrl+C).
- **Cores na saída de comandos podiam esconder parte de uma linha** (texto oculto ou cor de fundo igual à do texto). Agora só ficam as cores de texto e os estilos que não escondem nada.

## [1.4.1] - 2026-10-25

Correções de segurança. **Recomendado atualizar**, principalmente quem usa as versões 1.2.0 a 1.4.0.

### Segurança

Correções de uma revisão de segurança independente. **Recomendado atualizar.**

- **O diff da aprovação podia esconder linhas** (versões 1.2.0 a 1.4.0). Uma linha adicionada que começa com `++ ` ou uma removida que começa com `-- ` vira `+++ `/`--- ` no diff e era descartada como se fosse cabeçalho: o usuário via, por exemplo, `+1` e era gravada também uma linha como `++ __import__('os').system(...)` (Python válido). Agora `---`/`+++` só são cabeçalho antes do primeiro bloco, e cada bloco precisa ter exatamente as linhas que o cabeçalho `@@` anuncia; se não tiver, o diff aparece bruto e inteiro. Vale também para a prévia do `/undo`.
- **Servidores MCP locais rodavam dentro da pasta do projeto aberto.** Com `npx`, um caminho relativo ou `python -m`, um repositório de terceiros podia rodar código próprio sem aprovação ao subir o servidor. Agora eles rodam numa pasta vazia e só do usuário (`mcp-servidores`, na pasta de configuração da CLI).
- **Sequências de terminal de arquivos e do modelo chegavam ao terminal em alguns pontos:** o conteúdo do `/read`, os nomes de arquivo no `/files`, em "Arquivos alterados" e no resultado do `/undo`, os títulos de conversa, o nome da ferramenta e as chaves dos argumentos no `/log ID`, e o corpo de erros do provedor ou do gateway. Um arquivo de um repositório de terceiros podia, conforme o terminal, gravar na área de transferência (OSC 52), mudar o título da janela ou limpar a tela. Agora tudo aparece escapado, como no resto da interface.
- **Caracteres invisíveis que passavam pelo filtro:** as "tags" Unicode (U+E0000–E007F), que carregam um texto inteiro sem nada aparecer, os seletores de variação, o hífen suave, a marca árabe, os separadores mongóis e os preenchimentos hangul. Eles agora aparecem escapados e contam como invisíveis na checagem de comandos. Emoji como ⚠️ continuam normais.
- **Argumentos de ferramentas MCP com caracteres invisíveis** são recusados antes da aprovação: o painel não mostraria o que iria para o servidor. Os valores de `enum` dos schemas passam pela mesma limpeza das descrições.
- **Servidor MCP remoto podia travar a conexão para sempre**, respondendo a um aviso com um stream SSE sem fim, sem respeitar o tempo limite nem o Ctrl+C. Agora o corpo da resposta a avisos é descartado, os avisos têm tempo limite e a leitura de um pedido para assim que a resposta dele chega, mesmo que o servidor mantenha o stream aberto.
- **A mensagem de erro de um servidor MCP ia ao modelo sem limite** (até 8 MB, com custo e risco de injeção). Agora tem até 2.000 caracteres, e erros de qualquer ferramenta respeitam o limite das saídas.
- **A recusa de segredos nos argumentos MCP não pegava** uma linha `DB_PASSWORD=...`, um `.env` colado ou um JSON aninhado, porque conferia o JSON serializado. Agora confere cada texto, sozinho e junto da chave.
- **A auditoria gravava valores de argumentos MCP** com nomes como `command` ou `path` (um SQL com CPF, por exemplo), contra o que a documentação promete. O evento `tool` de ferramentas MCP agora registra só o tamanho e o SHA-256 dos argumentos.
- **O redesenho das respostas em Markdown podia apagar linhas acima da resposta**, como uma aprovação ou um `✗ exit 1`, quando a resposta trazia caracteres cuja largura a CLI calculava maior do que o terminal desenha (marcas combinantes, alguns emoji). Agora a altura a apagar usa a largura mínima garantida: no pior caso, sobra texto cru na tela, mas nada que não seja da resposta é apagado.
- **Um `.git` (ou `.git/HEAD`) que fosse um FIFO travava a abertura da CLI** ao ler o branch. Agora só arquivos comuns são lidos, sem bloquear.
- **Caracteres invisíveis gravados direto no código-fonte** (em expressões e testes) foram trocados por escapes, e um teste novo impede que voltem ("Trojan Source", CVE-2021-42574).
- **Um timeout ou Ctrl+C numa chamada MCP derrubava a CLI** (rejeição sem tratamento), sem `task_end` na auditoria. Agora a chamada falha e a tarefa continua. Como segunda barreira, uma falha assíncrona inesperada vira aviso e evento `internal_error` na auditoria, em vez de encerrar a CLI.

### Corrigido

- Ferramentas MCP com parâmetros do tipo lista, objeto ou com mais de um tipo eram registradas, mas toda chamada a elas falhava na validação dos argumentos.

## [1.4.0] - 2026-10-25

Distribuição para empresas: release com pacote, hashes, SBOM e imagem, e validação da política.

### Adicionado

- **`ai-hub policy-check [arquivo]`:** valida uma política e mostra o que ela libera, sem abrir a CLI, com código de saída 1 quando ela impediria a abertura. Sem arquivo, mostra a política em vigor na máquina.
- **Release automatizada** (`release.yml`): cada tag `vX.Y.Z` é conferida contra o `package.json`, testada e publicada nas Releases com o pacote `.tgz`, o `SHA256SUMS`, o SBOM (CycloneDX) e o digest da imagem, que vai para o GitHub Container Registry.
- **`AI_HUB_ASCII=0`:** força as bordas e os símbolos Unicode num terminal moderno que a detecção automática não reconhece.

### Alterado

- **CI:** as actions ficam fixadas pelo hash do commit, e o `npm audit` das dependências de produção roda a cada push. Os testes não dependem mais do terminal onde rodam (no runner Windows, sem o Windows Terminal, a interface caía no modo ASCII).

### Corrigido

- Nas informações da abertura, um caminho longo da política ou da auditoria (comum no macOS e no Windows) era cortado junto com o rótulo "política:" ou "auditoria em". Agora o rótulo fica inteiro e só o caminho cede.
- Os testes do cliente MCP não carregavam no Windows (`import()` de um caminho `C:\...`).

## [1.3.0] - 2026-10-25

Ferramentas de servidores MCP no agente, controladas pela política da empresa.

### Adicionado

- **Servidores MCP na política da empresa** (`mcp`): o agente passa a usar ferramentas de servidores [MCP](https://modelcontextprotocol.io) locais (processo filho, sem shell) ou remotos (HTTPS). Só a política cadastra servidores, e uma política adicional só restringe.
  - Toda chamada pede aprovação, com servidor, ferramenta e argumentos completos, salvo as ferramentas em `autoApprove`.
  - As descrições chegam ao modelo marcadas como externas; argumentos com aparência de segredo são recusados; ferramentas cuja definição muda depois da primeira vez são bloqueadas.
  - O servidor não consegue usar o modelo, perguntar ao usuário nem listar pastas (sampling, elicitation e roots recusados).
  - Variáveis de ambiente vão por nome; chaves de IA nunca vão para um servidor.
  - `/mcp` mostra os servidores, o estado e as ferramentas; a abertura lista os servidores da política.
  - Auditoria: `mcp_tools`, `mcp_tool_changed`, `mcp_unavailable` e os servidores no `session_start`; a aprovação registra só o hash dos argumentos.
  - Cliente próprio, sem dependência nova em produção.

### Atenção

- **Atualize todas as máquinas antes de usar `mcp` na política.** A versão 1.2.0 não conhece a chave e, como qualquer política com chave desconhecida, deixa de abrir.

## [1.2.0] - 2026-10-25

Interface nova no terminal.

### Alterado

- **Abertura nova:** o **Hubi**, mascote do AI Hub, em pixel art colorida (antena acesa, corpo violeta, tela com olhos, bochechas e sorriso), ao lado do logo "AI HUB" em pixels, em dois tons (ciano e violeta). Junto deles ficam as informações da sessão (modelo e modo, pasta e branch, conversa, gasto, tarefas que o `/undo` desfaz, política da empresa, limites de custo e arquivo de auditoria) e os comandos principais em duas colunas. Tudo fica centralizado na largura e na altura da tela, e é redesenhado se a janela mudar de tamanho antes da primeira mensagem. Em terminais estreitos, tudo fica empilhado; sem cores ou no modo ASCII, o Hubi aparece numa versão em texto.
- **Fundo do terminal no tom da interface** enquanto a CLI está aberta. A própria CLI pinta o fundo (a cor fica ativa e o terminal a usa ao apagar e ao rolar a tela), o que funciona inclusive no GNOME Terminal; nos terminais que aceitam a sequência OSC 11 (iTerm2, kitty, Windows Terminal, xterm), a janela inteira também muda. A cor do perfil volta ao sair, inclusive com Ctrl+C forçado; o que já está no histórico fica como foi desenhado. `AI_HUB_TERMINAL_BG=0` desliga.
- **Respostas com margem** e quebradas por palavras na largura do terminal, com a continuação alinhada em listas e blocos de código. O início de cada resposta mostra `◆ agente` ou `◆ chat` com o modelo, e a linha de status também quebra por palavras. Embaixo, a conversa retomada e o aviso de política da empresa, quando houver.
- **Caixa de entrada:** o prompt ganhou uma caixa com fundo colorido e, acima dela, uma barra com versão, pasta do projeto, branch (lido do `.git/HEAD`, sem rodar o git), gasto do dia, modelo e um selo `AGENTE` ou `CHAT`. Depois do Enter, a caixa some e a mensagem enviada fica no histórico marcada com `▌`. Fora de um terminal interativo com cores (pipe, `NO_COLOR`, modo ASCII), continua o prompt simples.
- **Linha de status** depois de cada tarefa e de cada resposta do chat: modo, modelo, etapas, ferramentas, tokens, custo estimado e gasto do dia.
- **Spinner com o Hubi** enquanto o modelo pensa (`⠋ [•_•] pensando… 3s`, com piscadas), no agente e no chat. As ações aparecem com `◐` enquanto rodam e viram `●` com um resumo contado na própria saída e o tempo (`● Lendo src/auth.js  84 linhas · 0.3s`). A linha de status ganha o rosto do Hubi conforme o fim da tarefa (`[^_^]`, `[-_-]`, `[•~•]`). Fora de um terminal interativo (pipe, CI), não há animação nem códigos de controle.
- **Aprovações em painéis:** o diff aparece numa caixa com números de linha e a contagem `+1 −1`, com a pergunta logo abaixo. Comandos e commits ganham caixas no mesmo estilo, e o `/undo` mostra o que vai restaurar da mesma forma. Nada é cortado numa aprovação: linhas longas quebram dentro da caixa.
- **`/help`, `/stats`, `/usage`, `/costs` e `/spend` em painéis:** a ajuda agrupa os comandos por assunto, os números ficam em tabelas alinhadas, e o `/spend` mostra uma barra de uso para cada limite da política (`███░░░░░░░ 25% de US$ 1.00`).
- **Respostas em Markdown formatadas:** títulos coloridos sem `#`, **negrito**, *itálico*, `código` destacado, listas com marcadores, citações, linhas divisórias, blocos de código numa moldura com a linguagem e tabelas com bordas, colunas alinhadas e texto quebrado dentro das células. Funciona com o streaming: o texto aparece na hora e cada linha é redesenhada formatada quando termina; a tabela, quando chega a última linha. No chat, o nome do provedor fica numa linha própria. Fora de um terminal interativo, sai o texto sem as marcações.
- **`AI_HUB_ASCII=1`:** interface só com caracteres ASCII, automática no console antigo do Windows e com `TERM=dumb`.

### Corrigido

- O `/undo` mostrava o pedido da tarefa e os caminhos dos arquivos sem neutralizar sequências de escape. Agora eles aparecem como texto, como no resto da interface.

## [1.1.0] - 2026-10-25

Controle de gastos para empresas.

### Adicionado

- **Limites de custo na política** (`costLimits`): `dailyUsd`, `monthlyUsd` e `taskUsd`.
  - São conferidos antes de cada tarefa, de cada mensagem de chat e de cada chamada ao modelo. A tarefa para quando o limite é atingido.
  - Modelos sem preço cadastrado ficam bloqueados enquanto houver limite.
  - Quando um limite é atingido, a auditoria registra um evento `cost_limit`.
- **Registro de gastos por chamada ao modelo** (`spend_ledger` no banco local, só números). O `/delete` e o prazo de retenção não o apagam, e ele inclui tarefas que terminam com erro ou são canceladas.
- **`/spend`:** gasto de hoje, do mês e dos últimos 7 dias em todas as conversas, por modelo e com o quanto já foi usado de cada limite da política.
- **Evento `model_call` na auditoria:** uma linha por chamada ao modelo, com provedor, modelo, tokens e custo estimado, inclusive no chat e em tarefas com erro ou canceladas.
- **`ai-hub spend-report`:** relatório para quem administra, lido dos arquivos de auditoria (arquivos ou pastas). Mostra o total e os valores por usuário, por dia e por modelo, filtra o período com `--from` e `--to` e gera CSV com `--csv`. Não abre a CLI nem o banco local.

### Corrigido

- **Ctrl+D ou fim da entrada** (por exemplo, comandos enviados por pipe) não quebra mais a CLI com `ERR_USE_AFTER_CLOSE`: ela sai com a despedida de sempre. Durante uma aprovação, equivale a cancelar a tarefa, sem aplicar nada.

### Atenção

- **Atualize todas as máquinas antes de usar `costLimits`.** A versão 1.0.0 não conhece essa chave e, como qualquer política com chave desconhecida, deixa de abrir.
- A auditoria passa a ter uma linha `model_call` a cada chamada ao modelo, várias por tarefa. Confira o espaço e a rotação do arquivo, e os filtros do coletor que esperam uma lista fechada de eventos.

## [1.0.0] - 2026-10-23

Primeira versão para uso em empresas.

### Agente

- Agente de programação no terminal, com tool calling nativo em OpenAI, Anthropic (Claude), Google Gemini, xAI Grok e DeepSeek.
- **Leitura e busca:** `list_files`, `search_code`, `read_file`, `git_status`, `git_diff` e `git_log`.
- **Ações com aprovação a cada uso:**
  - `edit_file` e `create_file`, com diff;
  - `run_command`, restrito a `npm test`/`npm run`, `npx` sem download, `tsc`, `node <arquivo>` e git de leitura;
  - `git_commit`, só com os arquivos indicados.
- **`/undo`:** reverte a última tarefa, inclusive arquivos alterados por comandos aprovados, sem sobrescrever edições posteriores do usuário. O registro fica salvo no SQLite.
- **Tarefas longas:** continuação depois do limite de etapas e compactação do contexto, só quando economiza ao menos 25%.
- **Interrupção:** Ctrl+C interrompe o agente, comandos e respostas.
- **Conversa:** continuidade entre pedidos, `/log` das chamadas de ferramentas e respostas sempre em português do Brasil.

### Segurança

- **Aprovação à prova de falsificação:**
  - o comando aprovado é exatamente o executado, sem shell;
  - caracteres invisíveis, de controle e bidi são recusados ou exibidos escapados;
  - a aprovação mostra o script real do `package.json` (com `pre` e `post`), a origem do `npx` e do `tsc`, um aviso de `.npmrc` e os hooks que rodam no commit.
- **Política de comandos:** recusa caminhos fora do workspace e opções que gravam arquivos, leem fora do projeto ou executam código (`node -e`, `--require`, `--output`, `--ext-diff`, configuração do npm). As chaves de API não são repassadas aos comandos.
- **Segredos:**
  - chaves conhecidas, JWTs, chaves privadas, senhas em URL e valores de variáveis sensíveis são omitidos antes de ir ao modelo;
  - arquivos de credenciais (`.env*`, `.npmrc`, chaves SSH, `secrets.*`, certificados) nunca são lidos;
  - esses arquivos ficam fora de `git diff`, `git log -p`, `git show` e `git ls-files`, mesmo se versionados, e o modelo é avisado de quais estão versionados (só os nomes).
- **Repositórios de terceiros:** o git não roda se o `.git/config` define comandos externos (fsmonitor, diff externo, textconv, filtros).
- **Workspace como limite:** caminhos absolutos, `..` e links simbólicos para fora são recusados, e os comandos git ficam restritos ao workspace mesmo dentro de um repositório maior. Nomes protegidos são reconhecidos sem diferenciar maiúsculas e com pontos ou espaços no fim (macOS e Windows).
- **Terminal:** sequências de escape vindas de arquivos, comandos ou do modelo são neutralizadas.

### Empresas

- **Política central** em `/etc/ai-hub/policy.json` (ou o equivalente no macOS e no Windows), que o usuário só pode apertar:
  - provedores e modelos permitidos;
  - endereço da API ou do gateway da empresa (`baseUrls`);
  - `runCommand`;
  - `auditLog`;
  - `retentionDays`.
- **Política inválida impede a abertura da CLI.**
- **Auditoria em JSONL:** quem, onde, provedor, aprovações, comandos, exit codes e SHA-256 dos arquivos alterados, sem conteúdo. Se a gravação falhar, nenhum pedido vai ao provedor.
- **`SECURITY.md`** para a avaliação pela equipe de segurança: fluxo de dados, modelo de ameaças, controles com os testes correspondentes, limites e recomendações de implantação.

### Privacidade

- O modelo recebe só o nome da pasta do projeto. Caminhos locais nas saídas viram `<workspace>` e `~`.
- **Configuração e banco** ficam na pasta do usuário, com migração automática das versões de desenvolvimento.
- **Permissões restritas:** a pasta fica com `700`, e o `.env` e o banco com `600`.
- **Prazo de retenção do histórico local** (`HISTORY_RETENTION_DAYS` ou `retentionDays`), com o conteúdo apagado sobrescrito no arquivo do banco.

### Custos

- Tokens e custo estimado por tarefa, com cache de prompt em todos os provedores.
- `/usage`, `/costs` (por modelo, com a parte vinda do cache) e `/stats`.
- Novas tentativas em falhas temporárias, respeitando a espera pedida pela API. Cota esgotada não é repetida.

### Plataformas

- Linux, macOS e Windows; Node.js 22.5 ou superior.
- No Windows, `npm`, `npx` e `tsc` rodam sem shell, e o comando é encerrado junto com os subprocessos.
- **Container** (`Dockerfile`) com usuário sem privilégios, aceitando qualquer uid (`--user`) e a política montada como somente leitura.
- **CI no GitHub Actions:** Linux a cada push; macOS e Windows em pull requests e sob demanda.

[Não lançado]: https://github.com/LeonardoGranadier/ai-terminal-hub/compare/v1.10.0...HEAD
[1.10.0]: https://github.com/LeonardoGranadier/ai-terminal-hub/compare/v1.9.1...v1.10.0
[1.9.1]: https://github.com/LeonardoGranadier/ai-terminal-hub/compare/v1.9.0...v1.9.1
[1.9.0]: https://github.com/LeonardoGranadier/ai-terminal-hub/compare/v1.8.0...v1.9.0
[1.8.0]: https://github.com/LeonardoGranadier/ai-terminal-hub/compare/v1.7.0...v1.8.0
[1.7.0]: https://github.com/LeonardoGranadier/ai-terminal-hub/compare/v1.6.1...v1.7.0
[1.6.1]: https://github.com/LeonardoGranadier/ai-terminal-hub/compare/v1.6.0...v1.6.1
[1.6.0]: https://github.com/LeonardoGranadier/ai-terminal-hub/compare/v1.5.0...v1.6.0
[1.5.0]: https://github.com/LeonardoGranadier/ai-terminal-hub/compare/v1.4.3...v1.5.0
[1.4.3]: https://github.com/LeonardoGranadier/ai-terminal-hub/compare/v1.4.2...v1.4.3
[1.4.2]: https://github.com/LeonardoGranadier/ai-terminal-hub/compare/v1.4.1...v1.4.2
[1.4.1]: https://github.com/LeonardoGranadier/ai-terminal-hub/compare/v1.4.0...v1.4.1
[1.4.0]: https://github.com/LeonardoGranadier/ai-terminal-hub/compare/v1.3.0...v1.4.0
[1.3.0]: https://github.com/LeonardoGranadier/ai-terminal-hub/compare/v1.2.0...v1.3.0
[1.2.0]: https://github.com/LeonardoGranadier/ai-terminal-hub/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/LeonardoGranadier/ai-terminal-hub/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/LeonardoGranadier/ai-terminal-hub/releases/tag/v1.0.0
