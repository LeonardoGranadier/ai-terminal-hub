import { GoogleGenAI, type Content, type Part } from "@google/genai";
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
import { PROVIDER_IDLE_TIMEOUT_MS, startIdleTimeout } from "./idle-timeout.js";
import { policyBaseUrl } from "../config/policy.js";

// IDs gerados localmente quando a API não envia um; não são reenviados ao Gemini.
const LOCAL_ID_PREFIX = "gemini-local-";

export interface GeminiOptions {
  // Endereço alternativo da API (os testes usam um servidor local).
  baseUrl?: string;
  idleTimeoutMs?: number;
  // Outro cliente, como o do Vertex AI.
  client?: () => GoogleGenAI;
}

export class GeminiProvider implements AIProvider, ToolCallingProvider {
  name = "Gemini";
  model = models.gemini;
  readonly readsImages = true;

  constructor(private readonly options: GeminiOptions = {}) {}

  private client(): GoogleGenAI {
    if (this.options.client) {
      return this.options.client();
    }

    const baseUrl = policyBaseUrl("gemini") ?? this.options.baseUrl;

    return new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY,
      ...(baseUrl ? { httpOptions: { baseUrl } } : {})
    });
  }

  async chat(
    messages: ChatMessage[],
    onToken?: TokenHandler,
    onUsage?: UsageHandler,
    signal?: AbortSignal
  ): Promise<string> {
    const idle = startIdleTimeout(signal, this.options.idleTimeoutMs ?? PROVIDER_IDLE_TIMEOUT_MS);

    try {
      const stream = await this.client().models.generateContentStream({
        model: this.model,
        contents: messages.map((message) => ({
          role: message.role === "assistant"
            ? "model"
            : "user",
          parts: geminiUserParts(message.content, message.images)
        })),
        config: { abortSignal: idle.signal }
      });

      let answer = "";

      for await (const chunk of stream) {
        idle.touch();
        const text = chunk.text ?? "";
        answer += text;
        onToken?.(text);

        const metadata = chunk.usageMetadata;

        if (metadata) {
          onUsage?.(toUsage(metadata));
        }
      }

      return answer;
    } catch (error) {
      throw idle.fail(error);
    } finally {
      idle.done();
    }
  }

  async chatWithTools(
    request: AgentRequest,
    onToken?: TokenHandler
  ): Promise<AgentTurn> {
    const idle = startIdleTimeout(request.signal, this.options.idleTimeoutMs ?? PROVIDER_IDLE_TIMEOUT_MS);

    try {
      const stream = await this.client().models.generateContentStream({
        model: this.model,
        contents: toGeminiContents(request.messages),
        config: {
          abortSignal: idle.signal,
          systemInstruction: request.system,
          tools: [{
            functionDeclarations: request.tools.map(tool => ({
              name: tool.name,
              description: tool.description,
              parametersJsonSchema: tool.inputSchema
            }))
          }]
        }
      });

      let text = "";
      const toolCalls: ToolCall[] = [];
      let usage: TokenUsage | null = null;

      for await (const chunk of stream) {
        idle.touch();

        // Percorre as partes manualmente: chunk.text ignora chamadas de função.
        for (const part of chunk.candidates?.[0]?.content?.parts ?? []) {
          if (part.thought) {
            continue;
          }

          if (part.functionCall) {
            toolCalls.push({
              id: part.functionCall.id || `${LOCAL_ID_PREFIX}${toolCalls.length}`,
              name: part.functionCall.name ?? "",
              args: part.functionCall.args ?? {},
              thoughtSignature: part.thoughtSignature
            });
          } else if (part.text) {
            text += part.text;
            onToken?.(part.text);
          }
        }

        const metadata = chunk.usageMetadata;

        if (metadata) {
          usage = toUsage(metadata);
        }
      }

      return { text, toolCalls, usage };
    } catch (error) {
      throw idle.fail(error);
    } finally {
      idle.done();
    }
  }
}

// Tokens de raciocínio são cobrados como saída; promptTokenCount já inclui o cache implícito.
function toUsage(metadata: {
  promptTokenCount?: number;
  candidatesTokenCount?: number;
  thoughtsTokenCount?: number;
  totalTokenCount?: number;
  cachedContentTokenCount?: number;
}): TokenUsage {
  return {
    inputTokens: metadata.promptTokenCount ?? null,
    outputTokens: (metadata.candidatesTokenCount ?? 0) + (metadata.thoughtsTokenCount ?? 0),
    totalTokens: metadata.totalTokenCount ?? null,
    cachedInputTokens: metadata.cachedContentTokenCount ?? 0
  };
}

export function toGeminiContents(messages: AgentMessage[]): Content[] {
  return messages.map(message => {
    if (message.role === "user") {
      return { role: "user", parts: geminiUserParts(message.content, message.images) };
    }

    if (message.role === "assistant") {
      const parts: Part[] = [];

      if (message.content) {
        parts.push({ text: message.content });
      }

      for (const call of message.toolCalls) {
        parts.push({
          functionCall: {
            ...(isLocalId(call.id) ? {} : { id: call.id }),
            name: call.name,
            args: call.args
          },
          ...(call.thoughtSignature ? { thoughtSignature: call.thoughtSignature } : {})
        });
      }

      return { role: "model", parts };
    }

    const parts: Part[] = message.results.map(result => ({
      functionResponse: {
        ...(isLocalId(result.callId) ? {} : { id: result.callId }),
        name: result.name,
        response: result.isError
          ? { error: result.content }
          : { output: result.content },
        // Imagens vão dentro da própria resposta da função.
        ...(result.images?.length
          ? { parts: result.images.map(image => ({ inlineData: { mimeType: image.mimeType, data: image.data } })) }
          : {})
      }
    }));

    if (message.reminder) {
      parts.push({ text: message.reminder });
    }

    return { role: "user", parts };
  });
}

function geminiUserParts(text: string, images?: ToolImage[]): Part[] {
  return [
    ...(images ?? []).map(image => ({ inlineData: { mimeType: image.mimeType, data: image.data } })),
    { text }
  ];
}

function isLocalId(id: string): boolean {
  return id.startsWith(LOCAL_ID_PREFIX);
}
