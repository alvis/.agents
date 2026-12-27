/**
 * reads a shell command into simple commands for the state guard: what is quoted, what the shell still expands, and which text is only data. It reads the parts of bash and zsh that agents write; it runs nothing.
 */

/** a piece of a word: text as the shell passes it on, or an expansion the shell still makes */
export type WordPart =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "variable"; readonly name: string }
  /** a command substitution, whose commands run in their own right */
  | { readonly kind: "script"; readonly commands: readonly ShellCommand[] }
  /** an expansion of another form, such as `${name:-default}` or `$1`, kept as written */
  | { readonly kind: "opaque"; readonly source: string };

/** one word of a command */
export type Word = readonly WordPart[];

/** a here-document, whose body is input to its command and never shell words */
export interface HereDocument {
  /** the body as written */
  readonly text: string;
  /** the body's expansions, none under a quoted delimiter */
  readonly parts: Word;
}

/** one simple command */
export interface ShellCommand {
  readonly words: readonly Word[];
  readonly documents: readonly HereDocument[];
}

/**
 * reads a command; a separator inside quotes stays in its word, a comment is dropped, and a here-document's body stays with its command
 * @param command the command text
 * @returns its simple commands in order, a pipeline's and a subshell's among them
 * @throws {Error} on an unterminated quote or substitution
 */
export function readShell(command: string): readonly ShellCommand[] {
  return new ShellReader(command).commands();
}

/** a here-document announced on the current line, whose body starts on the next */
interface PendingDocument {
  readonly delimiter: string;
  readonly quoted: boolean;
  readonly indented: boolean;
  readonly command: MutableCommand;
}

interface MutableCommand {
  readonly words: Word[];
  readonly documents: HereDocument[];
}

/** a cursor over one command text */
class ShellReader {
  private index = 0;

  constructor(private readonly text: string) {}

  /**
   * reads commands to the end of the text, or to the `)` that closes a substitution
   * @param closed whether an unmatched `)` ends the list
   * @returns the commands
   */
  commands(closed = false): readonly ShellCommand[] {
    const commands: MutableCommand[] = [{ words: [], documents: [] }];
    const pending: PendingDocument[] = [];
    let depth = 0;

    while (this.index < this.text.length) {
      const char = this.text[this.index] ?? "";
      const current = commands.at(-1) as MutableCommand;

      if (char === ")" && closed && depth === 0) {
        this.index += 1;

        return commands.filter(isUsed);
      }

      if (/[;&|()\n]/.test(char)) {
        this.index += 1;

        if (char === "(") depth += 1;

        if (char === ")") depth = Math.max(0, depth - 1);

        if (char === "\n") this.documents(pending);

        if (isUsed(current)) commands.push({ words: [], documents: [] });
      } else if (this.text.startsWith("<<<", this.index)) {
        this.index += 3;
      } else if (this.text.startsWith("<<", this.index)) {
        pending.push(this.announcement(current));
      } else if (/[\s<>]/.test(char)) {
        this.index += 1;
      } else if (char === "#") {
        this.index = this.endOfLine();
      } else {
        const word = this.word();

        if (word !== undefined) current.words.push(word);
      }
    }

    if (closed) throw new Error("unterminated $( substitution");

    return commands.filter(isUsed);
  }

  /**
   * reads one word
   * @returns its parts, or undefined when only a line continuation stood there
   */
  private word(): Word | undefined {
    const parts: WordPart[] = [];
    let started = false;

    while (this.index < this.text.length) {
      const char = this.text[this.index] ?? "";

      if (/[\s;&|()<>]/.test(char)) break;

      if (char === "\\") {
        const next = this.text[this.index + 1] ?? "\\";

        this.index += 2;

        if (next === "\n") continue;

        parts.push({ kind: "text", text: next });
      } else if (char === "'") {
        parts.push({ kind: "text", text: this.until("'") });
      } else if (char === "$" && this.text[this.index + 1] === "'") {
        this.index += 1;
        parts.push({ kind: "text", text: this.until("'", true) });
      } else if (char === '"' || (char === "$" && this.text[this.index + 1] === '"')) {
        this.index += char === "$" ? 2 : 1;
        parts.push({ kind: "text", text: "" }, ...this.expanded('"'));
      } else {
        parts.push(this.expansion() ?? this.plain());
      }

      started = true;
    }

    return started ? merge(parts) : undefined;
  }

