import Anthropic from "@anthropic-ai/sdk";
import type {
  AIProvider,
  ChatMessage,
  TokenHandler
} from "./types.js";
import { models } from "../config/models.js";

export class AnthropicProvider implements AIProvider {
  name = "Claude";
  model = models.anthropic;

  async chat(
    messages: ChatMessage[],
    onToken?: TokenHandler
  ): Promise<string> {
    const client = new Anthropic({
      apiKey: process.env.ANTHROPIC_API_KEY
    });

    const stream = client.messages.stream({
      model: this.model,
      max_tokens: 2048,
      messages
    });

    let answer = "";

    stream.on("text", (text) => {
      answer += text;
      onToken?.(text);
    });

    await stream.finalMessage();

    return answer;
  }
}