import type { AIProvider } from "./types.js";
import type { ProviderName } from "../config/models.js";

import { OpenAIProvider } from "./openai.js";
import { AnthropicProvider } from "./anthropic.js";
import { GeminiProvider } from "./gemini.js";
import { GrokProvider } from "./grok.js";
import { DeepSeekProvider } from "./deepseek.js";

export function createProvider(
  name: ProviderName
): AIProvider {
  switch (name) {
    case "openai":
      return new OpenAIProvider();

    case "anthropic":
      return new AnthropicProvider();

    case "gemini":
      return new GeminiProvider();

    case "grok":
      return new GrokProvider();

    case "deepseek":
      return new DeepSeekProvider();
  }
}