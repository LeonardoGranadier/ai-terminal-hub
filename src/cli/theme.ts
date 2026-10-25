import chalk from "chalk";
import { displayWidth } from "./input-reflow.js";

// Elementos visuais da interface: símbolos, caixas e a linha de status. Só formatação:
// textos vindos de fora (arquivos, modelo, git) devem chegar aqui já escapados.

// Terminais sem as fontes de desenho de caixa (console antigo do Windows, TERM=dumb), ou
// quem preferir: AI_HUB_ASCII=1. AI_HUB_ASCII=0 força o Unicode (terminal moderno que a
// detecção não reconhece, e os testes, que não dependem do terminal onde rodam).
export function prefersAscii(env: NodeJS.ProcessEnv = process.env, platform = process.platform): boolean {
  if (env.AI_HUB_ASCII === "0") {
    return false;
  }

  if (env.AI_HUB_ASCII === "1" || env.TERM === "dumb") {
    return true;
  }

  return platform === "win32" && !env.WT_SESSION && env.TERM_PROGRAM !== "vscode";
}

export interface Symbols {
  topLeft: string;
  topRight: string;
  bottomLeft: string;
  bottomRight: string;
  horizontal: string;
  vertical: string;
  separator: string;
  ellipsis: string;
  prompt: string;
  minus: string;
}

const UNICODE: Symbols = {
  topLeft: "╭",
  topRight: "╮",
  bottomLeft: "╰",
  bottomRight: "╯",
  horizontal: "─",
  vertical: "│",
  separator: "·",
  ellipsis: "…",
  prompt: "❯",
  minus: "−"
};

const ASCII: Symbols = {
  topLeft: "+",
  topRight: "+",
  bottomLeft: "+",
  bottomRight: "+",
  horizontal: "-",
  vertical: "|",
  separator: "-",
  ellipsis: "...",
  prompt: ">",
  minus: "-"
};

export function symbolsFor(ascii: boolean): Symbols {
  return ascii ? ASCII : UNICODE;
}

export const asciiMode = prefersAscii();
export const symbols = symbolsFor(asciiMode);

// Corta pelo número de colunas exibidas (acentos, CJK e emoji), não pelo de caracteres.
export function truncate(text: string, width: number, sym: Symbols = symbols): string {
  if (displayWidth(text) <= width) {
    return text;
  }

  const room = width - displayWidth(sym.ellipsis);
  let result = "";

  for (const char of text) {
    if (displayWidth(result + char) > room) {
      break;
    }

    result += char;
  }

  return room > 0 ? result + sym.ellipsis : sym.ellipsis.slice(0, Math.max(width, 0));
}

// Corta o começo, para caminhos: o fim ("…/projetos/loja") é o que identifica a pasta.
export function truncateStart(text: string, width: number, sym: Symbols = symbols): string {
  if (displayWidth(text) <= width) {
    return text;
  }

  const room = width - displayWidth(sym.ellipsis);
  let result = "";

  for (const char of [...text].reverse()) {
    if (displayWidth(char + result) > room) {
      break;
    }

    result = char + result;
  }

  return room > 0 ? sym.ellipsis + result : sym.ellipsis.slice(0, Math.max(width, 0));
}

export interface BoxOptions {
  title?: string;
  // Largura do terminal: a caixa nunca passa dela.
  columns: number;
  // Cor de cada linha, aplicada depois do corte e do alinhamento (que contam colunas sem cor).
  paint?: (line: string, index: number) => string;
  sym?: Symbols;
}

// Caixa do tamanho do conteúdo, com as linhas longas cortadas na largura do terminal.
export function box(lines: string[], options: BoxOptions): string {
  const sym = options.sym ?? symbols;
  const paint = options.paint ?? ((line: string) => line);
  const border = (text: string) => chalk.gray(text);
  const maxInner = Math.max(options.columns - 4, 10);
  const title = options.title ? truncate(options.title, maxInner - 2, sym) : "";
  const inner = Math.min(
    maxInner,
    Math.max(...lines.map(displayWidth), title ? displayWidth(title) + 2 : 0)
  );

  const top = title
    ? border(`${sym.topLeft}${sym.horizontal} `) + chalk.bold(title) +
      border(` ${sym.horizontal.repeat(Math.max(inner - displayWidth(title) - 1, 0))}${sym.topRight}`)
    : border(`${sym.topLeft}${sym.horizontal.repeat(inner + 2)}${sym.topRight}`);

  const body = lines.map((line, index) => {
    const cut = truncate(line, inner, sym);
    const padding = " ".repeat(inner - displayWidth(cut));
    return `${border(sym.vertical)} ${paint(cut, index)}${padding} ${border(sym.vertical)}`;
  });

  return [
    top,
    ...body,
    border(`${sym.bottomLeft}${sym.horizontal.repeat(inner + 2)}${sym.bottomRight}`)
  ].join("\n");
}

const ANSI_TOKEN = /\x1b\[[0-9;]*m|[\s\S]/gu;
const visibleWidth = (text: string) => displayWidth(text.replace(/\x1b\[[0-9;]*m/g, ""));

// Quebra um texto já colorido por palavras, sem cortar sequências de cor. As linhas seguintes
// começam com `hanging` (recuo de lista, barra do bloco de código). Uma cor aberta continua na
// linha de baixo, como no terminal.
export function wrapStyled(text: string, width: number, hanging = ""): string[] {
  if (visibleWidth(text) <= width) {
    return [text];
  }

  const room = Math.max(width - visibleWidth(hanging), 8);
  const lines: string[] = [];
  let current = "";
  let currentWidth = 0;
  let limit = width;

  const push = () => {
    lines.push(current.trimEnd());
    current = hanging;
    currentWidth = visibleWidth(hanging);
    limit = width;
  };

  for (const word of text.split(/(?<=\S)(?= )|(?<= )(?=\S)/)) {
    const wordWidth = visibleWidth(word);

    if (currentWidth + wordWidth <= limit) {
      current += word;
      currentWidth += wordWidth;
      continue;
    }

    if (!word.trim()) {
      push();
      continue;
    }

    if (currentWidth > visibleWidth(hanging)) {
      push();
    }

    // Palavra maior que a linha: quebra por caracteres, sem cortar sequências de cor.
    for (const token of word.match(ANSI_TOKEN) ?? []) {
      const tokenWidth = token.startsWith("\x1b") ? 0 : displayWidth(token);

      if (currentWidth + tokenWidth > Math.max(limit, room) && currentWidth > visibleWidth(hanging)) {
        push();
      }

      current += token;
      currentWidth += tokenWidth;
    }
  }

  if (current.trim()) {
    lines.push(current.trimEnd());
  }

  return lines;
}

// Linha de status: um traço na largura do terminal e as informações separadas por "·".
export function statusLine(parts: string[], columns: number, sym: Symbols = symbols): string {
  const visible = parts.filter(Boolean);
  // Quebra por palavras, com a continuação alinhada, em vez de deixar o terminal quebrar.
  const text = wrapStyled(` ${visible.join(` ${sym.separator} `)}`, Math.max(columns, 20), " ");
  return [
    chalk.gray(sym.horizontal.repeat(Math.max(columns, 10))),
    ...text.map(line => chalk.gray(line))
  ].join("\n");
}

// "1 etapa", "3 etapas".
export function plural(count: number, singular: string, pluralForm = `${singular}s`): string {
  return `${count.toLocaleString("pt-BR")} ${count === 1 ? singular : pluralForm}`;
}
