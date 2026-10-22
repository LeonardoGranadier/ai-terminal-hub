import Anthropic from "@anthropic-ai/sdk";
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
  UsageHandler
} from "./types.js";
import { models } from "../config/models.js";

// Cache de prompt (5 minutos): leitura custa uma fração da entrada normal.
const EPHEMERAL = { type: "ephemeral" } as const;

export class AnthropicProvider implements AIProvider, ToolCallingProvider {
  name = "Claude";
  model = models.anthropic;

  async chat(
    messages: ChatMessage[],
    onToken?: TokenHandler,
    onUsage?: UsageHandler,
    signal?: AbortSignal
  ): Promise<string> {
    const client = new Anthropic({
      apiKey: process.env.ANTHROPIC_API_KEY
    });

    const params: Anthropic.MessageParam[] = messages.map(message => ({
      role: message.role,
      content: message.content
    }));

    const stream = client.messages.stream({
      model: this.model,
      max_tokens: 2048,
      messages: withCacheBreakpoint(params)
    }, { signal });

    let answer = "";

    stream.on("text", (text) => {
      answer += text;
      onToken?.(text);
    });

    const final = await stream.finalMessage();

    onUsage?.(toUsage(final.usage));

    return answer;
  }

  async chatWithTools(
    request: AgentRequest,
    onToken?: TokenHandler
  ): Promise<AgentTurn> {
    const client = new Anthropic({
      apiKey: process.env.ANTHROPIC_API_KEY
    });

    const stream = client.messages.stream({
      model: this.model,
      max_tokens: 4096,
      // Marca fixa no fim das instruções: cobre ferramentas + instruções (prefixo estável).
      system: [{ type: "text", text: request.system, cache_control: EPHEMERAL }],
      tools: request.tools.map(tool => ({
        name: tool.name,
        description: tool.description,
        input_schema: { ...tool.inputSchema }
      })),
      // Segunda marca no último bloco: cada etapa lê do cache tudo o que veio antes.
      messages: withCacheBreakpoint(request.messages.map(toAnthropicMessage))
    }, { signal: request.signal });

    stream.on("text", text => {
      onToken?.(text);
    });

    const final = await stream.finalMessage();

    let text = "";
    const toolCalls: ToolCall[] = [];

    for (const block of final.content) {
      if (block.type === "text") {
        text += block.text;
      }

      if (block.type === "tool_use") {
        toolCalls.push({
          id: block.id,
          name: block.name,
          args: isRecord(block.input) ? block.input : {}
        });
      }
    }

    return {
      text,
      toolCalls,
      usage: toUsage(final.usage),
      // Reenviado sem alteração: mantém os blocos de raciocínio e o prefixo do cache.
      providerContent: { provider: "anthropic", items: final.content }
    };
  }
}

// A Anthropic informa input_tokens sem os tokens de cache; aqui a entrada é o total.
function toUsage(usage: Anthropic.Usage): TokenUsage {
  const cached = usage.cache_read_input_tokens ?? 0;
  const written = usage.cache_creation_input_tokens ?? 0;
  const input = usage.input_tokens + cached + written;

  return {
    inputTokens: input,
    outputTokens: usage.output_tokens,
    totalTokens: input + usage.output_tokens,
    cachedInputTokens: cached,
    cacheWriteTokens: written
  };
}

// Coloca o marcador de cache no último bloco da última mensagem.
// Blocos de raciocínio não aceitam o marcador; nesse caso nada é marcado.
export function withCacheBreakpoint(
  messages: Anthropic.MessageParam[]
): Anthropic.MessageParam[] {
  const last = messages.at(-1);

  if (!last) {
    return messages;
  }

  const blocks: Anthropic.ContentBlockParam[] = typeof last.content === "string"
    ? [{ type: "text", text: last.content }]
    : [...last.content];

  const tail = blocks.at(-1);

  if (!tail || tail.type === "thinking" || tail.type === "redacted_thinking") {
    return messages;
  }

  blocks[blocks.length - 1] = { ...tail, cache_control: EPHEMERAL } as Anthropic.ContentBlockParam;

  return [...messages.slice(0, -1), { ...last, content: blocks }];
}

export function toAnthropicMessage(
  message: AgentMessage
): Anthropic.MessageParam {
  if (message.role === "user") {
    return { role: "user", content: message.content };
  }

  if (message.role === "assistant") {
    if (message.providerContent?.provider === "anthropic") {
      return {
        role: "assistant",
        content: message.providerContent.items as Anthropic.ContentBlockParam[]
      };
    }

    const content: Anthropic.ContentBlockParam[] = [];

    if (message.content) {
      content.push({ type: "text", text: message.content });
    }

    for (const call of message.toolCalls) {
      content.push({
        type: "tool_use",
        id: call.id,
        name: call.name,
        input: call.args
      });
    }

    return { role: "assistant", content };
  }

  return {
    role: "user",
    content: message.results.map(result => ({
      type: "tool_result" as const,
      tool_use_id: result.callId,
      content: result.content,
      is_error: result.isError
    }))
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
