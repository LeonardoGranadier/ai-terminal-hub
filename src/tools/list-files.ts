import { readdirSync } from "node:fs";
import { join } from "node:path";
import { isIgnoredName } from "../workspace/ignore-rules.js";
import type { ProjectContext } from "../workspace/project-context.js";
import { loadSettings } from "../config/settings.js";

export function listProjectFiles(
  workspace: ProjectContext,
  maxFiles = loadSettings().maxListFiles
): string[] {
  const results: string[] = [];

  function walk(directory: string): void {
    if (results.length >= maxFiles) {
      return;
    }

    const entries = readdirSync(directory, {
      withFileTypes: true
    });

    for (const entry of entries) {
      if (results.length >= maxFiles) {
        break;
      }

      if (isIgnoredName(entry.name)) {
        continue;
      }

      if (entry.isSymbolicLink()) {
        continue;
      }

      const fullPath = join(directory, entry.name);

      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile()) {
        results.push(workspace.relativePath(fullPath));
      }
    }
  }

  walk(workspace.root);

  return results;
}
