import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { readProjectFile } from "../src/tools/read-file.js";
import { assertReadableFile, assertWritableFile, isPdf } from "../src/workspace/file-permissions.js";
import { ProjectContext } from "../src/workspace/project-context.js";

// PDF mínimo e válido com um texto conhecido, sem dependência. `text` vazio gera um PDF sem
// conteúdo de texto (como um digitalizado), para testar essa mensagem.
function makePdf(text: string): string {
  const stream = text ? `BT /F1 18 Tf 72 700 Td (${text}) Tj ET` : "";
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"
  ];
  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [];
  objs.forEach((o, i) => { offsets.push(pdf.length); pdf += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = pdf.length;
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  offsets.forEach(off => { pdf += String(off).padStart(10, "0") + " 00000 n \n"; });
  pdf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return pdf;
}

describe("leitura de PDF", () => {
  let root: string;
  let workspace: ProjectContext;

  before(() => {
    root = mkdtempSync(join(tmpdir(), "ai-hub-pdf-"));
    writeFileSync(join(root, "doc.pdf"), makePdf("Texto secreto do PDF ABC123."));
    writeFileSync(join(root, "vazio.pdf"), makePdf(""));
    writeFileSync(join(root, "quebrado.pdf"), "%PDF-1.4\nnão é um PDF de verdade\n%%EOF");
    writeFileSync(join(root, "notas.txt"), "texto puro\n");
    workspace = new ProjectContext(root);
  });

  after(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("extrai o texto de um PDF", async () => {
    const text = await readProjectFile(workspace, "doc.pdf");
    assert.match(text, /Texto secreto do PDF ABC123\./);
  });

  it("PDF sem texto (digitalizado) avisa em vez de devolver vazio", async () => {
    const text = await readProjectFile(workspace, "vazio.pdf");
    assert.match(text, /sem texto extraível|OCR/);
  });

  it("PDF corrompido dá erro claro, não derruba", async () => {
    await assert.rejects(readProjectFile(workspace, "quebrado.pdf"), /Não foi possível ler o PDF/);
  });

  it("respeita o teto de tamanho do PDF (MAX_PDF_BYTES)", async () => {
    const antes = process.env.MAX_PDF_BYTES;
    process.env.MAX_PDF_BYTES = "100";

    try {
      await assert.rejects(readProjectFile(workspace, "doc.pdf"), /muito grande.*MAX_PDF_BYTES/);
    } finally {
      if (antes === undefined) {
        delete process.env.MAX_PDF_BYTES;
      } else {
        process.env.MAX_PDF_BYTES = antes;
      }
    }
  });

  it("txt agora é lido e o .pdf é só leitura (não se edita binário)", async () => {
    assert.equal((await readProjectFile(workspace, "notas.txt")).trim(), "texto puro");
    assert.equal(isPdf("/x/doc.pdf"), true);
    assert.doesNotThrow(() => assertReadableFile("/x/doc.pdf"));
    assert.throws(() => assertWritableFile("/x/doc.pdf"), /não permitido/);
    assert.doesNotThrow(() => assertWritableFile("/x/notas.txt"));
  });
});
