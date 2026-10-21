# Padrões de projeto e qualidade

## TypeScript/Node
- ESM com imports locais `.js` no TypeScript compilado para NodeNext, conforme tsconfig existente.
- Tipagem explícita em contratos públicos; `unknown` em fronteiras externas; evitar `any`, non-null assertions e casts sem validação.
- Funções pequenas, nomes descritivos, retornos claros, efeitos colaterais isolados.
- `async/await`, cancelamento via `AbortSignal` onde suportado, timeouts e erros contextualizados.
- Evitar dependências novas sem justificativa, avaliação de manutenção e autorização para instalação.
- Não acoplar provider específico ao núcleo do agente.

## Validação e erros
- Validar argumentos de ferramentas antes de executar, inclusive tipo, tamanho, path e enum.
- Erros internos com código e causa; mensagens ao usuário sanitizadas e acionáveis.
- Distinguir erro recuperável, bloqueio de permissão, limite excedido, indisponibilidade de API e falha de ferramenta.
- Falha de uma ferramenta não deve ser mascarada como sucesso da tarefa.

## Providers
- Preservar streaming; normalizar mensagens, tool calls e uso, sem inventar métricas.
- Implementar tool calling segundo SDK/API real de cada provedor; testar comportamento em streaming e não streaming.
- Registrar modelo realmente usado por requisição; não assumir que `model` configurado garante disponibilidade.
- Limitar tokens, chamadas, retries e gastos; retry com backoff somente em erros apropriados, evitando duplicar operações com efeitos colaterais.
- Se um provider não suportar ferramentas necessárias, informar e oferecer modo somente leitura ou fallback explícito, nunca simular execução.

## SQLite
- Migrações aditivas/versionadas, transações para mensagens+usage quando apropriado, foreign keys, statements parametrizados.
- Não apagar DB para corrigir schema. Fazer backup antes de migrações.
- `usage_records` pode ter dados parciais; `NULL` não significa zero.
- Calcular custo por requisição e tarifa vigente configurada; registrar origem/data do preço e cobertura da estimativa.

## Testes
- Unitários: paths, ignores, schemas, pricing, limites, parsing, tool registry, aprovações.
- Integração: workspace temporário, arquivos de teste, SQLite temporário, fluxo de tool call com provider simulado.
- Regressão: comandos CLI existentes, streaming, histórico, seleção de modelos, métricas.
- Testes com API real somente quando explicitamente autorizados, pois podem gerar cobrança.
- Verificar `npm run check` e `npm run build` se scripts existirem; rodar testes definidos. Nunca declarar testes não executados.

## Git e entrega
- Verificar `git status` antes e depois; preservar alterações pré-existentes.
- Commits apenas quando solicitados; mensagens claras e escopo limitado.
- Nunca incluir `.env`, chaves, DB com dados reais, arquivos gerados ou downloads em commit.
- Documentar setup, scripts, flags, limites e troubleshooting.
