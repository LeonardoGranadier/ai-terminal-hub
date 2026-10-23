import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { after, before, describe, it } from "node:test";
import { buildSystemPrompt } from "../src/agents/coding-agent.js";
import { createDefaultTools, maskLocalPaths } from "../src/agents/tool-registry.js";
import { ProjectContext } from "../src/workspace/project-context.js";

describe("maskLocalPaths", () => {
  it("troca o workspace e a pasta pessoal por marcadores, o mais longo primeiro", () => {
    const text = "at file:///home/ana/proj/src/a.js:1 e /home/ana/.nvm/node e /home/anabela/x";
    assert.equal(
      maskLocalPaths(text, "/home/ana/proj", "/home/ana"),
      "at file://<workspace>/src/a.js:1 e ~/.nvm/node e /home/anabela/x"
    );
  });

  it("reconhece caminhos do Windows com \\ e com /", () => {
    const root = "C:\\Users\\ana\\proj";
    const text = "Erro em C:\\Users\\ana\\proj\\src\\a.js e file:///C:/Users/ana/proj/b.js e C:\\Users\\ana\\AppData";
    assert.equal(
      maskLocalPaths(text, root, "C:\\Users\\ana"),
      "Erro em <workspace>\\src\\a.js e file:///<workspace>/b.js e ~\\AppData"
    );
  });

  it("não mascara a raiz do sistema", () => {
    assert.equal(maskLocalPaths("/usr/bin/node", "/", "/"), "/usr/bin/node");
  });
});

describe("caminho local fora do que vai ao modelo", () => {
  let root: string;
  let workspace: ProjectContext;

  before(() => {
    root = mkdtempSync(join(tmpdir(), "ai-hub-mask-"));
    writeFileSync(join(root, "package.json"), "{}\n");
    writeFileSync(join(root, "quebra.js"), "throw new Error('falhou em ' + __filename);\n");
    workspace = new ProjectContext(root);
  });

  after(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("as instruções do agente têm só o nome da pasta", () => {
    const prompt = buildSystemPrompt(workspace);
    assert.ok(!prompt.includes(workspace.root));
    assert.ok(prompt.includes(`"${basename(workspace.root)}"`));
  });

  it("stack trace de comando não leva o caminho completo", async () => {
    const output = await createDefaultTools(workspace).execute(
      "run_command",
      { command: "node quebra.js" },
      { approve: async () => "approve" }
    );

    assert.match(output, /exit code 1/);
    assert.ok(!output.includes(workspace.root), output);
    assert.match(output, /<workspace>[\\/]quebra\.js/);
  });

  it("mensagem de erro de ferramenta também é mascarada", async () => {
    await assert.rejects(
      createDefaultTools(workspace).execute("read_file", { path: "nao-existe.ts" }),
      (error: Error) => !error.message.includes(workspace.root)
    );
  });
});
