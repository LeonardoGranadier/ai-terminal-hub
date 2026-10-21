export type ProviderName =
  | "openai"
  | "anthropic"
  | "gemini"
  | "grok"
  | "deepseek";

export const providerNames: ProviderName[] = [
  "openai",
  "anthropic",
  "gemini",
  "grok",
  "deepseek"
];

export const models: Record<ProviderName, string> = {
  openai: process.env.OPENAI_MODEL || "gpt-5.5",
  anthropic:
    process.env.ANTHROPIC_MODEL || "claude-opus-5-5",
  gemini:
    process.env.GEMINI_MODEL || "gemini-3.8-flash",
  grok: process.env.XAI_MODEL || "grok-4.7",
  deepseek:
    process.env.DEEPSEEK_MODEL || "deepseek-flash"
};

// Variáveis lidas por provedor, em ordem de prioridade.
// Grok aceita XAI_* (usado pelo provedor) e GROK_* (nome antigo das listas).
const modelEnvironmentKeys: Record<ProviderName, string[]> = {
  openai: ["OPENAI_MODELS"],
  anthropic: ["ANTHROPIC_MODELS"],
  gemini: ["GEMINI_MODELS"],
  grok: ["XAI_MODELS", "GROK_MODELS"],
  deepseek: ["DEEPSEEK_MODELS"]
};

const defaultModelKeys: Record<ProviderName, string[]> = {
  openai: ["OPENAI_MODEL"],
  anthropic: ["ANTHROPIC_MODEL"],
  gemini: ["GEMINI_MODEL"],
  grok: ["XAI_MODEL", "GROK_MODEL"],
  deepseek: ["DEEPSEEK_MODEL"]
};

export function getConfiguredModels(
  provider: ProviderName
): string[] {
  const defaultModels = defaultModelKeys[provider]
    .map(key => process.env[key] ?? "");

  const multipleModels = modelEnvironmentKeys[provider]
    .flatMap(key => (process.env[key] ?? "").split(","));

  // models[provider] é o padrão efetivo (com fallback), o mesmo usado pelo provedor.
  const list = [
    models[provider],
    ...defaultModels,
    ...multipleModels
  ]
    .map(model => model.trim())
    .filter(model => model.length > 0);

  return [...new Set(list)];
}
