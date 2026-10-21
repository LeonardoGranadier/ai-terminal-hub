import { existsSync, readFileSync, unlinkSync } from "node:fs";
import { createUnifiedDiff } from "../tools/diff.js";
import {
  hashContent,
  writeFileAtomic,
  type PendingChange
} from "../tools/edit-file.js";
import type { ProjectContext } from "./project-context.js";

// Estado de um arquivo antes da primeira alteração da tarefa e depois da última.
interface FileRecord {
  path: string;
  before: string | null;
  afterHash: string;
}

export interface TaskRecord {
  id: number;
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

// Guarda, em memória, o que cada tarefa do agente alterou para permitir /undo.
export class ChangeJournal {
  private readonly tasks: TaskRecord[] = [];
  private nextId = 1;

  begin(label: string): TaskRecord {
    const task: TaskRecord = { id: this.nextId++, label, createdAt: new Date(), files: [] };
    this.tasks.push(task);
    return task;
  }

  record(task: TaskRecord, change: PendingChange): void {
    const existing = task.files.find(file => file.path === change.path);

    if (existing) {
      existing.afterHash = hashContent(change.after);
      return;
    }

    task.files.push({
      path: change.path,
      before: change.before,
      afterHash: hashContent(change.after)
    });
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

    const steps = [...task.files].reverse().map(file => planStep(workspace, file));

    return { task, steps };
  }

  // Revalida cada arquivo no momento da reversão; nunca sobrescreve trabalho posterior do usuário.
  applyUndo(workspace: ProjectContext, plan: UndoPlan): UndoReport {
    const report: UndoReport = { reverted: [], skipped: [] };

    for (const file of [...plan.task.files].reverse()) {
      const step = planStep(workspace, file);

      if (step.conflict) {
        report.skipped.push({ path: file.path, reason: step.conflict });
        continue;
      }

      try {
        if (file.before === null) {
          unlinkSync(workspace.resolveFile(file.path));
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

    return report;
  }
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
