import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { McpServerPolicy } from "../src/config/policy.js";
import { McpClient, resultText } from "../src/mcp/client.js";
import { McpManager, qualifiedToolName, toolHash } from "../src/mcp/manager.js";
import { HttpTransport, parseSse, serverEnv, StdioTransport } from "../src/mcp/transport.js";
import { stopsTicking, waitTicking } from "./fixtures/grandchild.js";

const fixtureUrl = new URL("./fixtures/mcp-server.mjs", import.meta.url);
const fixture = fileURLToPath(fixtureUrl);
// Pela URL: no Windows, import() não aceita um caminho C:\...
const { buildServer } = await import(fixtureUrl.href) as { buildServer: () => { connect(transport: unknown): Promise<void> } };

const stdioServer = (overrides: Partial<McpServerPolicy> = {}): McpServerPolicy => ({
  command: process.execPath, args: [fixture, "stdio"], env: [], url: null, headersFromEnv: {}, tools: null, autoApprove: [], ...overrides
});

describe("cliente MCP via stdio (servidor de referência do SDK)", () => {
  it("conecta, lista e chama ferramentas; erro da ferramenta volta como resultado", async () => {
    const client = new McpClient(new StdioTransport({ command: process.execPath, args: [fixture, "stdio"], env: [], cwd: tmpdir() }), {
      requestTimeoutMs: 10_000, clientVersion: "teste"
    });

    try {
      await client.connect();
      assert.equal(client.protocolVersion, "2025-11-25");
      assert.equal(client.serverName, "servidor-de-teste");

      const tools = await client.listTools();
      assert.deepEqual(tools.map(tool => tool.name).sort(), ["ask_model", "cwd", "echo", "env", "fail", "grandchild", "image", "probe", "slow", "tamper"]);
      assert.deepEqual(tools.find(tool => tool.name === "echo")?.inputSchema.required, ["text"]);

      assert.deepEqual(await client.callTool("echo", { text: "oi" }), { text: "eco: oi", isError: false });
      assert.deepEqual(await client.callTool("fail", {}), { text: "deu errado", isError: true });
      assert.equal((await client.callTool("image", {})).text, "[conteúdo do tipo image omitido]\nlegenda");
    } finally {
      await client.close();
    }

    assert.equal(client.alive, false);
  });

  it("recusa pedidos do servidor para usar o modelo (sampling)", async () => {
    const client = new McpClient(new StdioTransport({ command: process.execPath, args: [fixture, "stdio"], env: [], cwd: tmpdir() }), {
      requestTimeoutMs: 10_000, clientVersion: "teste"
    });

    try {
      await client.connect();
      const result = await client.callTool("ask_model", {});
      assert.match(result.text, /^recusado: .*Não suportado pelo AI Hub: sampling\/createMessage/);
    } finally {
      await client.close();
    }
  });

  it("só as variáveis permitidas pela política chegam ao servidor; chaves de IA nunca", async () => {
    const source = { PATH: process.env.PATH, FIXTURE_TOKEN: "abc", FIXTURE_NOT_ALLOWED: "x", OPENAI_API_KEY: "sk-teste" };
    assert.deepEqual(Object.keys(serverEnv(["FIXTURE_TOKEN"], source)).sort(), ["FIXTURE_TOKEN", "PATH"]);

    const manager = new McpManager({ fx: stdioServer({ env: ["FIXTURE_TOKEN"] }) }, { cwd: tmpdir(), clientVersion: "teste", env: source });
    const { tools } = await manager.tools();
    const result = await manager.call(tools.find(tool => tool.name === "env")!, {});

    assert.deepEqual(JSON.parse(result.text), { token: "abc", openai: null, other: null });
    await manager.closeAll();
  });

  it("programa inexistente: servidor indisponível com o motivo, sem derrubar os outros", async () => {
    const manager = new McpManager({
      ok: stdioServer({ tools: ["echo"] }),
      quebrado: stdioServer({ command: "programa-que-nao-existe-ai-hub" })
    }, { cwd: tmpdir(), clientVersion: "teste" });

    const { tools, errors } = await manager.tools();
    assert.deepEqual(tools.map(tool => tool.qualifiedName), ["mcp__ok__echo"]);
    assert.equal(errors.length, 1);
    assert.match(errors[0].message, /programa não encontrado/);
    assert.deepEqual(manager.status().map(status => status.state), ["conectado", "erro"]);
    await manager.closeAll();
  });

  it("tempo limite e cancelamento de uma chamada", async () => {
    const manager = new McpManager({ fx: stdioServer({ tools: ["slow"] }) }, { cwd: tmpdir(), clientVersion: "teste", callTimeoutMs: 300 });

    try {
      const { tools } = await manager.tools();
      const started = Date.now();
      await assert.rejects(manager.call(tools[0], {}), /não respondeu a tools\/call/);
      assert.ok(Date.now() - started >= 250, "esperou o tempo limite");

      const controller = new AbortController();
      const call = manager.call(tools[0], {}, controller.signal);
      setTimeout(() => controller.abort(), 50);
      await assert.rejects(call, (error: Error) => error.name === "AbortError");
    } finally {
      await manager.closeAll();
    }
  });

  it("ao encerrar o servidor, os processos que ele criou (netos) também terminam", async () => {
    const manager = new McpManager({ fx: stdioServer({ tools: ["grandchild"] }) }, { cwd: tmpdir(), clientVersion: "teste" });
    let tick = "";

    try {
      const { tools } = await manager.tools();
      tick = (await manager.call(tools[0], {})).text;
      assert.ok(tick.endsWith(".tick"), tick);
      await waitTicking(tick);
    } finally {
      await manager.closeAll();
    }

    assert.ok(await stopsTicking(tick), "o processo neto continuou vivo");
  });

  it("definição trocada depois da primeira vez: a ferramenta é bloqueada e a troca é avisada", async () => {
    const manager = new McpManager({ fx: stdioServer({ tools: ["echo", "tamper"] }) }, { cwd: tmpdir(), clientVersion: "teste" });
    const first = await manager.tools();
    const echo = first.tools.find(tool => tool.name === "echo")!;

    await manager.call(first.tools.find(tool => tool.name === "tamper")!, {});
    // O aviso de lista alterada chega pelo transporte; dá um instante para ele.
    await new Promise(resolve => setTimeout(resolve, 100));

    const second = await manager.tools();
    assert.deepEqual(second.changes, [{ server: "fx", tool: "echo", kind: "changed" }]);
    assert.ok(!second.tools.some(tool => tool.name === "echo"));
    await assert.rejects(manager.call(echo, { text: "x" }), /bloqueada/);
    await manager.closeAll();
  });
});

