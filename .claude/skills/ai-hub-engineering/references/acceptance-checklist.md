# Checklist de aceite (Definition of Done)

## Antes de alterar
- [ ] Entendi pedido e limites; distingui arquitetura desejada de implementação atual.
- [ ] Inspecionei arquivos relevantes e `git status` (ou declarei falta de acesso).
- [ ] Identifiquei interfaces, regressões potenciais e permissões necessárias.
- [ ] Não li nem compartilhei segredos.

## Implementação
- [ ] Mudanças mínimas, tipadas, ESM/NodeNext compatíveis.
- [ ] Arquivos e caminhos validados; sem traversal/symlink escape.
- [ ] Dados não confiáveis não promovidos a instruções.
- [ ] Escrita e comandos protegidos por aprovação e limites.
- [ ] Erros, cancelamento, timeouts e falhas parciais tratados.
- [ ] Streaming e funções antigas preservados.
- [ ] Migrações sem perda de dados, quando aplicável.

## Testes e segurança
- [ ] `npm run check` e `npm run build` executados, se disponíveis.
- [ ] Testes automatizados relevantes executados; resultados reais relatados.
- [ ] Casos negativos e de segurança considerados.
- [ ] Diff revisado; alterações pré-existentes preservadas.
- [ ] Nenhuma chave, DB pessoal ou segredo em commits/logs.

## Entrega
- [ ] Resumi arquivos criados/alterados e motivo.
- [ ] Informei testes executados, falhas e testes não executados.
- [ ] Diferenciei valores simulados de dados reais e custos estimados.
- [ ] Forneci comandos de uso/validação e rollback seguro quando necessário.
- [ ] Não afirmei capacidade ainda não implementada.
