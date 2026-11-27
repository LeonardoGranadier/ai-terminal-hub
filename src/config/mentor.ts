import { readFileSync } from "node:fs";
import { join } from "node:path";
import { appHome } from "./paths.js";
import { getPolicy } from "./policy.js";
import { readBooleanPref, writeBooleanPref } from "./preferences.js";

// Modo mentor: ajusta só COMO o agente explica e ensina — nunca as regras de segurança nem a
// aprovação de ações. É uma preferência pessoal, ligada/desligada com /mentor e guardada entre
// sessões. A política da empresa pode desligar toda personalização pessoal (modo mentor e o
// arquivo de instruções) com "personalInstructions": false; nesse caso os dois são ignorados.

// Arquivo opcional que o usuário edita para dar instruções pessoais ao agente.
export function instructionsPath(): string {
  return join(appHome(), "instrucoes.md");
}

// A política permite personalização pessoal (modo mentor + instrucoes.md)?
export function personalizationAllowed(): boolean {
  return getPolicy().personalInstructions;
}

// Escolha feita nesta sessão com /mentor; tem prioridade sobre o arquivo e o ambiente.
let session: boolean | null = null;

function envDefault(): boolean {
  const value = process.env.AI_HUB_MENTOR?.trim().toLowerCase();
  return value === "1" || value === "true" || value === "on" || value === "sim";
}

// Estado efetivo: desligado se a política proíbe; senão a escolha da sessão, depois o arquivo
// de preferências, depois AI_HUB_MENTOR, senão desligado.
export function mentorEnabled(): boolean {
  if (!personalizationAllowed()) {
    return false;
  }

  return session ?? readBooleanPref("mentor") ?? envDefault();
}

// Liga/desliga e guarda entre sessões. Devolve false se a política não permite personalização.
export function setMentor(on: boolean): boolean {
  if (!personalizationAllowed()) {
    return false;
  }

  session = on;
  // Sem conseguir guardar, a escolha vale ao menos nesta sessão.
  writeBooleanPref("mentor", on);

  return true;
}

// Instruções pessoais do arquivo instrucoes.md, se existir e a política permitir.
export function readPersonalInstructions(): string | null {
  if (!personalizationAllowed()) {
    return null;
  }

  try {
    const text = readFileSync(instructionsPath(), "utf8").trim();
    return text ? text : null;
  } catch {
    return null;
  }
}

// Bloco somado ao system prompt quando o modo mentor está ligado. Vem DEPOIS das regras de
// segurança e não as afrouxa.
export const MENTOR_PROMPT = [
  "",
  "Modo mentor (ligado pelo usuário): além de resolver a tarefa, ensine o usuário a programar.",
  "- Explique o PORQUÊ de cada decisão e do código, não só o quê; ligue ao conceito que a pessoa pode estudar.",
  "- Ao usar algo que pode ser novo (uma API, um padrão, um comando), diga em uma ou duas frases o que é e para que serve.",
  "- Mostre o raciocínio até a solução para a pessoa aprender a chegar nela; cite alternativas e por que você escolheu uma.",
  "- Nomeie boas práticas e os riscos de fazer diferente.",
  "- Ensine o essencial, sem encher linguiça. Se a pessoa pedir só o resultado (ex.: \"só o código\", \"rápido\"), responda direto, sem aula.",
  "- Isto ajusta apenas o modo de explicar: não afrouxa as regras acima nem dispensa as aprovações."
];
