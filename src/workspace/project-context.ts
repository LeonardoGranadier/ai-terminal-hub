import {
  existsSync,
  realpathSync,
  statSync
} from "node:fs";

import {
  basename,
  dirname,
  isAbsolute,
  relative,
  resolve
} from "node:path";

export class ProjectContext {
  readonly root: string;

  constructor(root = process.cwd()) {
    this.root = realpathSync(root);
  }

  resolveFile(filePath: string): string {
    const target = resolve(this.root, filePath);

    this.assertInside(target);

    const realTarget = realpathSync(target);

    this.assertInside(realTarget);

    if (!statSync(realTarget).isFile()) {
      throw new Error("O caminho não aponta para um arquivo.");
    }

    return realTarget;
  }

  resolveWritable(filePath: string): string {
    const target = resolve(this.root, filePath);

    this.assertInside(target);

    if (existsSync(target)) {
      const realTarget = realpathSync(target);
      this.assertInside(realTarget);
      return realTarget;
    }

    const parent = dirname(target);

    if (!existsSync(parent)) {
      throw new Error("O diretório pai não existe.");
    }

    const realParent = realpathSync(parent);
    this.assertInside(realParent);

    return resolve(realParent, basename(target));
  }

  relativePath(fullPath: string): string {
    return relative(this.root, fullPath);
  }

  assertInside(target: string): void {
    const rel = relative(this.root, target);

    if (rel === ".." || rel.startsWith("../") || isAbsolute(rel)) {
      throw new Error("Acesso negado: arquivo fora do workspace.");
    }
  }
}
  