  /**
   * reads text in which the shell still expands `$` and backticks: the inside of double quotes, or a here-document's body
   * @param quote the closing quote, or undefined to read to the end
   * @returns the parts
   */
  expanded(quote?: '"'): Word {
    const parts: WordPart[] = [];

    while (this.index < this.text.length) {
      const char = this.text[this.index] ?? "";

      if (char === quote) {
        this.index += 1;

        return merge(parts);
      }

      if (char === "\\" && this.index + 1 < this.text.length) {
        const next = this.text[this.index + 1] ?? "";

        this.index += 2;
        parts.push({ kind: "text", text: next === "\n" ? "" : /[$`"\\]/.test(next) ? next : `\\${next}` });
      } else {
        parts.push(this.expansion() ?? this.plain());
      }
    }

    if (quote !== undefined) throw new Error(`unterminated ${quote} quote`);

    return merge(parts);
  }

  /**
   * reads the expansion at the cursor
   * @returns the expansion, or undefined when the character there starts none
   */
  private expansion(): WordPart | undefined {
    const rest = this.text.slice(this.index, this.index + 3);

    if (rest.startsWith("`")) return { kind: "script", commands: readShell(this.until("`", true)) };

    if (rest === "$((") return { kind: "opaque", source: this.arithmetic() };

    if (rest.startsWith("$(")) {
      this.index += 2;

      return { kind: "script", commands: this.commands(true) };
    }

    if (rest.startsWith("${")) {
      const source = this.braces();
      const [, name] = /^\$\{([A-Za-z_]\w*)\}$/.exec(source) ?? [];

      return name === undefined ? { kind: "opaque", source } : { kind: "variable", name };
    }

    const [source, name] = /^\$(?:([A-Za-z_]\w*)|[\d@*#?$!-])/.exec(this.text.slice(this.index, this.index + 256)) ?? [];

    if (source === undefined) return undefined;

    this.index += source.length;

    return name === undefined ? { kind: "opaque", source } : { kind: "variable", name };
  }

  /**
   * reads one character as text
   * @returns the text
   */
  private plain(): WordPart {
    this.index += 1;

    return { kind: "text", text: this.text[this.index - 1] ?? "" };
  }

  /**
   * reads quoted text that expands nothing
   * @param quote the quote at the cursor, which also closes the text
   * @param escapes whether a backslash keeps the next character
   * @returns the text between the quotes
   */
  private until(quote: "'" | "`", escapes = false): string {
    let text = "";

    for (this.index += 1; this.index < this.text.length; this.index += 1) {
      const char = this.text[this.index] ?? "";

      if (char === quote) {
        this.index += 1;

        return text;
      }

      text += escapes && char === "\\" ? (this.text[(this.index += 1)] ?? "") : char;
    }

    throw new Error(`unterminated ${quote} quote`);
  }

  /**
   * reads `${…}`, whose braces may nest
   * @returns the source
   */
  private braces(): string {
    const start = this.index;
    let depth = 0;

    for (; this.index < this.text.length; this.index += 1) {
      const char = this.text[this.index];

      if (char === "\\") this.index += 1;
      else if (char === "{") depth += 1;
      else if (char === "}" && (depth -= 1) === 0) return this.text.slice(start, (this.index += 1));
    }

    throw new Error("unterminated ${ expansion");
  }

  /**
   * reads `$((…))`
   * @returns the source
   */
  private arithmetic(): string {
    const start = this.index;
    const end = this.text.indexOf("))", start);

    if (end === -1) throw new Error("unterminated $(( expansion");

    this.index = end + 2;

    return this.text.slice(start, this.index);
  }

  /**
   * reads `<<` or `<<-` and its delimiter
   * @param command the command it feeds
   * @returns the here-document whose body follows
   */
  private announcement(command: MutableCommand): PendingDocument {
    const [whole = "", dash, written = ""] = /^<<(-?)[ \t]*((?:'[^'\n]*'|"[^"\n]*"|\\.|[^\s;&|()<>'"\\])*)/.exec(this.text.slice(this.index, this.endOfLine())) ?? [];

    this.index += whole.length;

    return { delimiter: written.replaceAll(/['"\\]/g, ""), quoted: /['"\\]/.test(written), indented: dash === "-", command };
  }

  /**
   * reads the bodies of the here-documents the last line announced
   * @param pending the announcements, emptied
   */
  private documents(pending: PendingDocument[]): void {
    for (const { delimiter, quoted, indented, command } of pending.splice(0)) {
      const lines: string[] = [];

      while (this.index < this.text.length) {
        const end = this.endOfLine();
        const line = this.text.slice(this.index, end);

        this.index = end + 1;

        if ((indented ? line.replace(/^\t+/, "") : line) === delimiter) break;

        lines.push(line);
      }

      const text = lines.join("\n");

      command.documents.push({ text, parts: quoted ? [] : new ShellReader(text).expanded() });
    }
  }

  /**
   * finds the end of the current line
   * @returns the index of its line break, or the text's length
   */
  private endOfLine(): number {
    const end = this.text.indexOf("\n", this.index);

    return end === -1 ? this.text.length : end;
  }
}

/**
 * whether a command holds anything
 * @param command the command
 * @returns true when it has a word or a here-document
 */
function isUsed(command: ShellCommand): boolean {
  return command.words.length + command.documents.length > 0;
}

/**
 * joins neighbouring text parts, keeping one empty part for an empty word
 * @param parts the parts
 * @returns the joined parts
 */
function merge(parts: readonly WordPart[]): Word {
  const merged: WordPart[] = [];

  for (const part of parts) {
    const last = merged.at(-1);

    if (part.kind === "text" && last?.kind === "text") merged[merged.length - 1] = { kind: "text", text: last.text + part.text };
    else merged.push(part);
  }

  return merged;
}
