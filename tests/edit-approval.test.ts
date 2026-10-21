import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { AgentContext } from "../src/agents/agent-context.js";
import { runAgentLoop } from "../src/agents/agent-loop.js";
import {
  createDefaultTools,
  type ApprovalDecision
} from "../src/agents/tool-registry.js";
import type {
  AgentRequest,
  AgentTurn,
  AIProvider,
  ToolCallingProvider
} from "../src/providers/types.js";
import { createUnifiedDiff } from "../src/tools/diff.js";
import {
  applyChange,
  prepareCreate,
  dedentBy,
  prepareEdit,
  stripLineNumbers
} from "../src/tools/edit-file.js";
import { ProjectContext } from "../src/workspace/project-context.js";

class FakeProvider implements AIProvider, ToolCallingProvider {
  name = "Fake";
  model = "fake-1";
  readonly requests: AgentRequest[] = [];

  constructor(private readonly turns: AgentTurn[]) {}

  async chat(): Promise<string> {
    return "";
  }

  async chatWithTools(request: AgentRequest): Promise<AgentTurn> {
    this.requests.push(structuredClone(request));
    const turn = this.turns.shift();
    assert.ok(turn, "provider chamado mais vezes que o esperado");
    return turn;
  }
}

let root: string;
let outside: string;
let workspace: ProjectContext;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ai-hub-edit-"));
  outside = mkdtempSync(join(tmpdir(), "ai-hub-out-"));
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, "src", "button.css"), ".login {\n  color: white;\n  background: red;\n}\n");
  symlinkSync(outside, join(root, "escape"));
  workspace = new ProjectContext(root);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});

const read = (path: string) => readFileSync(join(root, path), "utf8");

function editTurn(): AgentTurn {
  return {
    text: "",
    toolCalls: [{
      id: "e1",
      name: "edit_file",
      args: { path: "src/button.css", old_text: "background: red;", new_text: "background: blue;" }
    }],
    usage: null
  };
}

async function runWith(decision: ApprovalDecision, turns: AgentTurn[]) {
  const provider = new FakeProvider(turns);
  const context = new AgentContext(workspace, 5);
  context.add({ role: "user", content: "mude o botão para azul" });
  const seen: string[] = [];

  const result = await runAgentLoop({
    provider,
    system: "sys",
    context,
    registry: createDefaultTools(workspace),
    approve: async request => {
      if (request.kind === "file") {
        seen.push(request.change.diff);
      }
      return decision;
    }
  });

  return { result, provider, seen };
}

describe("createUnifiedDiff", () => {
  it("gera um bloco com contexto", () => {
    const diff = createUnifiedDiff("a.css", "a\nb\nc\n", "a\nB\nc\n");
    assert.equal(diff, [
      "--- a/a.css",
      "+++ b/a.css",
      "@@ -1,3 +1,3 @@",
      " a",
      "-b",
      "+B",
      " c"
    ].join("\n"));
  });

  it("mostra arquivo novo como adições", () => {
    const diff = createUnifiedDiff("n.ts", null, "x\ny\n");
    assert.equal(diff, ["--- /dev/null", "+++ b/n.ts", "@@ -0,0 +1,2 @@", "+x", "+y"].join("\n"));
  });
});

describe("edição com aprovação", () => {
  it("aplica somente após aprovação e informa o arquivo alterado", async () => {
    const { result, seen } = await runWith("approve", [
      editTurn(),
      { text: "Pronto.", toolCalls: [], usage: null }
    ]);

    assert.match(seen[0], /-  background: red;\n\+  background: blue;/);
    assert.match(read("src/button.css"), /background: blue;/);
    assert.deepEqual(result.changedFiles, ["src/button.css"]);
  });

  it("não grava quando o usuário nega e avisa o modelo", async () => {
    const { result, provider } = await runWith("deny", [
      editTurn(),
      { text: "Ok, não alterei.", toolCalls: [], usage: null }
    ]);

    assert.match(read("src/button.css"), /background: red;/);
    assert.deepEqual(result.changedFiles, []);

    const toolMessage = provider.requests[1].messages.at(-1);
    assert.ok(toolMessage?.role === "tool" && toolMessage.results[0].isError);
    assert.ok(toolMessage?.role === "tool" && toolMessage.results[0].content.includes("NEGOU"));
  });

  it("marca a recusa no evento para a interface mostrar um aviso curto", async () => {
    const provider = new FakeProvider([
      editTurn(),
      { text: "Ok.", toolCalls: [], usage: null }
    ]);
    const context = new AgentContext(workspace, 5);
    context.add({ role: "user", content: "mude" });
    const ends: { denied?: string; error?: string }[] = [];

    await runAgentLoop({
      provider,
      system: "sys",
      context,
      registry: createDefaultTools(workspace),
      approve: async () => "deny",
      onEvent: event => {
        if (event.type === "tool_end") {
          ends.push({ denied: event.denied, error: event.error });
        }
      }
    });

    assert.equal(ends[0].denied, "file");
    assert.match(ends[0].error ?? "", /NEGOU/);
  });

  it("encerra a tarefa quando o usuário cancela", async () => {
    const { result, provider } = await runWith("cancel", [editTurn()]);

    assert.equal(result.stopReason, "cancelled");
    assert.equal(provider.requests.length, 1);
    assert.match(read("src/button.css"), /background: red;/);
  });

  it("nega por padrão quando não há handler de aprovação", async () => {
    await assert.rejects(
      createDefaultTools(workspace).execute("edit_file", {
        path: "src/button.css",
        old_text: "red",
        new_text: "blue"
      }),
      /NEGOU/
    );
    assert.match(read("src/button.css"), /background: red;/);
  });
});

