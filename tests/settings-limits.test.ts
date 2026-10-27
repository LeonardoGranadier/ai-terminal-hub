import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, describe, it } from "node:test";
import { listProjectFiles } from "../src/tools/list-files.js";
import { readProjectFile } from "../src/tools/read-file.js";
import { prepareCreate } from "../src/tools/edit-file.js";
import { ProjectContext } from "../src/workspace/project-context.js";

let root: string;
let workspace: ProjectContext;

before(() => {
  root = mkdtempSync(join(tmpdir(), "ai-hub-limits-"));
  writeFileSync(join(root, "a.ts"), "x".repeat(2_000));
  writeFileSync(join(root, "b.ts"), "y");
  workspace = new ProjectContext(root);
});

after(() => {
  rmSync(root, { recursive: true, force: true });
});

afterEach(() => {
  delete process.env.MAX_FILE_BYTES;
  delete process.env.MAX_LIST_FILES;
});

describe("limites configuráveis", () => {
  it("MAX_FILE_BYTES limita leitura e criação", async () => {
    assert.equal((await readProjectFile(workspace, "a.ts")).length, 2_000);

    process.env.MAX_FILE_BYTES = "1000";
    await assert.rejects(readProjectFile(workspace, "a.ts"), /Limite: 1 KB/);
    assert.throws(() => prepareCreate(workspace, "c.ts", "z".repeat(1_500)), /excede 1 KB/);
  });

  it("MAX_LIST_FILES limita a listagem padrão", () => {
    assert.equal(listProjectFiles(workspace).length, 2);

    process.env.MAX_LIST_FILES = "1";
    assert.equal(listProjectFiles(workspace).length, 1);
  });

  it("valores inválidos voltam ao padrão", async () => {
    process.env.MAX_FILE_BYTES = "abc";
    assert.equal((await readProjectFile(workspace, "a.ts")).length, 2_000);
  });
});
