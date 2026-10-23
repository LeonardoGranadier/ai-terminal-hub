import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, describe, it } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { appHome, ensureUserEnv } from "../src/config/paths.js";
import { migrateLegacyDatabase } from "../src/database/legacy-migration.js";

const dir = mkdtempSync(join(tmpdir(), "ai-hub-paths-"));
after(() => rmSync(dir, { recursive: true, force: true }));

describe("pasta do usuário", () => {
  it("segue a convenção de cada sistema, e AI_HUB_HOME tem prioridade", () => {
    assert.equal(appHome({}, "linux", "/home/ana"), "/home/ana/.config/ai-hub");
    assert.equal(appHome({ XDG_CONFIG_HOME: "/cfg" }, "linux", "/home/ana"), "/cfg/ai-hub");
    assert.equal(appHome({}, "darwin", "/Users/ana"), "/Users/ana/Library/Application Support/ai-hub");
    assert.equal(appHome({ APPDATA: "C:\\Users\\ana\\AppData\\Roaming" }, "win32", "C:\\Users\\ana"), "C:\\Users\\ana\\AppData\\Roaming\\ai-hub");
    assert.equal(appHome({}, "win32", "C:\\Users\\ana"), "C:\\Users\\ana\\AppData\\Roaming\\ai-hub");
    assert.equal(appHome({ AI_HUB_HOME: "/opt/hub", XDG_CONFIG_HOME: "/cfg" }, "linux", "/home/ana"), resolve("/opt/hub"));
  });
});

describe("primeira execução", () => {
  const example = join(dir, "example.env");
  writeFileSync(example, "OPENAI_API_KEY=\n");

  it("cria o .env do usuário a partir do exemplo", () => {
    const target = join(dir, "novo", ".env");
    assert.equal(ensureUserEnv(target, join(dir, "sem-legado"), example), target);
    assert.equal(readFileSync(target, "utf8"), "OPENAI_API_KEY=\n");
    assert.equal(ensureUserEnv(target, join(dir, "sem-legado"), example), null, "não sobrescreve");
  });

  it("não cria se ainda há o .env da instalação antiga", () => {
    const legacy = join(dir, "legado.env");
    writeFileSync(legacy, "OPENAI_API_KEY=x\n");
    const target = join(dir, "outro", ".env");

    assert.equal(ensureUserEnv(target, legacy, example), null);
    assert.equal(existsSync(target), false);
  });
});

describe("migração do banco", () => {
  it("copia o banco antigo (com WAL) uma vez e mantém o original", () => {
    const legacy = join(dir, "legado.db");
    const old = new DatabaseSync(legacy);
    old.exec("PRAGMA journal_mode = WAL; CREATE TABLE sessions (id INTEGER PRIMARY KEY, title TEXT); INSERT INTO sessions (title) VALUES ('antiga');");
    const target = join(dir, "home", "ai-hub.db");

    // A conexão antiga segue aberta: os dados podem estar só no -wal.
    assert.equal(migrateLegacyDatabase(target, legacy), true);
    old.close();

    const copy = new DatabaseSync(target);
    assert.deepEqual(copy.prepare("SELECT title FROM sessions").all().map(row => row.title), ["antiga"]);
    copy.close();

    assert.ok(existsSync(legacy));
    assert.equal(migrateLegacyDatabase(target, legacy), false, "não copia de novo");
  });

  it("sem banco antigo, não faz nada", () => {
    assert.equal(migrateLegacyDatabase(join(dir, "x", "ai-hub.db"), join(dir, "nao-existe.db")), false);
  });
});
