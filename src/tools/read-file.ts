import { readFileSync, statSync } from "node:fs";
import {
  assertReadableFile,
  MAX_FILE_BYTES
} from "../workspace/file-permissions.js";
import type { ProjectContext } from "../workspace/project-context.js";

export function readProjectFile(
  workspace: ProjectContext,
  filePath: string
): string {
  const fullPath = workspace.resolveFile(filePath);

  assertReadableFile(fullPath);

  const size = statSync(fullPath).size;

  if (size > MAX_FILE_BYTES) {
    throw new Error(`Arquivo muito grande. Limite: ${MAX_FILE_BYTES / 1000} KB.`);
  }

  return readFileSync(fullPath, "utf8");
}
