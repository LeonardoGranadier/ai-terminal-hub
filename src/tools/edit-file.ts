import { readFileSync, writeFileSync } from "node:fs";
import { assertWritableFile } from "../workspace/file-permissions.js";
import type { ProjectContext } from "../workspace/project-context.js";

export function writeProjectFile(
  workspace: ProjectContext,
  filePath: string,
  content: string
): string {
  const fullPath = workspace.resolveWritable(filePath);

  assertWritableFile(fullPath);
  writeFileSync(fullPath, content, "utf8");

  return workspace.relativePath(fullPath);
}

export function replaceInProjectFile(
  workspace: ProjectContext,
  filePath: string,
  search: string,
  replacement: string
): string {
  const fullPath = workspace.resolveFile(filePath);

  assertWritableFile(fullPath);

  const current = readFileSync(fullPath, "utf8");

  if (!current.includes(search)) {
    throw new Error("Trecho original não encontrado no arquivo.");
  }

  writeFileSync(fullPath, current.replace(search, replacement), "utf8");

  return workspace.relativePath(fullPath);
}
