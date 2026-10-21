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
  grok: process.env.XAI_MODEL || "",
  deepseek:
    process.env.DEEPSEEK_MODEL || "deepseek-chat"
};

const modelEnvironmentKeys: Record<ProviderName, string> = {
  openai: "OPENAI_MODELS",
  anthropic: "ANTHROPIC_MODELS",
  gemini: "GEMINI_MODELS",
  grok: "GROK_MODELS",
  deepseek: "DEEPSEEK_MODELS"
};

const defaultModelKeys: Record<ProviderName, string> = {
  openai: "OPENAI_MODEL",
  anthropic: "ANTHROPIC_MODEL",
  gemini: "GEMINI_MODEL",
  grok: "GROK_MODEL",
  deepseek: "DEEPSEEK_MODEL"
};

export function getConfiguredModels(
  provider: ProviderName
): string[] {
  const multipleModels =
    process.env[modelEnvironmentKeys[provider]] ?? "";

  const defaultModel =
    process.env[defaultModelKeys[provider]] ?? "";

  const models = [
    defaultModel,
    ...multipleModels.split(",")
  ]
    .map(model => model.trim())
    .filter(model => model.length > 0);

  return [...new Set(models)];
}