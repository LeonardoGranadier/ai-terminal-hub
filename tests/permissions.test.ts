import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import {
  autoApproves,
  parsePermissionMode,
  permissionMode,
  resetPermissionSession,
  setPermissionMode
} from "../src/config/permissions.js";
import { createDefaultTools, type ApprovalRequest } from "../src/agents/tool-registry.js";
import { buildSystemPrompt } from "../src/agents/coding-agent.js";
import { applyChange, prepareCreate } from "../src/tools/edit-file.js";
import { sandboxState } from "../src/tools/sandbox.js";
import { ProjectContext } from "../src/workspace/project-context.js";

// Todos os testes deste arquivo trocam o modo; o setup.mjs fixa "perguntar" para os demais.
let home: string;
let root: string;
let outside: string;
let workspace: ProjectContext;
const prevHome = process.env.AI_HUB_HOME;

const FAKE_KEY = `sk-ant-api03-${"a".repeat(40)}`;

before(() => {
  home = mkdtempSync(join(tmpdir(), "ai-hub-perm-home-"));
  root = mkdtempSync(join(tmpdir(), "ai-hub-perm-"));
  outside = mkdtempSync(join(tmpdir(), "ai-hub-perm-fora-"));
  writeFileSync(join(root, ".env"), `ANTHROPIC_API_KEY=${FAKE_KEY}\n`);
  writeFileSync(join(root, "a.ts"), "export const a = 1;\n");
  writeFileSync(join(outside, "fora.txt"), "conteúdo de fora\n");
  workspace = new ProjectContext(root);
  process.env.AI_HUB_HOME = home;
});

after(() => {
  for (const dir of [home, root, outside]) {
    rmSync(dir, { recursive: true, force: true });
  }

  if (prevHome === undefined) { delete process.env.AI_HUB_HOME; } else { process.env.AI_HUB_HOME = prevHome; }
});

beforeEach(() => {
  resetPermissionSession();
  delete process.env.AI_HUB_PERMISSIONS;
  rmSync(join(home, "preferencias.json"), { force: true });
});

afterEach(() => {
  resetPermissionSession();
  process.env.AI_HUB_PERMISSIONS = "perguntar";
});

const fileRequest = { kind: "file" } as ApprovalRequest;
const commandRequest = { kind: "command" } as ApprovalRequest;

describe("modos de permissão", () => {
  it("padrão é perguntar; aceita apelidos", () => {
    assert.equal(permissionMode(), "perguntar");
    assert.equal(parsePermissionMode("Livre"), "livre");
    assert.equal(parsePermissionMode("bypass"), "livre");
    assert.equal(parsePermissionMode("edições"), "edicoes");
    assert.equal(parsePermissionMode("ask"), "perguntar");
    assert.equal(parsePermissionMode("tudo"), null);
  });

  it("ordem: sessão, depois AI_HUB_PERMISSIONS, depois o arquivo", () => {
    writeFileSync(join(home, "preferencias.json"), JSON.stringify({ permissions: "edicoes" }));
    assert.equal(permissionMode(), "edicoes");

    process.env.AI_HUB_PERMISSIONS = "livre";
    assert.equal(permissionMode(), "livre");

    setPermissionMode("perguntar");
    assert.equal(permissionMode(), "perguntar");
    assert.equal(JSON.parse(readFileSync(join(home, "preferencias.json"), "utf8")).permissions, "perguntar");
  });

  it("o que cada modo aprova sozinho", () => {
    assert.equal(autoApproves(fileRequest, "perguntar"), false);
    assert.equal(autoApproves(commandRequest, "perguntar"), false);
    assert.equal(autoApproves(fileRequest, "edicoes"), true);
    assert.equal(autoApproves(commandRequest, "edicoes"), false);
    assert.equal(autoApproves(commandRequest, "livre"), true);
    assert.equal(autoApproves({ kind: "commit" } as ApprovalRequest, "livre"), true);
  });
});

describe("modo perguntar mantém as travas", () => {
  it("bloqueia .env, fora do workspace e shell", async () => {
    const tools = createDefaultTools(workspace);
    await assert.rejects(tools.execute("read_file", { path: ".env" }), /sensível/);
    await assert.rejects(tools.execute("read_file", { path: join(outside, "fora.txt") }), /fora do workspace/);
    await assert.rejects(
      tools.execute("run_command", { command: "echo oi | cat" }, { approve: async () => "approve" }),
      /bloqueado/
    );
  });
});

describe("modo livre", () => {
  beforeEach(() => setPermissionMode("livre"));

  it("lê .env sem filtro de segredos e arquivos fora do workspace", async () => {
    const tools = createDefaultTools(workspace);
    assert.match(await tools.execute("read_file", { path: ".env" }), new RegExp(FAKE_KEY));
    assert.match(await tools.execute("read_file", { path: join(outside, "fora.txt") }), /conteúdo de fora/);
  });

  it("cria arquivos fora do workspace e em pastas protegidas", () => {
    const target = join(outside, "novo", "x.txt");
    mkdirSync(join(outside, "novo"));
    applyChange(workspace, prepareCreate(workspace, target, "oi\n"));
    assert.equal(readFileSync(target, "utf8"), "oi\n");

    mkdirSync(join(root, "dist"));
    applyChange(workspace, prepareCreate(workspace, "dist/gerado.js", "1\n"));
    assert.ok(existsSync(join(root, "dist", "gerado.js")));
  });

  it("run_command usa o shell, sem isolamento, e ainda passa pela aprovação", async () => {
    const requests: ApprovalRequest[] = [];
    const tools = createDefaultTools(workspace);
    const output = await tools.execute(
      "run_command",
      { command: "echo primeiro && echo segundo | tr a-z A-Z > saida.txt && cat saida.txt" },
      { approve: async request => { requests.push(request); return "approve"; } }
    );

    assert.match(output, /primeiro/);
    assert.match(output, /SEGUNDO/);
    assert.match(output, /exit code 0/);
    assert.equal(requests.length, 1);
    assert.equal(requests[0]?.kind === "command" && requests[0].isolated, false);
    assert.equal(sandboxState().isolated, false);
  });

  it("negar no modo livre ainda impede o comando", async () => {
    const tools = createDefaultTools(workspace);
    await assert.rejects(
      tools.execute("run_command", { command: "touch negado.txt" }, { approve: async () => "deny" }),
      /NEGOU/
    );
    assert.equal(existsSync(join(root, "negado.txt")), false);
  });

  it("o system prompt avisa o agente do modo livre e pede cuidado com ações destrutivas", () => {
    const prompt = buildSystemPrompt(workspace);
    assert.match(prompt, /Modo livre/);
    assert.match(prompt, /shell do sistema/);
    assert.match(prompt, /SOMENTE quando o usuário pedir/);
    assert.doesNotMatch(prompt, /Nunca tente instalar pacotes/);
  });
});
