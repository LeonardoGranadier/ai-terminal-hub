import chalk from "chalk";
import { displayWidth } from "./input-reflow.js";

// Abertura: o logo "AI HUB" em pixels, em dois tons (o ciano e o violeta do Hubi), a versão
// e os comandos principais, tudo centralizado. Desenho próprio, em blocos de meia altura.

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

export interface SplashInfo {
  version: string;
  // "conversa #3 retomada", aviso de política etc.; vazio para nada.
  note: string;
}

const center = (text: string, width: number, columns: number) =>
  " ".repeat(Math.max(Math.floor((columns - width) / 2), 0)) + text;

export function formatSplash(info: SplashInfo, columns: number, ascii: boolean): string {
  const art = logo(ascii);
  const version = `v${info.version}`;
  const commandWidth = Math.max(...COMMANDS.map(([command]) => command.length)) + 4;
  const listWidth = commandWidth + Math.max(...COMMANDS.map(([, text]) => displayWidth(text)));
  const blockWidth = Math.max(art.width, listWidth);

  // Logo e lista alinhados pela esquerda do bloco, e o bloco centralizado.
  const lines = [
    "",
    ...art.lines.map(line => center(line, blockWidth, columns)),
    center(" ".repeat(Math.max(art.width - version.length, 0)) + chalk.gray(version), blockWidth, columns),
    "",
    ...COMMANDS.map(([command, text]) =>
      center(chalk.hex(VIOLET).bold(command.padEnd(commandWidth)) + chalk.white(text), blockWidth, columns)
    )
  ];

  if (info.note) {
    lines.push("", center(chalk.gray(info.note), displayWidth(info.note), columns));
  }

  return lines.join("\n");
}
