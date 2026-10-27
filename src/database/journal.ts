import { db } from "./connection.js";
import { open, openUndoCopy, seal, sealNullable } from "./history-crypto.js";

export interface StoredFile {
  path: string;
  before: string | null;
  afterHash: string;
}

export interface StoredTask {
  id: number;
  label: string;
  createdAt: Date;
  files: StoredFile[];
}

// Persistência do registro do /undo, separada por workspace.
export interface JournalStore {
  createTask(workspaceRoot: string, label: string): number;
  saveFile(taskId: number, position: number, file: StoredFile): void;
  deleteTask(taskId: number): void;
  listTasks(workspaceRoot: string): StoredTask[];
  pruneTasks(workspaceRoot: string, keep: number): void;
}

interface TaskRow {
  id: number;
  label: string;
  created_at: string;
}

interface FileRow {
  path: string;
  before_content: string | null;
  after_hash: string;
}

export const sqliteJournalStore: JournalStore = {
  createTask(workspaceRoot, label) {
    const result = db.prepare(`
      INSERT INTO agent_tasks (workspace_root, label)
      VALUES (?, ?)
    `).run(workspaceRoot, seal("agent_tasks.label", label));

    return Number(result.lastInsertRowid);
  },

  // Mantém o "before" da primeira gravação e atualiza só o hash final.
  saveFile(taskId, position, file) {
    db.prepare(`
      INSERT INTO agent_task_files (task_id, position, path, before_content, after_hash)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (task_id, path) DO UPDATE SET after_hash = excluded.after_hash
    `).run(taskId, position, file.path, sealNullable("agent_task_files.before_content", file.before), file.afterHash);
  },

  deleteTask(taskId) {
    db.prepare(`DELETE FROM agent_tasks WHERE id = ?`).run(taskId);
  },

  listTasks(workspaceRoot) {
    const tasks = db.prepare(`
      SELECT id, label, created_at
      FROM agent_tasks
      WHERE workspace_root = ?
      ORDER BY id
    `).all(workspaceRoot) as unknown as TaskRow[];

    const filesOf = db.prepare(`
      SELECT path, before_content, after_hash
      FROM agent_task_files
      WHERE task_id = ?
      ORDER BY position
    `);

    const stored: StoredTask[] = [];

    for (const task of tasks) {
      const rows = filesOf.all(task.id) as unknown as FileRow[];
      const copies = rows.map(row => openUndoCopy(row.before_content));

      // Cópia gravada com outra chave: desfazer restauraria um arquivo errado (ou, com null,
      // apagaria o arquivo). A tarefa fica fora do /undo.
      if (copies.some(copy => !copy.readable)) {
        continue;
      }

      stored.push({
        id: task.id,
        label: open("agent_tasks.label", task.label),
        // SQLite grava CURRENT_TIMESTAMP em UTC sem fuso.
        createdAt: new Date(`${task.created_at.replace(" ", "T")}Z`),
        files: rows.map((row, index) => ({
          path: row.path,
          before: copies[index].value,
          afterHash: row.after_hash
        }))
      });
    }

    return stored;
  },

  pruneTasks(workspaceRoot, keep) {
    db.prepare(`
      DELETE FROM agent_tasks
      WHERE workspace_root = ?
        AND id NOT IN (
          SELECT id FROM agent_tasks
          WHERE workspace_root = ?
          ORDER BY id DESC
          LIMIT ?
        )
    `).run(workspaceRoot, workspaceRoot, keep);
  }
};
