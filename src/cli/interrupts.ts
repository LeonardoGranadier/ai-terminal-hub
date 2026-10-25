import type { Interface } from "node:readline/promises";

export type InterruptOutcome = "task_cancelled" | "force_exit" | "idle";

export interface InterruptOptions {
  // Entrada não interativa (pipe, script): linhas que chegam com a CLI ocupada ficam numa fila
  // em vez de se perder. Num terminal, não: uma linha digitada antes da hora responderia uma
  // aprovação que a pessoa ainda nem viu.
  queueLines?: boolean;
  // Mostra a pergunta com a linha que a respondeu, para a saída ficar legível.
  echo?: (prompt: string, line: string) => void;
}

// Coordena o Ctrl+C: cancela a tarefa em andamento; parado no prompt,
// um toque mostra uma dica e dois toques em até 2 s encerram a CLI.
export class InterruptController {
  private task: AbortController | null = null;
  private question: AbortController | null = null;
  private lastIdlePress = 0;
  private closed = false;
  private exitPressed = false;
  private readonly queued: string[] = [];

  constructor(
    private readonly rl: Interface,
    private readonly now: () => number = Date.now,
    private readonly options: InterruptOptions = {}
  ) {
    // Ctrl+D ou fim da entrada (pipe): a pergunta pendente é rejeitada (terminal) ou fica
    // sem resposta (pipe), e as próximas falhariam. Vira pedido de saída; numa aprovação,
    // equivale a cancelar a tarefa. Linhas que ainda estão na fila são lidas antes.
    rl.on("close", () => {
      this.closed = true;
      this.question?.abort();
    });

    // O readline só emite "line" quando ninguém está perguntando: com a CLI ocupada.
    if (options.queueLines) {
      rl.on("line", line => this.queued.push(line));
    }
  }

  // Dois Ctrl+C no prompt, ou a entrada terminou e não sobrou nada para ler.
  get exitRequested(): boolean {
    return this.exitPressed || (this.closed && this.queued.length === 0);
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
    const queued = this.queued.shift();

    if (queued !== undefined) {
      this.options.echo?.(prompt, queued);
      return queued;
    }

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
      this.exitPressed = true;
    }

    this.lastIdlePress = now;
    this.question?.abort();

    return "idle";
  }
}
