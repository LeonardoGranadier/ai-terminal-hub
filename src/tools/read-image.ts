import { readFileSync } from "node:fs";
import { loadSettings } from "../config/settings.js";
import { getPolicy } from "../config/policy.js";
import type { ToolImage } from "../providers/types.js";

// Lê uma imagem do workspace para enviar ao modelo. Ela vai inteira ao provedor: o filtro de
// segredos só enxerga texto, então um print com uma senha passa. A empresa desliga a leitura
// com "images": false na política. O formato é conferido pelos bytes iniciais, não pela
// extensão: um arquivo qualquer renomeado para .png não sai da máquina.

export interface ImageFile {
  image: ToolImage;
  // Descrição curta para o modelo e para a tela ("PNG, 240 KB").
  label: string;
}

const FORMAT_LABELS: Record<ToolImage["mimeType"], string> = {
  "image/png": "PNG",
  "image/jpeg": "JPEG",
  "image/webp": "WebP"
};

export function detectImageType(data: Uint8Array): ToolImage["mimeType"] | null {
  const starts = (bytes: number[], offset = 0) =>
    data.length >= offset + bytes.length && bytes.every((byte, index) => data[offset + index] === byte);

  if (starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return "image/png";
  }

  if (starts([0xff, 0xd8, 0xff])) {
    return "image/jpeg";
  }

  // "RIFF" + tamanho (4 bytes) + "WEBP".
  if (starts([0x52, 0x49, 0x46, 0x46]) && starts([0x57, 0x45, 0x42, 0x50], 8)) {
    return "image/webp";
  }

  return null;
}

export function formatSize(bytes: number): string {
  return bytes >= 1_000_000 ? `${(bytes / 1_000_000).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1000))} KB`;
}

export function describeImage(mimeType: ToolImage["mimeType"], bytes: number): string {
  return `${FORMAT_LABELS[mimeType]}, ${formatSize(bytes)}`;
}

export function assertImagesAllowed(): void {
  if (!getPolicy().images) {
    throw new Error("Leitura de imagens desligada pela política da empresa (images: false).");
  }
}

export function readImageFile(fullPath: string, fileSize: number): ImageFile {
  assertImagesAllowed();

  const limit = loadSettings().maxImageBytes;

  if (fileSize > limit) {
    throw new Error(`Imagem muito grande para enviar ao modelo (${formatSize(fileSize)}). Limite: ${formatSize(limit)} (MAX_IMAGE_BYTES). Reduza a imagem e tente de novo.`);
  }

  const data = readFileSync(fullPath);
  const mimeType = detectImageType(data);

  if (!mimeType) {
    throw new Error("O arquivo não é uma imagem PNG, JPEG ou WebP válida (o conteúdo não confere com a extensão).");
  }

  return {
    image: { mimeType, data: data.toString("base64") },
    label: describeImage(mimeType, data.length)
  };
}
