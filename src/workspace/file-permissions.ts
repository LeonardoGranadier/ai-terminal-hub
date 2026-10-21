import { basename } from "node:path";

const blockedNames = new Set([
  ".env",
  ".env.local",
  ".env.production",
  ".env.development",
  ".npmrc",
  "id_rsa",
  "id_ed25519"
]);

const allowedExtensions = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".json",
  ".css",
  ".scss",
  ".html",
  ".md",
  ".py",
  ".java",
  ".sql",
  ".yml",
  ".yaml",
  ".vue",
  ".svelte"
]);

export const MAX_FILE_BYTES = 100_000;

export function isSensitiveFile(filePath: string): boolean {
  const name = basename(filePath).toLowerCase();
  return blockedNames.has(name) || name.startsWith(".env.");
}

export function isAllowedExtension(filePath: string): boolean {
  const name = basename(filePath).toLowerCase();
  const extension = name.slice(name.lastIndexOf("."));
  return allowedExtensions.has(extension);
}

export function assertReadableFile(filePath: string): void {
  if (isSensitiveFile(filePath)) {
    throw new Error("Leitura de arquivo sensível bloqueada.");
  }

  if (!isAllowedExtension(filePath)) {
    throw new Error("Tipo de arquivo não permitido nesta versão.");
  }
}

export function assertWritableFile(filePath: string): void {
  if (isSensitiveFile(filePath)) {
    throw new Error("Escrita em arquivo sensível bloqueada.");
  }

  if (!isAllowedExtension(filePath)) {
    throw new Error("Tipo de arquivo não permitido nesta versão.");
  }
}
