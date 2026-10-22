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
  UsageHandler
} from "./types.js";
import { models } from "../config/models.js";

// IDs gerados localmente quando a API não envia um; não são reenviados ao Gemini.
const LOCAL_ID_PREFIX = "gemini-local-";

export class GeminiProvider implements AIProvider, ToolCallingProvider {
  name = "Gemini";
  model = models.gemini;

  async chat(
    messages: ChatMessage[],
    onToken?: TokenHandler,
    onUsage?: UsageHandler,
    signal?: AbortSignal
  ): Promise<string> {
    const ai = new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY
    });

    const stream = await ai.models.generateContentStream({
      model: this.model,
      contents: messages.map((message) => ({
        role: message.role === "assistant"
          ? "model"
          : "user",
        parts: [{ text: message.content }]
      })),
      config: { abortSignal: signal }
    });

    let answer = "";

    for await (const chunk of stream) {
      const text = chunk.text ?? "";
      answer += text;
      onToken?.(text);

      const metadata = chunk.usageMetadata;

      if (metadata) {
        onUsage?.(toUsage(metadata));
      }
    }

    return answer;
  }

  async chatWithTools(
    request: AgentRequest,
    onToken?: TokenHandler
  ): Promise<AgentTurn> {
    const ai = new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY
    });

    const stream = await ai.models.generateContentStream({
      model: this.model,
      contents: toGeminiContents(request.messages),
      config: {
        abortSignal: request.signal,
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
      return { role: "user", parts: [{ text: message.content }] };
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
          : { output: result.content }
      }
    }));

    if (message.reminder) {
      parts.push({ text: message.reminder });
    }

    return { role: "user", parts };
  });
}

function isLocalId(id: string): boolean {
  return id.startsWith(LOCAL_ID_PREFIX);
}
