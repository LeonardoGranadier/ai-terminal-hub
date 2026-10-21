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
  UsageHandler
} from "./types.js";

import { models } from "../config/models.js";

export class OpenAIProvider implements AIProvider, ToolCallingProvider {
  name = "OpenAI";
  model = models.openai;

  async chat(
    messages: ChatMessage[],
    onToken?: TokenHandler,
    onUsage?: UsageHandler,
    signal?: AbortSignal
  ): Promise<string> {
    const client = new OpenAI({
      apiKey: process.env.OPENAI_API_KEY
    });

    const stream = await client.responses.create({
      model: this.model,
      input: messages.map(message => ({
        role: message.role,
        content: message.content
      })),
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
          onUsage?.({
            inputTokens: usage.input_tokens,
            outputTokens: usage.output_tokens,
            totalTokens: usage.total_tokens
          });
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
      apiKey: process.env.OPENAI_API_KEY
    });

    const stream = await client.responses.create({
      model: this.model,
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

    for await (const event of stream) {
      if (event.type === "response.output_text.delta") {
        text += event.delta;
        onToken?.(event.delta);
      }

      if (event.type === "response.completed") {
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
          usage = {
            inputTokens: reported.input_tokens,
            outputTokens: reported.output_tokens,
            totalTokens: reported.total_tokens
          };
        }
      }
    }

    return { text, toolCalls, usage };
  }
}

function toOpenAIInput(
  message: AgentMessage
): OpenAI.Responses.ResponseInputItem[] {
  if (message.role === "user") {
    return [{ role: "user", content: message.content }];
  }

  if (message.role === "assistant") {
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

  return message.results.map(result => ({
    type: "function_call_output" as const,
    call_id: result.callId,
    output: result.isError ? `ERRO: ${result.content}` : result.content
  }));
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
