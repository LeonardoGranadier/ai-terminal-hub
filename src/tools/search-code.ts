import { readFileSync } from "node:fs";
import { join } from "node:path";
import { listProjectFiles } from "./list-files.js";
import { assertReadableFile } from "../workspace/file-permissions.js";
import type { ProjectContext } from "../workspace/project-context.js";

export interface SearchHit {
  file: string;
  line: number;
  text: string;
}

export function searchProjectCode(
  workspace: ProjectContext,
  query: string,
  maxHits = 50
): SearchHit[] {
  const pattern = query.trim();

  if (!pattern) {
    throw new Error("Informe um termo de busca.");
  }

  const hits: SearchHit[] = [];
  const files = listProjectFiles(workspace, 2000);

  for (const file of files) {
    if (hits.length >= maxHits) {
      break;
    }

    try {
      assertReadableFile(file);
      const content = readFileSync(join(workspace.root, file), "utf8");
      const lines = content.split(/\r?\n/);

      lines.forEach((text, index) => {
        if (hits.length >= maxHits) {
          return;
        }

        if (text.toLowerCase().includes(pattern.toLowerCase())) {
          hits.push({
            file,
            line: index + 1,
            text: text.trim()
          });
        }
      });
    } catch {
      continue;
    }
  }

  return hits;
}
