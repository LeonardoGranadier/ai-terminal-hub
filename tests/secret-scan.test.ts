import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { redactSecrets, SECRET_MARKER } from "../src/core/secret-scan.js";
import { createDefaultTools } from "../src/agents/tool-registry.js";
import { evaluateCommand, SENSITIVE_EXCLUSION_LABEL } from "../src/tools/command-policy.js";
import { isSensitiveFile } from "../src/workspace/file-permissions.js";
import { isProtectedSegment } from "../src/workspace/ignore-rules.js";
import { ProjectContext } from "../src/workspace/project-context.js";

// Montados em tempo de execução para que scanners de segredo não acusem o próprio teste.
const fake = {
  openai: "sk-" + "proj-" + "a1B2c3D4e5F6g7H8i9J0k1L2",
  anthropic: "sk-" + "ant-" + "api03-" + "x".repeat(30),
  github: "gh" + "p_" + "A1b2C3d4".repeat(5),
  aws: "AK" + "IA" + "ABCDEFGHIJ123456",
  google: "AI" + "za" + "Sy" + "B".repeat(33),
  jwt: "ey" + "J" + "hbGciOiJIUzI1NiJ9.ey" + "J" + "zdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJlLXZhbHVl",
  pem: "-----BEGIN " + "RSA PRIVATE KEY-----\nMIIEow\nabc\n-----END " + "RSA PRIVATE KEY-----"
};

describe("redactSecrets", () => {
  it("omite chaves conhecidas", () => {
    for (const [name, secret] of Object.entries(fake)) {
      const result = redactSecrets(`antes ${secret} depois`);
      assert.equal(result.count, 1, name);
      assert.ok(!result.text.includes(secret), name);
      assert.ok(result.text.includes(SECRET_MARKER), name);
      assert.match(result.text, /^antes .* depois$/s, name);
    }
  });

  it("omite chave privada sem o fim (leitura parcial)", () => {
    const result = redactSecrets("x\n-----BEGIN " + "PRIVATE KEY-----\nMIIE\nabc");
    assert.equal(result.text, "x\n[segredo omitido: chave privada]");
  });

  it("mantém o nome da variável e omite só o valor", () => {
    const env = redactSecrets("DB_PASSWORD=hunter2!\nexport GITHUB_TOKEN=\"abc123xyz\"\nPORT=3000");
    assert.equal(env.text, "DB_PASSWORD=[segredo omitido: variável sensível]\nexport GITHUB_TOKEN=\"[segredo omitido: variável sensível]\"\nPORT=3000");

    const json = redactSecrets(`{ "password": "s3nh4-forte", "user": "ana" }`);
    assert.equal(json.text, `{ "password": "[segredo omitido: valor sensível]", "user": "ana" }`);

    const url = redactSecrets("DATABASE=postgres://app:minhasenha@db:5432/app");
    assert.equal(url.text, "DATABASE=postgres://app:[segredo omitido: senha em URL]@db:5432/app");
  });

  it("detecta nos formatos do read_file, do search_code e de diffs", () => {
    for (const line of ["   12  API_KEY=valorreal", "config.yml:3: API_KEY=valorreal", "+API_KEY=valorreal"]) {
      const result = redactSecrets(line);
      assert.equal(result.count, 1, line);
      assert.ok(!result.text.includes("valorreal"), line);
    }
  });

  it("não acusa código comum, números e booleanos", () => {
    const code = [
      "const apiKey = process.env.OPENAI_API_KEY;",
      "MAX_TOKENS=4000",
      "COMMAND_TIMEOUT=1.5",
      "REQUIRE_TOKEN=true",
      "API_KEY=${API_KEY}",
      "if (!password) throw new Error(\"Informe a senha\");",
      "type: \"password\"",
      "const task-manager = 1;"
    ].join("\n");

    assert.deepEqual(redactSecrets(code), { text: code, count: 0, kinds: [] });
  });
});

