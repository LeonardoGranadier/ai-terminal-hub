import chalk from "chalk";
import { escapeInvisible } from "../core/safe-text.js";
import { displayWidth, rowsOccupied } from "./input-reflow.js";
import { truncate, truncateStart, type Symbols } from "./theme.js";

// A caixa de entrada do prompt principal: uma barra com versão, pasta, gasto, modelo e o selo
// do modo, e embaixo a entrada com fundo colorido. Fica no fluxo normal do terminal: é
// desenhada antes de cada pergunta e apagada depois do Enter, quando a mensagem enviada
// aparece no histórico. A entrada é a última coisa na tela porque o readline, ao redesenhar a
// linha (Backspace, histórico), apaga tudo abaixo dela.
// Só num terminal interativo com cores e fora do modo ASCII; fora disso, o prompt simples.

export interface Output {
  write(text: string): unknown;
  isTTY?: boolean;
  columns?: number;
}

export interface InputBoxInfo {
  mode: "agent" | "chat";
  model: string;
  version: string;
  workspace: string;
  branch: string | null;
  // "hoje US$ 0.12 de US$ 5.00", ou vazio.
  spend: string;
}

const BOX_BG = "#24273a";
const BAR_BG = "#181926";
const ACCENT = { agent: "#a78bfa", chat: "#22d3ee" };

const RESET = "\x1b[0m";
const CLEAR_LINE_END = "\x1b[K";
const CLEAR_SCREEN_DOWN = "\x1b[0J";

// Fundo sem fechar: o texto digitado (escrito pelo readline depois do prompt) herda a cor.
function background(hex: string): string {
  const [r, g, b] = [1, 3, 5].map(index => parseInt(hex.slice(index, index + 2), 16));
  return chalk.level >= 3 ? `\x1b[48;2;${r};${g};${b}m` : chalk.level >= 2 ? "\x1b[48;5;236m" : "\x1b[40m";
}

export class InputBox {
  private active = false;

  constructor(
    private readonly out: Output,
    private readonly sym: Symbols,
    private readonly ascii: boolean
  ) {}

  get enabled(): boolean {
    return Boolean(this.out.isTTY) && chalk.level > 0 && !this.ascii;
  }

  private get columns(): number {
    return Math.max(this.out.columns ?? 80, 20);
  }

  // Saída para o readline: com a caixa aberta, zera o fundo antes de cada "apagar até o fim da
  // tela", para não pintar o resto da tela com a cor da caixa. O prompt pinta a linha de novo.
  wrapOutput<T extends object>(target: T): T {
    return new Proxy(target, {
      get: (object, property, receiver) => {
        const value = Reflect.get(object, property, object);

        if (property === "write" && typeof value === "function") {
          return (chunk: unknown, ...rest: unknown[]) => {
            const data = this.active && typeof chunk === "string"
              ? chunk.replaceAll(CLEAR_SCREEN_DOWN, RESET + CLEAR_SCREEN_DOWN)
              : chunk;
            return value.call(object, data, ...rest);
          };
        }

        return typeof value === "function" ? value.bind(object) : value;
      }
    });
  }

  private barLine(info: InputBoxInfo): string {
    const columns = this.columns;
    const accent = ACCENT[info.mode];
    const right = `${chalk.gray(info.model)}  ${chalk.bgHex(accent).hex("#11111b").bold(` ${info.mode === "agent" ? "AGENTE" : "CHAT"} `)}`;
    const room = Math.max(columns - displayWidth(right) - 3, 4);
    const title = `ai hub v${info.version}`;
    const branch = info.branch ? ` ${this.sym.separator} ${info.branch}` : "";
    const fixed = displayWidth(title) + 2 + displayWidth(branch);
    // Sem espaço, o gasto sai da barra (continua no /spend e na linha de status).
    const folderNeeds = Math.min(displayWidth(info.workspace), 16);
    const spend = info.spend && room - fixed - displayWidth(info.spend) - 2 >= folderNeeds ? `  ${info.spend}` : "";
    // A pasta cede pelo começo ("…/projetos/loja"): o fim é o que identifica o projeto.
    const folderRoom = room - fixed - displayWidth(spend);
    const folder = folderRoom >= 12 ? truncateStart(info.workspace, folderRoom, this.sym) : info.workspace;
    const shown = truncate(`${title}  ${folder}${branch}${spend}`, room, this.sym);

    // Cores depois do corte, que conta colunas sem cor.
    const styled = shown.startsWith("ai hub")
      ? chalk.hex(accent).bold("ai hub") + chalk.white(shown.slice("ai hub".length))
      : chalk.white(shown);
    const gap = Math.max(columns - displayWidth(shown) - displayWidth(right) - 2, 1);

    return `${background(BAR_BG)} ${styled}${background(BAR_BG)}${" ".repeat(gap)}${right}${background(BAR_BG)} ${RESET}`;
  }

  // Desenha a barra e a caixa e deixa o cursor no começo da linha da entrada. Devolve o prompt.
  open(info: InputBoxInfo): string {
    const accent = ACCENT[info.mode];
    const edge = chalk.hex(accent)("▌");
    const pad = `${background(BOX_BG)}${edge}${background(BOX_BG)}${CLEAR_LINE_END}${RESET}`;

    this.out.write(`\n${this.barLine(info)}\n${pad}\n`);
    this.active = true;

    return `${background(BOX_BG)}${edge}${background(BOX_BG)} ${chalk.hex(accent).bold(">")}${background(BOX_BG)} ${CLEAR_LINE_END}`;
  }

  // Depois do Enter (o cursor está na linha abaixo do que foi digitado): apaga a barra e a caixa
  // e mostra a mensagem enviada no histórico.
  submit(prompt: string, line: string, mode: InputBoxInfo["mode"]): void {
    this.dismiss(prompt, line);
    this.out.write(`${chalk.hex(ACCENT[mode])("▌")} ${escapeInvisible(line)}\n`);
  }

  // Apaga a barra e a caixa. Vale também para a pergunta interrompida (Ctrl+C) ou a entrada
  // fechada: o readline limpa a linha e pula para a de baixo, como no Enter; `line` é o que
  // estava digitado naquele momento.
  dismiss(prompt: string, line: string): void {
    const used = rowsOccupied(displayWidth(prompt) + displayWidth(line), this.columns);
    this.active = false;
    this.out.write(`${RESET}\x1b[${used + 2}F${CLEAR_SCREEN_DOWN}`);
  }
}
