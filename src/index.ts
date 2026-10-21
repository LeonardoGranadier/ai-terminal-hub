#!/usr/bin/env node


import { config } from "dotenv";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const currentFile = fileURLToPath(import.meta.url);
const projectRoot = resolve(dirname(currentFile), "..");

config({ path: resolve(projectRoot, ".env") });

const { startTerminal } = await import("./cli/terminal.js");

startTerminal().catch((error: unknown) => {
  console.error("Falha ao iniciar:", error);
  process.exitCode = 1;
});