describe("segredos nas ferramentas", () => {
  let root: string;
  let workspace: ProjectContext;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "ai-hub-secret-"));
    workspace = new ProjectContext(root);
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("read_file e search_code não entregam o segredo ao modelo e avisam a interface", async () => {
    writeFileSync(join(root, "config.ts"), `export const client = new OpenAI({ apiKey: "${fake.openai}" });\n`);
    const events: [string, number][] = [];
    const context = { onSecretsRedacted: (tool: string, count: number) => { events.push([tool, count]); } };
    const tools = createDefaultTools(workspace);

    const read = await tools.execute("read_file", { path: "config.ts" }, context);
    const search = await tools.execute("search_code", { query: "OpenAI" }, context);

    for (const output of [read, search]) {
      assert.ok(!output.includes(fake.openai));
      assert.match(output, /segredo\(s\).*substituído/);
    }

    assert.deepEqual(events, [["read_file", 1], ["search_code", 1]]);
  });

  it("edit_file recusa gravar o marcador no lugar do segredo", async () => {
    const original = `const token = "${fake.github}";\nconst x = 1;\n`;
    writeFileSync(join(root, "a.ts"), original);

    await assert.rejects(
      createDefaultTools(workspace).execute(
        "edit_file",
        { path: "a.ts", old_text: "const x = 1;", new_text: "const token = \"[segredo omitido: token GitHub]\";\nconst x = 2;" },
        { approve: async () => "approve" }
      ),
      /segredo omitido/
    );
    assert.equal(readFileSync(join(root, "a.ts"), "utf8"), original);
  });

  it("nota sem arquivos sensíveis versionados", async () => {
    const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
    git("init", "-q");
    writeFileSync(join(root, ".env"), "SENHA=local\n");
    writeFileSync(join(root, "a.ts"), "export const a = 1;\n");
    git("add", "a.ts");

    const output = await createDefaultTools(workspace).execute("run_command", { command: "git ls-files" }, { approve: async () => "approve" });
    assert.match(output, /Nenhum arquivo sensível .* está versionado/);
  });

  it("git_diff não mostra arquivos sensíveis versionados", async () => {
    const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
    git("init", "-q");
    git("config", "user.email", "teste@exemplo.com");
    git("config", "user.name", "Teste");
    git("config", "commit.gpgsign", "false");
    writeFileSync(join(root, ".env"), "SENHA=antiga\n");
    writeFileSync(join(root, "secrets.yml"), "senha: antiga\n");
    writeFileSync(join(root, "a.ts"), "export const a = 1;\n");
    git("add", "-A", "-f");
    git("commit", "-qm", "inicial");
    writeFileSync(join(root, ".env"), "SENHA=nova-vazada\n");
    writeFileSync(join(root, "secrets.yml"), "senha: nova-vazada\n");
    writeFileSync(join(root, "a.ts"), "export const a = 2;\n");

    const diff = await createDefaultTools(workspace).execute("git_diff", {});

    assert.match(diff, /export const a = 2/);
    assert.ok(!diff.includes("nova-vazada"));
    assert.match(diff, /omitidos desta saída.*\.env, secrets\.yml/);
  });

  it("git log -p, show e ls-files via run_command não mostram arquivos sensíveis commitados", async () => {
    const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
    git("init", "-q");
    git("config", "user.email", "teste@exemplo.com");
    git("config", "user.name", "Teste");
    git("config", "commit.gpgsign", "false");
    writeFileSync(join(root, ".env"), "SENHA=vazada-no-historico\n");
    writeFileSync(join(root, "secrets.yml"), "senha: vazada-no-historico\n");
    writeFileSync(join(root, "a.ts"), "export const a = 1;\n");
    git("add", "-A", "-f");
    git("commit", "-qm", "inicial");

    const commands: string[] = [];
    const context = {
      approve: async (request: { kind: string; command?: string }) => {
        commands.push(request.command ?? "");
        return "approve" as const;
      }
    };
    const tools = createDefaultTools(workspace);

    for (const command of ["git log -p", "git show HEAD", "git ls-files -s", "git log --stat a.ts", "git show HEAD -- ."]) {
      const output = await tools.execute("run_command", { command }, context);

      assert.match(output, /exit code 0/, command);
      assert.match(output, /a\.ts/, command);
      assert.ok(!output.includes("vazada"), command);
      // A primeira linha (o comando) e a nota final citam os nomes; o conteúdo do git, não.
      const gitOutput = output.split("\n").slice(1).filter(line => !line.startsWith("[Arquivos sensíveis")).join("\n");
      assert.ok(!gitOutput.includes(".env") && !gitOutput.includes("secrets.yml"), command);
    }

    // Sem a nota, o modelo concluía que os arquivos não estavam versionados.
    const note = await tools.execute("run_command", { command: "git ls-files" }, context);
    assert.match(note, /Arquivos sensíveis versionados .*: \.env, secrets\.yml\./);

    // Removido do índice, mas ainda no histórico.
    git("rm", "-q", "--cached", ".env", "secrets.yml");
    git("commit", "-qm", "remove segredos");
    const history = await tools.execute("run_command", { command: "git ls-files" }, context);
    assert.match(history, /Arquivos sensíveis versionados .*: \.env, secrets\.yml\./);

    assert.equal(commands[0], `git log -p -- . ${SENSITIVE_EXCLUSION_LABEL}`);
    assert.equal(commands[3], `git log --stat -- a.ts ${SENSITIVE_EXCLUSION_LABEL}`);
  });
});

