# Arquitetura de referência

## Princípios
- CLI-first, sem exigir servidor HTTP, browser ou frontend web.
- Componentes com responsabilidade única, dependências direcionadas e interfaces explícitas.
- Compatibilidade incremental com projeto existente. Não criar abstrações prematuras.
- Preferir injeção de dependências para provider, tools, storage, clock e UI.

## Estrutura-alvo
```
src/
  index.ts
  cli/terminal.ts, commands.ts, renderer.ts, prompts.ts
  agents/coding-agent.ts, agent-loop.ts, agent-context.ts, tool-registry.ts
  tools/list-files.ts, read-file.ts, search-code.ts, edit-file.ts, run-command.ts, git-tools.ts
  workspace/project-context.ts, project-scanner.ts, file-permissions.ts, ignore-rules.ts
  providers/types.ts, index.ts, openai.ts, anthropic.ts, gemini.ts, deepseek.ts, grok.ts
  core/chat.ts, costs.ts, events.ts
  database/connection.ts, sessions.ts, usage.ts, stats.ts
  config/models.ts, pricing.ts, settings.ts
```
Somente criar arquivos necessários à entrega atual.

## Dependências
- `cli` recebe input, renderiza eventos, solicita aprovações e chama serviços.
- `agents` orquestra turnos, estado e seleção de ferramentas.
- `providers` adaptam APIs e normalizam eventos (texto, tool calls, uso, erros).
- `tools` implementam capacidades pequenas com schema, validação, permissão e resultado estruturado.
- `workspace` determina root e limites de acesso.
- `database` guarda sessões, mensagens, métricas e trilha de auditoria quando implementada.
- `config` gerencia preferências sem expor segredos.

## Contratos sugeridos
- `AgentEvent`: `thinking_status`, `text_delta`, `tool_requested`, `approval_requested`, `tool_started`, `tool_result`, `diff`, `usage`, `error`, `done`.
- `ToolDefinition`: nome, descrição, schema de argumentos, classificação de risco, execução.
- `ToolResult`: sucesso, conteúdo limitado, metadados, erro sanitizado.
- `ProviderAdapter`: envio de mensagens + declarações de ferramentas + streaming + resposta estruturada + usage quando disponível.
- `WorkspacePolicy`: `canRead`, `canWrite`, `canExecute`, validação de paths, regras de ignore.
Definir tipos concretos a partir das APIs reais e testes; não presumir suporte uniforme dos providers.

## Fluxo de dados
Entrada natural → Agent Loop → Provider → pedido de ferramenta → validação de argumentos → Policy/Approval → Tool Executor → resultado sanitizado → Provider → resposta ou próximo passo → persistência e UI.

## Persistência
- Manter `sessions`, `messages`, `usage_records` existentes e migrar sem apagar dados.
- Migrações versionadas, transações para gravações relacionadas, índices e foreign keys.
- Sessões devem registrar workspace de forma compatível quando necessário; não confundir histórico de projetos diferentes.
- Custos: calcular por **registro e modelo**, considerando preços versionados e desconhecidos; não somar tokens de modelos diferentes como custo homogêneo.

## Roadmap e entregáveis
- V2.0: workspace, indexação limitada, busca e leitura, respostas fundamentadas.
- V2.1: eventos de agente, interface e cancelamento.
- V2.2: edição proposta por patch, diff, aprovação e aplicação segura.
- V2.3: executor de comandos com limites e aprovações.
- V2.4: agent loop multi-etapas, checkpoints, retomada e limites.
- V2.5: Git status/diff/checkpoint e rollback seletivo.
- V2.6: tool calling consistente nos provedores compatíveis.
Versões são marcos propostos, não garantias.
