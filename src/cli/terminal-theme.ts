import chalk from "chalk";

// Fundo no tom da interface enquanto a CLI está aberta. Dois mecanismos, porque os terminais
// diferem:
// - OSC 11 troca a cor de fundo da janela (iTerm2, kitty, Windows Terminal, xterm). O GNOME
//   Terminal (VTE) e outros ignoram a troca.
// - Pintura pela própria CLI, que funciona em todos: a cor de fundo do tema fica ativa e todo
//   "volta ao fundo padrão" da saída (\x1b[0m, \x1b[49m) passa a voltar para ela. Como o
//   terminal preenche com a cor ativa ao apagar e ao rolar a tela, a janela inteira fica nela.
// Ao sair, as cores padrão e a cor do perfil voltam. AI_HUB_TERMINAL_BG=0 desliga.

export const TERMINAL_BG = "#1e1e2e";

const SET_WINDOW_BACKGROUND = (hex: string) => `\x1b]11;${hex}\x07`;
const RESET_WINDOW_BACKGROUND = "\x1b]111\x07";
const RESET = "\x1b[0m";
const DEFAULT_BACKGROUND = "\x1b[49m";
const CLEAR_BELOW = "\x1b[0J";

export interface ThemeOutput {
  write(...args: never[]): unknown;
  isTTY?: boolean;
}

// Fundo ativo na cor do tema (24 bits, ou a mais próxima em 256 cores).
export function backgroundCode(hex: string): string {
  const [r, g, b] = [1, 3, 5].map(index => parseInt(hex.slice(index, index + 2), 16));
  return chalk.level >= 3 ? `\x1b[48;2;${r};${g};${b}m` : "\x1b[48;5;235m";
}

// Troca, no texto escrito, cada volta ao fundo padrão por uma volta ao fundo do tema.
export function keepBackground(text: string, background: string): string {
  return text
    .replaceAll(RESET, RESET + background)
    .replaceAll(DEFAULT_BACKGROUND, background);
}

export function wantsTerminalBackground(out: { isTTY?: boolean }, ascii: boolean, env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(out.isTTY) && chalk.level > 0 && !ascii && env.AI_HUB_TERMINAL_BG !== "0";
}

type Write = (chunk: unknown, ...rest: unknown[]) => boolean;

// Liga o fundo do tema na saída e devolve a função que o desliga (idempotente). Depois disso,
// a tela precisa ser limpa (ou rolada) para ficar toda na cor.
export function applyTerminalBackground(
  out: { write: Write },
  onExit: (handler: () => void) => void
): () => void {
  const background = backgroundCode(TERMINAL_BG);
  const original = out.write;
  let restored = false;

  out.write = ((chunk: unknown, ...rest: unknown[]) =>
    original.call(out, typeof chunk === "string" ? keepBackground(chunk, background) : chunk, ...rest)) as Write;

  original.call(out, SET_WINDOW_BACKGROUND(TERMINAL_BG) + background);

  const restore = () => {
    if (restored) {
      return;
    }

    restored = true;
    out.write = original;
    // O que está abaixo do cursor volta à cor do perfil; o histórico fica como foi desenhado.
    original.call(out, `${RESET}${CLEAR_BELOW}${RESET_WINDOW_BACKGROUND}`);
  };

  onExit(restore);
  return restore;
}

// Saídas do processo: fim normal e process.exit (inclusive o Ctrl+C forçado e os sinais de
// encerramento, que exitOnSignals transforma em process.exit).
export function onProcessExit(handler: () => void): void {
  process.once("exit", handler);
}

// Fechar a janela do terminal (SIGHUP) ou um SIGTERM viram uma saída normal, que roda as
// limpezas do evento "exit" (fundo do terminal, servidores MCP). Sem isto, o processo morre
// sem elas, e os servidores MCP (em grupo de processos próprio) ficariam rodando.
export function exitOnSignals(): void {
  for (const [signal, code] of [["SIGTERM", 15], ["SIGHUP", 1]] as const) {
    process.once(signal, () => process.exit(128 + code));
  }
}
