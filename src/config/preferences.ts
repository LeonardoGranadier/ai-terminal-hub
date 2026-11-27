import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { appHome, PRIVATE_DIR } from "./paths.js";

// Preferências pessoais guardadas entre sessões (modo mentor, avisos), num JSON na pasta de
// configuração do usuário. Nada aqui afrouxa a política: quem lê a preferência confere a
// política antes.

function prefsPath(): string {
  return join(appHome(), "preferencias.json");
}

function readAll(): Record<string, unknown> {
  try {
    const data = JSON.parse(readFileSync(prefsPath(), "utf8")) as unknown;
    return data && typeof data === "object" && !Array.isArray(data) ? data as Record<string, unknown> : {};
  } catch {
    // Arquivo ainda não existe ou está ilegível.
    return {};
  }
}

// Valor booleano guardado, ou null se não houver (ou não for booleano).
export function readBooleanPref(key: string): boolean | null {
  const value = readAll()[key];
  return typeof value === "boolean" ? value : null;
}

// Grava a preferência mantendo as demais. Devolve false se não conseguiu gravar (disco cheio,
// permissão): quem chama decide se a escolha vale ao menos na sessão.
export function writeBooleanPref(key: string, value: boolean): boolean {
  try {
    const target = prefsPath();
    mkdirSync(dirname(target), { recursive: true, mode: PRIVATE_DIR });

    const data = readAll();
    data[key] = value;
    writeFileSync(target, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
    return true;
  } catch {
    return false;
  }
}

// Valor de texto guardado, ou null se não houver (ou não for texto).
export function readStringPref(key: string): string | null {
  const value = readAll()[key];
  return typeof value === "string" ? value : null;
}

export function writeStringPref(key: string, value: string): boolean {
  try {
    const target = prefsPath();
    mkdirSync(dirname(target), { recursive: true, mode: PRIVATE_DIR });

    const data = readAll();
    data[key] = value;
    writeFileSync(target, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
    return true;
  } catch {
    return false;
  }
}
