// Caracteres que alteram o que o terminal mostra sem aparecer como texto: controles C0/C1
// (inclui ESC, que inicia sequências ANSI capazes de apagar ou reescrever linhas), espaços e
// marcas de largura zero, marcas de direção bidi (texto exibido invertido), seletores de
// variação, preenchimentos invisíveis (hangul, hífen suave) e as "tags" Unicode
// (U+E0000–E007F), que carregam texto inteiro sem nada aparecer na tela.
const INVISIBLE_CLASS = "\\u0000-\\u0008\\u000b-\\u001f\\u007f-\\u009f\\u00ad\\u034f\\u061c\\u115f\\u1160\\u17b4\\u17b5" +
  "\\u180b-\\u180f\\u200b-\\u200f\\u2028\\u2029\\u202a-\\u202e\\u2060-\\u2064\\u2066-\\u206f\\u3164" +
  "\\ufe00-\\ufe0f\\ufeff\\uffa0\\ufff9-\\ufffb\\u{1d173}-\\u{1d17a}\\u{e0000}-\\u{e007f}\\u{e0100}-\\u{e01ef}";
// Mais as propriedades Unicode inteiras: "Default_Ignorable_Code_Point" (o que o terminal
// não desenha) e "Cf" (formatação), que cobrem também faixas raras e futuras.
const INVISIBLE_ALL = `${INVISIBLE_CLASS}\\p{Default_Ignorable_Code_Point}\\p{Cf}`;
const INVISIBLE = new RegExp(`[${INVISIBLE_ALL}]`, "u");
const INVISIBLE_GLOBAL = new RegExp(`[${INVISIBLE_ALL}]`, "gu");
const ZWJ = "\u200d";
const VS16 = "\ufe0f";
// Emoji, opcionalmente com o seletor ou o tom de pele, logo antes do ZWJ.
const EMOJI_BEFORE_ZWJ = /\p{Extended_Pictographic}(?:\ufe0f|\p{Emoji_Modifier})?$/u;
const EMOJI_JUST_BEFORE = /\p{Extended_Pictographic}$/u;
const EMOJI_AFTER = /^\p{Extended_Pictographic}/u;

// O ZWJ une dois emojis (homem + ZWJ + computador) e um único U+FE0F logo depois de um emoji
// pede a forma colorida (⚠, ❤): nesses lugares exatos, eles são parte do emoji e ficam. Fora
// deles (repetidos, soltos), escondem informação e são tratados como invisíveis.
function partOfEmoji(char: string, whole: string, offset: number): boolean {
  const before = whole.slice(Math.max(0, offset - 4), offset);

  if (char === ZWJ) {
    return EMOJI_BEFORE_ZWJ.test(before) && EMOJI_AFTER.test(whole.slice(offset + 1, offset + 3));
  }

  return char === VS16 && EMOJI_JUST_BEFORE.test(before);
}

// Remove os caracteres invisíveis (para textos que não precisam mostrar que eles existiam,
// como a descrição de uma ferramenta externa enviada ao modelo).
export function stripInvisible(text: string): string {
  return text.replace(INVISIBLE_GLOBAL, (char, offset: number, whole: string) =>
    partOfEmoji(char, whole, offset) ? char : "");
}

export function hasInvisibleChars(text: string): boolean {
  return INVISIBLE.test(stripEmojiParts(text));
}

// O texto sem os ZWJ e U+FE0F que pertencem a emojis, para a checagem acima.
function stripEmojiParts(text: string): string {
  return text.replace(/[\u200d\ufe0f]/g, (char, offset: number, whole: string) =>
    partOfEmoji(char, whole, offset) ? "" : char);
}

// Troca cada caractere invisível por um escape legível (ex.: ESC vira "\x1b"), para que
// conteúdo vindo do modelo ou de arquivos não consiga falsificar o que o usuário aprova.
// Tab e quebra de linha são preservados; CRLF vira LF (só o \r isolado reescreve a linha).
export function escapeInvisible(text: string): string {
  return text.replace(/\r\n/g, "\n").replace(INVISIBLE_GLOBAL, (char, offset: number, whole: string) => {
    if (partOfEmoji(char, whole, offset)) {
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
const SGR = /\x1b\[([0-9;]*)m/g;

// Estilos que não escondem texto: resets, negrito, itálico, sublinhado, piscar, inverso,
// tachado e cores de texto. Saem o texto oculto (8), as cores de fundo e o que não for
// conhecido: com eles, um script mostraria "ok" e esconderia o resto da linha. (Cor de texto
// igual ao fundo do terminal não é detectável: esse limite fica.)
// Sem esmaecido (2), piscante (5, 6) e inverso (7); cores só as cromáticas básicas (31–36 e
// 91–96): preto, branco, cinza e as de 256/RGB podem coincidir com o fundo (inclusive o do tema).
const KEPT_SGR = new Set([0, 1, 3, 4, 9, 21, 22, 23, 24, 25, 27, 28, 29, 39, 49]);

function safeSgr(params: string): string | null {
  if (params === "") {
    return ""; // ESC[m: reset
  }

  const codes = params.split(";").map(Number);
  const kept: number[] = [];

  for (let index = 0; index < codes.length; index++) {
    const code = codes[index];

    // Cor estendida: 38/48;5;n ou 38/48;2;r;g;b. Só a de texto (38) fica.
    if (code === 38 || code === 48) {
      const size = codes[index + 1] === 5 ? 3 : codes[index + 1] === 2 ? 5 : 1;

      index += size - 1;
      continue;
    }

    if (KEPT_SGR.has(code) || (code >= 31 && code <= 36) || (code >= 91 && code <= 96)) {
      kept.push(code);
    }
  }

  return kept.length > 0 ? kept.join(";") : null;
}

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
    const params = safeSgr(match[1]);
    result += escapeInvisible(visible.slice(last, match.index));
    last = match.index + match[0].length;

    if (params !== null) {
      result += `\x1b[${params}m`;
      colored = true;
    }
  }

  result += escapeInvisible(visible.slice(last));
  return colored ? `${result}\x1b[0m` : result;
}
