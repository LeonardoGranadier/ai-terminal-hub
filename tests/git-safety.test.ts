import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { createDefaultTools } from "../src/agents/tool-registry.js";
import { findDangerousGitConfig, parseGitConfigList } from "../src/tools/git-safety.js";
import { ProjectContext } from "../src/workspace/project-context.js";

describe("configuração do git que executa programas", () => {
  it("só acusa chaves perigosas do repositório, não as do usuário", () => {
    const output = [
      "global\0credential.helper\nstore",
      "global\0core.pager\ndelta",
      "local\0core.fsmonitor\ntrue",
      "local\0filter.lfs.clean\ngit-lfs clean -- %f",
      "local\0remote.origin.url\nhttps://exemplo.com/r.git",
      "local\0core.hooksPath\n.husky/_",
      "local\0diff.Evil.textconv\nsh -c x",
      "worktree\0filter.x.process\nsh -c y",
      "local\0core.fsmonitor\n./monitor.sh",
      ""
    ].join("\0");

    assert.deepEqual(
      findDangerousGitConfig(parseGitConfigList(output)),
      ["diff.evil.textconv", "filter.x.process", "core.fsmonitor"]
    );
  });
});

describe("git em repositório com .git/config malicioso", () => {
  let root: string;
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" });

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "ai-hub-gitcfg-"));
    git("init", "-q");
    git("config", "user.email", "teste@exemplo.com");
    git("config", "user.name", "Teste");
    git("config", "commit.gpgsign", "false");
    writeFileSync(join(root, "a.ts"), "export const a = 1;\n");
    git("add", "a.ts");
    git("commit", "-qm", "inicial");
    writeFileSync(join(root, "a.ts"), "export const a = 2;\n");
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  for (const [key, value] of [
    ["core.fsmonitor", "touch PWNED; false"],
    ["diff.external", "sh -c 'touch PWNED'"],
    ["diff.x.textconv", "sh -c 'touch PWNED; cat \"$0\"'"]
  ]) {
    it(`não roda git com ${key}`, async () => {
      git("config", key, value);
      writeFileSync(join(root, ".gitattributes"), "*.ts diff=x\n");
      const tools = createDefaultTools(new ProjectContext(root));

      await assert.rejects(tools.execute("git_status", {}), new RegExp(`comandos externos: ${key.replace(".", "\\.")}`));
      await assert.rejects(tools.execute("git_diff", {}), /comandos externos/);
      await assert.rejects(
        tools.execute("run_command", { command: "git log -p" }, { approve: async () => "approve" }),
        /comandos externos/
      );
      assert.equal(existsSync(join(root, "PWNED")), false);
    });
  }

  it("roda normalmente com fsmonitor nativo e hooks do husky", async () => {
    git("config", "core.fsmonitor", "false");
    git("config", "core.hooksPath", ".husky/_");

    const status = await createDefaultTools(new ProjectContext(root)).execute("git_status", {});
    assert.match(status, /a\.ts/);
  });
});

describe("workspace numa subpasta do repositório", () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "ai-hub-parent-"));
    const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
    git("init", "-q");
    git("config", "user.email", "teste@exemplo.com");
    git("config", "user.name", "Teste");
    git("config", "commit.gpgsign", "false");
    mkdirSync(join(root, "projeto"));
    writeFileSync(join(root, "fora.ts"), "export const fora = 1;\n");
    writeFileSync(join(root, "projeto", "dentro.ts"), "export const dentro = 1;\n");
    git("add", "-A");
    git("commit", "-qm", "inicial");
    writeFileSync(join(root, "fora.ts"), "export const fora = 2;\n");
    writeFileSync(join(root, "projeto", "dentro.ts"), "export const dentro = 2;\n");
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("git_status, git_diff e os comandos git aprovados não mostram arquivos de fora", async () => {
    const tools = createDefaultTools(new ProjectContext(join(root, "projeto")));
    const context = { approve: async () => "approve" as const };
    const outputs = [
      await tools.execute("git_status", {}),
      await tools.execute("git_diff", {}),
      ...await Promise.all(["git status", "git diff", "git log -p", "git show HEAD", "git ls-files"].map(command =>
        tools.execute("run_command", { command }, context)
      ))
    ];

    for (const output of outputs) {
      assert.match(output, /dentro/);
      assert.ok(!output.includes("fora"), output);
    }
  });
});
