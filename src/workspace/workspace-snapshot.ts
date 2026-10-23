import { statSync } from "node:fs";
import { join } from "node:path";
import { listProjectFiles } from "../tools/list-files.js";
import type { ProjectContext } from "./project-context.js";

// Retrato leve do workspace (tamanho e mtime de cada arquivo) para descobrir o que um
// comando alterou. Segue as mesmas regras do list_files: dependências, builds, .env
// e symlinks ficam de fora.

export type FileChangeKind = "added" | "modified" | "removed";

export interface FileChange {
  path: string;
  kind: FileChangeKind;
}

export interface WorkspaceSnapshot {
  files: Map<string, string>;
  // false quando o limite de arquivos foi atingido: mudanças além dele não são vistas.
  complete: boolean;
}

export const SNAPSHOT_MAX_FILES = 5_000;

export function takeSnapshot(
  workspace: ProjectContext,
  maxFiles = SNAPSHOT_MAX_FILES
): WorkspaceSnapshot {
  const paths = listProjectFiles(workspace, maxFiles + 1);
  const files = new Map<string, string>();

  for (const path of paths.slice(0, maxFiles)) {
    try {
      const stat = statSync(join(workspace.root, path));
      files.set(path, `${stat.size}:${stat.mtimeMs}`);
    } catch {
      // Removido entre a listagem e o stat.
    }
  }

  return { files, complete: paths.length <= maxFiles };
}

export function diffSnapshots(before: WorkspaceSnapshot, after: WorkspaceSnapshot): FileChange[] {
  const changes: FileChange[] = [];

  for (const [path, signature] of after.files) {
    const previous = before.files.get(path);

    if (previous === undefined) {
      changes.push({ path, kind: "added" });
    } else if (previous !== signature) {
      changes.push({ path, kind: "modified" });
    }
  }

  for (const path of before.files.keys()) {
    if (!after.files.has(path)) {
      changes.push({ path, kind: "removed" });
    }
  }

  return changes.sort((a, b) => a.path.localeCompare(b.path));
}

// Efeito líquido de duas mudanças seguidas no mesmo arquivo (null: voltou a não existir).
export function mergeChangeKind(previous: FileChangeKind, next: FileChangeKind): FileChangeKind | null {
  if (previous === "added") {
    return next === "removed" ? null : "added";
  }

  if (previous === "removed") {
    return next === "added" ? "modified" : next;
  }

  return next;
}

export const CHANGE_LABELS: Record<FileChangeKind, string> = {
  added: "criado",
  modified: "modificado",
  removed: "removido"
};
