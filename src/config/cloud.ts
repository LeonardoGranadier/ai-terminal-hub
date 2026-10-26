import { CLOUD_REGION, GCP_PROJECT_ID, getPolicy, policyBaseUrl, type Policy } from "./policy.js";

// Claude e Gemini pelas nuvens da empresa (AWS Bedrock e Google Vertex AI), com o login
// corporativo de cada uma em vez de chave de API:
// - Bedrock: cadeia padrão de credenciais da AWS (SSO, perfil em ~/.aws, papel da máquina ou do
//   container, variáveis AWS_*) ou a chave de API do Bedrock (AWS_BEARER_TOKEN_BEDROCK);
// - Vertex: credenciais padrão do Google (gcloud auth application-default login, conta de
//   serviço em GOOGLE_APPLICATION_CREDENTIALS ou a identidade da máquina).
//
// A região e o projeto vêm da política (que vale mais) ou do .env do usuário. O endereço é
// sempre calculado aqui: os SDKs também aceitariam variáveis como ANTHROPIC_VERTEX_BASE_URL e
// GOOGLE_VERTEX_BASE_URL, que desviariam os pedidos para outro servidor.

export interface BedrockSettings {
  region: string;
  baseUrl: string;
}

export interface VertexSettings {
  projectId: string;
  region: string;
  // Raiz do serviço, sem a versão da API (o cliente do Claude acrescenta "/v1").
  baseUrl: string;
}

export class CloudConfigError extends Error {}

const value = (text: string | undefined) => text?.trim() || undefined;

// Configurado: a região (Bedrock) ou o projeto (Vertex) existe. A validade é conferida ao usar,
// com uma mensagem que diz o que corrigir.
export function isCloudConfigured(name: "bedrock" | "vertex", env = process.env, policy = getPolicy()): boolean {
  return name === "bedrock"
    ? Boolean(policy.cloud.bedrock?.region ?? value(env.BEDROCK_REGION))
    : Boolean(policy.cloud.vertex?.projectId ?? value(env.VERTEX_PROJECT_ID));
}

export function bedrockSettings(env = process.env, policy: Policy = getPolicy()): BedrockSettings {
  const region = policy.cloud.bedrock?.region ?? value(env.BEDROCK_REGION);

  if (!region || !CLOUD_REGION.test(region)) {
    throw new CloudConfigError(region
      ? `Região do Bedrock inválida em BEDROCK_REGION: use o nome da região (ex.: us-east-1).`
      : "Bedrock sem região: defina BEDROCK_REGION (ex.: us-east-1).");
  }

  return {
    region,
    baseUrl: policyBaseUrl("bedrock", policy) ?? `https://bedrock-mantle.${region}.api.aws/anthropic`
  };
}

export function vertexSettings(env = process.env, policy: Policy = getPolicy()): VertexSettings {
  const projectId = policy.cloud.vertex?.projectId ?? value(env.VERTEX_PROJECT_ID);
  const region = policy.cloud.vertex?.region ?? value(env.VERTEX_REGION) ?? "global";

  if (!projectId || !GCP_PROJECT_ID.test(projectId)) {
    throw new CloudConfigError(projectId
      ? "ID de projeto do Vertex inválido em VERTEX_PROJECT_ID: use o ID (ex.: minha-empresa-ia), não o nome nem o número."
      : "Vertex sem projeto: defina VERTEX_PROJECT_ID com o ID do projeto do Google Cloud.");
  }

  if (!CLOUD_REGION.test(region)) {
    throw new CloudConfigError("Região do Vertex inválida em VERTEX_REGION: use global, us, eu ou uma região (ex.: europe-west4).");
  }

  return { projectId, region, baseUrl: policyBaseUrl("vertex", policy) ?? vertexEndpoint(region) };
}

// Endereços do Vertex: global, multirregiões (us, eu) e regiões.
export function vertexEndpoint(region: string): string {
  if (region === "global") {
    return "https://aiplatform.googleapis.com";
  }

  if (region === "us" || region === "eu") {
    return `https://aiplatform.${region}.rep.googleapis.com`;
  }

  return `https://${region}-aiplatform.googleapis.com`;
}

// Sem credencial, os SDKs falham com mensagens em inglês e longas. Aqui elas viram o que fazer.
export function explainCloudError(error: unknown, platform: "bedrock" | "vertex"): unknown {
  if (!(error instanceof Error)) {
    return error;
  }

  const cause = (error as { cause?: unknown }).cause;
  const text = `${error.name} ${error.message} ${cause instanceof Error ? `${cause.name} ${cause.message}` : ""}`;

  if (platform === "bedrock" && /CredentialsProviderError|Could not load credentials|credential.*(expired|not found)|Token is expired|SSO session/i.test(text)) {
    return new CloudConfigError(
      "Credenciais da AWS não encontradas ou expiradas. Entre com \"aws sso login\" (ou defina AWS_PROFILE), " +
      "ou use o papel da máquina ou a chave do Bedrock (AWS_BEARER_TOKEN_BEDROCK)."
    );
  }

  if (platform === "vertex" && /Google OAuth credentials|default credentials|invalid_grant|reauth|Could not refresh access token/i.test(text)) {
    return new CloudConfigError(
      "Credenciais do Google Cloud não encontradas ou expiradas. Entre com \"gcloud auth application-default login\" " +
      "ou defina GOOGLE_APPLICATION_CREDENTIALS com a conta de serviço."
    );
  }

  return error;
}
