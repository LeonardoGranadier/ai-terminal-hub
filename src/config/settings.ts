export interface AppSettings {
  maxListFiles: number;
  maxFileBytes: number;
  maxAgentSteps: number;
  commandTimeoutMs: number;
}

export function loadSettings(): AppSettings {
  return {
    maxListFiles: readNumber("MAX_LIST_FILES", 100),
    maxFileBytes: readNumber("MAX_FILE_BYTES", 100_000),
    maxAgentSteps: readNumber("MAX_AGENT_STEPS", 8),
    commandTimeoutMs: readNumber("COMMAND_TIMEOUT_MS", 120_000)
  };
}

function readNumber(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}
