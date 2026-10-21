import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isIgnoredName } from "../src/workspace/ignore-rules.js";
import {
  assertReadableFile,
  isSensitiveFile
} from "../src/workspace/file-permissions.js";

describe("ignore-rules", () => {
  it("ignora pastas de dependência e build", () => {
    assert.equal(isIgnoredName("node_modules"), true);
    assert.equal(isIgnoredName("src"), false);
  });

  it("ignora arquivos .env", () => {
    assert.equal(isIgnoredName(".env"), true);
    assert.equal(isIgnoredName(".env.local"), true);
  });
});

describe("file-permissions", () => {
  it("bloqueia arquivos sensíveis", () => {
    assert.equal(isSensitiveFile(".env"), true);
    assert.throws(() => assertReadableFile("id_rsa"));
  });
});
