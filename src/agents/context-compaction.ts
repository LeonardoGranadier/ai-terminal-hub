import type { AgentMessage, ToolCall } from "../providers/types.js";

// Compactação do histórico de uma tarefa longa.
//
// Cada etapa reenvia todo o histórico ao provedor; resultados antigos de ferramentas
// (arquivos lidos, buscas, saídas de comandos) são a maior parte dele. Quando o histórico
// passa do orçamento, os resultados antigos viram um aviso curto, de uma vez só: o prefixo
// do cache muda raramente, e não em toda etapa.
//
// Cada compactação invalida o cache a partir do primeiro trecho alterado, e o modelo pode
// precisar reler o que foi resumido. Por isso ela só acontece quando economiza uma parte
// relevante do orçamento (MIN_SAVINGS_RATIO); abaixo disso o histórico segue como está.
//
// Os argumentos longos das chamadas antigas (conteúdo de write_file, old_text/new_text de
// edit_file) também viram um aviso: a edição já foi feita e o arquivo pode ser lido de novo.

export interface CompactionResult {
  compacted: number;
  // Chamadas antigas com argumentos resumidos.
  compactedArgs: number;
  savedChars: number;
}

// Resultados menores que isso não valem a troca.
const MIN_RESULT_CHARS = 400;

// Economia mínima, em fração do orçamento, para valer perder o cache.
export const MIN_SAVINGS_RATIO = 0.25;

export function historySize(history: AgentMessage[]): number {
  let size = 0;

  for (const message of history) {
    if (message.role === "tool") {
      for (const result of message.results) {
        size += result.content.length;
      }

      size += message.reminder?.length ?? 0;
    } else if (message.role === "assistant") {
      size += assistantSize(message);
    } else {
      size += message.content.length;
    }
  }

  return size;
}

export function compactHistory(
  history: AgentMessage[],
  budgetChars: number,
  keepRecentToolMessages = 2,
  minSavingsRatio = MIN_SAVINGS_RATIO
): CompactionResult {
  const none = { compacted: 0, compactedArgs: 0, savedChars: 0 };

  if (historySize(history) <= budgetChars) {
    return none;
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
  let compactedArgs = 0;
  let savedChars = 0;
  // Trocas calculadas antes de aplicar: só valem se a economia total compensar.
  const replacements = new Map<number, AgentMessage>();

  // As respostas do modelo anteriores ao último resultado elegível já tiveram as chamadas executadas.
  const lastEligible = eligible.at(-1) ?? -1;

  for (let index = 0; index < lastEligible; index += 1) {
    const message = history[index];

    if (message.role !== "assistant") {
      continue;
    }

    const before = assistantSize(message);
    const compactedMessage = compactAssistant(message);

    if (compactedMessage) {
      replacements.set(index, compactedMessage.message);
      compactedArgs += compactedMessage.calls;
      savedChars += before - assistantSize(compactedMessage.message);
    }
  }

  for (const index of eligible) {
    const message = history[index];

    if (message.role !== "tool") {
      continue;
    }

    let changed = false;
    const results = message.results.map(result => {
      if (result.content.length < MIN_RESULT_CHARS) {
        return result;
      }

      const content = placeholder(result.name, calls.get(result.callId), result.content.length);
      changed = true;
      compacted += 1;
      savedChars += result.content.length - content.length;
      return { ...result, content };
    });

    if (changed) {
      replacements.set(index, { ...message, results });
    }
  }

  if (replacements.size === 0 || savedChars < budgetChars * minSavingsRatio) {
    return none;
  }

  for (const [index, message] of replacements) {
    history[index] = message;
  }

  return { compacted, compactedArgs, savedChars };
}

type AssistantMessage = Extract<AgentMessage, { role: "assistant" }>;

function assistantSize(message: AssistantMessage): number {
  return message.providerContent
    ? JSON.stringify(message.providerContent.items).length
    : message.content.length + JSON.stringify(message.toolCalls).length;
}

// Troca os textos longos dos argumentos, mantendo id, nome e os argumentos curtos (path etc.).
// A resposta original do provedor recebe a mesma troca, já que é ela que vai para a API.
function compactAssistant(
  message: AssistantMessage
): { message: AssistantMessage; calls: number } | null {
  const compactedById = new Map<string, Record<string, unknown>>();

  const toolCalls = message.toolCalls.map(call => {
    const args = compactArgs(call.args);

    if (!args) {
      return call;
    }

    compactedById.set(call.id, args);
    return { ...call, args };
  });

  if (compactedById.size === 0) {
    return null;
  }

  const providerContent = message.providerContent
    ? {
        ...message.providerContent,
        items: message.providerContent.items.map(item => compactProviderItem(item, compactedById))
      }
    : undefined;

  return {
    message: { ...message, toolCalls, ...(providerContent ? { providerContent } : {}) },
    calls: compactedById.size
  };
}

// Formatos de chamada reenviados como vieram: tool_use (Anthropic) e function_call (OpenAI Responses).
function compactProviderItem(item: unknown, compactedById: Map<string, Record<string, unknown>>): unknown {
  if (typeof item !== "object" || item === null) {
    return item;
  }

  const block = item as Record<string, unknown>;

  if (block.type === "tool_use" && typeof block.id === "string" && compactedById.has(block.id)) {
    return { ...block, input: compactedById.get(block.id) };
  }

  if (block.type === "function_call" && typeof block.call_id === "string" && compactedById.has(block.call_id)) {
    return { ...block, arguments: JSON.stringify(compactedById.get(block.call_id)) };
  }

  return item;
}

function compactArgs(args: Record<string, unknown>): Record<string, unknown> | null {
  let changed = false;
  const compacted: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(args)) {
    if (typeof value === "string" && value.length >= MIN_RESULT_CHARS) {
      compacted[key] = `[argumento antigo omitido para economizar contexto: ${value.length} caracteres]`;
      changed = true;
    } else {
      compacted[key] = value;
    }
  }

  return changed ? compacted : null;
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
