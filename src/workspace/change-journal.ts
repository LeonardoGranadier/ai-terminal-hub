import { existsSync, readFileSync, unlinkSync } from "node:fs";
import { createUnifiedDiff } from "../tools/diff.js";
import {
  hashContent,
  restoreRemovedFile,
  writeFileAtomic,
  type PendingChange
} from "../tools/edit-file.js";
import type { ProjectContext } from "./project-context.js";
import type { JournalStore } from "../database/journal.js";

// Estado de um arquivo antes da primeira alteração da tarefa e depois da última.
// before null: o arquivo não existia. afterHash REMOVED_HASH: um comando o removeu.
interface FileRecord {
  path: string;
  before: string | null;
  afterHash: string;
}

// Não é um sha256 válido, então não colide com o hash de um conteúdo (e cabe na coluna NOT NULL).
export const REMOVED_HASH = "removido";

export interface TaskRecord {
  // null até a primeira alteração ser persistida.
  id: number | null;
  label: string;
  createdAt: Date;
  files: FileRecord[];
}

export interface UndoStep {
  path: string;
  action: "restore" | "delete";
  diff: string;
  // Preenchido quando o arquivo mudou depois do agente; o passo é pulado.
  conflict?: string;
}

export interface UndoPlan {
  task: TaskRecord;
  steps: UndoStep[];
}

export interface UndoReport {
  reverted: string[];
  skipped: { path: string; reason: string }[];
}

export interface JournalOptions {
  // Com store e workspaceRoot, o registro sobrevive ao fechamento da CLI.
  store?: JournalStore;
  workspaceRoot?: string;
  keep?: number;
  onError?: (error: unknown) => void;
}

// Guarda o que cada tarefa do agente alterou para permitir /undo.
export class ChangeJournal {
  private readonly tasks: TaskRecord[] = [];
  private readonly keep: number;

  constructor(private readonly options: JournalOptions = {}) {
    this.keep = options.keep ?? 20;

    const persisted = this.persistence();

    if (persisted) {
      this.tryStore(() => this.tasks.push(...persisted.store.listTasks(persisted.root)));
    }
  }

  begin(label: string): TaskRecord {
    const task: TaskRecord = { id: null, label, createdAt: new Date(), files: [] };
    this.tasks.push(task);
    return task;
  }

  record(task: TaskRecord, change: PendingChange): void {
    this.track(task, change.path, change.before, hashContent(change.after));
  }

  // Alteração feita por um comando aprovado; after null quando o comando removeu o arquivo.
  recordCommandChange(task: TaskRecord, path: string, before: string | null, after: string | null): void {
    this.track(task, path, before, after === null ? REMOVED_HASH : hashContent(after));
  }

  // Mantém o "before" da primeira alteração na tarefa e atualiza só o estado final.
  private track(task: TaskRecord, path: string, before: string | null, afterHash: string): void {
    let file = task.files.find(entry => entry.path === path);

    if (file) {
      file.afterHash = afterHash;
    } else {
      file = { path, before, afterHash };
      task.files.push(file);
    }

    const persisted = this.persistence();

    if (persisted) {
      const { store, root } = persisted;
      const saved = file;
      const position = task.files.indexOf(saved);

      this.tryStore(() => {
        if (task.id === null) {
          task.id = store.createTask(root, task.label);
          store.pruneTasks(root, this.keep);
        }

        store.saveFile(task.id, position, saved);
      });
    }
  }

  // Descarta tarefas que terminaram sem alterar nada.
  discardIfEmpty(task: TaskRecord): void {
    if (task.files.length === 0) {
      const index = this.tasks.indexOf(task);

      if (index !== -1) {
        this.tasks.splice(index, 1);
      }
    }
  }

  last(): TaskRecord | undefined {
    return this.tasks.at(-1);
  }

  size(): number {
    return this.tasks.length;
  }

  planUndo(workspace: ProjectContext): UndoPlan | null {
    const task = this.last();

    if (!task) {
      return null;
    }

    const steps = [...task.files].reverse().filter(hasEffect).map(file => planStep(workspace, file));

    return { task, steps };
  }

  // Revalida cada arquivo no momento da reversão; nunca sobrescreve trabalho posterior do usuário.
  applyUndo(workspace: ProjectContext, plan: UndoPlan): UndoReport {
    const report: UndoReport = { reverted: [], skipped: [] };

    for (const file of [...plan.task.files].reverse().filter(hasEffect)) {
      const step = planStep(workspace, file);

      if (step.conflict) {
        report.skipped.push({ path: file.path, reason: step.conflict });
        continue;
      }

      try {
        if (file.before === null) {
          unlinkSync(workspace.resolveFile(file.path));
        } else if (file.afterHash === REMOVED_HASH) {
          restoreRemovedFile(workspace, file.path, file.before);
        } else {
          writeFileAtomic(workspace.resolveFile(file.path), file.before);
        }

        report.reverted.push(file.path);
      } catch (error) {
        report.skipped.push({
          path: file.path,
          reason: error instanceof Error ? error.message : String(error)
        });
      }
    }

    const index = this.tasks.indexOf(plan.task);

    if (index !== -1) {
      this.tasks.splice(index, 1);
    }

    const persisted = this.persistence();
    const taskId = plan.task.id;

    if (persisted && taskId !== null) {
      this.tryStore(() => persisted.store.deleteTask(taskId));
    }

    return report;
  }

  private persistence(): { store: JournalStore; root: string } | null {
    const { store, workspaceRoot } = this.options;

    return store && workspaceRoot ? { store, root: workspaceRoot } : null;
  }

  // Falha ao persistir não desfaz a edição já aplicada; o registro segue em memória.
  private tryStore(action: () => void): void {
    try {
      action();
    } catch (error) {
      this.options.onError?.(error);
    }
  }
}

// Criado e removido na mesma tarefa: não há nada a desfazer.
function hasEffect(file: FileRecord): boolean {
  return !(file.before === null && file.afterHash === REMOVED_HASH);
}

function planStep(workspace: ProjectContext, file: FileRecord): UndoStep {
  const action = file.before === null ? "delete" : "restore";
  let current: string | null;

  try {
    const fullPath = workspace.resolveFile(file.path);
    current = existsSync(fullPath) ? readFileSync(fullPath, "utf8") : null;
  } catch {
    current = null;
  }

  if (file.afterHash === REMOVED_HASH) {
    return current === null
      ? { path: file.path, action, diff: createUnifiedDiff(file.path, null, file.before ?? "") }
      : { path: file.path, action, diff: "", conflict: "arquivo foi recriado depois de ser removido pelo comando" };
  }

  if (current === null) {
    return { path: file.path, action, diff: "", conflict: "arquivo não existe mais" };
  }

  if (hashContent(current) !== file.afterHash) {
    return {
      path: file.path,
      action,
      diff: "",
      conflict: "arquivo foi modificado depois da alteração do agente"
    };
  }

  const diff = file.before === null
    ? `--- a/${file.path}\n+++ /dev/null\n(arquivo criado pelo agente será removido)`
    : createUnifiedDiff(file.path, current, file.before);

  return { path: file.path, action, diff };
}
