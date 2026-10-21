#!/usr/bin/env node


import { config } from "dotenv";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const currentFile = fileURLToPath(import.meta.url);
const projectRoot = resolve(dirname(currentFile), "..");

config({ path: resolve(projectRoot, ".env"), quiet: true });

// node:sqlite ainda é experimental e avisaria no meio da abertura da CLI.
// Só esse aviso é omitido; os demais seguem para o stderr como de costume.
process.removeAllListeners("warning");
process.on("warning", warning => {
  if (warning.name === "ExperimentalWarning" && /SQLite/i.test(warning.message)) {
    return;
  }

  console.warn(`${warning.name}: ${warning.message}`);
});

const { startTerminal } = await import("./cli/terminal.js");

startTerminal().catch((error: unknown) => {
  console.error("Falha ao iniciar:", error);
  process.exitCode = 1;
});