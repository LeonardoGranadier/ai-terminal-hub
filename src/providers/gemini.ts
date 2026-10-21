import { GoogleGenAI } from "@google/genai";
import type {
  AIProvider,
  ChatMessage,
  TokenHandler
} from "./types.js";
import { models } from "../config/models.js";

export class GeminiProvider implements AIProvider {
  name = "Gemini";
  model = models.gemini;

  async chat(
    messages: ChatMessage[],
    onToken?: TokenHandler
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
      }))
    });

    let answer = "";

    for await (const chunk of stream) {
      const text = chunk.text ?? "";
      answer += text;
      onToken?.(text);
    }

    return answer;
  }
}