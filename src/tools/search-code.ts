import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { listProjectFiles } from "./list-files.js";
import { redactSecrets } from "../core/secret-scan.js";
import { assertReadableFile, maxFileBytes } from "../workspace/file-permissions.js";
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
  const limit = maxFileBytes();

  for (const file of files) {
    if (hits.length >= maxHits) {
      break;
    }

    try {
      assertReadableFile(file);
      const fullPath = join(workspace.root, file);

      // Mesmo limite do read_file: arquivos gerados ou minificados enormes ficam de fora.
      if (statSync(fullPath).size > limit) {
        continue;
      }

      const content = readFileSync(fullPath, "utf8");
      const lines = content.split(/\r?\n/);

      lines.forEach((text, index) => {
        if (hits.length >= maxHits) {
          return;
        }

        if (text.toLowerCase().includes(pattern.toLowerCase())) {
          hits.push({
            file,
            line: index + 1,
            text: excerpt(text, pattern)
          });
        }
      });
    } catch {
      continue;
    }
  }

  return hits;
}

const MAX_HIT_CHARS = 300;

// Linhas longas (código minificado) viram um trecho em volta da ocorrência. Os segredos são
// omitidos na linha inteira antes do corte: uma chave cortada ao meio não seria reconhecida.
export function excerpt(text: string, pattern: string): string {
  if (text.length <= MAX_HIT_CHARS) {
    return text.trim();
  }

  const safe = redactSecrets(text).text;
  const at = Math.max(0, safe.toLowerCase().indexOf(pattern.toLowerCase()));
  const margin = Math.max(0, Math.floor((MAX_HIT_CHARS - pattern.length) / 2));
  const start = Math.max(0, at - margin);
  const end = Math.min(safe.length, at + pattern.length + margin);

  return `${start > 0 ? "…" : ""}${safe.slice(start, end).trim()}${end < safe.length ? "…" : ""}`;
}
