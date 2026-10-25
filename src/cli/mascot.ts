import chalk from "chalk";

// O Hubi, mascote do AI Hub: um terminal com antena (o "hub" que conversa com vários
// provedores). Pixel art própria: cada caractere "▀" mostra dois pixels, o de cima na cor do
// texto e o de baixo na cor de fundo, o que dobra a resolução vertical e permite várias cores.
// Sem cores (NO_COLOR, pipe) ou no modo ASCII, usa a versão em texto.

const PALETTE: Record<string, string> = {
  y: "#f9e2af", // ponta da antena, acesa
  a: "#9399b2", // haste da antena
  v: "#a78bfa", // corpo
  L: "#c4b5fd", // brilho do corpo
  V: "#7c6bd6", // sombra do corpo
  s: "#11111b", // tela (mais escura que o fundo do terminal)
  g: "#45475a", // reflexo na tela
  c: "#22d3ee", // olhos e sorriso
  p: "#f5a0c0", // bochechas
  k: "#5b4fa8" // pés
};

// 16 × 16 pixels; "." é transparente.
const PIXELS = [
  ".......yy.......",
  ".......yy.......",
  ".......aa.......",
  "..LLvvvvvvvvvv..",
  ".LvvvvvvvvvvvvV.",
  ".vvsgssssssssvV.",
  ".vvssccssccssvV.",
  ".vvssccssccssvV.",
  ".vvssssssssssvV.",
  ".vvspscsscspsvV.",
  ".vvssssccssssvV.",
  ".vvssssssssssvV.",
  ".vvvvvvvvvvvvvV.",
  "..VVVVVVVVVVVV..",
  "...kk......kk...",
  "...kk......kk..."
];

const HUBI_ASCII = [
  "    *    ",
  "    |    ",
  " .-----. ",
  "| o   o |",
  "|  \\_/  |",
  " '-----' ",
  "  d   b  "
];

export const MASCOT_WIDTH = PIXELS[0].length;

// Duas linhas de pixels por linha de texto.
function renderPixels(pixels: string[]): string[] {
  const lines: string[] = [];

  for (let row = 0; row < pixels.length; row += 2) {
    let line = "";

    for (let column = 0; column < pixels[row].length; column++) {
      const top = PALETTE[pixels[row][column]];
      const bottom = PALETTE[pixels[row + 1]?.[column] ?? "."];

      if (top && bottom) {
        line += chalk.hex(top).bgHex(bottom)("▀");
      } else if (top) {
        line += chalk.hex(top)("▀");
      } else if (bottom) {
        line += chalk.hex(bottom)("▄");
      } else {
        line += " ";
      }
    }

    lines.push(line);
  }

  return lines;
}

// Linhas do Hubi, já coloridas, todas com a mesma largura.
export function mascot(ascii: boolean): string[] {
  if (ascii || chalk.level === 0) {
    const width = Math.max(...HUBI_ASCII.map(line => line.length));
    return HUBI_ASCII.map(line => chalk.hex(PALETTE.v)(line.padEnd(width)));
  }

  return renderPixels(PIXELS);
}
