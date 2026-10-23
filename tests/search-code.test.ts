import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { excerpt, searchProjectCode } from "../src/tools/search-code.js";
import { maxFileBytes } from "../src/workspace/file-permissions.js";
import { ProjectContext } from "../src/workspace/project-context.js";

describe("search_code", () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "ai-hub-search-"));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("ignora arquivos acima de MAX_FILE_BYTES, como o read_file", () => {
    writeFileSync(join(root, "pequeno.js"), "const alvo = 1;\n");
    writeFileSync(join(root, "enorme.min.js"), `var alvo=1;${"x".repeat(maxFileBytes())}`);

    assert.deepEqual(searchProjectCode(new ProjectContext(root), "alvo").map(hit => hit.file), ["pequeno.js"]);
  });

  it("linha longa vira um trecho em volta da ocorrência", () => {
    const line = `${"a".repeat(1000)}ALVO${"b".repeat(1000)}`;
    const text = excerpt(line, "alvo");

    assert.ok(text.length < 320);
    assert.match(text, /^…a+ALVOb+…$/);
  });

  it("omite o segredo antes de cortar a linha", () => {
    // Montada em tempo de execução para que scanners de segredo não acusem o teste.
    const key = "sk-" + "proj-" + "a1B2c3D4e5F6g7H8i9J0k1L2";
    const line = `${"x".repeat(130)} ${key} alvo ${"y".repeat(1000)}`;
    const text = excerpt(line, "alvo");

    assert.ok(!text.includes("a1B2c3D4"), text);
    assert.match(text, /alvo/);
  });
});
