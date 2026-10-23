// Caracteres que alteram o que o terminal mostra sem aparecer como texto: controles C0/C1
// (inclui ESC, que inicia sequências ANSI capazes de apagar ou reescrever linhas),
// espaços de largura zero e marcas de direção bidi (texto exibido invertido).
const INVISIBLE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u2028\u2029\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/;
const INVISIBLE_GLOBAL = new RegExp(INVISIBLE.source, "g");

export function hasInvisibleChars(text: string): boolean {
  return INVISIBLE.test(text);
}

// Troca cada caractere invisível por um escape legível (ex.: ESC vira "\x1b"), para que
// conteúdo vindo do modelo ou de arquivos não consiga falsificar o que o usuário aprova.
// Tab e quebra de linha são preservados; CRLF vira LF (só o \r isolado reescreve a linha).
export function escapeInvisible(text: string): string {
  return text.replace(/\r\n/g, "\n").replace(INVISIBLE_GLOBAL, char => {
    const code = char.codePointAt(0) ?? 0;
    return code < 0x100
      ? `\\x${code.toString(16).padStart(2, "0")}`
      : `\\u${code.toString(16).padStart(4, "0")}`;
  });
}
