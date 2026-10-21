import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { listProjectFiles } from "../tools/list-files.js";
import type { ProjectContext } from "./project-context.js";
import { loadSettings } from "../config/settings.js";

export interface ProjectScan {
  root: string;
  files: string[];
  packageName: string | null;
}

export function scanProject(
  workspace: ProjectContext,
  maxFiles = loadSettings().maxListFiles
): ProjectScan {
  const packageJsonPath = join(workspace.root, "package.json");
  let packageName: string | null = null;

  if (existsSync(packageJsonPath)) {
    try {
      const parsed = JSON.parse(readFileSync(packageJsonPath, "utf8")) as {
        name?: string;
      };
      packageName = parsed.name ?? null;
    } catch {
      packageName = null;
    }
  }

  return {
    root: workspace.root,
    files: listProjectFiles(workspace, maxFiles),
    packageName
  };
}
