const ignoredNames = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  ".next",
  ".venv",
  "venv",
  "coverage",
  "data",
  "downloads"
]);

export function isIgnoredName(name: string): boolean {
  return ignoredNames.has(name) || name.startsWith(".env");
}

export function getIgnoredNames(): string[] {
  return [...ignoredNames];
}