describe("edit-file", () => {
  it("exige trecho único e existente", () => {
    writeFileSync(join(root, "src", "dup.ts"), "a;\na;\n");
    assert.throws(() => prepareEdit(workspace, "src/dup.ts", "a;", "b;"), /2 vezes/);
    assert.throws(() => prepareEdit(workspace, "src/button.css", "inexistente", "x"), /não encontrado/);
  });

  it("aceita old_text copiado com os números de linha do read_file", () => {
    const change = prepareEdit(
      workspace,
      "src/button.css",
      "    2    color: white;\n    3    background: red;",
      "    2    color: white;\n    3    background: blue;"
    );

    assert.match(change.diff, /-  background: red;\n\+  background: blue;/);
    applyChange(workspace, change);
    assert.equal(read("src/button.css"), ".login {\n  color: white;\n  background: blue;\n}\n");
  });

  it("aceita old_text com recuo extra deixado pelos números de linha (caso real do gpt-5-mini)", () => {
    const change = prepareEdit(
      workspace,
      "src/button.css",
      "    .login {\n      color: white;\n      background: red;\n    }\n  ",
      "    .login {\n      color: white;\n      background: blue;\n    }\n  "
    );

    applyChange(workspace, change);
    assert.equal(read("src/button.css"), ".login {\n  color: white;\n  background: blue;\n}\n");
  });

  it("remove só o recuo extra, preservando o recuo real do trecho", () => {
    // Trecho interno ao bloco: recuo real de 2 espaços + 4 extras.
    const change = prepareEdit(workspace, "src/button.css", "      background: red;", "      background: blue;");

    applyChange(workspace, change);
    assert.equal(read("src/button.css"), ".login {\n  color: white;\n  background: blue;\n}\n");
  });

  it("não aplica o recuo quando o trecho continua ambíguo ou inexistente", () => {
    writeFileSync(join(root, "src", "dup.css"), "a {\n  x: 1;\n}\nb {\n  x: 1;\n}\n");
    assert.throws(() => prepareEdit(workspace, "src/dup.css", "    x: 1;", "    x: 2;"), /não encontrado/);
    assert.throws(() => prepareEdit(workspace, "src/button.css", "    nada: 1;", "    nada: 2;"), /não encontrado/);
  });

  it("dedentBy exige o recuo em todas as linhas não vazias", () => {
    assert.equal(dedentBy("    a\n\n      b", 4), "a\n\n  b");
    assert.equal(dedentBy("    a\n  b", 4), null);
  });

  it("stripLineNumbers só remove quando todas as linhas têm o prefixo", () => {
    assert.equal(stripLineNumbers("    1  a\n   10  b\n   11"), "a\nb\n");
    assert.equal(stripLineNumbers("    1  a\nsem número"), null);
    assert.equal(stripLineNumbers("background: red;"), null);
  });

  it("não remove números quando o trecho original existe como está", () => {
    writeFileSync(join(root, "src", "dados.md"), "1  um\n2  dois\n");
    applyChange(workspace, prepareEdit(workspace, "src/dados.md", "1  um", "1  UM"));
    assert.equal(read("src/dados.md"), "1  UM\n2  dois\n");
  });

  it("não interpreta padrões especiais de replace", () => {
    const change = prepareEdit(workspace, "src/button.css", "red", "$&-$'");
    applyChange(workspace, change);
    assert.match(read("src/button.css"), /background: \$&-\$';/);
  });

  it("recusa aplicar se o arquivo mudou durante a aprovação", () => {
    const change = prepareEdit(workspace, "src/button.css", "red", "blue");
    writeFileSync(join(root, "src", "button.css"), "/* editado pelo usuário */\n");

    assert.throws(() => applyChange(workspace, change), /modificado desde a proposta/);
    assert.equal(read("src/button.css"), "/* editado pelo usuário */\n");
  });

  it("não deixa arquivo temporário após aplicar", () => {
    applyChange(workspace, prepareEdit(workspace, "src/button.css", "red", "blue"));
    assert.deepEqual(readdirSync(join(root, "src")), ["button.css"]);
  });

  it("cria arquivo novo com diretórios intermediários", () => {
    applyChange(workspace, prepareCreate(workspace, "src/novo/modulo.ts", "export {};\n"));
    assert.equal(read("src/novo/modulo.ts"), "export {};\n");
  });

  it("não sobrescreve arquivo existente via create", () => {
    assert.throws(() => prepareCreate(workspace, "src/button.css", "x"), /já existe/);

    const change = prepareCreate(workspace, "src/tarde.ts", "x");
    writeFileSync(join(root, "src", "tarde.ts"), "do usuário");
    assert.throws(() => applyChange(workspace, change));
    assert.equal(read("src/tarde.ts"), "do usuário");
  });

  it("bloqueia caminhos fora do workspace e protegidos", () => {
    assert.throws(() => prepareCreate(workspace, "../fora.ts", "x"), /fora do workspace/);
    assert.throws(() => prepareCreate(workspace, "escape/x.ts", "x"), /fora do workspace/);
    assert.throws(() => prepareCreate(workspace, ".env", "x"));
    assert.throws(() => prepareCreate(workspace, "node_modules/pkg/index.js", "x"), /protegidos/);
    assert.throws(() => prepareCreate(workspace, ".git/hooks.json", "x"), /protegidos/);
    assert.equal(existsSync(join(outside, "x.ts")), false);
  });
});
