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

// Comandos do /help, agrupados. O texto de cada um é o que aparece na ajuda.
export const HELP_SECTIONS: { title: string; commands: [string, string][] }[] = [
  {
    title: "Agente e chat",
    commands: [
      ["/agent PEDIDO", "Tarefa avulsa com o agente (edições e comandos pedem aprovação)"],
      ["/chat MSG", "Mensagem avulsa no chat simples"],
      ["/mode", "Mostrar modo atual (agent ou chat)"],
      ["/mode chat", "Texto livre vai para o chat simples, sem ferramentas"],
      ["/mode agent", "Texto livre vai para o agente (padrão)"],
      ["/mentor", "Modo mentor: o agente explica e ensina enquanto trabalha"],
      ["/mentor on", "Ligar o modo mentor (/mentor off desliga)"],
      ["/skills", "Tipos de tarefa prontos (corrigir bug, revisar, testes...)"],
      ["/skill ID PEDIDO", "Rodar o agente com uma skill"],
      ["/permissions", "Ver o modo de permissão do agente"],
      ["/permissions livre", "Sem travas (também: perguntar, edicoes)"],
      ["/notify", "Avisos pelo Telegram quando uma tarefa longa termina ou espera aprovação"],
      ["/notify test", "Enviar um aviso de teste (/notify on e /notify off ligam e desligam)"],
      ["/undo", "Desfazer as alterações da última tarefa do agente"],
      ["/log", "Últimas chamadas de ferramentas do agente"],
      ["/log ID", "Argumentos completos de uma chamada"]
    ]
  },
  {
    title: "Modelos",
    commands: [
      ["/models", "Listar provedores"],
      ["/models openai", "Listar modelos configurados"],
      ["/model claude", "Trocar provedor"],
      ["/use 1", "Selecionar modelo"],
      ["/current", "Mostrar modelo ativo"],
      ["/effort", "Esforço de raciocínio do Claude (low, medium, high, xhigh, max)"]
    ]
  },
  {
    title: "Conversas",
    commands: [
      ["/new", "Nova conversa"],
      ["/sessions", "Listar conversas"],
      ["/resume 2", "Recuperar conversa"],
      ["/session", "Sessão atual"],
      ["/history", "Mostrar histórico"],
      ["/delete 2", "Excluir conversa"],
      ["/clear", "Limpar conversa"]
    ]
  },
  {
    title: "Projeto",
    commands: [
      ["/workspace", "Mostrar projeto atual"],
      ["/files", "Listar arquivos do projeto"],
      ["/read PATH", "Ler um arquivo do projeto"],
      ["/mcp", "Servidores MCP da política e suas ferramentas"]
    ]
  },
  {
    title: "Consumo",
    commands: [
      ["/usage", "Mostrar consumo de tokens"],
      ["/costs", "Mostrar custo estimado da sessão"],
      ["/spend", "Gasto de hoje, do mês e dos últimos dias (com os limites da política)"],
      ["/stats", "Mostrar estatísticas gerais"]
    ]
  },
  {
    title: "Geral",
    commands: [
      ["/help", "Mostrar ajuda"],
      ["/exit", "Sair"]
    ]
  }
];

export const HELP_INTRO = [
  "Digite em linguagem natural: no modo agente, a IA investiga o projeto,",
  "propõe alterações (com diff) e roda comandos, sempre pedindo aprovação.",
  "Ctrl+C interrompe a tarefa atual; duas vezes no prompt, sai."
];
