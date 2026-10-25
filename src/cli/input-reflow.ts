// Redesenha a mensagem enviada com recuo nas linhas seguintes, alinhadas após o prompt:
//
//   ❯ Quero que você encontre o botão de login
//     e mude a cor dele para azul.
//
// O readline continua editando a linha normalmente; o redesenho ocorre só após o Enter.

const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g;

// Faixas de caracteres que ocupam duas colunas (CJK, emoji) e marcas combinantes (zero).
const WIDE = /[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦\u{1F300}-\u{1FAFF}\u{20000}-\u{3FFFD}]/u;
const COMBINING = /[\u0300-\u036f\u200b-\u200f\ufe00-\ufe0f]/;

export function displayWidth(text: string): number {
  let width = 0;

  for (const char of text.replace(ANSI, "")) {
    if (COMBINING.test(char)) {
      continue;
    }

    width += WIDE.test(char) ? 2 : 1;
  }

  return width;
}

// Linhas de terminal ocupadas por um texto de `width` colunas (quebra automática do terminal).
export function rowsOccupied(width: number, columns: number): number {
  return width <= 0 ? 1 : Math.floor((width - 1) / columns) + 1;
}

// Quebra por palavras; palavras maiores que a linha são divididas.
export function wrapWithHangingIndent(text: string, indent: number, columns: number): string[] {
  const available = Math.max(10, columns - indent);
  const lines: string[] = [];
  let current = "";

  const push = () => {
    lines.push(current);
    current = "";
  };

  for (const word of text.split(/ +/).filter(Boolean)) {
    let rest = word;

    while (displayWidth(rest) > available) {
      if (current) {
        push();
      }

      const chars = [...rest];
      let piece = "";

      while (chars.length > 0 && displayWidth(piece + chars[0]) <= available) {
        piece += chars.shift();
      }

      lines.push(piece);
      rest = chars.join("");
    }

    if (!rest) {
      continue;
    }

    const candidate = current ? `${current} ${rest}` : rest;

    if (displayWidth(candidate) <= available) {
      current = candidate;
    } else {
      push();
      current = rest;
    }
  }

  if (current || lines.length === 0) {
    push();
  }

  return lines;
}

interface Output {
  isTTY?: boolean;
  columns?: number;
  rows?: number;
  write(chunk: string): boolean;
}

// Substitui as linhas que o terminal usou para a entrada pela versão com recuo.
// Não faz nada fora de TTY, se a mensagem coube numa linha ou se não cabe na tela.
export function reflowSubmittedLine(
  out: Output,
  styledPrompt: string,
  line: string
): void {
  const columns = out.columns ?? 0;

  if (!out.isTTY || columns <= 0) {
    return;
  }

  const promptWidth = displayWidth(styledPrompt);
  const used = rowsOccupied(promptWidth + displayWidth(line), columns);

  if (used <= 1 || used >= (out.rows ?? 24)) {
    return;
  }

  const wrapped = wrapWithHangingIndent(line.trim(), promptWidth, columns);
  const indent = " ".repeat(promptWidth);
  const body = wrapped.map((part, index) => (index === 0 ? part : `${indent}${part}`)).join("\n");

  // Sobe até o início da entrada, limpa até o fim da tela e reescreve.
  out.write(`\x1b[${used}F\x1b[0J${styledPrompt}${body}\n`);
}
