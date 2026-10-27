import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, afterEach, before, describe, it } from "node:test";
import { createDefaultTools, type ApprovalRequest } from "../src/agents/tool-registry.js";
import { McpManager } from "../src/mcp/manager.js";
import { mergePolicies, NO_POLICY, parsePolicy, setPolicy, type Policy } from "../src/config/policy.js";
import { bubblewrapArgs, describeSandbox, macSandboxProfile, sandboxState, setSandboxProbe } from "../src/tools/sandbox.js";
import { ProjectContext } from "../src/workspace/project-context.js";

const parse = (value: unknown) => parsePolicy(JSON.stringify(value), "teste.json");
const withSandbox = (sandbox: Policy["sandbox"], sandboxNetwork: boolean | null = null): Policy =>
  ({ ...NO_POLICY, sources: ["teste.json"], sandbox, sandboxNetwork });

describe("política do isolamento", () => {
  it("aceita sandbox e sandboxNetwork e recusa valores inválidos", () => {
    assert.equal(parse({ sandbox: "required" }).sandbox, "required");
    assert.equal(parse({ sandboxNetwork: true }).sandboxNetwork, true);
    assert.equal(parse({}).sandbox, null);
    assert.throws(() => parse({ sandbox: "sim" }), /"sandbox" deve ser "off", "auto", "required"/);
    assert.throws(() => parse({ sandboxNetwork: "sim" }), /"sandboxNetwork" deve ser true ou false/);
    assert.equal(parse({}).sandboxMacExperimental, null);
    assert.equal(parse({ sandboxMacExperimental: true }).sandboxMacExperimental, true);
    assert.throws(() => parse({ sandboxMacExperimental: "sim" }), /"sandboxMacExperimental" deve ser true ou false/);
    // Opt-in para tentar isolar o macOS: qualquer política que ligue vale (a empresa não é desligada).
    assert.equal(mergePolicies([parse({ sandboxMacExperimental: true }), parse({})]).sandboxMacExperimental, true);
    assert.equal(mergePolicies([parse({}), parse({ sandboxMacExperimental: true })]).sandboxMacExperimental, true);
  });

  it("só a primeira política afrouxa; as seguintes só apertam", () => {
    const merged = (...policies: unknown[]) => mergePolicies(policies.map(parse));

    assert.equal(merged({ sandbox: "off" }).sandbox, "off");
    assert.equal(merged({ sandbox: "required" }, { sandbox: "off" }).sandbox, "required");
    assert.equal(merged({ sandbox: "off" }, { sandbox: "auto" }).sandbox, "auto");
    // A do sistema não opina: a do usuário (AI_HUB_POLICY) não desliga nem libera a rede.
    assert.equal(merged({}, { sandbox: "off" }).sandbox, null);
    assert.equal(merged({}, { sandbox: "required" }).sandbox, "required");
    assert.equal(merged({}, { sandboxNetwork: true }).sandboxNetwork, null);
    assert.equal(merged({ sandboxNetwork: true }, {}).sandboxNetwork, true);
    assert.equal(merged({ sandboxNetwork: true }, { sandboxNetwork: false }).sandboxNetwork, false);
    assert.equal(merged({ sandboxNetwork: false }, { sandboxNetwork: true }).sandboxNetwork, false);
  });

  it("sem política, isola sem rede quando o bwrap funciona", () => {
    setSandboxProbe({ bwrap: "/usr/bin/bwrap", reason: "" });

    try {
      assert.deepEqual(sandboxState(NO_POLICY, "linux"), { mode: "auto", isolated: true, backend: "bubblewrap", experimental: false, network: false, reason: "", blocked: false });
      assert.equal(sandboxState(withSandbox(null, true), "linux").network, true);
      assert.equal(sandboxState(withSandbox("off"), "linux").isolated, false);
      // Fora do Linux ainda não há isolamento: "required" bloqueia os comandos.
      assert.equal(sandboxState(withSandbox("auto"), "darwin").isolated, false);
      assert.equal(sandboxState(withSandbox("required"), "win32").blocked, true);
    } finally {
      setSandboxProbe(null);
    }
  });

  it("macOS: o isolamento experimental só liga com a opção explícita", () => {
    const mac = (extra: Partial<Policy> = {}) => sandboxState({ ...NO_POLICY, sources: ["t"], ...extra }, "darwin");

    // Sem a opção, o macOS fica sem isolamento, mesmo em "auto"; "required" bloqueia.
    assert.equal(mac().isolated, false);
    assert.match(mac().reason, /experimental.*sandboxMacExperimental/);
    assert.equal(mac({ sandbox: "required" }).blocked, true);

    // Com a opção e o sandbox-exec presente (que existe no macOS real), isola — marcado experimental.
    const hasSandboxExec = existsSync("/usr/bin/sandbox-exec");
    const on = mac({ sandboxMacExperimental: true });

    if (hasSandboxExec) {
      assert.equal(on.isolated, true);
      assert.equal(on.backend, "sandbox-exec");
      assert.equal(on.experimental, true);
      assert.match(describeSandbox(on), /EXPERIMENTAL, não verificado num Mac real/);
    } else {
      assert.equal(on.isolated, false);
      assert.match(on.reason, /sandbox-exec não foi encontrado/);
    }

    // "off" desliga mesmo com a opção ligada.
    assert.equal(mac({ sandbox: "off", sandboxMacExperimental: true }).isolated, false);
  });
});

