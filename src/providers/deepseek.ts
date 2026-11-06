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
import { chatCompletionsWithTools, toChatCompletionsMessages, toChatUsage } from "./chat-completions-tools.js";
import { models } from "../config/models.js";
import { policyBaseUrl } from "../config/policy.js";

// DEEPSEEK_BASE_URL permite um proxy compatível (e o servidor falso dos testes da interface).
function baseURL(): string {
  // A política da empresa vale mais que a variável do usuário.
  return policyBaseUrl("deepseek") ?? (process.env.DEEPSEEK_BASE_URL || "https://api.deepseek.com");
}

export class DeepSeekProvider implements AIProvider, ToolCallingProvider {
  name = "DeepSeek";
  model = models.deepseek;

  async chat(
    messages: ChatMessage[],
    onToken?: TokenHandler,
    onUsage?: UsageHandler,
    signal?: AbortSignal
  ): Promise<string> {
    const client = new OpenAI({
      apiKey: process.env.DEEPSEEK_API_KEY,
      baseURL: baseURL()
    });

    const stream = await client.chat.completions.create({
      model: this.model,
      messages: toChatCompletionsMessages(messages, false),
      stream: true,
      stream_options: { include_usage: true }
    }, { signal });

    let answer = "";

    for await (const chunk of stream) {
      const text = chunk.choices[0]?.delta?.content ?? "";
      answer += text;
      onToken?.(text);

      if (chunk.usage) {
        onUsage?.(toChatUsage(chunk.usage));
      }
    }

    return answer;
  }

  async chatWithTools(
    request: AgentRequest,
    onToken?: TokenHandler
  ): Promise<AgentTurn> {
    const client = new OpenAI({
      apiKey: process.env.DEEPSEEK_API_KEY,
      baseURL: baseURL()
    });

    return chatCompletionsWithTools(client, this.model, request, onToken);
  }
}
