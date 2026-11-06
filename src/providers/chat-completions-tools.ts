import type OpenAI from "openai";
import type {
  AgentMessage,
  AgentRequest,
  AgentTurn,
  ChatMessage,
  TokenHandler,
  TokenUsage,
  ToolCall,
  ToolImage
} from "./types.js";

type ChatMessageParam = OpenAI.Chat.Completions.ChatCompletionMessageParam;

// Tool calling para APIs compatíveis com Chat Completions (DeepSeek, Grok).
// readsImages: o modelo aceita imagens (Grok). Sem isso (DeepSeek), imagens que ficaram no
// histórico de um modelo anterior viram só o aviso de texto.
export async function chatCompletionsWithTools(
  client: OpenAI,
  model: string,
  request: AgentRequest,
  onToken?: TokenHandler,
  headers?: Record<string, string>,
  readsImages = false
): Promise<AgentTurn> {
  const stream = await client.chat.completions.create({
    model,
    messages: toChatMessages(request, readsImages),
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

export function toChatMessages(request: AgentRequest, readsImages = false): ChatMessageParam[] {
  return [
    { role: "system", content: request.system },
    ...request.messages.flatMap(message => toChatMessage(message, readsImages))
  ];
}

function toChatMessage(message: AgentMessage, readsImages: boolean): ChatMessageParam[] {
  if (message.role === "user") {
    return [chatCompletionsUser(message.content, message.images, readsImages)];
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
    content: (result.isError ? `ERRO: ${result.content}` : result.content) +
      (result.images?.length && !readsImages ? "\n[Imagem omitida: este modelo não lê imagens.]" : "")
  }));

  // A mensagem "tool" só aceita texto: as imagens seguem numa mensagem do usuário logo depois,
  // junto com o lembrete do harness.
  const images = readsImages ? message.results.flatMap(result => result.images ?? []) : [];

  if (images.length > 0) {
    return [...results, {
      role: "user",
      content: [
        { type: "text", text: "Imagens anexadas aos resultados acima, na mesma ordem." },
        ...images.map(image => ({
          type: "image_url" as const,
          image_url: { url: `data:${image.mimeType};base64,${image.data}` }
        })),
        ...(message.reminder ? [{ type: "text" as const, text: message.reminder }] : [])
      ]
    }];
  }

  return message.reminder
    ? [...results, { role: "user", content: message.reminder }]
    : results;
}

// Mensagens do modo chat (sem ferramentas) no formato Chat Completions.
export function toChatCompletionsMessages(messages: ChatMessage[], readsImages: boolean): ChatMessageParam[] {
  return messages.map(message => message.role === "user"
    ? chatCompletionsUser(message.content, message.images, readsImages)
    : { role: "assistant", content: message.content });
}

// Um modelo que não lê imagens recebe só o aviso (o terminal já recusa antes de enviar;
// isto cobre uma conversa que trocou de modelo no meio).
function chatCompletionsUser(text: string, images: ToolImage[] | undefined, readsImages: boolean): ChatMessageParam {
  if (!images?.length) {
    return { role: "user", content: text };
  }

  if (!readsImages) {
    return { role: "user", content: `${text}\n[Imagem omitida: este modelo não lê imagens.]` };
  }

  return {
    role: "user",
    content: [
      ...images.map(image => ({
        type: "image_url" as const,
        image_url: { url: `data:${image.mimeType};base64,${image.data}` }
      })),
      { type: "text" as const, text }
    ]
  };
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
