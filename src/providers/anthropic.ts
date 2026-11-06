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
  ToolImage,
  UsageHandler
} from "./types.js";
import { models } from "../config/models.js";
import {
  bindsThinkingToHistory,
  getClaudeEffort,
  supportsEffort,
  writesProgressAsThinking
} from "../config/effort.js";
import { gatewayOption } from "./gateway.js";

// Cache de prompt (5 minutos): leitura custa uma fração da entrada normal.
const EPHEMERAL = { type: "ephemeral" } as const;

// O raciocínio conta em max_tokens; os limites deixam espaço para ele e para a resposta.
const CHAT_MAX_TOKENS = 16_000;
const AGENT_MAX_TOKENS = 64_000;

const BINDING_BETA = "thinking-binding-controls-2026-08-01";
const UPDATES_BETA = "thinking-display-updates-2026-08-18";

// Cliente com a API de mensagens do Claude: o da Anthropic ou o de uma nuvem (Bedrock, Vertex),
// que aceitam o mesmo pedido.
export type ClaudeClient = { messages: Pick<Anthropic["messages"], "stream"> };

export interface AnthropicOptions {
  // Assíncrono: o SDK de uma nuvem só é carregado quando ela é usada.
  client?: () => ClaudeClient | Promise<ClaudeClient>;
}

export class AnthropicProvider implements AIProvider, ToolCallingProvider {
  name = "Claude";
  model = models.anthropic;
  readonly readsImages = true;

  constructor(private readonly options: AnthropicOptions = {}) {}

  private async client(): Promise<ClaudeClient> {
    return await this.options.client?.() ?? new Anthropic({
      apiKey: process.env.ANTHROPIC_API_KEY,
      ...gatewayOption("anthropic")
    });
  }

  async chat(
    messages: ChatMessage[],
    onToken?: TokenHandler,
    onUsage?: UsageHandler,
    signal?: AbortSignal
  ): Promise<string> {
    const client = await this.client();

    const params: Anthropic.MessageParam[] = messages.map(message => ({
      role: message.role,
      content: anthropicUserContent(message.content, message.images)
    }));

    const stream = client.messages.stream({
      model: this.model,
      max_tokens: CHAT_MAX_TOKENS,
      messages: withCacheBreakpoint(params),
      ...reasoningParams(this.model, false).body
    } as Anthropic.MessageStreamParams, { signal });

    let answer = "";

    stream.on("text", (text) => {
      answer += text;
      onToken?.(text);
    });

    const final = await stream.finalMessage();

    onUsage?.(toUsage(final.usage));

    return answer || refusalText(final) || "";
  }

  async chatWithTools(
    request: AgentRequest,
    onToken?: TokenHandler
  ): Promise<AgentTurn> {
    const client = await this.client();

    const reasoning = reasoningParams(this.model, true);
    const stream = client.messages.stream({
      model: this.model,
      max_tokens: AGENT_MAX_TOKENS,
      ...reasoning.body,
      // Marca fixa no fim das instruções: cobre ferramentas + instruções (prefixo estável).
      system: [{ type: "text", text: request.system, cache_control: EPHEMERAL }],
      tools: request.tools.map(tool => ({
        name: tool.name,
        description: tool.description,
        input_schema: { ...tool.inputSchema }
      })),
      // Segunda marca no último bloco: cada etapa lê do cache tudo o que veio antes.
      messages: withCacheBreakpoint(request.messages.map(toAnthropicMessage))
    } as Anthropic.MessageStreamParams, { signal: request.signal, headers: reasoning.headers });

    stream.on("text", text => {
      onToken?.(text);
    });

    // Notas de progresso (display "updates") chegam como raciocínio com texto.
    let progressOpen = false;

    stream.on("thinking", delta => {
      if (delta) {
        progressOpen = true;
        onToken?.(delta);
      }
    });

    stream.on("contentBlock", block => {
      if (block.type === "thinking" && progressOpen) {
        progressOpen = false;
        onToken?.("\n");
      }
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
      text: text || refusalText(final) || "",
      toolCalls,
      usage: toUsage(final.usage),
      // Reenviado sem alteração: mantém os blocos de raciocínio e o prefixo do cache.
      providerContent: { provider: "anthropic", items: final.content }
    };
  }
}

// Campos de raciocínio aceitos pelo modelo. O SDK instalado ainda não os tipa, mas envia o corpo
// como está. No agente:
// - a compactação altera resultados antigos de ferramentas, e "drop_block" faz a API descartar
//   o raciocínio que dependia deles em vez de recusar o pedido;
// - display "updates" devolve como texto as notas de progresso entre ferramentas
//   (o raciocínio em si continua oculto).
export function reasoningParams(
  model: string,
  withHistory: boolean
): { body: Record<string, unknown>; headers?: Record<string, string> } {
  const body: Record<string, unknown> = {};

  if (supportsEffort(model)) {
    body.output_config = { effort: getClaudeEffort() };
  }

  if (!withHistory) {
    return { body };
  }

  const thinking: Record<string, unknown> = { type: "adaptive" };
  const betas: string[] = [];

  if (writesProgressAsThinking(model)) {
    thinking.display = "updates";
    betas.push(UPDATES_BETA);
  }

  if (bindsThinkingToHistory(model)) {
    thinking.block_binding = { prefix_mismatch_behavior: "drop_block" };
    betas.push(BINDING_BETA);
  }

  if (betas.length === 0) {
    return { body };
  }

  body.thinking = thinking;
  return { body, headers: { "anthropic-beta": betas.join(",") } };
}

// Recusa dos filtros de segurança: chega como resposta normal, sem texto.
function refusalText(message: Anthropic.Message): string | null {
  const { stop_reason: reason, stop_details: details } = message as unknown as {
    stop_reason: string | null;
    stop_details?: { category?: string };
  };

  if (reason !== "refusal") {
    return null;
  }

  return `(O Claude recusou o pedido${details?.category ? `; categoria: ${details.category}` : ""}.)`;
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
    return { role: "user", content: anthropicUserContent(message.content, message.images) };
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

  const content: Anthropic.ContentBlockParam[] = message.results.map(result => ({
    type: "tool_result" as const,
    tool_use_id: result.callId,
    // Imagens vão dentro do próprio resultado, depois do texto.
    content: result.images?.length
      ? [
          { type: "text" as const, text: result.content },
          ...result.images.map(image => ({
            type: "image" as const,
            source: { type: "base64" as const, media_type: image.mimeType, data: image.data }
          }))
        ]
      : result.content,
    is_error: result.isError
  }));

  // Texto depois dos tool_result, na mesma mensagem (formato aceito pela API).
  if (message.reminder) {
    content.push({ type: "text", text: message.reminder });
  }

  return { role: "user", content };
}

// Imagens anexadas no prompt vão antes do texto, como a Anthropic recomenda.
function anthropicUserContent(text: string, images?: ToolImage[]): string | Anthropic.ContentBlockParam[] {
  if (!images?.length) {
    return text;
  }

  return [
    ...images.map(image => ({
      type: "image" as const,
      source: { type: "base64" as const, media_type: image.mimeType, data: image.data }
    })),
    { type: "text" as const, text }
  ];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
