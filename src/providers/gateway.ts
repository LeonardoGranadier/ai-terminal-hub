import type { ProviderName } from "../config/models.js";
import { policyBaseUrl } from "../config/policy.js";

// Endereço definido pela política da empresa (API direta ou gateway próprio). Explícito, vale
// mais que OPENAI_BASE_URL e ANTHROPIC_BASE_URL do usuário; sem política, os SDKs seguem
// usando essas variáveis ou o endereço oficial.
export function gatewayOption(name: ProviderName): { baseURL?: string } {
  const url = policyBaseUrl(name);
  return url ? { baseURL: url } : {};
}