describe("arquivos sensíveis", () => {
  it("reconhece credenciais pelo nome", () => {
    for (const name of [
      "credentials.json", ".git-credentials", ".netrc", "id_ecdsa", "secrets.yml", "secret.json",
      "service-account-prod.json", "client_secret_123.json", "server.pem", "chave.key", "config/.envrc"
    ]) {
      assert.equal(isSensitiveFile(name), true, name);
    }

    for (const name of ["secrets.ts", "keys.ts", "credentials.ts", "package.json"]) {
      assert.equal(isSensitiveFile(name), false, name);
    }
  });

  it("reconhece nomes que o Windows e o macOS tratam como iguais", () => {
    for (const name of ["id_rsa.", "secrets.yml ", ".ENV", "Credentials.JSON"]) {
      assert.equal(isSensitiveFile(name), true, name);
    }

    for (const segment of [".git", ".GIT", ".git.", "Node_Modules", "DIST "]) {
      assert.equal(isProtectedSegment(segment), true, segment);
    }

    assert.equal(isProtectedSegment("src"), false);
  });

  it("run_command recusa argumentos que apontam para credenciais", () => {
    for (const command of [
      "git show HEAD:config/credentials.json", "git blame secrets.yml", "git log -p -- server.pem",
      "node read.js --file=service-account.json", "git show HEAD:.ENV"
    ]) {
      assert.equal(evaluateCommand(command).allowed, false, command);
    }

    assert.equal(evaluateCommand("git show HEAD:src/a.ts").allowed, true);
  });
});

describe("terceira revisão: logins das nuvens", () => {
  it("pastas de login da AWS, do Google e de chaves ficam bloqueadas, mesmo com o ai-hub na pasta pessoal", () => {
    for (const path of [
      ".aws/sso/cache/abc123.json", ".aws/cli/cache/def.json", "/home/u/.config/gcloud/application_default_credentials.json",
      "C:\\Users\\u\\AppData\\Roaming\\gcloud\\legacy_credentials\\a\\adc.json", ".azure/msal_token_cache.json",
      ".kube/config.yaml", ".ssh/known_hosts.json", ".AWS./sso/cache/x.json"
    ]) {
      assert.equal(isSensitiveFile(path), true, path);
    }

    for (const path of ["src/gcloud/deploy.ts", "infra/aws/main.ts", "docs/ssh.md"]) {
      assert.equal(isSensitiveFile(path), false, path);
    }

    assert.equal(evaluateCommand("git show HEAD:.aws/sso/cache/x.json").allowed, false);
  });

  it("credenciais da AWS em ini e tokens do Google em JSON são omitidos", () => {
    const ini = "[default]\naws_access_key_id = AKIA-curta\naws_secret_access_key = " + "wJalrXUtnFEMI/K7MDENG/bPxRfiCY" + "EXAMPLEKEY" +
      "\naws_session_token = " + "IQoJb3JpZ2luX2VjE" + "x".repeat(20);
    const json = JSON.stringify({
      refresh_token: "1//0" + "g".repeat(40),
      Credentials: { SecretAccessKey: "abcdefgh" + "1".repeat(20), SessionToken: "IQoJ" + "y".repeat(30) }
    });

    for (const text of [ini, json]) {
      const { text: safe } = redactSecrets(text);
      assert.ok(!/wJalr|IQoJ|1\/\/0g|abcdefgh/.test(safe), safe);
    }
  });
});
