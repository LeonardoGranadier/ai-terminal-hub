import type { ChatMessage } from "../providers/types.js";
import type { ProjectContext } from "../workspace/project-context.js";
import { loadSettings } from "../config/settings.js";

export class AgentContext {
  readonly workspace: ProjectContext;
  readonly maxSteps: number;
  readonly history: ChatMessage[] = [];

  constructor(workspace: ProjectContext, maxSteps?: number) {
    this.workspace = workspace;
    this.maxSteps = maxSteps ?? loadSettings().maxAgentSteps;
  }

  add(role: ChatMessage["role"], content: string): void {
    this.history.push({ role, content });
  }
}
