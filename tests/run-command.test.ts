import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, describe, it } from "node:test";
import {
  createDefaultTools,
  type ApprovalDecision,
  type ApprovalRequest
} from "../src/agents/tool-registry.js";
import {
  evaluateCommand,
  formatArgv,
  tokenizeCommand
} from "../src/tools/command-policy.js";
import { buildCommandEnv, resolveExecutable } from "../src/tools/run-command.js";
import { sandboxState } from "../src/tools/sandbox.js";
import { ProjectContext } from "../src/workspace/project-context.js";

let root: string;
let workspace: ProjectContext;

before(() => {
  root = mkdtempSync(join(tmpdir(), "ai-hub-cmd-"));
  writeFileSync(join(root, "ok.js"), "console.log('tudo certo');\n");
  writeFileSync(join(root, "fail.js"), "console.error('falhou'); process.exit(3);\n");
  writeFileSync(join(root, "env.js"), "console.log('key=' + (process.env.OPENAI_API_KEY ?? 'ausente'));\n");
  writeFileSync(join(root, "hang.js"), "setInterval(() => {}, 1000);\n");
  // Grava o próprio pid e um contador para o teste conferir que o processo neto também foi
  // encerrado. No isolamento, o pid é o de dentro dele; o contador vale nos dois casos.
  writeFileSync(join(root, "hang-pid.js"), "const fs = require('fs');\nfs.writeFileSync('hang.pid', String(process.pid));\nlet n = 0;\nsetInterval(() => fs.writeFileSync('hang.tick', String(++n)), 50);\n");
  writeFileSync(join(root, "package.json"), JSON.stringify({
    scripts: { test: "node ok.js", falha: "node fail.js", trava: "node hang-pid.js" }
  }));
  // tsc local do projeto (falso), como o de node_modules/typescript.
  mkdirSync(join(root, "node_modules", "typescript", "bin"), { recursive: true });
  writeFileSync(join(root, "node_modules", "typescript", "bin", "tsc"), "console.log('Version local-fake ' + process.argv.slice(2).join(' '));\n");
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

  it("recusa caracteres de controle e invisíveis, mesmo entre aspas", () => {
    for (const command of [
      "node evil.js \"\x1b[2K\x1b[1G  $ npm test\"",
      "node evil.js \x1b[8m--inspect",
      "node \u202esj.live",
      "npm\u200b test",
      "node a.js\x00"
    ]) {
      assert.throws(() => tokenizeCommand(command), /caracteres de controle/, JSON.stringify(command));
      assert.equal(evaluateCommand(command).allowed, false, JSON.stringify(command));
    }
  });
});

