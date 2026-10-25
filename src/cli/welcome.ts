import chalk from "chalk";
import { displayWidth } from "./input-reflow.js";
import { gradient, mascot } from "./mascot.js";
import { asciiMode, symbolsFor, truncate, truncateStart, type Symbols } from "./theme.js";

// Painel de boas-vindas da abertura: o Hubi, o modelo e a pasta à esquerda; dicas, conversas
// recentes e o gasto à direita. Em terminais estreitos, vira uma coluna só.
// Textos vindos de fora (pasta, branch, títulos de conversas) chegam aqui já escapados.

export interface WelcomeInfo {
  title: string;
  greeting: string;
  model: string;
  workspace: string;
  branch: string | null;
  recent: { id: number; title: string }[];
  // "hoje US$ 0.12 de US$ 5.00", ou vazio sem limite de custo.
  spend: string;
  policy: boolean;
}

const MAX_WIDTH = 80;
const LEFT_WIDTH = 28;
const TWO_COLUMNS_MIN = 64;
const MAX_RECENT = 3;

const TIPS = [
  "Peça em português: “explique o src/auth.js”",
  "Edições e comandos pedem sua aprovação",
  "/help mostra todos os comandos"
];

// Texto e a cor aplicada depois do alinhamento (que conta colunas sem cor).
type Cell = { text: string; paint?: (text: string) => string; center?: boolean };

const blank: Cell = { text: "" };

function wrap(text: string, width: number): string[] {
  const lines: string[] = [];
  let current = "";

  for (const word of text.split(" ")) {
    const next = current ? `${current} ${word}` : word;

    if (displayWidth(next) > width && current) {
      lines.push(current);
      current = word;
    } else {
      current = next;
    }
  }

  return current ? [...lines, current] : lines;
}

function layoutCell(cell: Cell, width: number, sym: Symbols): string {
  const text = truncate(cell.text, width, sym);
  const free = width - displayWidth(text);
  const before = cell.center ? Math.floor(free / 2) : 0;
  const painted = cell.paint ? cell.paint(text) : text;
  return " ".repeat(before) + painted + " ".repeat(free - before);
}

// Junta topo e base de uma coluna com linhas em branco no meio, até a altura pedida.
function fill(top: Cell[], bottom: Cell[], height: number): Cell[] {
  return [...top, ...Array<Cell>(Math.max(height - top.length - bottom.length, 0)).fill(blank), ...bottom];
}

function leftColumn(info: WelcomeInfo, width: number, ascii: boolean, sym: Symbols): { top: Cell[]; bottom: Cell[] } {
  const art = mascot(ascii);
  const colored = gradient(art);
  const branch = info.branch ? ` ${sym.separator} ${info.branch}` : "";
  const folder = truncateStart(info.workspace, Math.max(width - displayWidth(branch), 8), sym);

  return {
    top: [
      blank,
      { text: info.greeting, paint: chalk.bold, center: true },
      blank,
      ...art.map((line, index) => ({ text: line, paint: () => colored[index], center: true })),
      blank
    ],
    bottom: [
      { text: info.model, paint: chalk.cyan },
      { text: folder + branch, paint: chalk.gray }
    ]
  };
}

function rightColumn(info: WelcomeInfo, width: number, ascii: boolean, sym: Symbols): { top: Cell[]; bottom: Cell[] } {
  const heading = (text: string): Cell => ({ text, paint: chalk.bold });
  const recent = info.recent.slice(0, MAX_RECENT).map(session => ({
    text: `#${session.id} ${session.title || "(sem título)"}`
  }));
  const footer = [info.policy ? "política da empresa" : "", info.spend].filter(Boolean);

  return {
    top: [
      heading("Dicas para começar"),
      ...TIPS.map(tip => ascii ? tip.replace(/[“”]/g, "\"") : tip).flatMap(tip => wrap(tip, width).map(line => ({ text: line, paint: chalk.gray }))),
      { text: sym.horizontal.repeat(width), paint: chalk.gray },
      heading("Conversas recentes"),
      ...(recent.length > 0 ? recent : [{ text: "Nenhuma ainda", paint: chalk.gray }])
    ],
    bottom: footer.map(text => ({ text, paint: chalk.gray }))
  };
}

export function formatWelcome(info: WelcomeInfo, columns: number, ascii = asciiMode): string {
  const sym = symbolsFor(ascii);
  const width = Math.max(Math.min(columns, MAX_WIDTH), 24);
  const border = (text: string) => chalk.gray(text);
  const title = truncate(info.title, width - 6, sym);
  const top = border(`${sym.topLeft}${sym.horizontal} `) + chalk.bold(title) +
    border(` ${sym.horizontal.repeat(Math.max(width - displayWidth(title) - 5, 0))}${sym.topRight}`);
  const bottom = border(`${sym.bottomLeft}${sym.horizontal.repeat(width - 2)}${sym.bottomRight}`);
  const bar = border(sym.vertical);

  if (width < TWO_COLUMNS_MIN) {
    const inner = width - 4;
    const left = leftColumn(info, inner, ascii, sym);
    const right = rightColumn(info, inner, ascii, sym);
    const cells = [...left.top, ...left.bottom, blank, ...right.top, ...right.bottom];
    const rows = cells.map(cell => `${bar} ${layoutCell(cell, inner, sym)} ${bar}`);
    return [top, ...rows, bottom].join("\n");
  }

  const rightWidth = width - LEFT_WIDTH - 7;
  const left = leftColumn(info, LEFT_WIDTH, ascii, sym);
  const right = rightColumn(info, rightWidth, ascii, sym);
  const height = Math.max(left.top.length + left.bottom.length, right.top.length + right.bottom.length + 1);
  const leftCells = fill(left.top, left.bottom, height);
  const rightCells = fill(right.top, right.bottom, height);

  const rows = leftCells.map((cell, index) =>
    `${bar} ${layoutCell(cell, LEFT_WIDTH, sym)} ${bar} ${layoutCell(rightCells[index], rightWidth, sym)} ${bar}`
  );

  return [top, ...rows, bottom].join("\n");
}
