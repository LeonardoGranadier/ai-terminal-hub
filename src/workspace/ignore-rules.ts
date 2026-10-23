const ignoredNames = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  ".next",
  ".venv",
  "venv",
  "coverage",
  "downloads"
]);

export function isIgnoredName(name: string): boolean {
  return ignoredNames.has(name) || name.startsWith(".env");
}

// Para bloquear edições e commits. No macOS e no Windows ".GIT" é a mesma pasta que ".git",
// e o Windows ainda ignora pontos e espaços no fim do nome (".git." é ".git").
export function isProtectedSegment(segment: string): boolean {
  return isIgnoredName(segment.toLowerCase().replace(/[. ]+$/, ""));
}

export function getIgnoredNames(): string[] {
  return [...ignoredNames];
}
