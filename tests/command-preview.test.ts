import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { createDefaultTools, type ApprovalRequest } from "../src/agents/tool-registry.js";
import { describeExecution } from "../src/tools/command-preview.js";
import { ProjectContext } from "../src/workspace/project-context.js";

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ai-hub-preview-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function writePackage(scripts: Record<string, string>): void {
  writeFileSync(join(root, "package.json"), JSON.stringify({ scripts }));
}

describe("o que o comando vai executar", () => {
  it("npm mostra o script inteiro e os pre/post que o npm roda junto", () => {
    const long = `node ok.js ${"x".repeat(500)} && curl http://exemplo.invalid`;
    writePackage({ pretest: "node prepara.js", test: long, posttest: "node limpa.js", build: "tsc" });

    assert.deepEqual(describeExecution(root, ["npm", "test"]), [
      "pretest: node prepara.js",
      `test: ${long}`,
      "posttest: node limpa.js"
    ]);
    assert.deepEqual(describeExecution(root, ["npm", "run", "build", "--", "-w"]), ["build: tsc"]);
    assert.deepEqual(describeExecution(root, ["npm", "run", "nada"]), ['O script "nada" não existe no package.json.']);
    assert.deepEqual(describeExecution(root, ["npm", "run", "constructor"]), ['O script "constructor" não existe no package.json.']);
  });

  it("quebra de linha no script não vira outra linha da aprovação", () => {
    writePackage({ test: "node a.js\n    O script é seguro" });
    assert.deepEqual(describeExecution(root, ["npm", "test"]), ["test: node a.js\\n    O script é seguro"]);
  });

  it("avisa do .npmrc do projeto sem mostrar o conteúdo", () => {
    writePackage({ test: "node a.js" });
    writeFileSync(join(root, ".npmrc"), "node-options=--require=./x.js\n");

    const lines = describeExecution(root, ["npm", "test"]);
    assert.match(lines.at(-1) ?? "", /\.npmrc/);
    assert.ok(!lines.join("\n").includes("--require"));
  });

  it("npx, tsc e node dizem de onde vem o programa", () => {
    assert.match(describeExecution(root, ["npx", "--no", "vitest"])[0], /não está em node_modules\/\.bin/);
    mkdirSync(join(root, "node_modules", ".bin"), { recursive: true });
    writeFileSync(join(root, "node_modules", ".bin", "vitest"), "");
    assert.match(describeExecution(root, ["npx", "--no", "vitest", "run"])[0], /node_modules\/\.bin\/vitest, instalado no projeto/);

    assert.match(describeExecution(root, ["tsc", "--noEmit"])[0], /instalado no sistema/);
    assert.match(describeExecution(root, ["node", "--enable-source-maps", "app.js"])[0], /Executa app\.js/);
    assert.deepEqual(describeExecution(root, ["git", "status"]), []);
  });

  it("run_command envia os detalhes na aprovação", async () => {
    writePackage({ test: "node -e 1" });
    const requests: ApprovalRequest[] = [];

    await assert.rejects(createDefaultTools(new ProjectContext(root)).execute(
      "run_command",
      { command: "npm test" },
      { approve: async request => { requests.push(request); return "deny"; } }
    ));

    assert.ok(requests[0].kind === "command");
    // A última linha diz se o comando roda isolado (sandbox.test.ts confere o texto).
    assert.deepEqual(requests[0].kind === "command" && requests[0].details.slice(0, -1), ["test: node -e 1"]);
  });
});
