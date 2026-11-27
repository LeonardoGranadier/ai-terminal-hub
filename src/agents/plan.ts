// Plano da tarefa: a lista de passos que o agente mantém com a ferramenta update_plan, mostrada
// como checklist no terminal e na página. Um passo por linha, com a marca no começo:
// "[x]" feito, "[>]" em andamento, "[ ]" pendente (sem marca também conta como pendente).
// Texto simples em vez de uma lista de objetos: todos os provedores aceitam um parâmetro string.

export type PlanStatus = "done" | "doing" | "todo";

export interface PlanStep {
  text: string;
  status: PlanStatus;
}

export const MAX_PLAN_STEPS = 30;
const MAX_STEP_CHARS = 200;

const MARKS: [RegExp, PlanStatus][] = [
  [/^\[(x|X|✓|✔)\]\s*/, "done"],
  [/^\[(>|~|-|\.\.\.|…)\]\s*/, "doing"],
  [/^\[\s?\]\s*/, "todo"]
];

export function parsePlan(text: string): PlanStep[] {
  const steps: PlanStep[] = [];

  for (const raw of text.split(/\r?\n/)) {
    // Aceita também listas Markdown ("- [x] passo", "1. [ ] passo").
    let line = raw.trim().replace(/^(?:[-*•]|\d+[.)])\s+/, "");

    if (!line) {
      continue;
    }

    let status: PlanStatus = "todo";

    for (const [mark, value] of MARKS) {
      if (mark.test(line)) {
        status = value;
        line = line.replace(mark, "");
        break;
      }
    }

    line = line.trim();

    if (line) {
      steps.push({ text: line.length > MAX_STEP_CHARS ? `${line.slice(0, MAX_STEP_CHARS - 1)}…` : line, status });
    }
  }

  if (steps.length === 0) {
    throw new Error("Plano vazio: escreva um passo por linha, começando com [x], [>] ou [ ].");
  }

  if (steps.length > MAX_PLAN_STEPS) {
    throw new Error(`Plano longo demais (${steps.length} passos; máximo ${MAX_PLAN_STEPS}). Agrupe os passos.`);
  }

  return steps;
}

export function planSummary(steps: PlanStep[]): string {
  const done = steps.filter(step => step.status === "done").length;
  const doing = steps.find(step => step.status === "doing");
  return `${done}/${steps.length} feitos${doing ? `; em andamento: ${doing.text}` : ""}`;
}
