import type { AIProvider } from "./types.js";
import type { ProviderName } from "../config/models.js";
import { getPolicy, isModelAllowed, isProviderAllowed, modelsFor } from "../config/policy.js";

import { OpenAIProvider } from "./openai.js";
import { AnthropicProvider } from "./anthropic.js";
import { GeminiProvider } from "./gemini.js";
import { GrokProvider } from "./grok.js";
import { DeepSeekProvider } from "./deepseek.js";
import { BedrockProvider } from "./bedrock.js";
import { VertexProvider } from "./vertex.js";

function buildProvider(name: ProviderName): AIProvider {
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

    case "bedrock":
      return new BedrockProvider();

    case "vertex":
      return new VertexProvider();
  }
}

export class PolicyError extends Error {}

// Toda criação de provedor passa pela política da empresa. O provedor devolvido recusa
// trocar para um modelo fora da lista e confere de novo a cada chamada à API.
export function createProvider(name: ProviderName): AIProvider {
  const policy = getPolicy();

  if (!isProviderAllowed(name, policy)) {
    throw new PolicyError(`O provedor ${name} não é permitido pela política da empresa.`);
  }

  const provider = buildProvider(name);

  // Padrão do .env fora da lista: começa no primeiro modelo permitido.
  if (!isModelAllowed(name, provider.model, policy)) {
    provider.model = modelsFor(name, policy)[0];
  }

  // Sempre a política vigente, não a do momento da criação.
  const assertModel = (model: unknown) => {
    if (typeof model !== "string" || !isModelAllowed(name, model)) {
      throw new PolicyError(`O modelo ${String(model)} não é permitido pela política da empresa para ${name}.`);
    }
  };

  return new Proxy(provider, {
    set(target, property, value, receiver) {
      if (property === "model") {
        assertModel(value);
      }

      return Reflect.set(target, property, value, receiver);
    },
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver);

      if ((property === "chat" || property === "chatWithTools") && typeof value === "function") {
        return (...args: unknown[]) => {
          assertModel(target.model);
          return (value as (...a: unknown[]) => unknown).apply(target, args);
        };
      }

      return value;
    }
  });
}
