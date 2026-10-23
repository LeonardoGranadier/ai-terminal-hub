import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { listProjectFiles } from "../tools/list-files.js";
import { isAllowedExtension, isSensitiveFile, maxFileBytes } from "./file-permissions.js";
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

// Mudança de um comando com o conteúdo para o /undo. before/after null: o arquivo não
// existia antes / deixou de existir. undoable false: sem cópia (binário, sensível, grande
// demais ou além do orçamento), então o /undo não reverte.
export interface CommandChange extends FileChange {
  undoable: boolean;
  before: string | null;
  after: string | null;
}

// Total guardado em memória antes de cada comando.
export const UNDO_CAPTURE_BYTES = 20_000_000;

// Mesmas regras do edit_file: só texto conhecido, nada sensível, até MAX_FILE_BYTES.
export function readUndoableContent(workspace: ProjectContext, path: string): string | undefined {
  if (isSensitiveFile(path) || !isAllowedExtension(path)) {
    return undefined;
  }

  try {
    const fullPath = join(workspace.root, path);
    return statSync(fullPath).size <= maxFileBytes() ? readFileSync(fullPath, "utf8") : undefined;
  } catch {
    return undefined;
  }
}

// Conteúdo dos arquivos do retrato, para reverter o que o comando alterar.
export function captureContents(
  workspace: ProjectContext,
  snapshot: WorkspaceSnapshot,
  budget = UNDO_CAPTURE_BYTES
): Map<string, string> {
  const contents = new Map<string, string>();
  let used = 0;

  for (const path of snapshot.files.keys()) {
    const content = readUndoableContent(workspace, path);

    if (content === undefined) {
      continue;
    }

    used += Buffer.byteLength(content, "utf8");

    if (used > budget) {
      break;
    }

    contents.set(path, content);
  }

  return contents;
}

// Junta o conteúdo de antes e de depois a cada mudança. Arquivos tocados sem mudança de
// conteúdo (só o mtime) são descartados.
export function resolveCommandChanges(
  workspace: ProjectContext,
  changes: FileChange[],
  contents: Map<string, string>
): CommandChange[] {
  const resolved: CommandChange[] = [];

  for (const change of changes) {
    const before = change.kind === "added" ? null : contents.get(change.path);
    const after = change.kind === "removed" ? null : readUndoableContent(workspace, change.path);

    if (change.kind === "modified" && before !== undefined && before === after) {
      continue;
    }

    const undoable = before !== undefined && after !== undefined;

    resolved.push({
      ...change,
      undoable,
      before: undoable ? before : null,
      after: undoable ? after : null
    });
  }

  return resolved;
}
