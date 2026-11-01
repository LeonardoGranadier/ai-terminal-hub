export interface AppSettings {
  maxListFiles: number;
  maxFileBytes: number;
  // Tamanho máximo do arquivo PDF lido (MAX_PDF_BYTES; padrão 5 MB). O texto extraído ainda é
  // cortado por maxFileBytes antes de ir ao modelo.
  maxPdfBytes: number;
  // Tamanho máximo de uma imagem lida pelo agente (MAX_IMAGE_BYTES; padrão 3 MB). Ela vai
  // inteira ao provedor, que recusa imagens grandes demais.
  maxImageBytes: number;
  maxAgentSteps: number;
  // Orçamento do histórico de uma tarefa, em caracteres; acima disso os resultados antigos são compactados.
  agentContextChars: number;
  commandTimeoutMs: number;
  // HISTORY_RETENTION_DAYS: prazo do histórico local escolhido pelo usuário (null: sem prazo).
  // A política da empresa pode encurtar, nunca alongar.
  historyRetentionDays: number | null;
}

export function loadSettings(): AppSettings {
  return {
    maxListFiles: readNumber("MAX_LIST_FILES", 100),
    maxFileBytes: readNumber("MAX_FILE_BYTES", 100_000),
    maxPdfBytes: readNumber("MAX_PDF_BYTES", 5_000_000),
    maxImageBytes: readNumber("MAX_IMAGE_BYTES", 3_000_000),
    maxAgentSteps: readNumber("MAX_AGENT_STEPS", 15),
    agentContextChars: readNumber("AGENT_CONTEXT_CHARS", 120_000),
    commandTimeoutMs: readNumber("COMMAND_TIMEOUT_MS", 120_000),
    historyRetentionDays: Number.isInteger(Number(process.env.HISTORY_RETENTION_DAYS)) && Number(process.env.HISTORY_RETENTION_DAYS) > 0
      ? Number(process.env.HISTORY_RETENTION_DAYS)
      : null
  };
}

function readNumber(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}
