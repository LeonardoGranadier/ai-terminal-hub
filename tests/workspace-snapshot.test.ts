import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { AgentContext } from "../src/agents/agent-context.js";
import { runAgentLoop } from "../src/agents/agent-loop.js";
import { createDefaultTools } from "../src/agents/tool-registry.js";
import type { AgentTurn, AIProvider, ToolCallingProvider } from "../src/providers/types.js";
import { ProjectContext } from "../src/workspace/project-context.js";
import { ChangeJournal } from "../src/workspace/change-journal.js";
import {
  diffSnapshots,
  mergeChangeKind,
  takeSnapshot,
  type CommandChange
} from "../src/workspace/workspace-snapshot.js";

let root: string;
let workspace: ProjectContext;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ai-hub-snap-"));
  mkdirSync(join(root, "config"));
  mkdirSync(join(root, "node_modules"));
  writeFileSync(join(root, "config", "app.json"), "{\"apiKey\": \"antiga\"}\n");
  writeFileSync(join(root, "remover.txt"), "x\n");
  // Extensão não rastreada pelo /undo (sem cópia): usada no teste de arquivo não desfazível.
  writeFileSync(join(root, "remover.log"), "x\n");
  writeFileSync(join(root, "package.json"), "{}\n");
  workspace = new ProjectContext(root);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("snapshot do workspace", () => {
  it("detecta arquivos criados, modificados e removidos, ignorando dependências", () => {
    const before = takeSnapshot(workspace);
    writeFileSync(join(root, "config", "app.json"), "{\"apiKey\": \"nova-e-maior\"}\n");
    unlinkSync(join(root, "remover.txt"));
    writeFileSync(join(root, "novo.js"), "1\n");
    writeFileSync(join(root, "node_modules", "lib.js"), "1\n");

    assert.deepEqual(diffSnapshots(before, takeSnapshot(workspace)), [
      { path: "config/app.json", kind: "modified" },
      { path: "novo.js", kind: "added" },
      { path: "remover.txt", kind: "removed" }
    ]);
  });

  it("marca o retrato como parcial quando passa do limite", () => {
    assert.equal(takeSnapshot(workspace, 2).complete, false);
    assert.equal(takeSnapshot(workspace).complete, true);
  });

  it("combina mudanças seguidas no mesmo arquivo", () => {
    assert.equal(mergeChangeKind("added", "modified"), "added");
    assert.equal(mergeChangeKind("added", "removed"), null);
    assert.equal(mergeChangeKind("modified", "removed"), "removed");
    assert.equal(mergeChangeKind("removed", "added"), "modified");
  });
});

describe("run_command informa o que o comando alterou", () => {
  it("avisa a interface e o modelo", async () => {
    writeFileSync(join(root, "muda.js"), "require('fs').writeFileSync('config/app.json', '{\"apiKey\": \"nova-e-maior\"}\\n');\n");
    const reported: [string, CommandChange[]][] = [];

    const output = await createDefaultTools(workspace).execute("run_command", { command: "node muda.js" }, {
      approve: async () => "approve",
      onCommandChanges: (command, changes) => { reported.push([command, changes]); }
    });

    assert.deepEqual(reported, [["node muda.js", [{
      path: "config/app.json",
      kind: "modified",
      undoable: true,
      before: "{\"apiKey\": \"antiga\"}\n",
      after: "{\"apiKey\": \"nova-e-maior\"}\n"
    }]]]);
    assert.match(output, /Arquivos alterados pelo comando: config\/app\.json \(modificado\)\. .*reverter com \/undo/);
  });

  it("não acrescenta nada quando o comando não altera arquivos", async () => {
    writeFileSync(join(root, "le.js"), "console.log('só leitura');\n");
    let called = false;

    const output = await createDefaultTools(workspace).execute("run_command", { command: "node le.js" }, {
      approve: async () => "approve",
      onCommandChanges: () => { called = true; }
    });

    assert.equal(called, false);
    assert.doesNotMatch(output, /Arquivos alterados/);
  });
});

class FakeProvider implements AIProvider, ToolCallingProvider {
  name = "Fake";
  model = "fake-1";
  constructor(private readonly turns: AgentTurn[]) {}
  async chat(): Promise<string> { return ""; }
  async chatWithTools(): Promise<AgentTurn> {
    const turn = this.turns.shift();
    assert.ok(turn);
    return turn;
  }
}

describe("resumo da tarefa", () => {
  it("script criado pelo agente que altera outro arquivo e se remove: os dois aparecem", async () => {
    const script = [
      "const fs = require('fs');",
      "fs.writeFileSync('config/app.json', '{\"apiKey\": \"nova-e-maior\"}\\n');",
      "fs.unlinkSync(__filename);"
    ].join("\n");
    const provider = new FakeProvider([
      { text: "", toolCalls: [{ id: "c1", name: "create_file", args: { path: "troca.js", content: script } }], usage: null },
      { text: "", toolCalls: [{ id: "c2", name: "run_command", args: { command: "node troca.js" } }], usage: null },
      { text: "Pronto.", toolCalls: [], usage: null }
    ]);
    const context = new AgentContext(workspace, 5);
    context.add({ role: "user", content: "troque a apiKey" });

    const result = await runAgentLoop({
      provider,
      system: "sys",
      context,
      registry: createDefaultTools(workspace),
      approve: async () => "approve"
    });

    assert.deepEqual(result.changedFiles, ["troca.js"]);
    assert.deepEqual(result.commandChanges, [
      { path: "config/app.json", kind: "modified", command: "node troca.js", undoable: true },
      { path: "troca.js", kind: "removed", command: "node troca.js", undoable: true }
    ]);
  });
});

