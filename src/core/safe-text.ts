// Caracteres que alteram o que o terminal mostra sem aparecer como texto: controles C0/C1
// (inclui ESC, que inicia sequências ANSI capazes de apagar ou reescrever linhas), espaços e
// marcas de largura zero, marcas de direção bidi (texto exibido invertido), seletores de
// variação, preenchimentos invisíveis (hangul, hífen suave) e as "tags" Unicode
// (U+E0000–E007F), que carregam texto inteiro sem nada aparecer na tela.
const INVISIBLE_CLASS = "\\u0000-\\u0008\\u000b-\\u001f\\u007f-\\u009f\\u00ad\\u034f\\u061c\\u115f\\u1160\\u17b4\\u17b5" +
  "\\u180b-\\u180f\\u200b-\\u200f\\u2028\\u2029\\u202a-\\u202e\\u2060-\\u2064\\u2066-\\u206f\\u3164" +
  "\\ufe00-\\ufe0f\\ufeff\\uffa0\\ufff9-\\ufffb\\u{1d173}-\\u{1d17a}\\u{e0000}-\\u{e007f}\\u{e0100}-\\u{e01ef}";
const INVISIBLE = new RegExp(`[${INVISIBLE_CLASS}]`, "u");
const INVISIBLE_GLOBAL = new RegExp(`[${INVISIBLE_CLASS}]`, "gu");
const EMOJI_BEFORE = /\p{Extended_Pictographic}(?:\ufe0f|\p{Emoji_Modifier})?$/u;

// O ZWJ une emojis compostos (homem + ZWJ + computador) e o U+FE0F pede a forma colorida
// (⚠, ❤): logo depois de um emoji, eles são parte dele e ficam.
function partOfEmoji(char: string, before: string): boolean {
  return (char === "\u200d" || char === "\ufe0f") && EMOJI_BEFORE.test(before);
}

// Remove os caracteres invisíveis (para textos que não precisam mostrar que eles existiam,
// como a descrição de uma ferramenta externa enviada ao modelo).
export function stripInvisible(text: string): string {
  return text.replace(INVISIBLE_GLOBAL, (char, offset: number, whole: string) =>
    partOfEmoji(char, whole.slice(Math.max(0, offset - 3), offset)) ? char : "");
}

export function hasInvisibleChars(text: string): boolean {
  return INVISIBLE.test(stripEmojiParts(text));
}

// O texto sem os ZWJ e U+FE0F que pertencem a emojis, para a checagem acima.
function stripEmojiParts(text: string): string {
  return text.replace(/[\u200d\ufe0f]/g, (char, offset: number, whole: string) =>
    partOfEmoji(char, whole.slice(Math.max(0, offset - 3), offset)) ? "" : char);
}

// Troca cada caractere invisível por um escape legível (ex.: ESC vira "\x1b"), para que
// conteúdo vindo do modelo ou de arquivos não consiga falsificar o que o usuário aprova.
// Tab e quebra de linha são preservados; CRLF vira LF (só o \r isolado reescreve a linha).
export function escapeInvisible(text: string): string {
  return text.replace(/\r\n/g, "\n").replace(INVISIBLE_GLOBAL, (char, offset: number, whole: string) => {
    if (partOfEmoji(char, whole.slice(Math.max(0, offset - 3), offset))) {
      return char;
    }

    const code = char.codePointAt(0) ?? 0;
    return code < 0x100
      ? `\\x${code.toString(16).padStart(2, "0")}`
      : code > 0xffff
        ? `\\u{${code.toString(16)}}`
        : `\\u${code.toString(16).padStart(4, "0")}`;
  });
}

// Cores (SGR: ESC[...m) são as únicas sequências mantidas na saída de comandos.
const SGR = /\x1b\[[0-9;]*m/g;

// Uma linha da saída de um comando, para exibir depois de um prefixo nosso:
// - "\r" isolado (barras de progresso) mantém só o que o terminal mostraria por último;
// - cores são mantidas, e o reset no fim impede que um estilo (ex.: ESC[8m, texto oculto)
//   continue valendo para o que a CLI imprime depois, como a próxima aprovação;
// - qualquer outra sequência (mover cursor, apagar tela) aparece como texto.
export function sanitizeOutputLine(line: string): string {
  const visible = line.replace(/\r+$/, "").split("\r").pop() ?? "";
  let result = "";
  let last = 0;
  let colored = false;

  for (const match of visible.matchAll(SGR)) {
    result += escapeInvisible(visible.slice(last, match.index)) + match[0];
    last = match.index + match[0].length;
    colored = true;
  }

  result += escapeInvisible(visible.slice(last));
  return colored ? `${result}\x1b[0m` : result;
}
