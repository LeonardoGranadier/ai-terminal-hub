import { readFileSync } from "node:fs";
import { loadSettings } from "../config/settings.js";
import { maxFileBytes } from "../workspace/file-permissions.js";

// Extrai o texto de um PDF. O PDF é binário e, num repositório de terceiros, não confiável: o
// parser é o unpdf (JavaScript puro, sem binário nativo), carregado só aqui, quando um PDF é
// lido de fato. Só o texto vai adiante (nunca imagens), passando depois pelo filtro de segredos
// e pelo limite de tamanho das saídas, como qualquer leitura. O arquivo em si tem um teto de
// tamanho antes de ser aberto, para não gastar memória com um PDF enorme.

// Evita recarregar o módulo a cada PDF.
let extractor: Promise<typeof import("unpdf")> | null = null;

function loadExtractor(): Promise<typeof import("unpdf")> {
  extractor ??= import("unpdf");
  return extractor;
}

export async function extractPdfText(fullPath: string, fileSize: number): Promise<string> {
  const limit = loadSettings().maxPdfBytes;

  if (fileSize > limit) {
    throw new Error(`PDF muito grande para ler. Limite: ${Math.round(limit / 1_000_000)} MB (MAX_PDF_BYTES).`);
  }

  let text: string;
  let totalPages: number;

  try {
    const { extractText, getDocumentProxy } = await loadExtractor();
    const data = new Uint8Array(readFileSync(fullPath));
    const pdf = await getDocumentProxy(data);
    ({ text, totalPages } = await extractText(pdf, { mergePages: true }));
  } catch (error) {
    throw new Error(`Não foi possível ler o PDF (pode estar corrompido, protegido por senha ou ser só imagem digitalizada): ${error instanceof Error ? error.message : String(error)}`);
  }

  const clean = text.trim();

  if (!clean) {
    return `[PDF de ${totalPages} página(s) sem texto extraível: provavelmente é digitalizado (imagem) e precisaria de OCR.]`;
  }

  // Corta o texto extraído pelo mesmo limite das leituras, para não estourar o contexto/custo.
  const textLimit = maxFileBytes();

  if (clean.length > textLimit) {
    return clean.slice(0, textLimit) +
      `\n\n[Texto do PDF cortado em ${Math.round(textLimit / 1000)} KB de ${totalPages} página(s). Peça um trecho específico se precisar do resto.]`;
  }

  return clean;
}
