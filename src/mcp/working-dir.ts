import { chmodSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { appHome } from "../config/paths.js";

// Pasta de trabalho dos servidores MCP locais: vazia e só do usuário, dentro da pasta da CLI.
// Nunca o projeto aberto: lá, `npx` acharia binários de node_modules/.bin do repositório,
// `python -m` importaria módulos dele e um caminho relativo apontaria para arquivos dele,
// tudo sem aprovação. Também não a pasta da CLI em si, que guarda o .env com as chaves.
//
// Com `server`, devolve uma subpasta só daquele servidor. No isolamento (Linux), cada servidor
// grava só na própria pasta; sem a subpasta, um servidor hostil leria ou trocaria os arquivos de
// outro. O nome do servidor já é validado pela política (minúsculas, números e "-").
export function mcpWorkingDir(home = appHome()): string {
  const base = join(home, "mcp-servidores");
  mkdirSync(base, { recursive: true, mode: 0o700 });
  secureDir(base);
  return base;
}

// A subpasta de um servidor, dentro da base. O nome já é validado pela política (minúsculas,
// números e "-"), então não escapa da base.
export function mcpServerDir(base: string, server: string): string {
  const dir = join(base, server);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  secureDir(dir);
  return dir;
}

function secureDir(dir: string): void {
  try {
    chmodSync(dir, 0o700);
  } catch {
    // Sistemas sem permissões POSIX (Windows): a pasta já é do usuário.
  }
}
