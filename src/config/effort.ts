// Esforço de raciocínio do Claude (output_config.effort).
// Nos modelos atuais o raciocínio fica sempre ligado; o esforço controla quanto o modelo
// pensa e, com isso, a qualidade, a demora e o custo (o raciocínio conta como saída).

export const EFFORT_LEVELS = ["low", "medium", "high", "xhigh", "max"] as const;

export type EffortLevel = (typeof EFFORT_LEVELS)[number];

export const DEFAULT_EFFORT: EffortLevel = "medium";

let selected: EffortLevel | null = null;

export function parseEffort(value: string | undefined): EffortLevel | null {
  const normalized = value?.trim().toLowerCase();
  return EFFORT_LEVELS.find(level => level === normalized) ?? null;
}

// Ordem: escolha feita com /effort, ANTHROPIC_EFFORT, padrão.
export function getClaudeEffort(): EffortLevel {
  return selected ?? parseEffort(process.env.ANTHROPIC_EFFORT) ?? DEFAULT_EFFORT;
}

export function setClaudeEffort(level: EffortLevel): void {
  selected = level;
}

// Modelos que aceitam output_config.effort; nos demais o campo daria erro 400.
export function supportsEffort(model: string): boolean {
  return /^claude-(fable|mythos|opus|sonnet|haiku)-5|^claude-opus-4-[5-9]|^claude-sonnet-4-6/.test(model);
}

// Modelos que vinculam os blocos de raciocínio ao histórico exato ("preserved thinking").
export function bindsThinkingToHistory(model: string): boolean {
  return /^claude-(opus|sonnet|haiku)-5-5|^claude-(fable|mythos)-5-1/.test(model);
}

// Modelos que escrevem as notas entre ferramentas dentro de blocos de raciocínio;
// sem display "updates" essas notas chegam vazias e a tela fica sem texto.
export function writesProgressAsThinking(model: string): boolean {
  return /^claude-(opus|sonnet)-5-5|^claude-(fable|mythos)-5/.test(model);
}
