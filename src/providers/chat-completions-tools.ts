import type OpenAI from "openai";
import type {
  AgentMessage,
  AgentRequest,
  AgentTurn,
  TokenHandler,
  TokenUsage,
  ToolCall
} from "./types.js";

type ChatMessageParam = OpenAI.Chat.Completions.ChatCompletionMessageParam;

// Tool calling para APIs compatíveis com Chat Completions (DeepSeek, Grok).
export async function chatCompletionsWithTools(
  client: OpenAI,
  model: string,
  request: AgentRequest,
  onToken?: TokenHandler,
  headers?: Record<string, string>
): Promise<AgentTurn> {
  const stream = await client.chat.completions.create({
    model,
    messages: toChatMessages(request),
    tools: request.tools.map(tool => ({
      type: "function" as const,
      function: {
        name: tool.name,
        description: tool.description,
        parameters: { ...tool.inputSchema }
      }
    })),
    stream: true,
    stream_options: { include_usage: true }
  }, { signal: request.signal, headers });

  let text = "";
  let reasoning = "";
  let usage: TokenUsage | null = null;

  // Os argumentos das tools chegam fragmentados, agrupados por índice.
  const partialCalls = new Map<number, { id: string; name: string; arguments: string }>();

  for await (const chunk of stream) {
    const delta = chunk.choices[0]?.delta as
      | (OpenAI.Chat.Completions.ChatCompletionChunk.Choice.Delta & { reasoning_content?: string | null })
      | undefined;

    if (delta?.content) {
      text += delta.content;
      onToken?.(delta.content);
    }

    if (delta?.reasoning_content) {
      reasoning += delta.reasoning_content;
    }

    for (const fragment of delta?.tool_calls ?? []) {
      const current = partialCalls.get(fragment.index) ?? { id: "", name: "", arguments: "" };

      current.id ||= fragment.id ?? "";
      current.name += fragment.function?.name ?? "";
      current.arguments += fragment.function?.arguments ?? "";

      partialCalls.set(fragment.index, current);
    }

    if (chunk.usage) {
      usage = toChatUsage(chunk.usage);
    }
  }

  const toolCalls: ToolCall[] = [...partialCalls.entries()]
    .sort(([a], [b]) => a - b)
    .map(([index, call]) => ({
      id: call.id || `call_${index}`,
      name: call.name,
      args: parseArguments(call.arguments)
    }));

  return {
    text,
    toolCalls,
    usage,
    reasoning: reasoning || undefined
  };
}

// prompt_tokens já inclui os tokens do cache. DeepSeek informa prompt_cache_hit_tokens;
// Grok (padrão OpenAI) informa prompt_tokens_details.cached_tokens.
export function toChatUsage(
  usage: OpenAI.Completions.CompletionUsage & { prompt_cache_hit_tokens?: number }
): TokenUsage {
  return {
    inputTokens: usage.prompt_tokens,
    outputTokens: usage.completion_tokens,
    totalTokens: usage.total_tokens,
    cachedInputTokens: usage.prompt_cache_hit_tokens ?? usage.prompt_tokens_details?.cached_tokens ?? 0
  };
}

export function toChatMessages(request: AgentRequest): ChatMessageParam[] {
  return [
    { role: "system", content: request.system },
    ...request.messages.flatMap(toChatMessage)
  ];
}

function toChatMessage(message: AgentMessage): ChatMessageParam[] {
  if (message.role === "user") {
    return [{ role: "user", content: message.content }];
  }

  if (message.role === "assistant") {
    const assistant: ChatMessageParam & { reasoning_content?: string } = {
      role: "assistant",
      content: message.content || null
    };

    if (message.toolCalls.length > 0) {
      assistant.tool_calls = message.toolCalls.map(call => ({
        id: call.id,
        type: "function" as const,
        function: {
          name: call.name,
          arguments: JSON.stringify(call.args)
        }
      }));
    }

    if (message.reasoning) {
      assistant.reasoning_content = message.reasoning;
    }

    return [assistant];
  }

  const results: ChatMessageParam[] = message.results.map(result => ({
    role: "tool" as const,
    tool_call_id: result.callId,
    content: result.isError ? `ERRO: ${result.content}` : result.content
  }));

  return message.reminder
    ? [...results, { role: "user", content: message.reminder }]
    : results;
}

// Argumentos inválidos viram objeto vazio; a validação do registry rejeita depois.
function parseArguments(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw || "{}");

    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}
