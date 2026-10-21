import { readFileSync, statSync } from "node:fs";
import {
  assertReadableFile,
  maxFileBytes
} from "../workspace/file-permissions.js";
import type { ProjectContext } from "../workspace/project-context.js";

export function readProjectFile(
  workspace: ProjectContext,
  filePath: string
): string {
  const fullPath = workspace.resolveFile(filePath);

  assertReadableFile(fullPath);

  const size = statSync(fullPath).size;

  const limit = maxFileBytes();

  if (size > limit) {
    throw new Error(`Arquivo muito grande. Limite: ${limit / 1000} KB.`);
  }

  return readFileSync(fullPath, "utf8");
}
