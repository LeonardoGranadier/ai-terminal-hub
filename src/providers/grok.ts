import OpenAI from "openai";
import type {
  AIProvider,
  ChatMessage,
  TokenHandler
} from "./types.js";
import { models } from "../config/models.js";

export class GrokProvider implements AIProvider {
  name = "Grok";
  model = models.grok;

  async chat(
    messages: ChatMessage[],
    onToken?: TokenHandler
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
}