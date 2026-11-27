#!/usr/bin/env node


import { config } from "dotenv";
import { ensureUserEnv, legacyEnvPath, userEnvPath } from "./config/paths.js";

// Comandos para quem administra: só leem arquivos (auditoria, política), sem abrir a CLI,
// sem banco local e sem criar configuração.
if (process.argv[2] === "spend-report") {
  const { runSpendReport } = await import("./cli/spend-report.js");
  process.exit(await runSpendReport(process.argv.slice(3)));
}

// Validação de uma política, para quem administra testar antes de distribuir.
if (process.argv[2] === "policy-check") {
  const { runPolicyCheck } = await import("./cli/policy-check.js");
  process.exit(runPolicyCheck(process.argv.slice(3)));
}

// Variáveis do ambiente valem mais; depois o .env do usuário; por último o da instalação
// (versões antigas e `npm run dev` no repositório).
let createdEnv: string | null = null;

// Sem permissão na pasta (ex.: container com outro uid): mensagem em vez do stack trace.
try {
  createdEnv = ensureUserEnv();
} catch (error) {
  console.error(
    `Não foi possível criar a configuração em ${userEnvPath()}: ${error instanceof Error ? error.message : String(error)}\n` +
    "Verifique as permissões da pasta ou defina AI_HUB_HOME para uma pasta em que o seu usuário possa gravar."
  );
  process.exit(1);
}

config({ path: [userEnvPath(), legacyEnvPath], quiet: true });

// node:sqlite ainda é experimental e avisaria no meio da abertura da CLI. O login do Google
// (Vertex) avisa, fora do Google Cloud, que não achou o servidor de metadados da máquina; a
// falta de credencial já aparece no erro do pedido. Só esses avisos são omitidos; os demais
// seguem para o stderr como de costume.
process.removeAllListeners("warning");
process.on("warning", warning => {
  if ((warning.name === "ExperimentalWarning" && /SQLite/i.test(warning.message)) || warning.name === "MetadataLookupWarning") {
    return;
  }

  console.warn(`${warning.name}: ${warning.message}`);
});

// node:sqlite chegou no 22.5; antes disso o erro seria confuso, então avisamos aqui.
const [major, minor] = process.versions.node.split(".").map(Number);

if (major < 22 || (major === 22 && minor < 5)) {
  console.error(`O AI Terminal Hub precisa do Node.js 22.5 ou superior (encontrado: ${process.versions.node}).`);
  process.exit(1);
}

if (createdEnv) {
  console.log(`Configuração criada em ${createdEnv}. Preencha a chave de pelo menos um provedor.`);
}

// Página web do agente (para o celular): mesmo .env, banco e política do terminal.
if (process.argv[2] === "serve") {
  const { runServe } = await import("./server/serve.js");
  process.exit(await runServe(process.argv.slice(3)));
}

const { startTerminal } = await import("./cli/terminal.js");

startTerminal().catch((error: unknown) => {
  console.error("Falha ao iniciar:", error);
  process.exitCode = 1;
});