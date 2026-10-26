import { escapeInvisible } from "../core/safe-text.js";

// Normaliza erros dos SDKs (OpenAI, Anthropic, Gemini) em mensagens curtas e sem segredos.

const retryableStatus = new Set([408, 409, 425, 429, 500, 502, 503, 504, 529]);
const retryableCodes = new Set(["ECONNRESET", "ETIMEDOUT", "ECONNREFUSED", "EAI_AGAIN", "UND_ERR_SOCKET"]);

export function getErrorStatus(error: unknown): number | null {
  if (typeof error !== "object" || error === null) {
    return null;
  }

  const status = (error as { status?: unknown }).status;

  if (typeof status === "number") {
    return status;
  }

  // Alguns erros só trazem o código dentro do corpo JSON.
  const match = String((error as { message?: unknown }).message ?? "").match(/"code"\s*:\s*(\d{3})/);
  return match ? Number(match[1]) : null;
}

// Esperas maiores que isso não valem a repetição automática: o erro vai direto para o usuário.
export const MAX_RETRY_WAIT_MS = 60_000;

// Cota esgotada (diária, de faturamento) também chega como 429, mas não passa em segundos:
// repetir só atrasa o erro e, no Gemini gratuito, ainda gasta a cota do dia.
// Quando a API informa a espera, ela decide: o Gemini usa o mesmo texto de cota no limite
// por minuto, que passa em segundos. Sem espera informada, vale o texto (OpenAI sem créditos).
const quotaPattern = /insufficient_quota|exceeded your current quota/i;

export function isQuotaExhausted(error: unknown): boolean {
  if (getErrorStatus(error) !== 429) {
    return false;
  }

  const wait = retryAfterMs(error);
  return wait !== null ? wait > MAX_RETRY_WAIT_MS : quotaPattern.test(errorMessage(error));
}

// Espera pedida pela API: cabeçalho retry-after, retryDelay do Gemini ("24159s")
// ou o texto "retry in 6h42m39.3s".
export function retryAfterMs(error: unknown): number | null {
  const header = headerValue(error, "retry-after");

  if (header !== null && /^\d+(\.\d+)?$/.test(header.trim())) {
    return Math.round(Number(header) * 1000);
  }

  const message = errorMessage(error);
  const delay = message.match(/retryDelay\\*"\s*:\s*\\*"(\d+(?:\.\d+)?)s/);

  if (delay) {
    return Math.round(Number(delay[1]) * 1000);
  }

  const text = message.match(/retry in ((?:\d+(?:\.\d+)?[hms])+)/i);

  if (!text) {
    return null;
  }

  const units: Record<string, number> = { h: 3_600_000, m: 60_000, s: 1_000 };
  let total = 0;

  for (const [, amount, unit] of text[1].matchAll(/(\d+(?:\.\d+)?)([hms])/gi)) {
    total += Number(amount) * units[unit.toLowerCase()];
  }

  return Math.round(total);
}

export function isRetryableError(error: unknown): boolean {
  const status = getErrorStatus(error);

  if (isQuotaExhausted(error)) {
    return false;
  }

  if (status !== null) {
    return retryableStatus.has(status);
  }

  const code = errorCode(error);

  if (code && retryableCodes.has(code)) {
    return true;
  }

  return /fetch failed|socket hang up|network/i.test(errorMessage(error));
}

export function describeProviderError(error: unknown, provider: string): string {
  const status = getErrorStatus(error);
  const detail = redact(extractDetail(errorMessage(error)));
  const quota = isQuotaExhausted(error);
  const label = quota ? "cota esgotada" : status === null ? "falha na requisição" : statusLabel(status);
  const suffix = status === null ? "" : ` (HTTP ${status})`;
  const wait = quota ? retryAfterMs(error) : null;
  const hint = wait !== null && wait > MAX_RETRY_WAIT_MS ? ` A API pede para tentar de novo em ${formatWait(wait)}.` : "";

  // O corpo do erro vem do provedor ou do gateway (às vezes repetindo trechos do pedido).
  return `${provider}: ${label}${suffix}.${hint}${detail ? ` ${escapeInvisible(truncate(detail, 300))}` : ""}`;
}

function formatWait(ms: number): string {
  const minutes = Math.ceil(ms / 60_000);
  const hours = Math.floor(minutes / 60);

  if (hours === 0) {
    return `${minutes} min`;
  }

  return minutes % 60 === 0 ? `${hours}h` : `${hours}h${String(minutes % 60).padStart(2, "0")}`;
}

function statusLabel(status: number): string {
  if (status === 400) return "requisição inválida";
  if (status === 401) return "chave de API inválida";
  if (status === 403) return "sem permissão para este recurso";
  if (status === 404) return "modelo ou recurso não encontrado";
  if (status === 429) return "limite de requisições ou cota atingido";
  if (status === 529 || status === 503) return "serviço sobrecarregado ou indisponível";
  if (status >= 500) return "erro no servidor do provedor";
  return "erro da API";
}

// Desembrulha mensagens que são JSON dentro de JSON (formato do Gemini).
function extractDetail(message: string): string {
  let current = message.trim();

  for (let depth = 0; depth < 4; depth += 1) {
    const start = current.indexOf("{");

    if (start === -1) {
      break;
    }

    try {
      const parsed = JSON.parse(current.slice(start)) as { error?: { message?: unknown }; message?: unknown };
      const inner = parsed.error?.message ?? parsed.message;

      if (typeof inner !== "string") {
        break;
      }

      current = inner.trim();
    } catch {
      break;
    }
  }

  // Remove prefixo numérico usado pelos SDKs ("503 ...").
  return current.replace(/^\d{3}\s+/, "");
}

export function redact(text: string): string {
  return text
    .replace(/sk-[A-Za-z0-9_-]{8,}/g, "sk-***")
    .replace(/AIza[0-9A-Za-z_-]{10,}/g, "AIza***")
    .replace(/xai-[A-Za-z0-9]{8,}/g, "xai-***")
    .replace(/\b(AKIA|ASIA)[0-9A-Z]{16}\b/g, "$1***")
    .replace(/\b(ABSK|bedrock-api-key-)[A-Za-z0-9+/=._-]{12,}/g, "$1***")
    .replace(/\bya29\.[A-Za-z0-9._-]+/g, "ya29.***")
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer ***");
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// Os SDKs guardam os cabeçalhos como Headers (OpenAI, Anthropic) ou objeto simples.
function headerValue(error: unknown, name: string): string | null {
  if (typeof error !== "object" || error === null) {
    return null;
  }

  const headers = (error as { headers?: unknown }).headers;

  if (headers instanceof Headers) {
    return headers.get(name);
  }

  if (typeof headers === "object" && headers !== null) {
    const value = (headers as Record<string, unknown>)[name];
    return typeof value === "string" ? value : null;
  }

  return null;
}

function errorCode(error: unknown): string | null {
  if (typeof error !== "object" || error === null) {
    return null;
  }

  const direct = (error as { code?: unknown }).code;
  const cause = (error as { cause?: { code?: unknown } }).cause?.code;
  const code = typeof direct === "string" ? direct : cause;

  return typeof code === "string" ? code : null;
}
