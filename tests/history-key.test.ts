import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { describe, it } from "node:test";
import { defaultRunner, keyFilePath, loadHistoryKey, parseKey, type RunResult, type Runner } from "../src/database/history-key.js";

const KEY = "dGVzdGUtZGEtY2hhdmUtZG8taGlzdG9yaWNvLWFpaHU=";
const tempHome = () => mkdtempSync(join(tmpdir(), "ai-hub-chave-"));
const ok = (stdout = ""): RunResult => ({ status: 0, stdout, stderr: "", missing: false });

// Cofre falso: guarda o valor como o cofre de verdade e registra o que foi chamado.
function fakeKeychain(initial: string | null = null) {
  let stored = initial;
  const calls: { command: string; args: string[]; input?: string }[] = [];
  const run: Runner = (command, args, input) => {
    calls.push({ command, args, input });

    if (command === "secret-tool") {
      if (args[0] === "lookup") {
        return stored === null ? { status: 1, stdout: "", stderr: "", missing: false } : ok(stored + "\n");
      }

      stored = (input ?? "").trim();
      return ok();
    }

    if (command === "security") {
      if (args[0] === "find-generic-password") {
        return stored === null ? { status: 44, stdout: "", stderr: "não encontrado", missing: false } : ok(stored + "\n");
      }

      stored = args[args.indexOf("-w") + 1];
      return ok();
    }

    // DPAPI falso: "protege" (e desprotege) invertendo o texto.
    if (command === "powershell.exe") {
      return ok([...(input ?? "").trim()].reverse().join(""));
    }

    return { status: null, stdout: "", stderr: "", missing: true };
  };

  return { run, calls, stored: () => stored };
}

describe("chave do histórico", () => {
  it("aceita 32 bytes em base64 ou hexadecimal", () => {
    assert.equal(parseKey(KEY)?.length, 32);
    assert.equal(parseKey("ab".repeat(32))?.length, 32);
    assert.equal(parseKey("curta"), null);
    assert.equal(parseKey(Buffer.alloc(16).toString("base64")), null);
  });

  it("AI_HUB_DB_KEY vem antes do cofre; inválida impede a abertura", () => {
    const keychain = fakeKeychain();
    const key = loadHistoryKey({ env: { AI_HUB_DB_KEY: KEY }, platform: "linux", run: keychain.run, home: tempHome() });

    assert.equal(key.source, "env");
    assert.equal(keychain.calls.length, 0);
    assert.throws(() => loadHistoryKey({ env: { AI_HUB_DB_KEY: "123" }, home: tempHome() }), /AI_HUB_DB_KEY deve ter 32 bytes/);
  });

  it("Linux: cria a chave no chaveiro pelo stdin (nunca nos argumentos) e a reaproveita", () => {
    const keychain = fakeKeychain();
    const home = tempHome();
    const first = loadHistoryKey({ env: {}, platform: "linux", run: keychain.run, home });
    const second = loadHistoryKey({ env: {}, platform: "linux", run: keychain.run, home });

    assert.equal(first.source, "keychain");
    assert.ok(first.key.equals(second.key));
    const store = keychain.calls.find(call => call.args[0] === "store")!;
    assert.equal(store.input, first.key.toString("base64"));
    assert.ok(!store.args.some(arg => arg.includes(first.key.toString("base64"))));
    assert.ok(!existsSync(keyFilePath(home)), "com o cofre, não há arquivo de chave");
  });

  it("macOS e Windows usam o Keychain e o DPAPI", () => {
    const mac = fakeKeychain();
    assert.equal(loadHistoryKey({ env: {}, platform: "darwin", run: mac.run, home: tempHome() }).detail, "Keychain do macOS");
    assert.ok(mac.calls.some(call => call.command === "security" && call.args[0] === "add-generic-password"));

    const home = tempHome();
    const win = fakeKeychain();
    const key = loadHistoryKey({ env: {}, platform: "win32", run: win.run, home });
    assert.equal(key.detail, "DPAPI do Windows");
    // O arquivo guarda só o resultado do DPAPI, nunca a chave.
    const blob = readFileSync(join(home, "historico.key.dpapi"), "utf8");
    assert.notEqual(blob.trim(), key.key.toString("base64"));
    assert.ok(loadHistoryKey({ env: {}, platform: "win32", run: win.run, home }).key.equals(key.key));
  });

  it("sem cofre: arquivo só do usuário, separado do banco, com o motivo", () => {
    const home = tempHome();
    const key = loadHistoryKey({ env: {}, platform: "linux", run: () => ({ status: null, stdout: "", stderr: "", missing: true }), home });

    assert.equal(key.source, "file");
    assert.equal(key.created, true);
    assert.match(key.keychainProblem, /secret-tool não está instalado/);
    assert.equal(statSync(keyFilePath(home)).mode & 0o777, 0o600);
    assert.equal(loadHistoryKey({ env: {}, platform: "linux", run: () => ({ status: null, stdout: "", stderr: "", missing: true }), home }).created, false);
  });

  it("o cofre aparece depois: a chave do arquivo vai para ele e o arquivo é apagado", () => {
    const home = tempHome();
    writeFileSync(keyFilePath(home), KEY + "\n", { mode: 0o600 });
    const keychain = fakeKeychain();
    const key = loadHistoryKey({ env: {}, platform: "linux", run: keychain.run, home });

    assert.equal(key.source, "keychain");
    assert.equal(key.key.toString("base64"), KEY, "o histórico antigo continua legível");
    assert.equal(keychain.stored(), KEY);
    assert.ok(!existsSync(keyFilePath(home)));
  });

  it("chaveiro bloqueado ou sem sessão: usa o arquivo, sem derrubar a CLI", () => {
    const key = loadHistoryKey({
      env: {}, platform: "linux", home: tempHome(),
      run: () => ({ status: 1, stdout: "", stderr: "Cannot autolaunch D-Bus without X11 $DISPLAY", missing: false })
    });

    assert.equal(key.source, "file");
    assert.match(key.keychainProblem, /D-Bus/);
  });

  it("chave corrompida no cofre impede a abertura com a orientação", () => {
    assert.throws(
      () => loadHistoryKey({ env: {}, platform: "linux", run: fakeKeychain("lixo").run, home: tempHome() }),
      /está corrompida/
    );
  });

  it("com um secret-tool de verdade no PATH (falso, em shell)", { skip: process.platform === "win32" && "sem shell" }, () => {
    const bin = tempHome();
    const store = join(bin, "guardado");
    writeFileSync(join(bin, "secret-tool"), `#!/bin/sh
if [ "$1" = "lookup" ]; then [ -f "${store}" ] && cat "${store}" && exit 0; exit 1; fi
cat > "${store}"
`);
    chmodSync(join(bin, "secret-tool"), 0o755);
    const path = process.env.PATH;
    process.env.PATH = `${bin}${delimiter}${path}`;

    try {
      const key = loadHistoryKey({ env: {}, platform: "linux", run: defaultRunner, home: tempHome() });
      assert.equal(key.source, "keychain");
      assert.equal(readFileSync(store, "utf8").trim(), key.key.toString("base64"));
    } finally {
      process.env.PATH = path;
      rmSync(bin, { recursive: true, force: true });
    }
  });
});
