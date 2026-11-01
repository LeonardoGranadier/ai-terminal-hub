import chalk from "chalk";
import { asciiMode, plural, symbolsFor, truncate } from "./theme.js";

// A linha "viva" do terminal durante uma tarefa: o spinner com o Hubi enquanto o modelo
// pensa e a ação em andamento (◐), que vira ● com o resumo ao terminar. Só num terminal
// interativo; em pipe e nos testes, cada ação é uma linha fixa, sem animação.
// Toda outra saída da tarefa chama flush() antes, para não escrever por cima.

export interface ActivityOutput {
  write(text: string): unknown;
  isTTY?: boolean;
  columns?: number;
}

export type HubiMood = "thinking" | "blink" | "done" | "error" | "cancelled" | "limit";

const FACES: Record<HubiMood, [string, string]> = {
  thinking: ["[•_•]", "[o_o]"],
  blink: ["[-_-]", "[-_-]"],
  done: ["[^_^]", "[^_^]"],
  error: ["[×_×]", "[x_x]"],
  cancelled: ["[-_-]", "[-_-]"],
  limit: ["[•~•]", "[o~o]"]
};

// O Hubi em miniatura: um terminal com rosto.
export function hubiFace(mood: HubiMood, ascii = asciiMode): string {
  return FACES[mood][ascii ? 1 : 0];
}

const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const SPINNER_ASCII = ["|", "/", "-", "\\"];
const FRAME_MS = 100;
// Uma piscada a cada ~2,5 s.
const BLINK_EVERY = 25;

const CLEAR_LINE = "\r\x1b[2K";

export class Activity {
  private timer: ReturnType<typeof setInterval> | null = null;
  private frame = 0;
  private started = 0;
  private label = "";
  private pendingTool: string | null = null;

  constructor(
    private readonly out: ActivityOutput,
    private readonly ascii = asciiMode,
    private readonly now: () => number = Date.now
  ) {}

  private get live(): boolean {
    return Boolean(this.out.isTTY);
  }

  private get sym() {
    return symbolsFor(this.ascii);
  }

  // Spinner até a próxima saída. Fora de um terminal interativo, não mostra nada.
  think(label = "pensando"): void {
    this.flush();

    if (!this.live) {
      return;
    }

    this.label = label;
    this.started = this.now();
    this.frame = 0;
    this.render();
    this.timer = setInterval(() => {
      this.frame++;
      this.render();
    }, FRAME_MS);
    this.timer.unref?.();
  }

  private render(): void {
    const frames = this.ascii ? SPINNER_ASCII : SPINNER;
    const mood: HubiMood = this.frame % BLINK_EVERY === BLINK_EVERY - 1 ? "blink" : "thinking";
    const seconds = Math.floor((this.now() - this.started) / 1000);
    const text = `${this.label}${this.sym.ellipsis}${seconds > 0 ? ` ${seconds}s` : ""}`;

    this.out.write(
      `${CLEAR_LINE}  ${chalk.cyan(frames[this.frame % frames.length])} ${chalk.cyan(hubiFace(mood, this.ascii))} ${chalk.gray(text)}`
    );
  }

  private marker(state: "running" | "done" | "failed" | "neutral"): string {
    const symbol = state === "running" ? (this.ascii ? "o" : "◐") : (this.ascii ? "*" : "●");
    return state === "running"
      ? chalk.yellow(symbol)
      : state === "done"
        ? chalk.green(symbol)
        : state === "failed"
          ? chalk.red(symbol)
          : chalk.gray(symbol);
  }

  // Termina o que estiver vivo na linha: apaga o spinner e fixa a ação em andamento.
  flush(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
      this.out.write(CLEAR_LINE);
    }

    if (this.pendingTool !== null) {
      this.out.write(`${CLEAR_LINE}  ${this.marker("neutral")} ${chalk.gray(this.pendingTool)}\n`);
      this.pendingTool = null;
    }
  }

  // Ação começando. `text` já vem escapado (os argumentos vêm do modelo).
  toolStart(text: string): void {
    this.flush();

    if (!this.live) {
      this.out.write(chalk.gray(`  ${this.marker("neutral")} ${text}\n`));
      return;
    }

    // Uma linha só: a reescrita com \r não alcança linhas que o terminal quebrou.
    const fitted = truncate(text, Math.max((this.out.columns ?? 80) - 30, 20), this.sym);
    this.pendingTool = fitted;
    this.out.write(`  ${this.marker("running")} ${chalk.gray(fitted)}`);
  }

  // Ação terminada: troca o ◐ pelo ● com o resumo, se nada foi escrito no meio.
  toolEnd(ok: boolean, detail = ""): void {
    if (this.pendingTool === null) {
      return;
    }

    const text = this.pendingTool;
    this.pendingTool = null;
    this.out.write(
      `${CLEAR_LINE}  ${this.marker(ok ? "done" : "failed")} ${chalk.gray(text)}${detail ? chalk.dim(`  ${detail}`) : ""}\n`
    );
  }
}

// "84 linhas · 0.3s": o que a ferramenta devolveu, contado na própria saída, e o tempo.
export function toolResultDetail(name: string, output: string, durationMs: number): string {
  const lines = output.split("\n");
  const count = (pattern: RegExp) => lines.filter(line => pattern.test(line)).length;
  let summary = "";

  // Imagem: "PNG, 240 KB", tirado do aviso que acompanha a imagem.
  const image = name === "read_file" ? /^\[Imagem .+ \((.+)\) anexada a este resultado\.\]/.exec(output) : null;

  if (image) {
    summary = `imagem ${image[1]}`;
  } else if (name === "read_file") {
    summary = plural(count(/^\s*\d+ {2}/), "linha");
  } else if (name === "search_code") {
    const found = count(/^[^\s:][^:]*:\d+:/);
    summary = found > 0 ? plural(found, "resultado") : "nenhum resultado";
  } else if (name === "list_files") {
    summary = plural(count(/^[^\s(\[]/), "arquivo");
  }

  const seconds = durationMs >= 100 ? `${(durationMs / 1000).toFixed(1)}s` : "";
  return [summary, seconds].filter(Boolean).join(" · ");
}
