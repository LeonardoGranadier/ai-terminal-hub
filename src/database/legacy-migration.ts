import { existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { legacyDbPath, PRIVATE_DIR } from "../config/paths.js";

// Copia o banco da instalação antiga para a pasta do usuário, uma vez.
// VACUUM INTO gera uma cópia consistente mesmo com o modo WAL; o original fica intacto.
export function migrateLegacyDatabase(target: string, legacy = legacyDbPath): boolean {
  if (existsSync(target) || !existsSync(legacy)) {
    return false;
  }

  mkdirSync(dirname(target), { recursive: true, mode: PRIVATE_DIR });
  const old = new DatabaseSync(legacy);

  try {
    old.exec(`VACUUM INTO '${target.replaceAll("'", "''")}'`);
  } finally {
    old.close();
  }

  return true;
}
