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
    "Comandos:",
    "",
    "/help          Mostrar ajuda",
    "/models        Listar provedores",
    "/models openai Listar modelos configurados",
    "/model claude  Trocar provedor",
    "/use 1         Selecionar modelo",
    "/current       Mostrar modelo ativo",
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
    "/agent PEDIDO  Executar uma tarefa com o agente (edições e comandos pedem aprovação)",
    "/undo          Desfazer as alterações da última tarefa do agente",
    "/costs         Mostrar custo estimado da sessão",
    "/stats         Mostrar estatísticas gerais",
    "/exit          Sair",
    ""
  ].join("\n");
}