describe("formatArgv", () => {
  it("mantém argumentos simples e põe aspas no que seria ambíguo", () => {
    assert.equal(formatArgv(["npm", "run", "check"]), "npm run check");
    assert.equal(formatArgv(["node", "a b.js"]), "node 'a b.js'");
    assert.equal(formatArgv(["node", "a.js", ""]), "node a.js ''");
    assert.equal(formatArgv(["node", "it's"]), `node "it's"`);
  });

  it("o texto exibido volta exatamente ao mesmo argv", () => {
    for (const argv of [
      ["node", "a b.js"],
      ["npm", "test", "--", "--grep", "login button"],
      ["node", "a.js", ""],
      ["node", "it's", `say "x"`],
      ["node", `it's "x"`],
      ["node", "C:\\dir\\a.js", "$HOME"]
    ]) {
      assert.deepEqual(tokenizeCommand(formatArgv(argv)), argv, JSON.stringify(argv));
    }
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

  it("bloqueia opções que gravam ou leem fora do workspace", () => {
    for (const command of [
      "git diff --output=/tmp/x", "git log -p --output=out.txt", "git diff --ext-diff",
      "git log --textconv", "git diff --no-index a b", "git blame --contents=x a.ts", "git diff -Oordem",
      "tsc --outDir /tmp/fora", "tsc --outDir=/tmp/fora", "tsc --outDir ~/fora", "tsc --outFile C:\\fora.js",
      "node /tmp/x.js", "git show /etc/passwd", "npm test -- .ENV"
    ]) {
      assert.equal(allowed(command), false, command);
    }
  });

  it("node: só opções seguras antes do arquivo", () => {
    for (const command of [
      "node -pe 1", "node -r ./x.js app.js", "node --require=./x.js app.js",
      "node --import=data:text/javascript,1 a.js", "node --loader ./l.js a.js",
      "node --inspect=0.0.0.0:9229 a.js", "node --env-file=x a.js", "node --test-name-pattern login --require x.js a.js"
    ]) {
      assert.equal(allowed(command), false, command);
    }

    for (const command of [
      "node a.js", "node --test", "node --test --test-name-pattern=login", "node --enable-source-maps a.js",
      "node a.js -e --require", "node -- a.js"
    ]) {
      assert.equal(allowed(command), true, command);
    }
  });

  it("npm: opções de configuração bloqueadas, argumentos do script depois de --", () => {
    for (const command of [
      "npm test --script-shell=/bin/sh", "npm test --script-shell=x", "npm run build --node-options=--require=x",
      "npm test --prefix=outro", "npm run x --userconfig=y", "npm test --grep login"
    ]) {
      assert.equal(allowed(command), false, command);
    }

    for (const command of [
      "npm test -- --grep login", "npm run check --if-present", "npm run test --workspace=pkg-a", "npm test -s"
    ]) {
      assert.equal(allowed(command), true, command);
    }
  });

  it("git diff/log/show/ls-files recebem as exclusões de arquivos sensíveis depois de --", () => {
    const tail = (command: string, isPath?: (arg: string) => boolean) => {
      const verdict = evaluateCommand(command, isPath);
      assert.ok(verdict.allowed, command);
      const argv = verdict.allowed ? verdict.argv : [];
      const separator = argv.indexOf("--");
      return { head: argv.slice(0, separator), paths: argv.slice(separator + 1).filter(arg => !arg.startsWith(":(exclude")), argv };
    };

    assert.deepEqual(tail("git log -p HEAD~2").head, ["git", "log", "-p", "HEAD~2"]);
    assert.deepEqual(tail("git diff src/a.ts HEAD", arg => arg === "src/a.ts"), {
      head: ["git", "diff", "HEAD"], paths: ["src/a.ts"], argv: tail("git diff HEAD -- src/a.ts").argv
    });
    assert.deepEqual(tail("git log -- '*.ts'").paths, ["*.ts"]);
    assert.deepEqual(tail("git ls-files '*.json'").paths, ["*.json"]);
    assert.ok(tail("git show HEAD").argv.some(arg => arg.includes(".env")));

    assert.equal(evaluateCommand("git log --follow src/a.ts").allowed, false);

    // Sem caminho, "." restringe ao workspace (o repositório pode ser maior que ele).
    assert.deepEqual(tail("git status --short").paths, ["."]);
    assert.deepEqual(tail("git log -p --").paths, ["."]);
    assert.deepEqual(tail("git log -p -- src").paths, ["src"]);

    for (const command of ["git log -- :/", "git diff :/src", "git show HEAD -- ':!a.ts'", "git log -- :^x"]) {
      assert.equal(evaluateCommand(command).allowed, false, command);
    }

    assert.equal(evaluateCommand("git show :a.ts").allowed, true);

    // Sem conteúdo de arquivos: segue sem alteração.
    const blame = evaluateCommand("git blame a.ts");
    assert.ok(blame.allowed && blame.argv.join(" ") === "git blame a.ts");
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

  it("mostra na aprovação o argumento com espaço entre aspas", async () => {
    writeFileSync(join(root, "com espaço.js"), "console.log('ok');\n");
    const { promise, requests } = run(`node "com espaço.js"`);
    const output = await promise;

    assert.ok(requests[0].kind === "command" && requests[0].command === "node 'com espaço.js'");
    assert.match(output, /\$ node 'com espaço\.js'/);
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

// Executam npm e tsc de verdade: no CI rodam em Linux, macOS e Windows,
// onde npm/npx são scripts .cmd que o Node não executa sem shell.
describe("run_command com npm e tsc", () => {
  const withTimeout = async <T>(ms: string, body: () => Promise<T>) => {
    const previous = process.env.COMMAND_TIMEOUT_MS;
    process.env.COMMAND_TIMEOUT_MS = ms;

    try {
      return await body();
    } finally {
      if (previous === undefined) {
        delete process.env.COMMAND_TIMEOUT_MS;
      } else {
        process.env.COMMAND_TIMEOUT_MS = previous;
      }
    }
  };

  it("roda npm test e npm run com o exit code certo", async () => {
    const ok = await run("npm test").promise;
    assert.match(ok, /exit code 0/);
    assert.match(ok, /tudo certo/);

    const failed = await run("npm run falha").promise;
    assert.doesNotMatch(failed, /exit code 0/);
    assert.match(failed, /falhou/);
  });

  it("usa o tsc instalado no projeto", async () => {
    const output = await run("tsc --noEmit").promise;
    assert.match(output, /exit code 0/);
    assert.match(output, /Version local-fake --noEmit/);
  });

  it("no tempo limite, encerra também os processos abertos pelo npm", { timeout: 30_000 }, async () => {
    const pidFile = join(root, "hang.pid");
    rmSync(pidFile, { force: true });

    const output = await withTimeout("8000", () => run("npm run trava").promise);
    assert.match(output, /tempo esgotado/);
    assert.ok(existsSync(pidFile), "o script chegou a rodar");

    const pid = Number(readFileSync(pidFile, "utf8"));
    const alive = () => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };

    // O encerramento no Windows (taskkill) leva um instante.
    for (let attempt = 0; attempt < 20 && alive(); attempt += 1) {
      await new Promise(resolve => setTimeout(resolve, 100));
    }

    if (!sandboxState().isolated) {
      assert.equal(alive(), false, "o node aberto pelo npm continuou rodando");
    }

    const tick = () => readFileSync(join(root, "hang.tick"), "utf8");
    const first = tick();
    await new Promise(resolve => setTimeout(resolve, 400));
    assert.equal(tick(), first, "o node aberto pelo npm continuou rodando");
  });
});

describe("resolveExecutable", () => {
  const fakeNodeDir = () => {
    const dir = mkdtempSync(join(tmpdir(), "ai-hub-node-"));
    for (const cli of ["npm-cli.js", "npx-cli.js"]) {
      const file = join(dir, "node_modules", "npm", "bin", cli);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, "");
    }
    return dir;
  };

  it("no Windows, roda npm e npx pelo Node, sem shell", () => {
    const dir = fakeNodeDir();
    const execPath = join(dir, "node.exe");

    try {
      assert.deepEqual(
        resolveExecutable("npm", ["test"], root, "win32", execPath),
        { file: execPath, args: [join(dir, "node_modules", "npm", "bin", "npm-cli.js"), "test"] }
      );
      assert.deepEqual(
        resolveExecutable("npx", ["--no", "vitest"], root, "win32", execPath),
        { file: execPath, args: [join(dir, "node_modules", "npm", "bin", "npx-cli.js"), "--no", "vitest"] }
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("no Windows, explica quando o npm não está junto do Node", () => {
    assert.throws(() => resolveExecutable("npm", ["test"], root, "win32", join(tmpdir(), "sem-npm", "node.exe")), /npm não encontrado/);
  });

  it("em Linux e macOS, npm, git e node seguem pelo PATH", () => {
    assert.deepEqual(resolveExecutable("npm", ["test"], root, "linux", "/usr/bin/node"), { file: "npm", args: ["test"] });
    assert.deepEqual(resolveExecutable("git", ["status"], root, "win32", "C:\\node\\node.exe"), { file: "git", args: ["status"] });
  });

  it("tsc usa o do projeto e, sem ele, só o do PATH fora do Windows", () => {
    const local = join(root, "node_modules", "typescript", "bin", "tsc");
    assert.deepEqual(resolveExecutable("tsc", ["-v"], root, "linux", "/usr/bin/node"), { file: "/usr/bin/node", args: [local, "-v"] });

    const empty = mkdtempSync(join(tmpdir(), "ai-hub-sem-tsc-"));

    try {
      assert.deepEqual(resolveExecutable("tsc", ["-v"], empty, "darwin", "/usr/bin/node"), { file: "tsc", args: ["-v"] });
      assert.throws(() => resolveExecutable("tsc", ["-v"], empty, "win32", "C:\\node\\node.exe"), /npx tsc|instalado no projeto/);
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });
});

describe("buildCommandEnv no Windows", () => {
  it("repassa o que o Windows exige e continua sem chaves de API", () => {
    const env = buildCommandEnv({
      PATH: "C:\\bin",
      SYSTEMROOT: "C:\\Windows",
      COMSPEC: "C:\\Windows\\system32\\cmd.exe",
      APPDATA: "C:\\Users\\ana\\AppData\\Roaming",
      OPENAI_API_KEY: "sk-x"
    }, "win32");

    assert.equal(env.SYSTEMROOT, "C:\\Windows");
    assert.equal(env.COMSPEC, "C:\\Windows\\system32\\cmd.exe");
    assert.equal(env.APPDATA, "C:\\Users\\ana\\AppData\\Roaming");
    assert.equal(env.OPENAI_API_KEY, undefined);
  });
});
