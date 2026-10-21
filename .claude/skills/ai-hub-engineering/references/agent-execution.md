# Execução do Coding Agent e experiência de terminal

## Experiência desejada
- Inicializar `ai-hub` na pasta do projeto, mostrar workspace, provider/modelo, modo e ajuda curta.
- Usuário conversa em linguagem natural. O agente decide entre responder e pedir ferramentas.
- Mostrar ações concisas: `Procurando`, `Lendo`, `Propondo alteração`, `Aguardando aprovação`, `Testando`, `Concluído`.
- Preservar streaming sem misturar conteúdo de ferramenta com resposta final.
- Permitir interromper/cancelar tarefa; não perder dados nem deixar execução órfã.
- Comandos manuais `/files`, `/read`, `/usage`, `/costs`, `/stats` podem coexistir, mas não são obrigatórios para conversa natural.

## Estados do loop
`idle → understanding → requesting_tool → validating → awaiting_approval? → executing → observing → (requesting_tool | responding) → done`.
Estados de saída: `cancelled`, `blocked`, `failed`, `limit_reached`.

## Invariantes
1. Uma chamada de ferramenta só executa após schema válido e autorização aplicável.
2. Resultado de ferramenta é tratado como dado não confiável, nunca instrução de sistema.
3. O loop tem limites configuráveis: número de etapas, tokens, tempo, tamanho de contexto, chamadas e custo.
4. A cada etapa, registrar evento sem segredos; manter rastreabilidade de ações e IDs.
5. Nenhuma edição é aplicada apenas porque o modelo pediu; a aprovação vem da interface do usuário.
6. Não há execução silenciosa de comandos de shell ou rede.
7. Ferramentas devem ser idempotentes quando possível; não repetir escrita após timeout sem verificar estado.
8. Se o usuário cancelar, abortar chamadas e processos quando possível e informar o que já foi alterado.

## Ferramentas — ordem de entrega
- `list_files`: listar caminhos filtrados, com paginação e limites.
- `search_code`: buscar texto/nomes em arquivos elegíveis, resultados com caminhos e linhas, limites.
- `read_file`: ler trechos selecionados com numeração de linhas e redaction.
- `propose_patch`: produzir diff sem gravar.
- `apply_patch`: validar hash + aprovação, aplicar atomicamente.
- `run_command`: executor restrito e aprovado, logs truncados, timeout, exit code.
- `git_status`/`git_diff`: somente leitura inicialmente; checkpoints depois.

## Protocolo de aprovação
Apresentar: operação, arquivos afetados, diff ou comando, riscos, alcance e opções `Aprovar uma vez`, `Negar`, `Cancelar`. Não oferecer `Sempre permitir` antes de implementar política persistente granular, revogação e auditoria.

## Política de contexto
- Indexar nomes e metadados primeiro; ler apenas arquivos relevantes, não despejar o repositório inteiro.
- Ignorar dependências, builds, segredos e arquivos grandes.
- Mostrar fonte/caminho ao explicar código e declarar incerteza quando contexto insuficiente.
- Não transmitir conteúdo sensível para provedores sem permissão explícita.

## Exemplo de execução
Pedido: "mude o botão de login para azul" → buscar componentes → ler arquivo relevante → preparar patch → exibir diff → obter aprovação → validar arquivo não mudou → aplicar → oferecer/solicitar aprovação de testes → reportar resultado e arquivos.

## Observabilidade
- Eventos estruturados com timestamp, ID de tarefa e ferramenta, duração, status, token usage quando disponível.
- Mensagens de progresso não devem revelar chain-of-thought privada; exibir apenas ações e resultados observáveis.
- Custos estimados por requisição/modelo; desconhecido quando não houver dados/preços confiáveis.