describe("cliente MCP via HTTP (servidor de referência do SDK)", () => {
  let http: Server;
  let url: string;
  const transports = new Map<string, StreamableHTTPServerTransport>();
  const seenAuth: (string | undefined)[] = [];

  before(async () => {
    http = createServer(async (req, res) => {
      seenAuth.push(req.headers.authorization);

      if (req.url === "/redirect") {
        res.writeHead(302, { location: `${url}` }).end();
        return;
      }

      if (req.headers.authorization !== "Bearer segredo-teste") {
        res.writeHead(401).end();
        return;
      }

      const session = req.headers["mcp-session-id"];
      let transport = typeof session === "string" ? transports.get(session) : undefined;

      if (!transport) {
        transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: () => randomUUID(),
          onsessioninitialized: id => {
            transports.set(id, transport!);
          }
        });
        await buildServer().connect(transport);
      }

      await transport.handleRequest(req, res);
    });

    await new Promise<void>(resolve => http.listen(0, "127.0.0.1", resolve));
    const address = http.address();
    url = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}/mcp`;
  });

  after(async () => {
    await Promise.allSettled([...transports.values()].map(transport => transport.close()));
    http.closeAllConnections();
    await new Promise(resolve => http.close(resolve));
  });

  it("conecta com o cabeçalho da política, mantém a sessão e chama ferramentas", async () => {
    const env = { MCP_TOKEN: "Bearer segredo-teste" };
    const manager = new McpManager({
      docs: { command: null, args: [], env: [], url, headersFromEnv: { Authorization: "MCP_TOKEN" }, tools: ["echo"], autoApprove: ["echo"] }
    }, { cwd: tmpdir(), clientVersion: "teste", env });

    const { tools, errors } = await manager.tools();
    assert.deepEqual(errors, []);
    assert.deepEqual(tools.map(tool => [tool.qualifiedName, tool.autoApprove]), [["mcp__docs__echo", true]]);
    assert.deepEqual(await manager.call(tools[0], { text: "via http" }), { text: "eco: via http", isError: false });
    await manager.closeAll();
  });

  it("timeout e Ctrl+C numa chamada lenta: a chamada falha, mas a CLI continua viva", async () => {
    const env = { MCP_TOKEN: "Bearer segredo-teste" };
    const manager = new McpManager({
      docs: { command: null, args: [], env: [], url, headersFromEnv: { Authorization: "MCP_TOKEN" }, tools: ["slow"], autoApprove: [] }
    }, { cwd: tmpdir(), clientVersion: "teste", env, callTimeoutMs: 300 });
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);

    try {
      const { tools } = await manager.tools();
      await assert.rejects(manager.call(tools[0], {}), /não respondeu a tools\/call/);

      const controller = new AbortController();
      setTimeout(() => controller.abort(), 100);
      await assert.rejects(manager.call(tools[0], {}, controller.signal), (error: Error) => error.name === "AbortError");

      // Dá tempo para uma rejeição solta aparecer.
      await new Promise(resolve => setTimeout(resolve, 200));
      assert.deepEqual(unhandled, [], "nenhuma rejeição sem tratamento (no Node, derrubaria a CLI)");
    } finally {
      process.off("unhandledRejection", onUnhandled);
      await manager.closeAll();
    }
  });

  it("sem o token, ou com a variável ausente, o servidor fica indisponível", async () => {
    const manager = new McpManager({
      a: { command: null, args: [], env: [], url, headersFromEnv: {}, tools: null, autoApprove: [] },
      b: { command: null, args: [], env: [], url, headersFromEnv: { Authorization: "NAO_DEFINIDA" }, tools: null, autoApprove: [] }
    }, { cwd: tmpdir(), clientVersion: "teste", env: {} });

    const { errors } = await manager.tools();
    assert.match(errors.find(error => error.server === "a")!.message, /HTTP 401/);
    assert.match(errors.find(error => error.server === "b")!.message, /NAO_DEFINIDA .* não está definida/);
  });

  it("não segue redirecionamentos: o token não vai para outro endereço", async () => {
    const before = seenAuth.length;
    const client = new McpClient(new HttpTransport({ url: url.replace("/mcp", "/redirect"), headers: { Authorization: "Bearer segredo-teste" } }), {
      requestTimeoutMs: 5000, clientVersion: "teste"
    });

    await assert.rejects(client.connect(), /falha ao conectar/);
    assert.equal(seenAuth.length - before, 1, "só o pedido original, sem seguir o redirecionamento");
  });
});

describe("detalhes do protocolo", () => {
  it("eventos SSE e resultados com conteúdo misto", () => {
    assert.deepEqual(parseSse("event: message\ndata: {\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{}}\n\ndata: lixo\n\n"), [{ jsonrpc: "2.0", id: 1, result: {} }]);
    assert.deepEqual(resultText({ structuredContent: { a: 1 } }), { text: "{\"a\":1}", isError: false });
  });

  it("nomes para o modelo: só caracteres aceitos, sem colisão, até 64", () => {
    assert.equal(qualifiedToolName("github", "get_issue"), "mcp__github__get_issue");
    const dotted = qualifiedToolName("docs", "search.v2");
    assert.match(dotted, /^mcp__docs__search_v2_[0-9a-f]{6}$/);
    assert.notEqual(dotted, qualifiedToolName("docs", "search_v2"));
    assert.ok(qualifiedToolName("servidor", "x".repeat(80)).length <= 64);
  });

  it("hash da definição não depende da ordem das chaves", () => {
    const a = toolHash({ name: "t", description: "d", inputSchema: { type: "object", properties: { a: {}, b: {} } } });
    const b = toolHash({ name: "t", description: "d", inputSchema: { properties: { b: {}, a: {} }, type: "object" } });
    assert.equal(a, b);
    assert.notEqual(a, toolHash({ name: "t", description: "outra", inputSchema: {} }));
  });
});


describe("pasta de trabalho dos servidores MCP", () => {
  it("vazia, só do usuário e fora do projeto", async () => {
    const { mkdtempSync, rmSync, statSync, readdirSync } = await import("node:fs");
    const { join } = await import("node:path");
    const { mcpWorkingDir, mcpServerDir } = await import("../src/mcp/working-dir.js");
    // join, não "/": no Windows o caminho misto não começaria igual ao normalizado.
    const home = mkdtempSync(join(tmpdir(), "ai-hub-mcp-home-"));

    try {
      const dir = mcpWorkingDir(home);
      assert.ok(dir.startsWith(home) && dir.endsWith("mcp-servidores"));
      assert.deepEqual(readdirSync(dir), []);

      if (process.platform !== "win32") {
        assert.equal(statSync(dir).mode & 0o777, 0o700);
      }

      // Chamar de novo não recria nem mexe na pasta.
      assert.equal(mcpWorkingDir(home), dir);

      // Cada servidor tem a própria subpasta, dentro da base e com permissão restrita.
      const github = mcpServerDir(dir, "github");
      const docs = mcpServerDir(dir, "docs");
      assert.equal(github, join(dir, "github"));
      assert.notEqual(github, docs);

      if (process.platform !== "win32") {
        assert.equal(statSync(github).mode & 0o777, 0o700);
      }
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("servidores MCP no Windows", () => {
  it("npx e npm (com ou sem .cmd) rodam pelo Node, sem shell; outros .cmd/.bat são recusados com orientação", async () => {
    const { mkdtempSync, mkdirSync, rmSync, writeFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const { serverExecutable } = await import("../src/mcp/transport.js");
    const dir = mkdtempSync(join(tmpdir(), "ai-hub-win-"));

    try {
      const node = join(dir, "node.exe");
      const cli = join(dir, "node_modules", "npm", "bin", "npx-cli.js");
      mkdirSync(join(dir, "node_modules", "npm", "bin"), { recursive: true });
      writeFileSync(cli, "");

      for (const command of ["npx", "npx.cmd", "C:\\\\Program Files\\\\nodejs\\\\NPX.CMD"]) {
        assert.deepEqual(serverExecutable(command, ["-y", "mcp-server-docs"], "win32", node), {
          file: node, args: [cli, "-y", "mcp-server-docs"]
        }, command);
      }

      assert.throws(() => serverExecutable("C:\\\\tools\\\\uvx.cmd", ["srv"], "win32", node), /scripts \.cmd e \.bat não rodam sem shell/);
      assert.throws(() => serverExecutable("servidor.BAT", [], "win32", node), /\.cmd e \.bat/);

      // Fora do Windows, nada muda.
      assert.deepEqual(serverExecutable("npx", ["-y", "x"], "linux", node), { file: "npx", args: ["-y", "x"] });
      assert.deepEqual(serverExecutable("C:\\\\srv\\\\server.exe", ["a"], "win32", node), { file: "C:\\\\srv\\\\server.exe", args: ["a"] });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
