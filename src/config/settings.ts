export interface AppSettings {
  maxListFiles: number;
  maxFileBytes: number;
  maxAgentSteps: number;
  // Orçamento do histórico de uma tarefa, em caracteres; acima disso os resultados antigos são compactados.
  agentContextChars: number;
  commandTimeoutMs: number;
}

export function loadSettings(): AppSettings {
  return {
    maxListFiles: readNumber("MAX_LIST_FILES", 100),
    maxFileBytes: readNumber("MAX_FILE_BYTES", 100_000),
    maxAgentSteps: readNumber("MAX_AGENT_STEPS", 15),
    agentContextChars: readNumber("AGENT_CONTEXT_CHARS", 120_000),
    commandTimeoutMs: readNumber("COMMAND_TIMEOUT_MS", 120_000)
  };
}

function readNumber(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}
