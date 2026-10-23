import type { TokenHandler } from "../providers/types.js";
import { isRetryableError, retryAfterMs } from "../providers/errors.js";

export interface RetryInfo {
  attempt: number;
  maxAttempts: number;
  delayMs: number;
  error: unknown;
}

export interface RetryOptions {
  maxAttempts?: number;
  baseDelayMs?: number;
  onRetry?: (info: RetryInfo) => void;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  signal?: AbortSignal;
}

// Espera interrompível: o cancelamento não aguarda o fim do intervalo.
const defaultSleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }

    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);

    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };

    signal?.addEventListener("abort", onAbort, { once: true });
  });

// Repete chamadas de streaming em erros temporários, mas só enquanto
// nenhum token foi exibido: depois disso, repetir duplicaria a resposta.
export async function withStreamingRetry<T>(
  call: (onToken: TokenHandler) => Promise<T>,
  onToken: TokenHandler | undefined,
  options: RetryOptions = {}
): Promise<T> {
  const maxAttempts = options.maxAttempts ?? 3;
  const baseDelayMs = options.baseDelayMs ?? 1500;
  const sleep = options.sleep ?? defaultSleep;

  for (let attempt = 1; ; attempt += 1) {
    let streamed = false;

    try {
      return await call(token => {
        streamed = true;
        onToken?.(token);
      });
    } catch (error) {
      if (options.signal?.aborted || streamed || attempt >= maxAttempts || !isRetryableError(error)) {
        throw error;
      }

      // Respeita a espera pedida pela API quando ela é maior que o recuo padrão.
      const backoff = Math.round(baseDelayMs * 2 ** (attempt - 1) * (0.8 + Math.random() * 0.4));
      const delayMs = Math.max(backoff, retryAfterMs(error) ?? 0);
      options.onRetry?.({ attempt: attempt + 1, maxAttempts, delayMs, error });
      await sleep(delayMs, options.signal);
    }
  }
}
