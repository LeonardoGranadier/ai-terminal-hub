import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { AgentContext } from "../src/agents/agent-context.js";
import { runAgentLoop } from "../src/agents/agent-loop.js";
import { createDefaultTools } from "../src/agents/tool-registry.js";
import type { AgentTurn, AIProvider, ToolCallingProvider } from "../src/providers/types.js";
import { ProjectContext } from "../src/workspace/project-context.js";
import {
  diffSnapshots,
  mergeChangeKind,
  takeSnapshot,
  type FileChange
} from "../src/workspace/workspace-snapshot.js";

let root: string;
let workspace: ProjectContext;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ai-hub-snap-"));
  mkdirSync(join(root, "config"));
  mkdirSync(join(root, "node_modules"));
  writeFileSync(join(root, "config", "app.json"), "{\"apiKey\": \"antiga\"}\n");
  writeFileSync(join(root, "remover.txt"), "x\n");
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
    const reported: [string, FileChange[]][] = [];

    const output = await createDefaultTools(workspace).execute("run_command", { command: "node muda.js" }, {
      approve: async () => "approve",
      onCommandChanges: (command, changes) => { reported.push([command, changes]); }
    });

    assert.deepEqual(reported, [["node muda.js", [{ path: "config/app.json", kind: "modified" }]]]);
    assert.match(output, /Arquivos alterados pelo comando: config\/app\.json \(modificado\)\. .*não são revertidas pelo \/undo/);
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
      { path: "config/app.json", kind: "modified", command: "node troca.js" },
      { path: "troca.js", kind: "removed", command: "node troca.js" }
    ]);
  });
});
