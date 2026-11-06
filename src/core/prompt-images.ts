import { statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readImageFile } from "../tools/read-image.js";
import type { ToolImage } from "../providers/types.js";

// Imagens anexadas no prompt: o usuário arrasta o arquivo para o terminal (que cola o caminho)
// ou digita o caminho. Vale nos modos chat e agente.
//
// Só conta como anexo um caminho escrito de forma explícita: absoluto, com ~/, ./, ../,
// file:// ou @ na frente. Um nome solto ("arrume o logo.png") continua texto: no modo agente o
// modelo lê o arquivo com read_file se precisar, e nada sai da máquina sem o usuário pedir.
// Um caminho que não existe também continua texto ("a rota /static/logo.png dá 404").
//
// O caminho pode ficar fora do workspace: quem escolhe o arquivo é o usuário, não o modelo
// (prints costumam estar em ~/Imagens ou /tmp). As demais regras são as do read_file: a
// política "images", o limite MAX_IMAGE_BYTES e o formato conferido pelos bytes.

export const MAX_PROMPT_IMAGES = 5;

export interface PromptImage {
  image: ToolImage;
  name: string;
  // "PNG, 240 KB"
  label: string;
}

export interface PromptWithImages {
  // O texto com cada caminho trocado por "[imagem 1: nome.png]".
  text: string;
  images: PromptImage[];
}

const IMAGE_EXTENSION = /\.(png|jpe?g|webp)$/i;

// Entre aspas simples ou duplas (como o GNOME Terminal cola um arquivo arrastado), ou uma
// sequência sem espaços em que "\ " é um espaço escapado (como o iTerm e o Konsole colam).
const TOKEN = /'([^'\n]+)'|"([^"\n]+)"|((?:\\.|[^\s'"])+)/g;

const TRAILING_PUNCTUATION = /[.,;:!?)\]]+$/;

export function extractPromptImages(prompt: string, cwd = process.cwd()): PromptWithImages {
  const images: PromptImage[] = [];
  let text = "";
  let last = 0;

  for (const match of prompt.matchAll(TOKEN)) {
    const quoted = match[1] ?? match[2];
    let raw = quoted ?? match[3].replace(/\\(.)/g, "$1");
    let trailing = "";

    if (quoted === undefined) {
      trailing = TRAILING_PUNCTUATION.exec(raw)?.[0] ?? "";
      raw = raw.slice(0, raw.length - trailing.length);
    }

    const path = explicitPath(raw, cwd);

    if (!path || !IMAGE_EXTENSION.test(path) || !isFile(path)) {
      continue;
    }

    if (images.length >= MAX_PROMPT_IMAGES) {
      throw new Error(`Anexe no máximo ${MAX_PROMPT_IMAGES} imagens por mensagem.`);
    }

    const name = basename(path);
    let file;

    try {
      file = readImageFile(path, statSync(path).size);
    } catch (error) {
      throw new Error(`${name}: ${error instanceof Error ? error.message : String(error)}`);
    }

    images.push({ image: file.image, name, label: file.label });
    text += `${prompt.slice(last, match.index)}[imagem ${images.length}: ${name}]${trailing}`;
    last = match.index + match[0].length;
  }

  return { text: images.length > 0 ? text + prompt.slice(last) : prompt, images };
}

function explicitPath(raw: string, cwd: string): string | null {
  const value = raw.startsWith("@") ? raw.slice(1) : raw;

  if (value.startsWith("file://")) {
    try {
      return fileURLToPath(value);
    } catch {
      return null;
    }
  }

  if (value === "~" || value.startsWith("~/")) {
    return resolve(homedir(), value.slice(2));
  }

  if (isAbsolute(value)) {
    return value;
  }

  if (value.startsWith("./") || value.startsWith("../") || (raw.startsWith("@") && value.length > 0)) {
    return resolve(cwd, value);
  }

  return null;
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}
