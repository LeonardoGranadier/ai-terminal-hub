import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import {
  createDefaultTools,
  type ApprovalDecision,
  type ApprovalRequest
} from "../src/agents/tool-registry.js";
import {
  evaluateCommand,
  tokenizeCommand
} from "../src/tools/command-policy.js";
import { ProjectContext } from "../src/workspace/project-context.js";

let root: string;
let workspace: ProjectContext;

before(() => {
  root = mkdtempSync(join(tmpdir(), "ai-hub-cmd-"));
  writeFileSync(join(root, "ok.js"), "console.log('tudo certo');\n");
  writeFileSync(join(root, "fail.js"), "console.error('falhou'); process.exit(3);\n");
  writeFileSync(join(root, "env.js"), "console.log('key=' + (process.env.OPENAI_API_KEY ?? 'ausente'));\n");
  writeFileSync(join(root, "hang.js"), "setInterval(() => {}, 1000);\n");
  workspace = new ProjectContext(root);
});

after(() => {
  rmSync(root, { recursive: true, force: true });
});

function run(command: string, decision: ApprovalDecision = "approve") {
  const requests: ApprovalRequest[] = [];
  const promise = createDefaultTools(workspace).execute(
    "run_command",
    { command },
    {
      approve: async request => {
        requests.push(request);
        return decision;
      }
    }
  );

  return { promise, requests };
}

describe("tokenizeCommand", () => {
  it("separa argumentos e respeita aspas", () => {
    assert.deepEqual(tokenizeCommand(`npm test -- --grep "login button"`), ["npm", "test", "--", "--grep", "login button"]);
    assert.deepEqual(tokenizeCommand(`node a.js ''`), ["node", "a.js", ""]);
  });

  it("recusa operadores de shell e aspas abertas", () => {
    for (const command of ["npm test && rm -rf /", "git log | head", "node a.js > out", "echo $(id)", "npm test; ls"]) {
      assert.throws(() => tokenizeCommand(command), /Operador de shell/, command);
    }
    assert.throws(() => tokenizeCommand(`node "a.js`), /Aspas/);
  });
});

describe("evaluateCommand", () => {
  const allowed = (command: string) => evaluateCommand(command).allowed;

  it("permite testes, scripts e git de leitura", () => {
    assert.equal(allowed("npm test"), true);
    assert.equal(allowed("npm run check"), true);
    assert.equal(allowed("tsc --noEmit"), true);
    assert.equal(allowed("git status"), true);
    assert.equal(allowed("git --no-pager log"), false);
    assert.equal(allowed("git log --oneline -5"), true);
  });

  it("bloqueia instalação, publicação, git de escrita e executáveis fora da lista", () => {
    for (const command of [
      "npm install lodash", "npm i", "npm ci", "npm publish", "npm exec foo", "npm --global test",
      "git push", "git reset --hard", "git clean -fd", "git commit -m x", "git checkout .",
      "rm -rf /", "curl http://x", "bash -c ls", "sudo npm test",
      "node -e process.exit()", "node --eval=1", "cat .env", "node .env.js"
    ]) {
      assert.equal(allowed(command), false, command);
    }
  });

  it("impede o npx de baixar pacotes", () => {
    const verdict = evaluateCommand("npx vitest run");
    assert.ok(verdict.allowed);
    assert.ok(verdict.allowed && verdict.argv.join(" ") === "npx --no vitest run");
  });
});

describe("run_command", () => {
  it("pede aprovação e devolve exit code e saída", async () => {
    const { promise, requests } = run("node ok.js");
    const output = await promise;

    assert.equal(requests[0].kind, "command");
    assert.ok(requests[0].kind === "command" && requests[0].command === "node ok.js");
    assert.match(output, /exit code 0/);
    assert.match(output, /tudo certo/);
  });

  it("reporta falha com exit code diferente de zero", async () => {
    const output = await run("node fail.js").promise;
    assert.match(output, /exit code 3/);
    assert.match(output, /falhou/);
  });

  it("não executa quando negado ou bloqueado", async () => {
    const denied = run("node ok.js", "deny");
    await assert.rejects(denied.promise, /NEGOU/);

    const blocked = run("npm install x");
    await assert.rejects(blocked.promise, /bloqueado pela política/);
    assert.equal(blocked.requests.length, 0);
  });

  it("não repassa chaves de API ao processo", async () => {
    const previous = process.env.OPENAI_API_KEY;
    process.env.OPENAI_API_KEY = "sk-teste";

    try {
      const output = await run("node env.js").promise;
      assert.match(output, /key=ausente/);
    } finally {
      if (previous === undefined) {
        delete process.env.OPENAI_API_KEY;
      } else {
        process.env.OPENAI_API_KEY = previous;
      }
    }
  });

  it("encerra o processo ao estourar o tempo limite", async () => {
    const previous = process.env.COMMAND_TIMEOUT_MS;
    process.env.COMMAND_TIMEOUT_MS = "500";

    try {
      const { promise, requests } = run("node hang.js");
      const output = await promise;
      assert.ok(requests[0].kind === "command" && requests[0].timeoutMs === 500);
      assert.match(output, /tempo esgotado/);
    } finally {
      if (previous === undefined) {
        delete process.env.COMMAND_TIMEOUT_MS;
      } else {
        process.env.COMMAND_TIMEOUT_MS = previous;
      }
    }
  });
});
