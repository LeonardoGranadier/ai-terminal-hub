import type { AgentMessage, ToolCall, ToolResult } from "../providers/types.js";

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
// Os argumentos longos das chamadas antigas (conteúdo de create_file, old_text/new_text de
// edit_file) também viram um aviso: a edição já foi feita e o arquivo pode ser lido de novo.
//
// Ordem: primeiro o que já ficou desatualizado (um arquivo lido e depois editado ou lido de
// novo, um comando repetido), depois o restante, do mais antigo para o mais novo. A compactação
// para quando o histórico fica MIN_SAVINGS_RATIO abaixo do orçamento: o que o modelo leu por
// último e ainda pode usar tende a ficar, e ele relê menos.

export interface CompactionResult {
  compacted: number;
  // Chamadas antigas com argumentos resumidos.
  compactedArgs: number;
  savedChars: number;
}

// Resultados menores que isso não valem a troca.
const MIN_RESULT_CHARS = 400;

// Peso de uma imagem no orçamento: o provedor cobra por tamanho em pixels (uma imagem comum
// fica entre 1 mil e 2 mil tokens), não pelo base64, então conta como um texto equivalente.
export const IMAGE_CHARS = 6_000;

function resultSize(result: ToolResult): number {
  return result.content.length + (result.images?.length ?? 0) * IMAGE_CHARS;
}

// Economia mínima, em fração do orçamento, para valer perder o cache.
export const MIN_SAVINGS_RATIO = 0.25;

export function historySize(history: AgentMessage[]): number {
  let size = 0;

  for (const message of history) {
    if (message.role === "tool") {
      for (const result of message.results) {
        size += resultSize(result);
      }

      size += message.reminder?.length ?? 0;
    } else if (message.role === "assistant") {
      size += assistantSize(message);
    } else {
      size += message.content.length + (message.images?.length ?? 0) * IMAGE_CHARS;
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
  const size = historySize(history);

  if (size <= budgetChars) {
    return none;
  }

  const calls = new Map<string, ToolCall>();
  const timeline: { index: number; call: ToolCall }[] = [];

  history.forEach((message, index) => {
    if (message.role === "assistant") {
      for (const call of message.toolCalls) {
        calls.set(call.id, call);
        timeline.push({ index, call });
      }
    }
  });

  const supersededAfter = (call: ToolCall, index: number) =>
    timeline.some(later => later.index > index && supersedes(later.call, call));

  const toolIndexes = history
    .map((message, index) => (message.role === "tool" ? index : -1))
    .filter(index => index >= 0);
  const eligible = toolIndexes.slice(0, Math.max(0, toolIndexes.length - keepRecentToolMessages));
  // As respostas do modelo anteriores ao último resultado elegível já tiveram as chamadas executadas.
  const lastEligible = eligible.at(-1) ?? -1;

  const candidates: Candidate[] = [];

  for (const { index, call } of timeline) {
    if (index < lastEligible) {
      const args = compactArgs(call.args);

      if (args) {
        candidates.push({
          index,
          callId: call.id,
          saving: JSON.stringify(call.args).length - JSON.stringify(args).length,
          stale: supersededAfter(call, index)
        });
      }
    }
  }

  for (const index of eligible) {
    const message = history[index];

    if (message.role !== "tool") {
      continue;
    }

    for (const result of message.results) {
      if (resultSize(result) < MIN_RESULT_CHARS) {
        continue;
      }

      const call = calls.get(result.callId);
      candidates.push({
        index,
        callId: result.callId,
        saving: resultSize(result) - placeholder(result.name, call, result.content.length, result.images?.length).length,
        // Imagens saem antes, como o que já ficou desatualizado: são o que mais pesa.
        stale: (call ? supersededAfter(call, index) : false) || Boolean(result.images?.length)
      });
    }
  }

  const available = candidates.reduce((total, candidate) => total + candidate.saving, 0);

  if (available < budgetChars * minSavingsRatio) {
    return none;
  }

  // Meta: ficar minSavingsRatio abaixo do orçamento (o que já garante a economia mínima).
  const needed = size - budgetChars * (1 - minSavingsRatio);
  const ordered = [...candidates].sort((a, b) => Number(b.stale) - Number(a.stale) || a.index - b.index);
  const selected: Candidate[] = [];
  let planned = 0;

  for (const candidate of ordered) {
    if (planned >= needed) {
      break;
    }

    selected.push(candidate);
    planned += candidate.saving;
  }

  let compacted = 0;
  let compactedArgs = 0;

  for (const index of new Set(selected.map(candidate => candidate.index))) {
    const message = history[index];
    const ids = new Set(selected.filter(candidate => candidate.index === index).map(candidate => candidate.callId));

    if (message.role === "assistant") {
      const result = compactAssistant(message, ids);

      if (result) {
        history[index] = result.message;
        compactedArgs += result.calls;
      }
    } else if (message.role === "tool") {
      const results = message.results.map(result => {
        if (!ids.has(result.callId) || resultSize(result) < MIN_RESULT_CHARS) {
          return result;
        }

        compacted += 1;
        const { images: _images, ...rest } = result;
        return { ...rest, content: placeholder(result.name, calls.get(result.callId), result.content.length, result.images?.length) };
      });

      history[index] = { ...message, results };
    }
  }

  return { compacted, compactedArgs, savedChars: size - historySize(history) };
}

interface Candidate {
  // Posição no histórico: a resposta do modelo (args) ou a mensagem de resultados.
  index: number;
  callId: string;
  saving: number;
  // Já desatualizado por uma chamada posterior.
  stale: boolean;
}

const FILE_WRITERS = new Set(["edit_file", "create_file"]);

// `later` torna `earlier` desatualizada: a mesma chamada repetida, ou o mesmo arquivo
// alterado depois (leitura antiga) ou lido/alterado de novo (conteúdo de uma edição antiga).
function supersedes(later: ToolCall, earlier: ToolCall): boolean {
  if (later.name === earlier.name && sameArgs(later.args, earlier.args)) {
    return true;
  }

  const path = filePath(earlier);

  if (path === null || path !== filePath(later)) {
    return false;
  }

  if (earlier.name === "read_file") {
    return FILE_WRITERS.has(later.name);
  }

  return FILE_WRITERS.has(earlier.name) && (later.name === "read_file" || FILE_WRITERS.has(later.name));
}

function filePath(call: ToolCall): string | null {
  const path = call.args.path;
  return typeof path === "string" ? path.replace(/^\.\//, "") : null;
}

function sameArgs(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  const keys = Object.keys(a).sort();
  return keys.length === Object.keys(b).length && keys.every(key => a[key] === b[key]);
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
  message: AssistantMessage,
  ids: Set<string>
): { message: AssistantMessage; calls: number } | null {
  const compactedById = new Map<string, Record<string, unknown>>();

  const toolCalls = message.toolCalls.map(call => {
    const args = ids.has(call.id) ? compactArgs(call.args) : null;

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

function placeholder(name: string, call: ToolCall | undefined, chars: number, images = 0): string {
  const target = call ? describeTarget(call.args) : "";
  const size = images > 0 ? `${chars} caracteres e ${images} imagem(ns)` : `${chars} caracteres`;

  return `[Resultado antigo de ${name}${target ? ` (${target})` : ""} omitido para economizar contexto: ` +
    `${size}. Chame a ferramenta de novo se precisar do conteúdo.]`;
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
