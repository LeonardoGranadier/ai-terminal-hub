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
  resolve,
  sep
} from "node:path";

import { isFreeMode } from "../config/permissions.js";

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

  // Sempre com "/": é o que o usuário e o modelo veem (diffs, /undo, buscas) e o
  // Windows também aceita ao resolver.
  relativePath(fullPath: string): string {
    return relative(this.root, fullPath).split(sep).join("/");
  }

  // No modo livre (/permissions livre), caminhos fora do projeto também valem.
  assertInside(target: string): void {
    if (isFreeMode()) {
      return;
    }

    const rel = relative(this.root, target);

    // No Windows o separador é "\": "..\fora.ts" também sai do workspace.
    if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
      throw new Error("Acesso negado: arquivo fora do workspace.");
    }
  }
}
  