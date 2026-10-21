import Anthropic from "@anthropic-ai/sdk";
import type {
  AgentMessage,
  AgentRequest,
  AgentTurn,
  AIProvider,
  ChatMessage,
  TokenHandler,
  ToolCall,
  ToolCallingProvider,
  UsageHandler
} from "./types.js";
import { models } from "../config/models.js";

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

    const stream = client.messages.stream({
      model: this.model,
      max_tokens: 2048,
      messages
    }, { signal });

    let answer = "";

    stream.on("text", (text) => {
      answer += text;
      onToken?.(text);
    });

    const final = await stream.finalMessage();
    const input = final.usage.input_tokens;
    const output = final.usage.output_tokens;

    onUsage?.({
      inputTokens: input,
      outputTokens: output,
      totalTokens: input + output
    });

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
      system: request.system,
      tools: request.tools.map(tool => ({
        name: tool.name,
        description: tool.description,
        input_schema: { ...tool.inputSchema }
      })),
      messages: request.messages.map(toAnthropicMessage)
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

    const input = final.usage.input_tokens;
    const output = final.usage.output_tokens;

    return {
      text,
      toolCalls,
      usage: {
        inputTokens: input,
        outputTokens: output,
        totalTokens: input + output
      }
    };
  }
}

function toAnthropicMessage(
  message: AgentMessage
): Anthropic.MessageParam {
  if (message.role === "user") {
    return { role: "user", content: message.content };
  }

  if (message.role === "assistant") {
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
