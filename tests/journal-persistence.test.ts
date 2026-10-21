import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { JournalStore } from "../src/database/journal.js";

process.env.AI_HUB_DB_PATH = ":memory:";

const { sqliteJournalStore } = await import("../src/database/journal.js");
const { ChangeJournal } = await import("../src/workspace/change-journal.js");
const { applyChange, prepareCreate, prepareEdit } = await import("../src/tools/edit-file.js");
const { ProjectContext } = await import("../src/workspace/project-context.js");

let root: string;
let workspace: InstanceType<typeof ProjectContext>;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ai-hub-journal-"));
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, "src", "a.ts"), "export const a = 1;\n");
  workspace = new ProjectContext(root);
});

afterEach(() => {
  for (const task of sqliteJournalStore.listTasks(workspace.root)) {
    sqliteJournalStore.deleteTask(task.id);
  }
  rmSync(root, { recursive: true, force: true });
});

const read = (path: string) => readFileSync(join(root, path), "utf8");
const open = (keep?: number) =>
  new ChangeJournal({ store: sqliteJournalStore, workspaceRoot: workspace.root, keep });

function applyAndRecord(journal: InstanceType<typeof ChangeJournal>, task: ReturnType<InstanceType<typeof ChangeJournal>["begin"]>, change: ReturnType<typeof prepareEdit>) {
  applyChange(workspace, change);
  journal.record(task, change);
}

describe("registro do /undo persistido", () => {
  it("sobrevive a reabrir a CLI e desfaz a partir do banco", () => {
    const first = open();
    const task = first.begin("mudar a");
    applyAndRecord(first, task, prepareEdit(workspace, "src/a.ts", "1", "2"));
    applyAndRecord(first, task, prepareEdit(workspace, "src/a.ts", "2", "3"));
    applyAndRecord(first, task, prepareCreate(workspace, "src/novo.ts", "x\n"));

    // "Reabre" a CLI: novo journal, mesmo banco.
    const reopened = open();
    assert.equal(reopened.size(), 1);

    const plan = reopened.planUndo(workspace)!;
    assert.equal(plan.task.label, "mudar a");
    assert.ok(plan.task.createdAt instanceof Date && !Number.isNaN(plan.task.createdAt.getTime()));

    reopened.applyUndo(workspace, plan);

    assert.equal(read("src/a.ts"), "export const a = 1;\n");
    assert.equal(existsSync(join(root, "src", "novo.ts")), false);
    assert.equal(open().size(), 0, "tarefa desfeita sai do banco");
  });

  it("não grava tarefas sem alterações", () => {
    const journal = open();
    const task = journal.begin("só leitura");
    journal.discardIfEmpty(task);

    assert.equal(open().size(), 0);
  });

  it("separa as tarefas por workspace", () => {
    const journal = open();
    applyAndRecord(journal, journal.begin("aqui"), prepareEdit(workspace, "src/a.ts", "1", "2"));

    const other = new ChangeJournal({ store: sqliteJournalStore, workspaceRoot: "/outro/projeto" });
    assert.equal(other.size(), 0);
    assert.equal(open().size(), 1);
  });

  it("mantém só as tarefas mais recentes", () => {
    const journal = open(2);

    for (const [from, to] of [["1", "2"], ["2", "3"], ["3", "4"]]) {
      applyAndRecord(journal, journal.begin(`de ${from} para ${to}`), prepareEdit(workspace, "src/a.ts", from, to));
    }

    const latest = open(2).planUndo(workspace)!.task.label;
    assert.equal(latest, "de 3 para 4");
    assert.equal(open(2).size(), 2);
  });

  it("falha ao persistir não impede o registro em memória", () => {
    const errors: unknown[] = [];
    const broken: JournalStore = {
      ...sqliteJournalStore,
      createTask: () => { throw new Error("disco cheio"); },
      listTasks: () => []
    };
    const journal = new ChangeJournal({
      store: broken,
      workspaceRoot: workspace.root,
      onError: error => errors.push(error)
    });

    applyAndRecord(journal, journal.begin("x"), prepareEdit(workspace, "src/a.ts", "1", "2"));

    assert.equal(errors.length, 1);
    journal.applyUndo(workspace, journal.planUndo(workspace)!);
    assert.equal(read("src/a.ts"), "export const a = 1;\n");
  });
});
