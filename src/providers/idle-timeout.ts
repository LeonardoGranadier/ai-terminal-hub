// Tempo limite por inatividade de uma requisição em streaming.
//
// Uma API sobrecarregada às vezes aceita a conexão e não envia mais nada: sem limite, a
// tarefa fica parada até o usuário cancelar. O relógio recomeça a cada trecho recebido, então
// respostas longas que continuam chegando não são cortadas.
//
// Nem todo SDK tem esse limite (o do Gemini não tem); quem usa este aqui passa `signal` à
// requisição, chama `touch()` a cada trecho e `fail()` no erro, que vira um ProviderTimeoutError
// quando foi o limite que encerrou a conexão.

export const PROVIDER_IDLE_TIMEOUT_MS = 120_000;

// "ETIMEDOUT" deixa o erro como temporário: withStreamingRetry repete enquanto nada foi exibido.
export class ProviderTimeoutError extends Error {
  readonly code = "ETIMEDOUT";

  constructor(readonly timeoutMs: number) {
    super(`o provedor não enviou dados por ${Math.round(timeoutMs / 1000)} s e a conexão foi encerrada.`);
    this.name = "ProviderTimeoutError";
  }
}

export interface IdleTimeout {
  // Cancelado pelo usuário (sinal original) ou pela inatividade.
  signal: AbortSignal;
  touch(): void;
  fail(error: unknown): unknown;
  done(): void;
}

export function startIdleTimeout(parent: AbortSignal | undefined, timeoutMs = PROVIDER_IDLE_TIMEOUT_MS): IdleTimeout {
  const controller = new AbortController();
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const onParentAbort = () => controller.abort(parent?.reason);

  const arm = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort(new ProviderTimeoutError(timeoutMs));
    }, timeoutMs);
  };

  const done = () => {
    clearTimeout(timer);
    parent?.removeEventListener("abort", onParentAbort);
  };

  if (parent?.aborted) {
    controller.abort(parent.reason);
  } else {
    parent?.addEventListener("abort", onParentAbort, { once: true });
    arm();
  }

  return {
    signal: controller.signal,
    touch: () => {
      if (!controller.signal.aborted) {
        arm();
      }
    },
    fail: error => (timedOut && !parent?.aborted ? new ProviderTimeoutError(timeoutMs) : error),
    done
  };
}
