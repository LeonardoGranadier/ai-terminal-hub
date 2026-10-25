import type { Interface } from "node:readline/promises";

export type InterruptOutcome = "task_cancelled" | "force_exit" | "idle";

// Coordena o Ctrl+C: cancela a tarefa em andamento; parado no prompt,
// um toque mostra uma dica e dois toques em até 2 s encerram a CLI.
export class InterruptController {
  private task: AbortController | null = null;
  private question: AbortController | null = null;
  private lastIdlePress = 0;
  private closed = false;
  exitRequested = false;

  constructor(
    private readonly rl: Interface,
    private readonly now: () => number = Date.now
  ) {
    // Ctrl+D ou fim da entrada (pipe): a pergunta pendente é rejeitada (terminal) ou fica
    // sem resposta (pipe), e as próximas falhariam. Vira pedido de saída; numa aprovação,
    // equivale a cancelar a tarefa.
    rl.on("close", () => {
      this.closed = true;
      this.exitRequested = true;
      this.question?.abort();
    });
  }

  startTask(): AbortSignal {
    this.task = new AbortController();
    return this.task.signal;
  }

  endTask(): void {
    this.task = null;
  }

  // Retorna null quando a pergunta é interrompida por Ctrl+C, pelo cancelamento da tarefa
  // ou pelo fim da entrada.
  async ask(prompt: string, signal?: AbortSignal): Promise<string | null> {
    if (this.closed) {
      return null;
    }

    const own = new AbortController();
    const combined = signal ? AbortSignal.any([own.signal, signal]) : own.signal;
    this.question = own;

    try {
      return await this.rl.question(prompt, { signal: combined });
    } catch (error) {
      if (combined.aborted || this.closed) {
        return null;
      }

      throw error;
    } finally {
      if (this.question === own) {
        this.question = null;
      }
    }
  }

  handle(): InterruptOutcome {
    if (this.task) {
      if (!this.task.signal.aborted) {
        this.task.abort();
        return "task_cancelled";
      }

      // Segundo Ctrl+C enquanto a tarefa ainda encerra: saída imediata.
      return "force_exit";
    }

    const now = this.now();

    if (now - this.lastIdlePress < 2000) {
      this.exitRequested = true;
    }

    this.lastIdlePress = now;
    this.question?.abort();

    return "idle";
  }
}
