import OpenAI from "openai";
import type {
  AgentRequest,
  AgentTurn,
  AIProvider,
  ChatMessage,
  TokenHandler,
  ToolCallingProvider
} from "./types.js";
import { chatCompletionsWithTools } from "./chat-completions-tools.js";
import { models } from "../config/models.js";

export class DeepSeekProvider implements AIProvider, ToolCallingProvider {
  name = "DeepSeek";
  model = models.deepseek;

  async chat(
    messages: ChatMessage[],
    onToken?: TokenHandler
  ): Promise<string> {
    const client = new OpenAI({
      apiKey: process.env.DEEPSEEK_API_KEY,
      baseURL: "https://api.deepseek.com"
    });

    const stream = await client.chat.completions.create({
      model: this.model,
      messages,
      stream: true
    });

    let answer = "";

    for await (const chunk of stream) {
      const text = chunk.choices[0]?.delta?.content ?? "";
      answer += text;
      onToken?.(text);
    }

    return answer;
  }

  async chatWithTools(
    request: AgentRequest,
    onToken?: TokenHandler
  ): Promise<AgentTurn> {
    const client = new OpenAI({
      apiKey: process.env.DEEPSEEK_API_KEY,
      baseURL: "https://api.deepseek.com"
    });

    return chatCompletionsWithTools(client, this.model, request, onToken);
  }
}
