import OpenAI from "openai";
import type {
  AIProvider,
  ChatMessage,
  TokenHandler
} from "./types.js";
import { models } from "../config/models.js";

export class DeepSeekProvider implements AIProvider {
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
}