import type { AgentMessage } from "../providers/types.js";
import type { ProjectContext } from "../workspace/project-context.js";
import { loadSettings } from "../config/settings.js";

export class AgentContext {
  readonly workspace: ProjectContext;
  readonly maxSteps: number;
  readonly contextChars: number;
  readonly history: AgentMessage[] = [];

  constructor(workspace: ProjectContext, maxSteps?: number, contextChars?: number) {
    const settings = loadSettings();
    this.workspace = workspace;
    this.maxSteps = maxSteps ?? settings.maxAgentSteps;
    this.contextChars = contextChars ?? settings.agentContextChars;
  }

  add(message: AgentMessage): void {
    this.history.push(message);
  }
}
