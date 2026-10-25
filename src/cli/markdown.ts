import chalk from "chalk";
import { escapeInvisible } from "../core/safe-text.js";
import { displayWidth, rowsOccupied } from "./input-reflow.js";
import { asciiMode, symbolsFor, type Symbols } from "./theme.js";

// Respostas do modelo em Markdown, formatadas para o terminal: títulos, negrito, código,
// listas, citações e tabelas com bordas. Funciona com streaming: num terminal interativo, o
// texto aparece na hora e cada linha é redesenhada formatada quando termina; as tabelas, quando
// a última linha chega. Fora dele (pipe, testes), cada linha sai formatada ao terminar.
// O texto é do modelo (pode trazer escapes de arquivos lidos): passa por escapeInvisible antes
// de ganhar as cores, que são as únicas sequências de controle na saída.

export interface MarkdownOutput {
  write(text: string): unknown;
  isTTY?: boolean;
  columns?: number;
}

// Estilos que se aninham (negrito com código dentro): cada um fecha só o que abriu.
const INLINE: [RegExp, (match: RegExpExecArray, render: (text: string) => string) => string][] = [
  [/`([^`]+)`/, match => chalk.cyan(match[1])],
  [/\*\*(.+?)\*\*|__(.+?)__/, (match, render) => chalk.bold(render(match[1] ?? match[2]))],
  [/~~(.+?)~~/, (match, render) => chalk.strikethrough(render(match[1]))],
  [/\[([^\]]+)\]\(([^)\s]+)\)/, (match, render) => `${chalk.underline(render(match[1]))} ${chalk.gray(`(${match[2]})`)}`],
  [/(?<![\w*])\*(?!\s)([^*]+?)\*(?![\w*])|(?<![\w_])_(?!\s)([^_]+?)_(?![\w_])/, (match, render) => chalk.italic(render(match[1] ?? match[2]))]
];

// Negrito, itálico, código, tachado e links. O código não recebe outra formatação.
export function renderInline(text: string): string {
  let best: { index: number; length: number; output: string } | null = null;

  for (const [pattern, format] of INLINE) {
    const match = pattern.exec(text);

    if (match && (best === null || match.index < best.index)) {
      best = { index: match.index, length: match[0].length, output: format(match, renderInline) };
    }
  }

  if (!best) {
    return text;
  }

  return text.slice(0, best.index) + best.output + renderInline(text.slice(best.index + best.length));
}

const TABLE_ROW = /^\s*\|.*\|\s*$/;
const TABLE_DIVIDER = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
const FENCE = /^\s*(```|~~~)\s*([\w+#.-]*)\s*$/;

function cellsOf(row: string): string[] {
  const inner = row.trim().replace(/^\|/, "").replace(/\|$/, "");
  // "\|" dentro da célula não separa colunas.
  return inner.split(/(?<!\\)\|/).map(cell => cell.trim().replaceAll("\\|", "|"));
}

// Quebra por palavras; o que for maior que a largura quebra no meio, sem perder caracteres.
// Trechos de código não são quebrados no meio quando cabem inteiros.
function wrapWords(text: string, width: number): string[] {
  // Código colado em pontuação ("`if`,") é uma palavra só.
  const words = text.match(/(?:`[^`]*`|[^\s`]+)+/g) ?? [""];
  const lines: string[] = [];
  let current = "";

  const visible = (value: string) => displayWidth(value.replace(/\*\*|__|~~|`/g, ""));

  for (const word of words) {
    const next = current ? `${current} ${word}` : word;

    if (visible(next) <= width) {
      current = next;
      continue;
    }

    if (current) {
      lines.push(current);
    }

    current = word;

    while (visible(current) > width) {
      let cut = "";

      for (const char of current) {
        if (displayWidth(cut + char) > width) {
          break;
        }

        cut += char;
      }

      lines.push(cut);
      current = current.slice(cut.length);
    }
  }

  return [...lines, current];
}

// Tabela com bordas. Larguras pelo conteúdo; se não couber, as colunas mais largas encolhem
// e o texto quebra dentro da célula.
export function renderTable(rows: string[], columns: number, sym: Symbols = symbolsFor(asciiMode)): string {
  const lines = rows.filter(row => !TABLE_DIVIDER.test(row));
  const cells = lines.map(cellsOf);
  const count = Math.max(...cells.map(row => row.length));
  const grid = cells.map(row => [...row, ...Array(count - row.length).fill("")]);
  const width = (text: string) => displayWidth(renderInline(text).replace(/\x1b\[[0-9;]*m/g, ""));

  const widths = Array.from({ length: count }, (_, column) =>
    Math.max(3, ...grid.map(row => width(row[column])))
  );
  const available = Math.max(columns - (count * 3 + 1), count * 3);

  while (widths.reduce((sum, value) => sum + value, 0) > available) {
    const widest = widths.indexOf(Math.max(...widths));

    if (widths[widest] <= 8) {
      break;
    }

    widths[widest]--;
  }

  const h = sym.horizontal;
  const join = (left: string, middle: string, right: string) =>
    chalk.gray(left + widths.map(value => h.repeat(value + 2)).join(middle) + right);
  const cross = sym.vertical === "|" ? "+" : "┼";
  const [top, separator, bottom] = sym.vertical === "|"
    ? [join("+", "+", "+"), join("+", "+", "+"), join("+", "+", "+")]
    : [join("┌", "┬", "┐"), join("├", cross, "┤"), join("└", "┴", "┘")];

  const out = [top];

  grid.forEach((row, index) => {
    const wrapped = row.map((cell, column) => wrapWords(cell, widths[column]));
    const height = Math.max(...wrapped.map(cell => cell.length));

    for (let line = 0; line < height; line++) {
      const parts = wrapped.map((cell, column) => {
        const text = renderInline(cell[line] ?? "");
        const styled = index === 0 ? chalk.bold(text) : text;
        return ` ${styled}${" ".repeat(Math.max(widths[column] - displayWidth(text.replace(/\x1b\[[0-9;]*m/g, "")), 0))} `;
      });
      out.push(chalk.gray(sym.vertical) + parts.join(chalk.gray(sym.vertical)) + chalk.gray(sym.vertical));
    }

    if (index === 0 && grid.length > 1) {
      out.push(separator);
    }
  });

  out.push(bottom);
  return out.join("\n");
}

interface BlockState {
  fence: string | null;
}

// Uma linha fora de tabela, já escapada.
export function renderLine(line: string, state: BlockState, columns: number, sym: Symbols = symbolsFor(asciiMode)): string {
  const fence = FENCE.exec(line);

  if (state.fence !== null) {
    if (fence && fence[1] === state.fence && !fence[2]) {
      state.fence = null;
      return chalk.gray(`  ${sym.bottomLeft}${h(sym, 3)}`);
    }

    return chalk.gray(`  ${sym.vertical} `) + chalk.hex("#e5c07b")(line);
  }

  if (fence) {
    state.fence = fence[1];
    return chalk.gray(`  ${sym.topLeft}${h(sym, 1)} ${fence[2] || "código"}`);
  }

  const heading = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);

  if (heading) {
    const text = renderInline(heading[2]);
    return heading[1].length === 1
      ? chalk.bold.magenta(text)
      : heading[1].length === 2
        ? chalk.bold.cyan(text)
        : chalk.bold(text);
  }

  if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
    return chalk.gray(h(sym, Math.min(columns, 60)));
  }

  const quote = /^\s*>\s?(.*)$/.exec(line);

  if (quote) {
    return chalk.gray(`${sym.vertical === "|" ? "|" : "▎"} `) + chalk.italic(renderInline(quote[1]));
  }

  const bullet = /^(\s*)[-*+]\s+(?:\[([ xX])\]\s+)?(.*)$/.exec(line);

  if (bullet) {
    const box = bullet[2] === undefined ? "" : bullet[2] === " " ? "☐ " : chalk.green("☑ ");
    const marker = sym.vertical === "|" ? "-" : "•";
    return `${bullet[1]}${chalk.cyan(marker)} ${sym.vertical === "|" ? box.replace("☐", "[ ]").replace("☑", "[x]") : box}${renderInline(bullet[3])}`;
  }

  const ordered = /^(\s*)(\d+)[.)]\s+(.*)$/.exec(line);

  if (ordered) {
    return `${ordered[1]}${chalk.cyan(`${ordered[2]}.`)} ${renderInline(ordered[3])}`;
  }

  return renderInline(line);
}

function h(sym: Symbols, count: number): string {
  return sym.horizontal.repeat(count);
}

export class MarkdownStream {
  private partial = "";
  private table: string[] = [];
  private state: BlockState = { fence: null };
  // Linhas de terminal ocupadas pelo texto cru ainda não formatado (tabela em andamento e a
  // linha parcial), que serão apagadas e redesenhadas.
  private liveRows = 0;

  constructor(
    private readonly out: MarkdownOutput,
    private readonly sym: Symbols = symbolsFor(asciiMode)
  ) {}

  private get live(): boolean {
    return Boolean(this.out.isTTY);
  }

  private get columns(): number {
    return this.out.columns ?? 80;
  }

  // Há texto na linha atual (parcial), para quem precisa saber se deve pular linha.
  get midLine(): boolean {
    return this.partial.length > 0;
  }

  write(chunk: string): void {
    const text = escapeInvisible(chunk.replace(/\r\n?/g, "\n"));
    const pieces = text.split("\n");

    for (let index = 0; index < pieces.length; index++) {
      const piece = pieces[index];
      const last = index === pieces.length - 1;

      if (piece && this.live) {
        this.out.write(piece);
      }

      this.partial += piece;

      if (!last) {
        this.completeLine();
      }
    }
  }

  // Fecha a linha parcial e uma tabela em andamento, antes de qualquer outra saída (ação do
  // agente, aprovação) ou no fim da resposta.
  endLine(): void {
    if (this.partial) {
      this.completeLine();
    }

    this.flushTable();
  }

  // Fim da resposta: também fecha um bloco de código que o modelo não fechou.
  end(): void {
    this.endLine();
    this.state.fence = null;
  }

  private rowsOf(text: string): number {
    return rowsOccupied(displayWidth(text), this.columns);
  }

  // Apaga o texto cru visível (tabela em andamento e linha parcial) para redesenhar.
  private erase(): void {
    if (!this.live) {
      return;
    }

    const rows = this.liveRows + (this.partial ? this.rowsOf(this.partial) : 1) - 1;
    this.out.write(`\r${rows > 0 ? `\x1b[${rows}A` : ""}\x1b[0J`);
    this.liveRows = 0;
  }

  private completeLine(): void {
    const line = this.partial;

    if (this.state.fence === null && TABLE_ROW.test(line)) {
      this.table.push(line);
      this.partial = "";

      if (this.live) {
        this.out.write("\n");
        this.liveRows += this.rowsOf(line);
      }

      return;
    }

    // Apaga o texto cru (a tabela em andamento e esta linha) e redesenha formatado.
    this.erase();
    this.partial = "";

    if (this.table.length > 0) {
      this.writeTable();
    }

    this.out.write(`${renderLine(line, this.state, this.columns, this.sym)}\n`);
  }

  private writeTable(): void {
    const rows = this.table;
    this.table = [];

    // Linhas com "|" que não formam tabela (sem a linha de separação) saem como texto.
    if (rows.length < 2 || !TABLE_DIVIDER.test(rows[1])) {
      for (const row of rows) {
        this.out.write(`${renderInline(row)}\n`);
      }

      return;
    }

    this.out.write(`${renderTable(rows, this.columns, this.sym)}\n`);
  }

  private flushTable(): void {
    if (this.table.length === 0) {
      return;
    }

    if (this.live && this.liveRows > 0) {
      this.out.write(`\r\x1b[${this.liveRows}A\x1b[0J`);
    }

    this.liveRows = 0;
    this.writeTable();
  }
}
