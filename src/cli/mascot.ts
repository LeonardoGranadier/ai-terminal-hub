import chalk from "chalk";

// O Hubi, mascote do AI Hub: um terminal com antena (o "hub" que conversa com vários
// provedores). Desenho próprio, em blocos de meia altura, com versão ASCII.

const HUBI = [
  "    ▄    ",
  "▄▄▄▄█▄▄▄▄",
  "█ ▀   ▀ █",
  "█  ▀▀▀  █",
  "▀█▀▀▀▀▀█▀"
];

const HUBI_ASCII = [
  "    |    ",
  " .--+--. ",
  "| o   o |",
  "|  ---  |",
  " '-----' "
];

export function mascot(ascii: boolean): string[] {
  return ascii ? HUBI_ASCII : HUBI;
}

// Cores do degradê, de cima para baixo: ciano para violeta.
const FROM = [34, 211, 238];
const TO = [167, 139, 250];

function mix(step: number, steps: number): string {
  const ratio = steps <= 1 ? 0 : step / (steps - 1);
  const channel = (index: number) => Math.round(FROM[index] + (TO[index] - FROM[index]) * ratio);
  return `#${[0, 1, 2].map(index => channel(index).toString(16).padStart(2, "0")).join("")}`;
}

// Uma cor por linha. Sem suporte a cores (NO_COLOR, pipe), o chalk devolve o texto puro;
// em terminais de 256 ou 16 cores, ele aproxima a cor.
export function gradient(lines: string[]): string[] {
  return lines.map((line, index) => chalk.hex(mix(index, lines.length))(line));
}
