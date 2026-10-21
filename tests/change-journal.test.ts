import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
  applyChange,
  prepareCreate,
  prepareEdit
} from "../src/tools/edit-file.js";
import { ChangeJournal } from "../src/workspace/change-journal.js";
import { ProjectContext } from "../src/workspace/project-context.js";

let root: string;
let workspace: ProjectContext;
let journal: ChangeJournal;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ai-hub-undo-"));
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, "src", "a.ts"), "export const a = 1;\n");
  writeFileSync(join(root, "src", "b.ts"), "export const b = 1;\n");
  workspace = new ProjectContext(root);
  journal = new ChangeJournal();
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const read = (path: string) => readFileSync(join(root, path), "utf8");

// Simula o fluxo real: aplica a alteração e registra na tarefa.
function apply(task: ReturnType<ChangeJournal["begin"]>, change: ReturnType<typeof prepareEdit>) {
  applyChange(workspace, change);
  journal.record(task, change);
}

describe("ChangeJournal", () => {
  it("restaura edições e remove arquivos criados pela tarefa", () => {
    const task = journal.begin("tarefa 1");
    apply(task, prepareEdit(workspace, "src/a.ts", "1", "2"));
    apply(task, prepareCreate(workspace, "src/novo.ts", "export {};\n"));

    const plan = journal.planUndo(workspace);
    assert.ok(plan);
    assert.deepEqual(plan.steps.map(step => [step.path, step.action]), [
      ["src/novo.ts", "delete"],
      ["src/a.ts", "restore"]
    ]);
    assert.match(plan.steps[1].diff, /-export const a = 2;\n\+export const a = 1;/);

    const report = journal.applyUndo(workspace, plan);

    assert.deepEqual(report.reverted.sort(), ["src/a.ts", "src/novo.ts"]);
    assert.equal(read("src/a.ts"), "export const a = 1;\n");
    assert.equal(existsSync(join(root, "src", "novo.ts")), false);
    assert.equal(journal.size(), 0);
  });

  it("volta ao conteúdo original mesmo com várias edições no mesmo arquivo", () => {
    const task = journal.begin("tarefa");
    apply(task, prepareEdit(workspace, "src/a.ts", "1", "2"));
    apply(task, prepareEdit(workspace, "src/a.ts", "2", "3"));

    journal.applyUndo(workspace, journal.planUndo(workspace)!);

    assert.equal(read("src/a.ts"), "export const a = 1;\n");
  });

  it("não sobrescreve arquivo editado pelo usuário depois do agente", () => {
    const task = journal.begin("tarefa");
    apply(task, prepareEdit(workspace, "src/a.ts", "1", "2"));
    apply(task, prepareEdit(workspace, "src/b.ts", "1", "2"));
    writeFileSync(join(root, "src", "a.ts"), "// trabalho do usuário\n");

    const plan = journal.planUndo(workspace)!;
    assert.match(plan.steps.find(step => step.path === "src/a.ts")!.conflict ?? "", /modificado/);

    const report = journal.applyUndo(workspace, plan);

    assert.deepEqual(report.reverted, ["src/b.ts"]);
    assert.equal(report.skipped[0].path, "src/a.ts");
    assert.equal(read("src/a.ts"), "// trabalho do usuário\n");
    assert.equal(read("src/b.ts"), "export const b = 1;\n");
  });

  it("revalida no momento da reversão, não só no planejamento", () => {
    const task = journal.begin("tarefa");
    apply(task, prepareEdit(workspace, "src/a.ts", "1", "2"));

    const plan = journal.planUndo(workspace)!;
    assert.equal(plan.steps[0].conflict, undefined);

    writeFileSync(join(root, "src", "a.ts"), "// editado durante a confirmação\n");
    const report = journal.applyUndo(workspace, plan);

    assert.deepEqual(report.reverted, []);
    assert.equal(read("src/a.ts"), "// editado durante a confirmação\n");
  });

  it("desfaz tarefas em ordem, da mais recente para a mais antiga", () => {
    const first = journal.begin("primeira");
    apply(first, prepareEdit(workspace, "src/a.ts", "1", "2"));
    const second = journal.begin("segunda");
    apply(second, prepareEdit(workspace, "src/a.ts", "2", "3"));

    assert.equal(journal.planUndo(workspace)!.task.label, "segunda");
    journal.applyUndo(workspace, journal.planUndo(workspace)!);
    assert.equal(read("src/a.ts"), "export const a = 2;\n");

    journal.applyUndo(workspace, journal.planUndo(workspace)!);
    assert.equal(read("src/a.ts"), "export const a = 1;\n");
    assert.equal(journal.planUndo(workspace), null);
  });

  it("descarta tarefas sem alterações", () => {
    const task = journal.begin("só leitura");
    journal.discardIfEmpty(task);
    assert.equal(journal.size(), 0);
  });
});