describe("argumentos do bwrap", () => {
  const exists = (paths: string[]) => (path: string) => paths.includes(path);

  it("esconde a pasta pessoal e as temporárias e só monta o projeto para escrita", () => {
    const args = bubblewrapArgs({
      root: "/srv/projeto", network: false, file: "npm", env: { PATH: "/home/ana/.nvm/v22/bin:/usr/bin" },
      home: "/home/ana", execPath: "/home/ana/.nvm/v22/bin/node", configHome: "/home/ana/.config",
      exists: exists(["/home", "/run", "/tmp", "/home/ana", "/home/ana/.nvm/v22/bin/npm", "/home/ana/.gitconfig"])
    });
    const text = args.join(" ");

    assert.ok(text.startsWith("--unshare-all --die-with-parent --new-session --ro-bind / /"), text);
    assert.ok(!args.includes("--share-net"));
    assert.match(text, /--tmpfs \/home --tmpfs \/run --tmpfs \/tmp --tmpfs \/home\/ana/);
    assert.match(text, /--bind \/srv\/projeto \/srv\/projeto/);
    // O Node do nvm volta só para leitura, e a configuração do Git também.
    assert.match(text, /--ro-bind \/home\/ana\/\.nvm\/v22 \/home\/ana\/\.nvm\/v22/);
    assert.match(text, /--ro-bind \/home\/ana\/\.gitconfig \/home\/ana\/\.gitconfig/);
    assert.ok(text.endsWith("--chdir /srv/projeto --"), text);
    // Só o projeto aceita escrita.
    assert.deepEqual(args.flatMap((arg, i) => arg === "--bind" ? [args[i + 1]] : []), ["/srv/projeto"]);
  });

  it("com sandboxNetwork, compartilha a rede", () => {
    const args = bubblewrapArgs({ root: "/srv/projeto", network: true, file: "/usr/bin/git", env: {}, home: "/home/ana", exists: () => false });
    assert.ok(args.includes("--share-net"));
  });

  it("não monta com escrita um gitdir ligado que aponta para fora (repositório hostil)", () => {
    const home = mkdtempSync(join(tmpdir(), "ai-hub-home-"));
    const root = mkdtempSync(join(tmpdir(), "ai-hub-repo-"));
    const alvo = mkdtempSync(join(tmpdir(), "ai-hub-alvo-"));

    try {
      // Um repositório real (.git com HEAD) seria montado; um alvo arbitrário sem HEAD, não.
      const semHead = alvo;
      const comHead = mkdtempSync(join(tmpdir(), "ai-hub-wt-"));
      writeFileSync(join(comHead, "HEAD"), "ref: refs/heads/main\n");

      const bindsOf = (linked: string) => {
        writeFileSync(join(root, ".git"), `gitdir: ${linked}\n`);
        const args = bubblewrapArgs({ root, network: false, file: "git", env: {}, home, execPath: "/usr/bin/node" });
        return args.flatMap((arg, i) => arg === "--bind" ? [args[i + 1]] : []);
      };

      assert.ok(!bindsOf(semHead).includes(semHead), "montou com escrita um alvo sem HEAD");
      assert.ok(!bindsOf(home).includes(home), "montou a pasta pessoal com escrita");
      assert.ok(bindsOf(comHead).includes(comHead), "um worktree real deveria ser montado");
      rmSync(comHead, { recursive: true, force: true });
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(root, { recursive: true, force: true });
      rmSync(alvo, { recursive: true, force: true });
    }
  });

  it("os hooks e o config do Git ficam só para leitura, sobre o workspace", () => {
    const home = mkdtempSync(join(tmpdir(), "ai-hub-home-"));
    const root = mkdtempSync(join(tmpdir(), "ai-hub-repo-"));

    try {
      mkdirSync(join(root, ".git", "hooks"), { recursive: true });
      writeFileSync(join(root, ".git", "config"), "[core]\n");
      const args = bubblewrapArgs({ root, network: false, file: "git", env: {}, home, execPath: "/usr/bin/node" });
      const text = args.join(" ");

      // A proteção vem depois do --bind do workspace, para prevalecer.
      assert.ok(text.includes(`--ro-bind ${join(root, ".git", "hooks")} ${join(root, ".git", "hooks")}`), text);
      assert.ok(text.includes(`--ro-bind ${join(root, ".git", "config")} ${join(root, ".git", "config")}`), text);
      assert.ok(text.indexOf(`--bind ${root} ${root}`) < text.indexOf(`--ro-bind ${join(root, ".git", "hooks")}`), "a proteção vem depois do workspace");
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(root, { recursive: true, force: true });
    }
  });

  // Geração do perfil do macOS. É só o texto SBPL: NÃO prova que o kernel macOS o aplica (nenhum
  // Mac foi usado). Confere que o perfil nega por padrão, esconde a home, libera a toolchain e o
  // projeto, e respeita a rede.
  it("macOS: o perfil do sandbox-exec nega por padrão e protege a pasta pessoal (não verificado em Mac)", () => {
    const home = "/Users/ana";
    const profile = macSandboxProfile({ root: "/Users/ana/projeto", network: false, home, readOnly: ["/opt/mcp/servidor"] });

    assert.match(profile, /\(version 1\)/);
    assert.match(profile, /\(deny default\)/);
    assert.match(profile, /\(deny file-read\* \(subpath "\/Users\/ana"\)\)/);
    // A pasta do projeto fica dentro da home, mas volta a ser gravável.
    assert.match(profile, /\(allow file-write\* \(subpath "\/Users\/ana\/projeto"\)\)/);
    assert.match(profile, /\(deny network\*\)/);
    // A ordem importa: o deny da home vem antes do allow do projeto/toolchain.
    assert.ok(profile.indexOf('(deny file-read* (subpath "/Users/ana"))') < profile.indexOf('(allow file-read* (subpath "/opt/mcp/servidor"))') || !profile.includes("/opt/mcp/servidor"), profile);

    assert.match(macSandboxProfile({ root: "/p", network: true, home }), /\(allow network\*\)/);
  });

  it("recusa a raiz do sistema como projeto", () => {
    assert.throws(() => bubblewrapArgs({ root: "/", network: false, file: "git", env: {} }), /raiz do sistema/);
  });

  it("projeto na pasta pessoal: pastas e arquivos ocultos continuam escondidos", () => {
    const home = mkdtempSync(join(tmpdir(), "ai-hub-home-"));

    try {
      mkdirSync(join(home, ".ssh"));
      writeFileSync(join(home, ".npmrc"), "//registry.npmjs.org/:_authToken=x\n");
      const args = bubblewrapArgs({ root: home, network: false, file: "git", env: {}, home, execPath: "/usr/bin/node", configHome: join(home, ".config") });
      const text = args.join(" ");

      assert.ok(text.includes(`--tmpfs ${join(home, ".ssh")}`), text);
      assert.ok(text.includes(`--ro-bind /dev/null ${join(home, ".npmrc")}`), text);
      assert.ok(text.indexOf(`--bind ${home} ${home}`) < text.indexOf(join(home, ".ssh")), "a máscara vem depois do projeto");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

// Com o bwrap de verdade. Numa máquina sem ele (ou fora do Linux), os testes são pulados.
const isolated = sandboxState(NO_POLICY).isolated;

// Guarda do CI: lá o isolamento TEM de estar disponível, senão os testes acima seriam pulados em
// silêncio e a proteção principal deixaria de ser testada (ex.: o Ubuntu bloqueando o bwrap). Com
// AI_HUB_CI_REQUIRE_SANDBOX=1, isto falha em vez de pular. Numa máquina de quem desenvolve, sem a
// variável, continua pulando normalmente.
describe("isolamento disponível", { skip: !process.env.AI_HUB_CI_REQUIRE_SANDBOX && "só no CI (AI_HUB_CI_REQUIRE_SANDBOX)" }, () => {
  it("o bubblewrap funciona nesta máquina de CI", () => {
    const state = sandboxState(NO_POLICY);
    assert.ok(state.isolated, `isolamento indisponível no CI: ${state.reason}`);
  });
});

describe("comandos no isolamento", { skip: !isolated && "bubblewrap indisponível nesta máquina" }, () => {
  let root: string;
  let outside: string;
  let server: Server;
  let port: number;

  before(async () => {
    root = mkdtempSync(join(tmpdir(), "ai-hub-sandbox-"));
    outside = mkdtempSync(join(tmpdir(), "ai-hub-fora-"));
    writeFileSync(join(outside, "segredo.txt"), "chave-secreta\n");

    server = createServer(socket => socket.end("ola\n"));
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    port = (server.address() as { port: number }).port;

    const script = (name: string, code: string) => writeFileSync(join(root, name), code);
    // Os caminhos de fora vão dentro dos scripts: nos argumentos, o filtro de comandos já os recusa.
    script("ler-fora.js", `const fs = require("fs");
for (const path of ${JSON.stringify([join(outside, "segredo.txt")])}) {
  try { console.log(path + ": " + fs.readFileSync(path, "utf8").trim()); } catch (error) { console.log(path + ": " + error.code); }
}`);
    script("listar-home.js", `console.log(JSON.stringify(require("fs").readdirSync(require("os").homedir())));`);
    script("gravar.js", `const fs = require("fs");
fs.writeFileSync("dentro.txt", "ok");
try { fs.writeFileSync(${JSON.stringify(join(outside, "plantado.txt"))}, "x"); console.log("gravou fora"); } catch (error) { console.log("fora: " + error.code); }`);
    script("rede.js", `const socket = require("net").connect(Number(process.argv[2]), "127.0.0.1");
socket.on("data", data => { console.log("rede: " + String(data).trim()); socket.destroy(); });
socket.on("error", error => console.log("rede: " + error.code));`);
    script("dns.js", `require("dns").lookup("example.com", error => { if (error) { console.error(error.code); process.exit(1); } });`);
  });

  after(() => {
    server.close();
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  });

  afterEach(() => {
    setPolicy(NO_POLICY);
  });

  const run = async (command: string) => {
    const requests: ApprovalRequest[] = [];
    const output = await createDefaultTools(new ProjectContext(root)).execute("run_command", { command }, {
      approve: async request => {
        requests.push(request);
        return "approve";
      }
    });
    return { output, request: requests[0] };
  };

  it("não lê arquivos de fora do projeto nem a pasta pessoal", async () => {
    const { output, request } = await run("node ler-fora.js");

    assert.ok(!output.includes("chave-secreta"), output);
    assert.match(output, /ENOENT/);
    assert.ok(request.kind === "command" && request.isolated);
    assert.ok(request.kind === "command" && request.details.some(line => line.startsWith("Isolado:")));

    // Na pasta pessoal só aparecem as pastas montadas de volta (o Node, o caminho até o projeto).
    const listed = JSON.parse((await run("node listar-home.js")).output.match(/\[.*\]/)![0]) as string[];
    assert.ok(!listed.includes(".ssh") && !listed.includes(".config"), String(listed));
    assert.ok(existsSync(homedir()));
  });

  it("grava no projeto, mas não fora dele", async () => {
    const target = join(outside, "plantado.txt");
    const { output } = await run("node gravar.js");

    assert.ok(existsSync(join(root, "dentro.txt")));
    assert.ok(!existsSync(target), output);
  });

  it("fica sem rede, a menos que a política libere", async () => {
    assert.match((await run(`node rede.js ${port}`)).output, /rede: ECONNREFUSED/);
    // Sem rede, um erro de DNS vem com a explicação, para o modelo não culpar o projeto.
    assert.match((await run("node dns.js")).output, /roda isolado e sem internet[\s\S]*sandboxNetwork/);

    setPolicy(withSandbox(null, true));
    assert.match((await run(`node rede.js ${port}`)).output, /rede: ola/);
  });

  it("o git funciona no isolamento, com a configuração do usuário", async () => {
    execFileSync("git", ["init", "-q"], { cwd: root });
    const tools = createDefaultTools(new ProjectContext(root));
    assert.match(await tools.execute("git_status", {}), /gravar\.js/);
  });
});

describe("sem bubblewrap", () => {
  let root: string;

  before(() => {
    root = mkdtempSync(join(tmpdir(), "ai-hub-sem-bwrap-"));
    writeFileSync(join(root, "ok.js"), "console.log('rodou');\n");
    setSandboxProbe({ bwrap: null, reason: "o bubblewrap (bwrap) não está instalado" });
  });

  after(() => {
    setSandboxProbe(null);
    setPolicy(NO_POLICY);
    rmSync(root, { recursive: true, force: true });
  });

  it("\"auto\" roda sem isolamento e avisa na aprovação", async () => {
    setPolicy(NO_POLICY);
    let request: ApprovalRequest | undefined;
    const output = await createDefaultTools(new ProjectContext(root)).execute("run_command", { command: "node ok.js" }, {
      approve: async next => {
        request = next;
        return "approve";
      }
    });

    assert.match(output, /rodou/);
    assert.ok(request?.kind === "command" && !request.isolated);
    assert.ok(request?.kind === "command" && request.details.some(line => /^Sem isolamento: .*bwrap/.test(line)));
  });

  it("\"required\" recusa os comandos antes de pedir aprovação", async () => {
    setPolicy(withSandbox("required"));
    const tools = createDefaultTools(new ProjectContext(root));
    let asked = false;

    await assert.rejects(
      tools.execute("run_command", { command: "node ok.js" }, { approve: async () => { asked = true; return "approve"; } }),
      /exige isolamento/
    );
    assert.equal(asked, false);
    await assert.rejects(tools.execute("git_status", {}), /exige isolamento/);
  });
});

describe("servidores MCP locais no isolamento", { skip: !isolated && "bubblewrap indisponível nesta máquina" }, () => {
  const fixture = fileURLToPath(new URL("./fixtures/mcp-server.mjs", import.meta.url));
  let work: string;
  let outside: string;
  let server: Server;
  let port: number;

  before(async () => {
    work = mkdtempSync(join(tmpdir(), "ai-hub-mcp-work-"));
    outside = mkdtempSync(join(tmpdir(), "ai-hub-mcp-fora-"));
    writeFileSync(join(outside, "segredo.txt"), "chave-secreta\n");
    server = createServer(socket => socket.end("ola\n"));
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    port = (server.address() as { port: number }).port;
  });

  after(() => {
    server.close();
    rmSync(work, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  });

  const probe = async (network: boolean) => {
    const manager = new McpManager({
      fx: { command: process.execPath, args: [fixture, "stdio"], env: [], url: null, headersFromEnv: {}, tools: ["probe"], autoApprove: [], network }
    }, { cwd: work, clientVersion: "teste" });

    try {
      const { tools } = await manager.tools();
      const result = await manager.call(tools[0], { read: join(outside, "segredo.txt"), write: join(outside, "plantado.txt"), port });
      return JSON.parse(result.text) as { read: string; write: string; home: string[] | string; network: string };
    } finally {
      await manager.closeAll();
    }
  };

  it("não lê nem grava fora da própria pasta e não vê a pasta pessoal", async () => {
    const result = await probe(true);

    assert.equal(result.read, "ENOENT");
    assert.notEqual(result.write, "gravou");
    assert.ok(!existsSync(join(outside, "plantado.txt")));
    assert.ok(Array.isArray(result.home) && !result.home.includes(".ssh") && !result.home.includes(".config"), String(result.home));
  });

  it("tem internet por padrão e fica sem com \"network\": false", async () => {
    assert.equal((await probe(true)).network, "ola");
    assert.equal((await probe(false)).network, "ECONNREFUSED");
  });

  it("\"required\" sem bubblewrap: o servidor não sobe", async () => {
    setSandboxProbe({ bwrap: null, reason: "o bubblewrap (bwrap) não está instalado" });
    setPolicy(withSandbox("required"));

    const manager = new McpManager({
      fx: { command: process.execPath, args: [fixture, "stdio"], env: [], url: null, headersFromEnv: {}, tools: null, autoApprove: [], network: true }
    }, { cwd: work, clientVersion: "teste" });

    try {
      const { tools, errors } = await manager.tools();
      assert.equal(tools.length, 0);
      assert.match(errors[0].message, /exige isolamento/);
    } finally {
      await manager.closeAll();
      setSandboxProbe(null);
      setPolicy(NO_POLICY);
    }
  });
});
