import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
  createDefaultTools,
  ToolDeniedError,
  type ApprovalDecision,
  type ApprovalRequest
} from "../src/agents/tool-registry.js";
import { evaluateCommand } from "../src/tools/command-policy.js";
import { ProjectContext } from "../src/workspace/project-context.js";

let root: string;
let workspace: ProjectContext;

const git = (...args: string[]) =>
  execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();

function init(withInitialCommit = true): void {
  git("init", "-q");
  git("config", "user.email", "teste@exemplo.com");
  git("config", "user.name", "Teste");
  git("config", "commit.gpgsign", "false");

  if (withInitialCommit) {
    writeFileSync(join(root, "a.ts"), "export const a = 1;\n");
    writeFileSync(join(root, "b.ts"), "export const b = 1;\n");
    git("add", "-A");
    git("commit", "-qm", "inicial");
  }
}

function commit(args: Record<string, unknown>, decision: ApprovalDecision = "approve", changed: string[] = []) {
  const requests: ApprovalRequest[] = [];
  const promise = createDefaultTools(workspace).execute("git_commit", args, {
    approve: async request => {
      requests.push(request);
      return decision;
    },
    changedFiles: () => changed
  });

  return { promise, requests };
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ai-hub-git-"));
  workspace = new ProjectContext(root);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("git_commit", () => {
  it("commita só os arquivos indicados e preserva o stage do usuário", async () => {
    init();
    writeFileSync(join(root, "a.ts"), "export const a = 2;\n");
    writeFileSync(join(root, "b.ts"), "export const b = 2;\n");
    git("add", "b.ts"); // o usuário deixou b.ts no stage

    const { promise, requests } = commit({ message: "ajusta a", paths: "a.ts" });
    const output = await promise;

    assert.match(output, /^Commit [0-9a-f]+ criado/);
    assert.equal(git("show", "--name-only", "--format=%s", "HEAD"), "ajusta a\n\na.ts");
    assert.equal(git("diff", "--cached", "--name-only"), "b.ts", "b.ts continua no stage");

    const request = requests[0];
    assert.ok(request.kind === "commit");
    assert.deepEqual(request.plan.files, ["a.ts"]);
    assert.deepEqual(request.plan.status, [" M a.ts"]);
    assert.match(request.plan.stat, /a\.ts/);
  });

  it("usa os arquivos alterados na tarefa quando paths não é informado", async () => {
    init();
    mkdirSync(join(root, "src"));
    writeFileSync(join(root, "src", "novo.ts"), "export {};\n");

    await commit({ message: "cria novo" }, "approve", ["src/novo.ts"]).promise;

    assert.equal(git("show", "--name-only", "--format=", "HEAD"), "src/novo.ts");
  });

  it("aceita mensagem com '..' e várias linhas", async () => {
    init();
    writeFileSync(join(root, "a.ts"), "export const a = 3;\n");

    await commit({ message: "ajusta a..b\n\ndetalhe", paths: "a.ts" }).promise;

    assert.equal(git("log", "-1", "--format=%B"), "ajusta a..b\n\ndetalhe");
  });

  it("funciona no primeiro commit do repositório", async () => {
    init(false);
    writeFileSync(join(root, "a.ts"), "x\n");

    await commit({ message: "primeiro", paths: "a.ts" }).promise;

    assert.equal(git("log", "--format=%s"), "primeiro");
  });

  it("não commita quando o usuário nega", async () => {
    init();
    writeFileSync(join(root, "a.ts"), "export const a = 9;\n");

    await assert.rejects(
      commit({ message: "x", paths: "a.ts" }, "deny").promise,
      (error: unknown) => error instanceof ToolDeniedError && error.kind === "commit"
    );
    assert.equal(git("log", "--format=%s"), "inicial");
    assert.equal(git("diff", "--cached", "--name-only"), "", "nada foi para o stage");
  });

  it("recusa arquivos sensíveis, protegidos, de fora ou sem alterações", async () => {
    init();
    writeFileSync(join(root, ".env"), "SECRET=1\n");
    mkdirSync(join(root, "node_modules"));
    writeFileSync(join(root, "node_modules", "x.js"), "x\n");

    await assert.rejects(commit({ message: "x", paths: ".env" }).promise, /sensível/);
    await assert.rejects(commit({ message: "x", paths: "node_modules/x.js" }).promise, /protegido/);
    await assert.rejects(commit({ message: "x", paths: "../fora.ts" }).promise, /fora do workspace/);
    await assert.rejects(commit({ message: "x", paths: "a.ts" }).promise, /não têm alterações/);
    await assert.rejects(commit({ message: "   ", paths: "a.ts" }).promise, /mensagem/);
    await assert.rejects(commit({ message: "x" }).promise, /Nenhum arquivo/);
  });

  it("recusa fora de um repositório Git", async () => {
    writeFileSync(join(root, "a.ts"), "x\n");
    await assert.rejects(commit({ message: "x", paths: "a.ts" }).promise, /não é um repositório Git/);
  });

  it("mostra na aprovação os hooks ativos, inclusive os do core.hooksPath", async () => {
    init();
    writeFileSync(join(root, "a.ts"), "export const a = 2;\n");
    const hooks = join(root, ".git", "hooks");
    writeFileSync(join(hooks, "pre-commit"), "#!/bin/sh\nexit 0\n");
    chmodSync(join(hooks, "pre-commit"), 0o755);
    // Sem permissão de execução: o git não roda (exceto no Windows).
    writeFileSync(join(hooks, "commit-msg"), "#!/bin/sh\nexit 0\n");
    chmodSync(join(hooks, "commit-msg"), 0o644);

    const first = commit({ message: "x", paths: "a.ts" }, "deny");
    await assert.rejects(first.promise, ToolDeniedError);
    const plan = first.requests[0].kind === "commit" ? first.requests[0].plan : null;
    assert.deepEqual(plan?.hooks, process.platform === "win32" ? ["pre-commit", "commit-msg"] : ["pre-commit"]);
    assert.equal(plan?.hooksDir, ".git/hooks");

    mkdirSync(join(root, ".husky", "_"), { recursive: true });
    writeFileSync(join(root, ".husky", "_", "commit-msg"), "#!/bin/sh\nexit 0\n");
    chmodSync(join(root, ".husky", "_", "commit-msg"), 0o755);
    git("config", "core.hooksPath", ".husky/_");

    const second = commit({ message: "x", paths: "a.ts" }, "deny");
    await assert.rejects(second.promise, ToolDeniedError);
    const husky = second.requests[0].kind === "commit" ? second.requests[0].plan : null;
    assert.deepEqual(husky?.hooks, ["commit-msg"]);
    assert.equal(husky?.hooksDir, ".husky/_");
  });

  it("run_command continua sem permitir git commit", () => {
    assert.equal(evaluateCommand("git commit -m x").allowed, false);
    assert.equal(evaluateCommand("git add -A").allowed, false);
    assert.equal(evaluateCommand("git push").allowed, false);
  });
});
