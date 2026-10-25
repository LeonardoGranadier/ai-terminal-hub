// As linhas não mudam, só a quebra (CRLF/LF) ou a quebra no fim do arquivo.
export const EOL_ONLY_NOTE = "(muda só o fim de linha: CRLF/LF ou a quebra no fim do arquivo)";

// Diff unificado de um único bloco: suficiente para as edições do agente,
// que substituem um trecho contíguo ou criam um arquivo inteiro.
export function createUnifiedDiff(
  filePath: string,
  before: string | null,
  after: string,
  contextLines = 3
): string {
  const oldLines = before === null ? [] : splitLines(before);
  const newLines = splitLines(after);

  let prefix = 0;
  while (
    prefix < oldLines.length &&
    prefix < newLines.length &&
    oldLines[prefix] === newLines[prefix]
  ) {
    prefix += 1;
  }

  let suffix = 0;
  while (
    suffix < oldLines.length - prefix &&
    suffix < newLines.length - prefix &&
    oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const header = [
    `--- ${before === null ? "/dev/null" : `a/${filePath}`}`,
    `+++ b/${filePath}`
  ];

  if (prefix === oldLines.length && prefix === newLines.length) {
    // As linhas são iguais, mas os bytes podem não ser: a gravação mudaria o arquivo.
    const note = before === null
      ? "(arquivo vazio)"
      : before === after
        ? "(sem alterações)"
        : EOL_ONLY_NOTE;
    return [...header, note].join("\n");
  }

  const start = Math.max(0, prefix - contextLines);
  const oldEnd = Math.min(oldLines.length, oldLines.length - suffix + contextLines);
  const newEnd = Math.min(newLines.length, newLines.length - suffix + contextLines);

  const body = [
    ...oldLines.slice(start, prefix).map(line => ` ${line}`),
    ...oldLines.slice(prefix, oldLines.length - suffix).map(line => `-${line}`),
    ...newLines.slice(prefix, newLines.length - suffix).map(line => `+${line}`),
    ...oldLines.slice(oldLines.length - suffix, oldEnd).map(line => ` ${line}`)
  ];

  const oldCount = oldEnd - start;
  const newCount = newEnd - start;
  const hunk = `@@ -${rangeStart(start, oldCount)},${oldCount} +${rangeStart(start, newCount)},${newCount} @@`;

  return [...header, hunk, ...body].join("\n");
}

function rangeStart(start: number, count: number): number {
  return count === 0 ? start : start + 1;
}

function splitLines(content: string): string[] {
  if (content === "") {
    return [];
  }

  const lines = content.split(/\r?\n/);

  // Quebra de linha final não gera uma linha vazia extra.
  if (lines.at(-1) === "") {
    lines.pop();
  }

  return lines;
}
