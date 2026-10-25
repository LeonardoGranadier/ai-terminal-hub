import chalk from "chalk";

// Realce de sintaxe dos blocos de código das respostas: palavras-chave, textos, números e
// comentários. Enxuto e sem dependência: não precisa entender a linguagem inteira, só deixar o
// código mais legível. Recebe texto já escapado e só acrescenta cores: o que aparece na tela é
// exatamente o mesmo texto.

export interface Language {
  keywords: Set<string>;
  // Comentário de linha ("//", "#", "--") e se há comentário de bloco /* */.
  lineComment: string | null;
  blockComment: boolean;
  caseInsensitive?: boolean;
}

const words = (text: string) => new Set(text.split(/\s+/).filter(Boolean));

const C_LIKE = words(`
  if else for while do switch case break continue return goto default new delete class struct
  enum union interface extends implements public private protected static final const var let
  void int long short char float double bool boolean byte string true false null nil this self
  super try catch finally throw throws import package using namespace func fn impl pub mut match
  loop where trait type go defer chan select range map async await yield virtual override sizeof
`);

const LANGUAGES: Record<string, Language> = {
  js: {
    keywords: words(`
      const let var function return if else for while do switch case break continue new class
      extends import from export default async await try catch finally throw typeof instanceof
      in of this super yield interface type enum implements public private protected readonly
      static as void null undefined true false delete get set satisfies keyof declare
    `),
    lineComment: "//",
    blockComment: true
  },
  py: {
    keywords: words(`
      def class return if elif else for while in not and or import from as with try except
      finally raise lambda yield pass break continue None True False async await global
      nonlocal is del assert match case self
    `),
    lineComment: "#",
    blockComment: false
  },
  sh: {
    keywords: words("if then else elif fi for in do done while until case esac function return export local readonly exit set unset source"),
    lineComment: "#",
    blockComment: false
  },
  sql: {
    keywords: words(`
      select from where insert into update delete join left right inner outer full on group by
      order having limit offset values set create table drop alter add index view and or not null
      is as distinct union all case when then else end primary key foreign references default
      returning with begin commit rollback
    `),
    lineComment: "--",
    blockComment: true,
    caseInsensitive: true
  },
  json: { keywords: words("true false null"), lineComment: null, blockComment: false },
  css: { keywords: words("important"), lineComment: null, blockComment: true },
  c: { keywords: C_LIKE, lineComment: "//", blockComment: true }
};

const ALIASES: Record<string, string> = {
  javascript: "js", jsx: "js", ts: "js", typescript: "js", tsx: "js", mjs: "js", cjs: "js",
  python: "py", py3: "py",
  bash: "sh", shell: "sh", zsh: "sh", console: "sh",
  postgres: "sql", postgresql: "sql", mysql: "sql", sqlite: "sql",
  jsonc: "json",
  scss: "css", less: "css",
  java: "c", go: "c", rust: "c", rs: "c", cpp: "c", "c++": "c", cs: "c", csharp: "c", kotlin: "c",
  kt: "c", swift: "c", php: "c", dart: "c", scala: "c"
};

export function languageOf(fence: string): Language | null {
  const name = fence.toLowerCase();
  return LANGUAGES[ALIASES[name] ?? name] ?? null;
}

const COLORS = {
  keyword: (text: string) => chalk.hex("#c792ea")(text),
  string: (text: string) => chalk.hex("#a6e3a1")(text),
  number: (text: string) => chalk.hex("#fab387")(text),
  comment: (text: string) => chalk.gray.italic(text),
  plain: (text: string) => chalk.hex("#cdd6f4")(text)
};

// Estado entre as linhas de um bloco: um comentário /* */ que continua na próxima.
export interface HighlightState {
  inBlockComment: boolean;
}

export function highlightLine(line: string, language: Language | null, state: HighlightState): string {
  if (!language) {
    return chalk.hex("#e5c07b")(line);
  }

  let out = "";
  let index = 0;
  let plain = "";

  const flush = () => {
    if (plain) {
      out += COLORS.plain(plain);
      plain = "";
    }
  };

  while (index < line.length) {
    if (state.inBlockComment) {
      const end = line.indexOf("*/", index);
      const stop = end < 0 ? line.length : end + 2;
      flush();
      out += COLORS.comment(line.slice(index, stop));
      index = stop;
      state.inBlockComment = end < 0;
      continue;
    }

    const rest = line.slice(index);

    if (language.lineComment && rest.startsWith(language.lineComment)) {
      flush();
      out += COLORS.comment(rest);
      break;
    }

    if (language.blockComment && rest.startsWith("/*")) {
      state.inBlockComment = true;
      continue;
    }

    const quote = rest[0];

    if (quote === "\"" || quote === "'" || quote === "`") {
      // Até a aspa de fechamento não escapada, ou até o fim da linha.
      let end = 1;

      while (end < rest.length && rest[end] !== quote) {
        end += rest[end] === "\\" ? 2 : 1;
      }

      const text = rest.slice(0, Math.min(end + 1, rest.length));
      flush();
      out += COLORS.string(text);
      index += text.length;
      continue;
    }

    const number = /^\d[\d_]*(\.\d+)?([eE][+-]?\d+)?/.exec(rest);

    if (number && !/[\w$]/.test(line[index - 1] ?? "")) {
      flush();
      out += COLORS.number(number[0]);
      index += number[0].length;
      continue;
    }

    const word = /^[A-Za-z_$][\w$]*/.exec(rest);

    if (word) {
      const key = language.caseInsensitive ? word[0].toLowerCase() : word[0];

      if (language.keywords.has(key)) {
        flush();
        out += COLORS.keyword(word[0]);
      } else {
        plain += word[0];
      }

      index += word[0].length;
      continue;
    }

    plain += line[index];
    index++;
  }

  flush();
  return out;
}
