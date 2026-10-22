import type { AgentMessage, ToolCall } from "../providers/types.js";

// Compactação do histórico de uma tarefa longa.
//
// Cada etapa reenvia todo o histórico ao provedor; resultados antigos de ferramentas
// (arquivos lidos, buscas, saídas de comandos) são a maior parte dele. Quando o histórico
// passa do orçamento, os resultados antigos viram um aviso curto, de uma vez só: o prefixo
// do cache muda raramente, e não em toda etapa.

export interface CompactionResult {
  compacted: number;
  savedChars: number;
}

// Resultados menores que isso não valem a troca.
const MIN_RESULT_CHARS = 400;

export function historySize(history: AgentMessage[]): number {
  let size = 0;

  for (const message of history) {
    if (message.role === "tool") {
      for (const result of message.results) {
        size += result.content.length;
      }

      size += message.reminder?.length ?? 0;
    } else if (message.role === "assistant") {
      size += message.providerContent
        ? JSON.stringify(message.providerContent.items).length
        : message.content.length + JSON.stringify(message.toolCalls).length;
    } else {
      size += message.content.length;
    }
  }

  return size;
}

export function compactHistory(
  history: AgentMessage[],
  budgetChars: number,
  keepRecentToolMessages = 2
): CompactionResult {
  if (historySize(history) <= budgetChars) {
    return { compacted: 0, savedChars: 0 };
  }

  const calls = new Map<string, ToolCall>();

  for (const message of history) {
    if (message.role === "assistant") {
      for (const call of message.toolCalls) {
        calls.set(call.id, call);
      }
    }
  }

  const toolIndexes = history
    .map((message, index) => (message.role === "tool" ? index : -1))
    .filter(index => index >= 0);
  const eligible = toolIndexes.slice(0, Math.max(0, toolIndexes.length - keepRecentToolMessages));

  let compacted = 0;
  let savedChars = 0;

  for (const index of eligible) {
    const message = history[index];

    if (message.role !== "tool") {
      continue;
    }

    const results = message.results.map(result => {
      if (result.content.length < MIN_RESULT_CHARS) {
        return result;
      }

      const content = placeholder(result.name, calls.get(result.callId), result.content.length);
      compacted += 1;
      savedChars += result.content.length - content.length;
      return { ...result, content };
    });

    history[index] = { ...message, results };
  }

  return { compacted, savedChars };
}

function placeholder(name: string, call: ToolCall | undefined, chars: number): string {
  const target = call ? describeTarget(call.args) : "";

  return `[Resultado antigo de ${name}${target ? ` (${target})` : ""} omitido para economizar contexto: ` +
    `${chars} caracteres. Chame a ferramenta de novo se precisar do conteúdo.]`;
}

function describeTarget(args: Record<string, unknown>): string {
  const parts: string[] = [];

  for (const key of ["path", "query", "command", "start_line", "end_line"]) {
    const value = args[key];

    if (typeof value === "string" || typeof value === "number") {
      parts.push(`${key}: ${String(value).slice(0, 120)}`);
    }
  }

  return parts.join(", ");
}