describe("/undo de alterações feitas por comandos", () => {
  // Liga o journal como a interface faz: edições pelo onChangeApplied, comandos pelo evento.
  async function runTask(turns: AgentTurn[]) {
    const journal = new ChangeJournal();
    const task = journal.begin("tarefa");
    const context = new AgentContext(workspace, 8);
    context.add({ role: "user", content: "faça" });

    const result = await runAgentLoop({
      provider: new FakeProvider(turns),
      system: "sys",
      context,
      registry: createDefaultTools(workspace),
      approve: async () => "approve",
      onChangeApplied: change => journal.record(task, change),
      onEvent: event => {
        if (event.type === "command_changes") {
          for (const change of event.changes) {
            if (change.undoable) {
              journal.recordCommandChange(task, change.path, change.before, change.after);
            }
          }
        }
      }
    });

    return { journal, result };
  }

  const done: AgentTurn = { text: "Pronto.", toolCalls: [], usage: null };
  const command = (id: string, cmd: string): AgentTurn =>
    ({ text: "", toolCalls: [{ id, name: "run_command", args: { command: cmd } }], usage: null });

  it("reverte arquivo modificado, recria removido, apaga criado e ignora script criado e removido", async () => {
    writeFileSync(join(root, "notas.md"), "# notas\n");
    const script = [
      "const fs = require('fs');",
      "fs.writeFileSync('config/app.json', '{\"apiKey\": \"nova-e-maior\"}\\n');",
      "fs.unlinkSync('notas.md');",
      // .log não é extensão de texto aceita pelo edit_file: fica sem cópia.
      "fs.unlinkSync('remover.log');",
      "fs.writeFileSync('gerado.json', '{}\\n');",
      "fs.unlinkSync(__filename);"
    ].join("\n");

    const { journal, result } = await runTask([
      { text: "", toolCalls: [{ id: "c1", name: "create_file", args: { path: "troca.js", content: script } }], usage: null },
      command("c2", "node troca.js"),
      done
    ]);

    const plan = journal.planUndo(workspace)!;
    assert.deepEqual(plan.steps.map(step => [step.path, step.conflict ?? "ok"]).sort(), [
      ["config/app.json", "ok"],
      ["gerado.json", "ok"],
      ["notas.md", "ok"]
    ]);
    assert.equal(result.commandChanges.find(change => change.path === "remover.log")?.undoable, false);

    const report = journal.applyUndo(workspace, plan);

    assert.deepEqual(report.skipped, []);
    assert.equal(readFileSync(join(root, "config", "app.json"), "utf8"), "{\"apiKey\": \"antiga\"}\n");
    assert.equal(readFileSync(join(root, "notas.md"), "utf8"), "# notas\n");
    assert.equal(existsSync(join(root, "remover.log")), false);
    assert.equal(existsSync(join(root, "gerado.json")), false);
    assert.equal(existsSync(join(root, "troca.js")), false);
  });

  it("não sobrescreve trabalho do usuário feito depois do comando", async () => {
    writeFileSync(join(root, "muda.js"), "require('fs').writeFileSync('config/app.json', '{\"apiKey\": \"nova-e-maior\"}\\n');\n");
    const { journal } = await runTask([command("c1", "node muda.js"), done]);

    writeFileSync(join(root, "config", "app.json"), "{\"apiKey\": \"editado pelo usuário\"}\n");
    const report = journal.applyUndo(workspace, journal.planUndo(workspace)!);

    assert.deepEqual(report.reverted, []);
    assert.match(report.skipped[0].reason, /modificado depois/);
    assert.equal(readFileSync(join(root, "config", "app.json"), "utf8"), "{\"apiKey\": \"editado pelo usuário\"}\n");
  });

  it("arquivo sem cópia (binário ou sensível) é marcado e fica fora do /undo", async () => {
    writeFileSync(join(root, "gera.js"), "require('fs').writeFileSync('imagem.png', Buffer.from([1, 2, 3]));\n");
    const { journal, result } = await runTask([command("c1", "node gera.js"), done]);

    assert.deepEqual(result.commandChanges, [{ path: "imagem.png", kind: "added", command: "node gera.js", undoable: false }]);
    assert.equal(journal.planUndo(workspace)?.steps.length ?? 0, 0);
  });

  it("toque sem mudança de conteúdo não é reportado", async () => {
    writeFileSync(join(root, "toca.js"), "const fs = require('fs'); const t = new Date(Date.now() + 5000); fs.utimesSync('package.json', t, t);\n");
    const { result } = await runTask([command("c1", "node toca.js"), done]);

    assert.deepEqual(result.commandChanges, []);
  });
});
