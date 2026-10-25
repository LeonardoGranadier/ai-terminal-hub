export interface ParsedCommand {
  command: string;
  argument: string;
  input: string;
}

export function parseCommand(input: string): ParsedCommand {
  const [command = "", ...args] = input.split(/\s+/);

  return {
    command,
    argument: args.join(" "),
    input
  };
}

export function helpText(): string {
  return [
    "",
    "Digite em linguagem natural: no modo agente, a IA investiga o projeto,",
    "propõe alterações (com diff) e roda comandos, sempre pedindo aprovação.",
    "Ctrl+C interrompe a tarefa atual; duas vezes no prompt, sai.",
    "",
    "Comandos:",
    "",
    "/help          Mostrar ajuda",
    "/models        Listar provedores",
    "/models openai Listar modelos configurados",
    "/model claude  Trocar provedor",
    "/use 1         Selecionar modelo",
    "/current       Mostrar modelo ativo",
    "/effort        Esforço de raciocínio do Claude (low, medium, high, xhigh, max)",
    "/new           Nova conversa",
    "/sessions      Listar conversas",
    "/resume 2      Recuperar conversa",
    "/session       Sessão atual",
    "/history       Mostrar histórico",
    "/delete 2      Excluir conversa",
    "/clear         Limpar conversa",
    "/usage         Mostrar consumo de tokens",
    "/workspace     Mostrar projeto atual",
    "/files         Listar arquivos do projeto",
    "/read PATH     Ler um arquivo do projeto",
    "/mode          Mostrar modo atual (agent ou chat)",
    "/mode chat     Texto livre vai para o chat simples, sem ferramentas",
    "/mode agent    Texto livre vai para o agente (padrão)",
    "/agent PEDIDO  Tarefa avulsa com o agente (edições e comandos pedem aprovação)",
    "/chat MSG      Mensagem avulsa no chat simples",
    "/undo          Desfazer as alterações da última tarefa do agente",
    "/log           Últimas chamadas de ferramentas do agente",
    "/log ID        Argumentos completos de uma chamada",
    "/costs         Mostrar custo estimado da sessão",
    "/spend         Gasto de hoje, do mês e dos últimos dias (com os limites da política)",
    "/stats         Mostrar estatísticas gerais",
    "/exit          Sair",
    ""
  ].join("\n");
}
