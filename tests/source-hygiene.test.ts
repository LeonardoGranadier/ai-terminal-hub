import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

// Nenhum caractere invisível ou de controle gravado direto no código ("Trojan Source",
// CVE-2021-42574): marcas bidi e afins mudam o que o código parece fazer numa revisão.
// Quando um deles é necessário, ele vai escrito como escape (\u....).
const root = fileURLToPath(new URL("..", import.meta.url));
const HIDDEN = /[\p{Cf}\p{Mn}\p{Me}\p{Cc}]/u;

function sources(dir: string): string[] {
  return readdirSync(join(root, dir), { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? sources(path) : /\.(ts|mjs)$/.test(entry.name) ? [path] : [];
  });
}

describe("higiene do código-fonte", () => {
  it("src/ e tests/ sem caracteres invisíveis ou de controle gravados direto", () => {
    const found: string[] = [];

    for (const path of [...sources("src"), ...sources("tests")]) {
      readFileSync(join(root, path), "utf8").split("\n").forEach((line, index) => {
        const char = [...line].find(item => item !== "\t" && item !== "\r" && HIDDEN.test(item));

        if (char) {
          found.push(`${path}:${index + 1} (U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")})`);
        }
      });
    }

    assert.deepEqual(found, []);
  });
});
