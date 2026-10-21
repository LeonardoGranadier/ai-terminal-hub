
import OpenAI from "openai";

import type {
  AIProvider,
  ChatMessage,
  TokenHandler,
  UsageHandler
} from "./types.js";

import { models } from "../config/models.js";

export class OpenAIProvider implements AIProvider {
  name = "OpenAI";
  model = models.openai;

  async chat(
    messages: ChatMessage[],
    onToken?: TokenHandler,
    onUsage?: UsageHandler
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
    });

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
}
