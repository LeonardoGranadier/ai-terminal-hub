import chalk from "chalk";
import { escapeInvisible } from "../core/safe-text.js";
import { displayWidth } from "./input-reflow.js";
import { symbols as defaultSymbols, type Symbols } from "./theme.js";

// Painéis das aprovações: o diff com números de linha e as caixas de comando e commit.
// Numa aprovação nada é cortado: linhas longas quebram dentro da caixa, para que um trecho
// no fim de uma linha não fique escondido de quem aprova.

export interface PanelRow {
  // Coluna da esquerda: número da linha (diff), nome do comando (/help) ou vazio.
  gutter?: string;
  // Cor da coluna da esquerda (padrão: apagada, como os números de linha).
  gutterPaint?: (text: string) => string;
  // "+", "−" ou " " (diff); vazio nas demais.
  marker?: string;
  text: string;
  paint?: (text: string) => string;
  // Ocupa a largura toda, sem a coluna da esquerda nem o marcador (títulos e tabelas).
  span?: boolean;
}

export interface Panel {
  title: string;
  // À direita do título, por exemplo "+1 −1".
  badge?: string;
  rows: PanelRow[];
}

const TAB = "    ";
const MIN_TEXT = 20;

// Quebra pela largura de exibição, sem perder nenhum caractere.
export function wrapByWidth(text: string, width: number): string[] {
  const pieces: string[] = [];
  let current = "";

  for (const char of text) {
    if (displayWidth(current + char) > width && current) {
      pieces.push(current);
      current = "";
    }

    current += char;
  }

  return [...pieces, current];
}

export function formatPanel(panel: Panel, columns: number, sym: Symbols = defaultSymbols): string {
  const border = (text: string) => chalk.gray(text);
  const gutterWidth = Math.max(0, ...panel.rows.map(row => displayWidth(row.gutter ?? "")));
  const hasMarker = panel.rows.some(row => row.marker);
  const lead = (gutterWidth > 0 ? gutterWidth + 1 : 0) + (hasMarker ? 2 : 0);

  const titleWidth = displayWidth(panel.title) + (panel.badge ? displayWidth(panel.badge) + 3 : 0) + 3;
  const contentWidth = Math.max(0, ...panel.rows.map(row => displayWidth(row.text) - (row.span ? lead : 0)));
  const inner = Math.max(
    Math.min(Math.max(lead + contentWidth, titleWidth), Math.max(columns - 4, lead + MIN_TEXT)),
    lead + 1
  );
  const textWidth = inner - lead;

  const badge = panel.badge ? ` ${panel.badge} ` : "";
  const fillTop = Math.max(inner - displayWidth(panel.title) - displayWidth(badge) - 1, 1);
  const top = border(`${sym.topLeft}${sym.horizontal} `) + chalk.bold(panel.title) +
    border(` ${sym.horizontal.repeat(fillTop)}`) + (badge ? chalk.bold(badge) : "") + border(sym.topRight);

  const lines = panel.rows.flatMap(row => {
    const paint = row.paint ?? ((text: string) => text);

    if (row.span) {
      return wrapByWidth(row.text, inner).map(piece =>
        `${border(sym.vertical)} ${paint(piece)}${" ".repeat(Math.max(inner - displayWidth(piece), 0))} ${border(sym.vertical)}`
      );
    }

    return wrapByWidth(row.text, textWidth).map((piece, index) => {
      const gutterText = index === 0 ? row.gutter ?? "" : "";
      const gutter = gutterWidth > 0
        ? row.gutterPaint
          ? row.gutterPaint(gutterText) + " ".repeat(gutterWidth - displayWidth(gutterText) + 1)
          : chalk.dim(gutterText.padStart(gutterWidth)) + " "
        : "";
      const marker = hasMarker ? paint(index === 0 ? row.marker || " " : " ") + " " : "";
      const padding = " ".repeat(Math.max(textWidth - displayWidth(piece), 0));
      return `${border(sym.vertical)} ${gutter}${marker}${paint(piece)}${padding} ${border(sym.vertical)}`;
    });
  });

  const bottom = border(`${sym.bottomLeft}${sym.horizontal.repeat(inner + 2)}${sym.bottomRight}`);
  return [top, ...lines, bottom].join("\n");
}

export interface DiffView {
  rows: PanelRow[];
  added: number;
  removed: number;
}

// Linhas do diff unificado com o número de cada uma (a nova para mantidas e adicionadas, a
// antiga para removidas). O conteúdo vem do modelo: escapes viram texto visível.
export function diffRows(diff: string, sym: Symbols = defaultSymbols): DiffView {
  const rows: PanelRow[] = [];
  let oldLine = 0;
  let newLine = 0;
  let added = 0;
  let removed = 0;
  let hunks = 0;

  for (const raw of diff.split("\n")) {
    if (raw.startsWith("--- ") || raw.startsWith("+++ ")) {
      continue;
    }

    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);

    if (hunk) {
      if (hunks++ > 0) {
        rows.push({ text: sym.ellipsis, paint: chalk.gray });
      }

      oldLine = Number(hunk[1]);
      newLine = Number(hunk[2]);
      continue;
    }

    const text = escapeInvisible(raw.slice(1)).replaceAll("\t", TAB);

    if (raw.startsWith("+")) {
      rows.push({ gutter: String(newLine++), marker: "+", text, paint: chalk.green });
      added++;
    } else if (raw.startsWith("-")) {
      rows.push({ gutter: String(oldLine++), marker: sym.minus, text, paint: chalk.red });
      removed++;
    } else if (raw.startsWith(" ")) {
      rows.push({ gutter: String(newLine++), marker: " ", text, paint: chalk.gray });
      oldLine++;
    } else if (raw) {
      // "(sem alterações)" e afins.
      rows.push({ text: escapeInvisible(raw), paint: chalk.gray });
    }
  }

  return { rows, added, removed };
}

export function diffBadge(view: DiffView, sym: Symbols = defaultSymbols): string {
  return [view.added > 0 ? `+${view.added}` : "", view.removed > 0 ? `${sym.minus}${view.removed}` : ""]
    .filter(Boolean)
    .join(" ") || "sem alterações";
}
