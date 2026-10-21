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

export function isRetryableError(error: unknown): boolean {
  const status = getErrorStatus(error);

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
  const label = status === null ? "falha na requisição" : statusLabel(status);
  const suffix = status === null ? "" : ` (HTTP ${status})`;

  return `${provider}: ${label}${suffix}.${detail ? ` ${truncate(detail, 300)}` : ""}`;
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
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer ***");
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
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
