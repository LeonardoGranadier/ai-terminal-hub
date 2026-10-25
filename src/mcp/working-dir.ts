import { chmodSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { appHome } from "../config/paths.js";

// Pasta de trabalho dos servidores MCP locais: vazia e só do usuário, dentro da pasta da CLI.
// Nunca o projeto aberto: lá, `npx` acharia binários de node_modules/.bin do repositório,
// `python -m` importaria módulos dele e um caminho relativo apontaria para arquivos dele,
// tudo sem aprovação. Também não a pasta da CLI em si, que guarda o .env com as chaves.
export function mcpWorkingDir(home = appHome()): string {
  const dir = join(home, "mcp-servidores");
  mkdirSync(dir, { recursive: true, mode: 0o700 });

  try {
    chmodSync(dir, 0o700);
  } catch {
    // Sistemas sem permissões POSIX (Windows): a pasta já é do usuário.
  }

  return dir;
}
