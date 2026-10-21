import OpenAI from "openai";
import type {
  AgentRequest,
  AgentTurn,
  AIProvider,
  ChatMessage,
  TokenHandler,
  ToolCallingProvider,
  UsageHandler
} from "./types.js";
import { chatCompletionsWithTools } from "./chat-completions-tools.js";
import { models } from "../config/models.js";

export class GrokProvider implements AIProvider, ToolCallingProvider {
  name = "Grok";
  model = models.grok;

  async chat(
    messages: ChatMessage[],
    onToken?: TokenHandler,
    onUsage?: UsageHandler,
    signal?: AbortSignal
  ): Promise<string> {
    if (!this.model) {
      throw new Error("Configure XAI_MODEL no .env");
    }

    const client = new OpenAI({
      apiKey: process.env.XAI_API_KEY,
      baseURL: "https://api.x.ai/v1"
    });

    const stream = await client.chat.completions.create({
      model: this.model,
      messages,
      stream: true,
      stream_options: { include_usage: true }
    }, { signal });

    let answer = "";

    for await (const chunk of stream) {
      const text = chunk.choices[0]?.delta?.content ?? "";
      answer += text;
      onToken?.(text);

      if (chunk.usage) {
        onUsage?.({
          inputTokens: chunk.usage.prompt_tokens,
          outputTokens: chunk.usage.completion_tokens,
          totalTokens: chunk.usage.total_tokens
        });
      }
    }

    return answer;
  }

  async chatWithTools(
    request: AgentRequest,
    onToken?: TokenHandler
  ): Promise<AgentTurn> {
    if (!this.model) {
      throw new Error("Configure XAI_MODEL no .env");
    }

    const client = new OpenAI({
      apiKey: process.env.XAI_API_KEY,
      baseURL: "https://api.x.ai/v1"
    });

    return chatCompletionsWithTools(client, this.model, request, onToken);
  }
}
