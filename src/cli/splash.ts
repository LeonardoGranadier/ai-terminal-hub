import chalk from "chalk";
import { displayWidth } from "./input-reflow.js";
import { mascot } from "./mascot.js";
import { symbolsFor, truncate, truncateStart } from "./theme.js";

// Abertura: o Hubi, o logo "AI HUB" em pixels, em dois tons (o ciano e o violeta do Hubi),
// a versão e os comandos principais, tudo centralizado. Desenho próprio, em blocos de meia altura.

const LETTERS: Record<string, string[]> = {
  A: ["▄▄▄▄▄▄", "██▄▄██", "██  ██"],
  I: ["▄▄▄▄▄▄", "  ██  ", "▄▄██▄▄"],
  H: ["▄▄  ▄▄", "██▄▄██", "██  ██"],
  U: ["▄▄  ▄▄", "██  ██", "▀█▄▄█▀"],
  B: ["▄▄▄▄▄ ", "██▄▄█▀", "██▄▄██"]
};

const LETTERS_ASCII: Record<string, string[]> = {
  A: [" __ ", "|__|", "|  |"],
  I: ["___", " | ", "_|_"],
  H: ["    ", "|__|", "|  |"],
  U: ["    ", "|  |", "|__|"],
  B: [" __ ", "|__)", "|__)"]
};

const GAP = 4;
const CYAN = "#22d3ee";
const VIOLET = "#a78bfa";

function word(text: string, ascii: boolean): string[] {
  const font = ascii ? LETTERS_ASCII : LETTERS;
  return [0, 1, 2].map(row => [...text].map(letter => font[letter][row]).join(" "));
}

// As três linhas do logo, já coloridas, e a largura delas.
export function logo(ascii: boolean): { lines: string[]; width: number } {
  const ai = word("AI", ascii);
  const hub = word("HUB", ascii);
  const lines = ai.map((part, row) => chalk.hex(CYAN)(part) + "   " + chalk.hex(VIOLET).bold(hub[row]));
  return { lines, width: displayWidth(ai[0]) + 3 + displayWidth(hub[0]) };
}

const COMMANDS: [string, string][] = [
  ["/new", "nova conversa"],
  ["/help", "ajuda"],
  ["/models", "listar modelos"],
  ["/mode", "agente ou chat"],
  ["/undo", "desfazer tarefa"],
  ["/spend", "gastos"]
];

// Linha de informação, já escapada. Caminhos (keepEnd) cedem pelo começo: o fim identifica o
// arquivo. O rótulo ("política: ") fica sempre inteiro.
export type InfoLine = string | { label?: string; text: string; keepEnd: true };

export interface SplashInfo {
  version: string;
  // Modelo, pasta, conversa, política…; a primeira em destaque. Linhas vazias são ignoradas.
  info: InfoLine[];
}

const pad = (text: string, width: number) => text + " ".repeat(Math.max(width - displayWidth(text), 0));
const indent = (width: number) => " ".repeat(Math.max(width, 0));

// Comandos em uma ou duas colunas, conforme a largura disponível.
function commandGrid(width: number): string[] {
  const commandWidth = Math.max(...COMMANDS.map(([command]) => command.length)) + 3;
  const cellWidth = commandWidth + Math.max(...COMMANDS.map(([, text]) => displayWidth(text)));
  const cell = ([command, text]: [string, string]) =>
    chalk.hex(VIOLET).bold(command.padEnd(commandWidth)) + chalk.white(text);

  if (cellWidth * 2 + 4 > width) {
    return COMMANDS.map(cell);
  }

  const half = Math.ceil(COMMANDS.length / 2);
  return COMMANDS.slice(0, half).map((entry, index) => {
    const right = COMMANDS[index + half];
    return right ? pad(cell(entry), cellWidth + 4) + cell(right) : cell(entry);
  });
}

function infoLines(lines: InfoLine[], width: number, ascii: boolean): string[] {
  const sym = symbolsFor(ascii);
  return lines
    .filter(line => typeof line === "string" ? line : line.text)
    .map((line, index) => {
      const label = typeof line === "string" ? "" : line.label ?? "";
      const text = typeof line === "string"
        ? truncate(line, width, sym)
        : label + truncateStart(line.text, Math.max(width - displayWidth(label), 8), sym);
      return index === 0 ? chalk.hex(CYAN)(text) : chalk.gray(text);
    });
}

// Linhas da abertura, já com o recuo que as centraliza em `columns`.
export function formatSplash(splash: SplashInfo, columns: number, ascii: boolean): string[] {
  const art = logo(ascii);
  const hubi = mascot(ascii);
  const hubiWidth = displayWidth(hubi[0]);
  const version = chalk.gray(`v${splash.version}`);
  const versionLine = indent(art.width - displayWidth(version)) + version;

  // Largo: o Hubi à esquerda; à direita o logo, a versão e as informações; os comandos embaixo,
  // alinhados com o logo.
  const rightRoom = columns - hubiWidth - GAP - 4;

  if (rightRoom >= art.width) {
    const info = infoLines(splash.info, Math.min(rightRoom, 80), ascii);
    const grid = commandGrid(rightRoom);
    const rightWidth = Math.max(art.width, ...info.map(displayWidth), ...grid.map(displayWidth));
    const right = [...art.lines, versionLine, "", ...info];
    const blockWidth = hubiWidth + GAP + rightWidth;
    const left = indent(Math.floor((columns - blockWidth) / 2));
    const height = Math.max(hubi.length, right.length);
    const lines: string[] = [];

    for (let row = 0; row < height; row++) {
      lines.push(left + pad(hubi[row] ?? "", hubiWidth) + indent(GAP) + (right[row] ?? ""));
    }

    lines.push("", ...grid.map(line => left + indent(hubiWidth + GAP) + line));
    return lines.map(line => line.trimEnd());
  }

  // Estreito: tudo empilhado e centralizado; sem espaço para o logo, o nome em texto.
  const center = (line: string) => indent(Math.floor((columns - displayWidth(line)) / 2)) + line;
  const title = columns >= art.width + 2
    ? [...art.lines, versionLine]
    : [chalk.hex(CYAN).bold("AI ") + chalk.hex(VIOLET).bold("HUB") + " " + version];
  const grid = commandGrid(columns - 2);
  const gridWidth = Math.max(...grid.map(displayWidth));
  const titleWidth = Math.max(...title.map(displayWidth));

  return [
    ...hubi.map(center),
    "",
    ...title.map(line => indent(Math.floor((columns - titleWidth) / 2)) + line),
    "",
    ...infoLines(splash.info, columns - 2, ascii).map(center),
    "",
    ...grid.map(line => indent(Math.floor((columns - gridWidth) / 2)) + line)
  ].map(line => line.trimEnd());
}
