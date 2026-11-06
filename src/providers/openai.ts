import OpenAI from "openai";

import type {
  AgentMessage,
  AgentRequest,
  AgentTurn,
  AIProvider,
  ChatMessage,
  TokenHandler,
  TokenUsage,
  ToolCall,
  ToolCallingProvider,
  ToolImage,
  UsageHandler
} from "./types.js";

import { models } from "../config/models.js";
import { gatewayOption } from "./gateway.js";

export class OpenAIProvider implements AIProvider, ToolCallingProvider {
  name = "OpenAI";
  model = models.openai;
  readonly readsImages = true;

  async chat(
    messages: ChatMessage[],
    onToken?: TokenHandler,
    onUsage?: UsageHandler,
    signal?: AbortSignal
  ): Promise<string> {
    const client = new OpenAI({
      apiKey: process.env.OPENAI_API_KEY,
      ...gatewayOption("openai")
    });

    const stream = await client.responses.create({
      model: this.model,
      input: messages.map(message => message.role === "user"
        ? { role: "user" as const, content: openAIUserContent(message.content, message.images) }
        : { role: "assistant" as const, content: message.content }),
      stream: true
    }, { signal });

    let answer = "";

    for await (const event of stream) {
      if (event.type === "response.output_text.delta") {
        answer += event.delta;
        onToken?.(event.delta);
      }

      if (event.type === "response.completed") {
        const usage = event.response.usage;

        if (usage) {
          onUsage?.(toUsage(usage));
        }
      }
    }

    return answer;
  }

  async chatWithTools(
    request: AgentRequest,
    onToken?: TokenHandler
  ): Promise<AgentTurn> {
    const client = new OpenAI({
      apiKey: process.env.OPENAI_API_KEY,
      ...gatewayOption("openai")
    });

    const stream = await client.responses.create({
      model: this.model,
      // Cache automático a partir de 1024 tokens; a chave mantém o roteamento no mesmo cache.
      prompt_cache_key: request.cacheKey,
      instructions: request.system,
      input: request.messages.flatMap(toOpenAIInput),
      tools: request.tools.map(tool => ({
        type: "function" as const,
        name: tool.name,
        description: tool.description,
        parameters: { ...tool.inputSchema },
        strict: false
      })),
      stream: true
    }, { signal: request.signal });

    let text = "";
    const toolCalls: ToolCall[] = [];
    let usage: TokenUsage | null = null;
    let output: unknown[] = [];

    for await (const event of stream) {
      if (event.type === "response.output_text.delta") {
        text += event.delta;
        onToken?.(event.delta);
      }

      if (event.type === "response.completed") {
        output = event.response.output;

        for (const item of event.response.output) {
          if (item.type === "function_call") {
            toolCalls.push({
              id: item.call_id,
              name: item.name,
              args: parseArguments(item.arguments)
            });
          }
        }

        const reported = event.response.usage;

        if (reported) {
          usage = toUsage(reported);
        }
      }
    }

    // Itens de saída (raciocínio, mensagem, chamadas) reenviados como vieram.
    return { text, toolCalls, usage, providerContent: { provider: "openai", items: output } };
  }
}

// input_tokens já inclui os tokens servidos do cache.
function toUsage(usage: OpenAI.Responses.ResponseUsage): TokenUsage {
  return {
    inputTokens: usage.input_tokens,
    outputTokens: usage.output_tokens,
    totalTokens: usage.total_tokens,
    cachedInputTokens: usage.input_tokens_details?.cached_tokens ?? 0
  };
}

export function toOpenAIInput(
  message: AgentMessage
): OpenAI.Responses.ResponseInputItem[] {
  if (message.role === "user") {
    return [{ role: "user", content: openAIUserContent(message.content, message.images) }];
  }

  if (message.role === "assistant") {
    if (message.providerContent?.provider === "openai") {
      return message.providerContent.items as OpenAI.Responses.ResponseInputItem[];
    }

    const items: OpenAI.Responses.ResponseInputItem[] = [];

    if (message.content) {
      items.push({ role: "assistant", content: message.content });
    }

    for (const call of message.toolCalls) {
      items.push({
        type: "function_call",
        call_id: call.id,
        name: call.name,
        arguments: JSON.stringify(call.args)
      });
    }

    return items;
  }

  const outputs: OpenAI.Responses.ResponseInputItem[] = message.results.map(result => {
    const text = result.isError ? `ERRO: ${result.content}` : result.content;

    return {
      type: "function_call_output" as const,
      call_id: result.callId,
      // Imagens vão dentro do próprio resultado, depois do texto.
      output: result.images?.length
        ? [
            { type: "input_text" as const, text },
            ...result.images.map(image => ({
              type: "input_image" as const,
              image_url: `data:${image.mimeType};base64,${image.data}`,
              detail: "auto" as const
            }))
          ]
        : text
    };
  });

  return message.reminder
    ? [...outputs, { role: "user", content: message.reminder }]
    : outputs;
}

function openAIUserContent(text: string, images?: ToolImage[]): string | OpenAI.Responses.ResponseInputMessageContentList {
  if (!images?.length) {
    return text;
  }

  return [
    ...images.map(image => ({
      type: "input_image" as const,
      image_url: `data:${image.mimeType};base64,${image.data}`,
      detail: "auto" as const
    })),
    { type: "input_text" as const, text }
  ];
}

// Argumentos inválidos viram objeto vazio; a validação do registry rejeita depois.
function parseArguments(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw);

    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}
