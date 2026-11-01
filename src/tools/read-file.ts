import { readFileSync, statSync } from "node:fs";
import {
  assertReadableFile,
  isImage,
  isPdf,
  maxFileBytes
} from "../workspace/file-permissions.js";
import { extractPdfText } from "./read-pdf.js";
import { readImageFile, type ImageFile } from "./read-image.js";
import type { ProjectContext } from "../workspace/project-context.js";

export async function readProjectFile(
  workspace: ProjectContext,
  filePath: string
): Promise<string> {
  const fullPath = workspace.resolveFile(filePath);

  assertReadableFile(fullPath);

  const size = statSync(fullPath).size;

  // PDF: o texto é extraído (o próprio read-pdf aplica o teto do PDF e corta o texto longo).
  if (isPdf(fullPath)) {
    return extractPdfText(fullPath, size);
  }

  // Imagem: só a descrição; quem envia a imagem ao modelo é o read_file do agente.
  if (isImage(fullPath)) {
    return `[Imagem ${readImageFile(fullPath, size).label}]`;
  }

  const limit = maxFileBytes();

  if (size > limit) {
    throw new Error(`Arquivo muito grande. Limite: ${limit / 1000} KB.`);
  }

  return readFileSync(fullPath, "utf8");
}

export function readProjectImage(
  workspace: ProjectContext,
  filePath: string
): ImageFile {
  const fullPath = workspace.resolveFile(filePath);

  assertReadableFile(fullPath);

  return readImageFile(fullPath, statSync(fullPath).size);
}
