/**
 * reads a shell script into the simple commands it runs, wherever they stand:
 * in a loop, a function, a subshell, a substitution, or a pipeline. It models
 * the parts of bash and zsh that agents write and runs nothing. A value it
 * cannot know stays marked as unknown, so a guard decides what that means
 */

/** a value the shell fills in at run time */
interface ShellExpansion {
  /** the variable it reads, or null for a substitution or a transformed value */
  readonly name: string | null;
  /** the text the script itself supplies for it: a default, or what a bare `cat` of a heredoc prints */
  readonly values: readonly ShellWord[];
  /** whether quotes keep it one word */
  readonly isQuoted: boolean;
  /** whether it yields a list of words even inside quotes, as `"$@"` does */
  readonly isList: boolean;
}

/** one shell word: literal text and the expansions between it */
export type ShellWord = readonly (ShellExpansion | string)[];

/** one simple command, without the keywords and redirections around it */
export interface ShellCommand {
  readonly words: readonly ShellWord[];
  /** the heredoc or here-string it reads, or null */
  readonly input: ShellWord | null;
  /** whether it reads the previous command's output */
  readonly isPiped: boolean;
  /** the files it writes; a descriptor and `/dev/null` are none */
  readonly outputs: readonly ShellWord[];
}

/** a script's simple commands, with the values it assigns */
export interface ShellScript {
  readonly commands: readonly ShellCommand[];
  /** replaces the expansions in a command's words with every combination of the values the script assigns */
  readonly resolve: (words: readonly ShellWord[]) => readonly (readonly ResolvedWord[])[];
}

/** one word after the known values replaced its expansions */
export interface ResolvedWord {
  /** the word's text, where {@link UNKNOWN} stands for each unknown value */
  readonly text: string;
  /** whether part of it is unknown */
  readonly hasUnknown: boolean;
  /** whether an unknown part may hold several words, such as further flags */
  readonly isOpen: boolean;
}

interface MutableCommand {
  words: ShellWord[];
  input: ShellWord | null;
  isPiped: boolean;
  outputs: ShellWord[];
}

interface PendingHeredoc {
  readonly command: MutableCommand;
  readonly delimiter: string;
  readonly isLiteral: boolean;
  readonly isIndented: boolean;
}

/** stands for a value known only at run time, spelled as the variable it could be */
export const UNKNOWN = "$_";

const ASSIGNED_NAME = /^([A-Za-z_]\w*)(?:\[[^\]]*\])?(\+?)=/u;
const KEYWORDS = new Set(["then", "do", "else", "elif", "if", "while", "until", "!", "{", "}", "time", "fi", "done"]);
const DECLARATIONS = new Set(["export", "local", "declare", "typeset", "readonly", "env"]);
/** declaration flags that change the value given: arithmetic, letter case, or a reference to another name */
const TRANSFORMING_FLAG = /^-[A-Za-z]*[cilnu]/u;
/** commands that fill the variables they name with text the script does not show */
const READERS = new Set(["read", "mapfile", "readarray", "printf", "getopts"]);
/** a balanced pair of braces, up to one pair inside it */
const BRACES = /\{(?:[^{}]|\{[^{}]*\})*\}/gu;
/** the first of the characters that stand for a word's quoted parts and expansions while its braces are read */
const FIRST_PLACEHOLDER = 0xe000;
/** more combinations than this keep their variable parts unknown, so the work stays bounded */
const MAX_ALTERNATIVES = 64;
/** a value longer than this once expanded stays unknown, because values that repeat each other double at each step */
const MAX_EXPANDED_LENGTH = 100_000;
const UNKNOWN_VALUE: ShellWord = [{ name: null, values: [], isQuoted: false, isList: false }];
const UNKNOWN_WORD: ResolvedWord = { text: UNKNOWN, hasUnknown: true, isOpen: true };

/**
 * reads a script without running it
 * @param source the script's text
 * @returns its simple commands in reading order and the values it assigns
 * @throws {Error} on an unterminated quote, substitution or group
 */
export function readShellScript(source: string): ShellScript {
  const commands: ShellCommand[] = [];
  const values = new ShellValues();
  new ShellReader(source, commands, values).readAll();

  return { commands, resolve: (words) => values.resolve(words) };
}

/** a cursor over one script text, adding what it reads to a shared script */
class ShellReader {
  readonly #commands: ShellCommand[];
  readonly #source: string;
  readonly #values: ShellValues;
  #heredocs: PendingHeredoc[] = [];
  #position = 0;

  constructor(source: string, commands: ShellCommand[], values: ShellValues) {
    this.#source = source;
    this.#commands = commands;
    this.#values = values;
  }

  /** reads the whole text as a script */
  readAll(): void {
    this.#readList(false);
  }

  /**
   * reads the whole text as the inside of double quotes, which is how the shell reads a heredoc's body
   * @returns the text as one word
   */
  readText(): ShellWord {
    return this.#readQuoted(null);
  }

  /**
   * reads commands to the end of the text, or to the `)` that closes this list
   * @param isClosed whether a `)` ends the list
   */
  #readList(isClosed: boolean): void {
    let command = newCommand(false);
    let cases = 0;
    const flush = (isPiped: boolean): void => {
      this.#finish(command);
      command = newCommand(isPiped);
    };
    for (;;) {
      const character = this.#source[this.#position];
      if (character === undefined) {
        if (isClosed) throw new Error("unterminated group");
        flush(false);

        return;
      }
      const next = this.#source[this.#position + 1];
      if (character === "\n") {
        flush(false);
        this.#position += 1;
        this.#readHeredocs();
      } else if (/\s/u.test(character)) {
        this.#position += 1;
      } else if (character === "\\" && next === "\n") {
        this.#position += 2;
      } else if (character === "#") {
        const end = this.#source.indexOf("\n", this.#position);
        this.#position = end === -1 ? this.#source.length : end;
      } else if (character === ")") {
        this.#position += 1;
        flush(false);
        // inside `case`, a `)` without its `(` ends a pattern, not the list
        if (isClosed && cases === 0) return;
      } else if (character === "(") {
        flush(false);
        if (next !== "(" || !this.#skipArithmetic()) {
          this.#position += 1;
          this.#readList(true);
        }
        flush(false);
      } else if (character === "&" ? next === ">" : (character === "<" || character === ">") && next !== "(") {
        this.#readRedirection(command);
      } else if (character === "|" && next !== "|") {
        this.#position += next === "&" ? 2 : 1;
        flush(true);
      } else if (character === ";" || character === "&" || character === "|") {
        this.#position += next === character ? 2 : 1;
        flush(false);
      } else {
        const start = this.#position;
        const word = this.#readWord();
        const follows = this.#source[this.#position] ?? "";
        // digits that touch a redirection name its descriptor
        if (/^\d+$/u.test(this.#source.slice(start, this.#position)) && /[<>]/u.test(follows)) continue;
        const text = word.length === 1 && typeof word[0] === "string" ? word[0] : null;
        if (command.words.length === 0 && text !== null) {
          if (KEYWORDS.has(text)) continue;
          if (text === "case") cases += 1;
          if (text === "esac") {
            cases = Math.max(0, cases - 1);
            continue;
          }
        }
        command.words.push(word);
      }
    }
  }

  /** records a finished command and the values it assigns */
  #finish(command: MutableCommand): void {
    if (command.words.length === 0 && command.input === null && command.outputs.length === 0) return;
    this.#commands.push(command);
    const names = command.words.map((word) => (typeof word[0] === "string" ? word[0] : ""));
    const program = names.find((name) => !ASSIGNED_NAME.test(name)) ?? "";
    if (program === "for" || program === "select") {
      const listStart = names.indexOf("in");
      for (const name of names.slice(1, listStart === -1 ? 2 : listStart))
        for (const value of listStart === -1 ? [UNKNOWN_VALUE] : command.words.slice(listStart + 1)) this.#values.assign(name, [value]);
    } else if (READERS.has(program)) {
      const filled = names.slice(names.indexOf(program) + 1).filter((name) => /^[A-Za-z_]\w*$/u.test(name));
      const value = filled.length === 1 && readsWhole(program, command.words) ? command.input : null;
      for (const name of filled) this.#values.assign(name, [value ?? UNKNOWN_VALUE]);
    }
    const isTransformed = DECLARATIONS.has(program) && names.some((name) => TRANSFORMING_FLAG.test(name));
    for (const [index, word] of command.words.entries()) {
      const matched = ASSIGNED_NAME.exec(names[index]!);
      if (matched === null) {
        if (!DECLARATIONS.has(names[index]!) && !names[index]!.startsWith("-")) break;
        continue;
      }
      const rest = names[index]!.slice(matched[0].length);
      // the shell splits no value it assigns
      const value = [...(rest === "" ? [] : [rest]), ...word.slice(1).map((part) => (typeof part === "string" ? part : { ...part, isQuoted: true }))];
      // what an append adds is known, but not the whole value
      if (isTransformed) this.#values.assign(matched[1]!, [UNKNOWN_VALUE]);
      else if (matched[2] === "+") this.#values.assign(matched[1]!, [[...UNKNOWN_VALUE, ...value]]);
      else if (value.length > 0) this.#values.assign(matched[1]!, [value]);
    }
  }

  /** reads one redirection, its target, and, for a heredoc, the promise of a body */
  #readRedirection(command: MutableCommand): void {
    const operator = /<<<|<<-?|<&|<>|<|&>>?|>>|>\||>&|>/uy;
    operator.lastIndex = this.#position;
    const symbol = operator.exec(this.#source)![0];
    this.#position += symbol.length;
    while (/[ \t]/u.test(this.#source[this.#position] ?? "")) this.#position += 1;
    const start = this.#position;
    const target = this.#readWord();
    const written = this.#source.slice(start, this.#position);
    if (symbol === "<<" || symbol === "<<-") {
      this.#heredocs.push({
        command,
        delimiter: written.replace(/["'\\]/gu, ""),
        isLiteral: /["'\\]/u.test(written),
        isIndented: symbol === "<<-",
      });
    } else if (symbol === "<<<") command.input = target;
    else if (symbol.includes(">") && !(symbol === ">&" && /^(?:\d+|-)$/u.test(written)) && !/^\/dev\/(?:null|stdout|stderr)$/u.test(written))
      command.outputs.push(target);
  }

  /** reads the bodies promised on the line that just ended */
  #readHeredocs(): void {
    const pending = this.#heredocs;
    this.#heredocs = [];
    for (const { command, delimiter, isLiteral, isIndented } of pending) {
      const lines: string[] = [];
      while (this.#position < this.#source.length) {
        const end = this.#source.indexOf("\n", this.#position);
        const line = this.#source.slice(this.#position, end === -1 ? undefined : end);
        this.#position = end === -1 ? this.#source.length : end + 1;
        if ((isIndented ? line.replace(/^\t+/u, "") : line) === delimiter) break;
        lines.push(line);
      }
      const body = lines.join("\n");
      command.input = isLiteral ? [body] : this.#nested(body).readText();
    }
  }

  /** reads one word up to the blank or operator that ends it */
  #readWord(): ShellWord {
    const parts: (ShellExpansion | string)[] = [];
    // the parts no quote protects, where braces list several words
    const bare = new Set<number>();
    const plain = /[^\s;&|()<>\\'"$`]+/uy;
    for (;;) {
      const character = this.#source[this.#position];
      const next = this.#source[this.#position + 1];
      if (character === undefined || /[\s;&|)]/u.test(character)) break;
      if (character === "<" || character === ">") {
        if (next !== "(") break;
        this.#position += 2;
        this.#readList(true);
        parts.push(...UNKNOWN_VALUE);
      } else if (character === "(") {
        const assigned = parts.length === 1 && typeof parts[0] === "string" ? ASSIGNED_NAME.exec(parts[0]) : null;
        if (assigned === null || assigned[0] !== parts[0]) break;
        this.#position += 1;
        this.#values.assign(assigned[1]!, this.#readArray());
      } else if (character === "\\") {
        if (next === undefined) throw new Error("unterminated escape");
        if (next !== "\n") parts.push(next);
        this.#position += 2;
      } else if (character === "'") {
        const end = this.#source.indexOf("'", this.#position + 1);
        if (end === -1) throw new Error("unterminated quote");
        parts.push(this.#source.slice(this.#position + 1, end));
        this.#position = end + 1;
      } else if (character === '"') {
        this.#position += 1;
        parts.push("", ...this.#readQuoted('"'));
      } else if (character === "$" && next === '"') {
        this.#position += 1;
      } else if (character === "$" && next === "'") {
        parts.push(this.#readAnsiText());
      } else if (character === "$" || character === "`") {
        parts.push(this.#readExpansion(false));
      } else {
        plain.lastIndex = this.#position;
        const run = plain.exec(this.#source)![0];
        bare.add(parts.push(run) - 1);
        this.#position += run.length;
      }
    }

    return joinText(hideBraceLists(parts, bare));
  }

  /** reads the words of an array literal, whose opening parenthesis was read */
  #readArray(): readonly ShellWord[] {
    const words: ShellWord[] = [];
    for (;;) {
      const character = this.#source[this.#position];
      if (character === undefined) throw new Error("unterminated array");
      if (character === ")") {
        this.#position += 1;

        return words;
      }
      const start = this.#position;
      if (!/\s/u.test(character)) words.push(this.#readWord());
      // a blank, or an operator an array cannot hold, starts no word
      if (this.#position === start) this.#position += 1;
    }
  }

  /**
   * reads text in which only `$`, a backtick and a backslash are special
   * @param closer the quote that ends it, or null to read to the end
   * @returns the text and its expansions
   */
  #readQuoted(closer: '"' | null): ShellWord {
    const parts: (ShellExpansion | string)[] = [];
    const plain = closer === null ? /[^\\$`]+/uy : /[^"\\$`]+/uy;
    for (;;) {
      const character = this.#source[this.#position];
      if (character === undefined) {
        if (closer !== null) throw new Error("unterminated quote");

        return joinText(parts);
      }
      if (character === closer) {
        this.#position += 1;

        return joinText(parts);
      }
      if (character === "\\") {
        const next = this.#source[this.#position + 1] ?? "";
        parts.push(next === "\n" ? "" : /["$`\\]/u.test(next) ? next : `\\${next}`);
        this.#position += 2;
      } else if (character === "$" || character === "`") {
        parts.push(this.#readExpansion(true));
      } else {
        plain.lastIndex = this.#position;
        const run = plain.exec(this.#source)![0];
        parts.push(run);
        this.#position += run.length;
      }
    }
  }

  /** reads `$'…'` and decodes its escapes */
  #readAnsiText(): string {
    const quoted = /\$'((?:[^'\\]|\\[\s\S])*)'/uy;
    quoted.lastIndex = this.#position;
    const matched = quoted.exec(this.#source);
    if (matched === null) throw new Error("unterminated quote");
    this.#position += matched[0].length;

    return matched[1]!.replace(/\\(?:x([\da-fA-F]{1,2})|u([\da-fA-F]{1,4})|U([\da-fA-F]{1,8})|([0-7]{1,3})|([\s\S]))/gu, (_, byte, short, long, octal, other) => {
      const hexadecimal = byte ?? short ?? long;
      const code = hexadecimal !== undefined ? parseInt(hexadecimal, 16) : octal !== undefined ? parseInt(octal, 8) : null;
      if (code !== null) return code <= 0x10ffff ? String.fromCodePoint(code) : "";

      return ({ n: "\n", t: "\t", r: "\r" } as Record<string, string>)[other] ?? other;
    });
  }

  /** reads one expansion at `$` or a backtick, and every command inside it */
  #readExpansion(isQuoted: boolean): ShellExpansion | string {
    if (this.#source[this.#position] === "`") {
      const quoted = /`((?:[^`\\]|\\[\s\S])*)`/uy;
      quoted.lastIndex = this.#position;
      const matched = quoted.exec(this.#source);
      if (matched === null) throw new Error("unterminated substitution");
      this.#position += matched[0].length;
      const first = this.#commands.length;
      this.#nested(matched[1]!.replace(/\\([\\`$])/gu, "$1")).readAll();

      return { name: null, values: this.#printedSince(first), isQuoted, isList: false };
    }
    const simple = /\$(?:([A-Za-z_]\w*)|([\d@*#?$!-]))/uy;
    simple.lastIndex = this.#position;
    const matched = simple.exec(this.#source);
    if (matched !== null) {
      this.#position += matched[0].length;

      return { name: matched[1] ?? null, values: [], isQuoted, isList: matched[2] === "@" };
    }
    const next = this.#source[this.#position + 1];
    if (next === "{") return this.#readBraces(isQuoted);
    if (next !== "(") {
      this.#position += 1;

      return "$";
    }
    this.#position += 1;
    const first = this.#commands.length;
    if (this.#source[this.#position + 1] === "(" && this.#skipArithmetic()) return { name: null, values: [], isQuoted: true, isList: false };
    this.#position += 1;
    this.#readList(true);

    return { name: null, values: this.#printedSince(first), isQuoted, isList: false };
  }

  /** reads `${…}`, keeping the variable it names and the default it supplies */
  #readBraces(isQuoted: boolean): ShellExpansion {
    const opening = /\$\{(?:\([^)]*\))?=?([A-Za-z_]\w*|[\d@*])?(\[[^\]]*\])?(:?[-=+])?/uy;
    opening.lastIndex = this.#position;
    const [read, name, index, operator] = opening.exec(this.#source)!;
    this.#position += read.length;
    const start = this.#position;
    const rest: (ShellExpansion | string)[] = [];
    for (let depth = 1; depth > 0; ) {
      const character = this.#source[this.#position];
      if (character === undefined) throw new Error("unterminated expansion");
      if (character === "$" || character === "`") rest.push(this.#readExpansion(isQuoted));
      else if (character === '"') {
        this.#position += 1;
        rest.push(...this.#readQuoted('"'));
      } else if (character === "'" && !isQuoted) {
        const end = this.#source.indexOf("'", this.#position + 1);
        if (end === -1) throw new Error("unterminated quote");
        rest.push(this.#source.slice(this.#position + 1, end));
        this.#position = end + 1;
      } else {
        const isEscaped = character === "\\";
        if (!isEscaped && character === "{") depth += 1;
        if (!isEscaped && character === "}") depth -= 1;
        if (depth > 0) rest.push(isEscaped ? (this.#source[this.#position + 1] ?? "") : character);
        this.#position += isEscaped ? 2 : 1;
      }
    }
    const isPlain = operator !== undefined || this.#position === start + 1;

    return {
      name: isPlain && name !== undefined && /^[A-Za-z_]/u.test(name) ? name : null,
      values: operator === undefined ? [] : [joinText(rest)],
      isQuoted,
      isList: name === "@" || index === "[@]",
    };
  }

  /**
   * skips `((…))`, reading the substitutions inside it
   * @returns false, at the unchanged position, when the parentheses open nested groups instead
   */
  #skipArithmetic(): boolean {
    let depth = 0;
    for (let end = this.#position; end < this.#source.length; end += 1) {
      if (this.#source[end] === "(") depth += 1;
      if (this.#source[end] !== ")" || (depth -= 1) !== 1) continue;
      // only an inner group closed by `))` is arithmetic
      if (this.#source[end + 1] !== ")") return false;
      this.#nested(this.#source.slice(this.#position + 2, end)).readText();
      this.#position = end + 2;

      return true;
    }
    throw new Error("unterminated group");
  }

  /** what the substitution whose commands start at `first` prints, when it only prints a heredoc */
  #printedSince(first: number): readonly ShellWord[] {
    const commands = this.#commands.slice(first);
    const [only] = commands;
    const isHeredoc = commands.length === 1 && only!.input !== null && only!.words.length === 1 && only!.words[0]!.join("") === "cat";

    return isHeredoc ? [only!.input!] : [];
  }

  /** a reader of text inside this one, adding to the same script */
  #nested(source: string): ShellReader {
    return new ShellReader(source, this.#commands, this.#values);
  }
}

/** the values a script assigns, each expanded once */
class ShellValues {
  readonly #assigned = new Map<string, (readonly ShellWord[])[]>();
  readonly #expanded = new Map<string, ResolvedWord[][]>();

  /** records one value a variable may hold, as the list of words it was given */
  assign(name: string, value: readonly ShellWord[]): void {
    const known = this.#assigned.get(name);
    if (known === undefined) this.#assigned.set(name, [value]);
    else known.push(value);
  }

  /**
   * combines the alternatives of each word of a list
   * @param words the words
   * @returns the combinations, where the last words keep their values unknown once there are too many
   */
  resolve(words: readonly ShellWord[]): ResolvedWord[][] {
    const choices = words.map((word) => this.#expandWord(word));
    let total = choices.reduce((product, choice) => product * choice.length, 1);
    for (let index = choices.length - 1; total > MAX_ALTERNATIVES && index >= 0; index -= 1) {
      if (choices[index]!.length === 1) continue;
      total /= choices[index]!.length;
      choices[index] = [[unknownWord(words[index]!)]];
    }
    let combinations: ResolvedWord[][] = [[]];
    for (const choice of choices) {
      if (choice.length === 1) for (const combination of combinations) combination.push(...choice[0]!);
      else combinations = combinations.flatMap((combination) => choice.map((value) => [...combination, ...value]));
    }

    return combinations;
  }

  /** expands one word into every list of words it may become, at least one */
  #expandWord(word: ShellWord): ResolvedWord[][] {
    let alternatives: ResolvedWord[][] = [[{ text: "", hasUnknown: false, isOpen: false }]];
    for (const part of word) {
      const values = typeof part === "string" ? [[{ text: part, hasUnknown: false, isOpen: false }]] : this.#expandValue(part);
      const joined = alternatives.flatMap((before) =>
        values.map(([first, ...rest]) => {
          const last = before.at(-1)!;

          return [
            ...before.slice(0, -1),
            {
              text: last.text + (first?.text ?? ""),
              hasUnknown: last.hasUnknown || first?.hasUnknown === true,
              isOpen: last.isOpen || first?.isOpen === true,
            },
            ...rest,
          ];
        }),
      );
      alternatives = word.length === 1 ? joined : boundAlternatives(joined);
    }

    return alternatives;
  }

  /** expands one expansion into every list of words it may stand for */
  #expandValue({ name, values, isQuoted, isList }: ShellExpansion): ResolvedWord[][] {
    const assigned = name === null ? [] : this.#expandVariable(name);
    const known = [
      ...assigned.flatMap((list) => (list.length > 1 && isQuoted && !isList ? list.map((word) => [word]) : [list])),
      ...values.flatMap((value) => this.resolve([value])),
    ];
    if (known.length === 0) return [[{ ...UNKNOWN_WORD, isOpen: !isQuoted || isList }]];

    if (isQuoted) return known;
    const split = known.map((list) => list.flatMap(splitOnBlanks));

    // a script that sets its own separator may split the value anywhere
    return this.#assigned.has("IFS") ? [...split, [UNKNOWN_WORD]] : split;
  }

  /** the values of one variable, none for an outside one and for one that names itself */
  #expandVariable(name: string): ResolvedWord[][] {
    const known = this.#expanded.get(name);
    if (known !== undefined) return known;
    this.#expanded.set(name, []);
    const lists = boundAlternatives((this.#assigned.get(name) ?? []).flatMap((value) => this.resolve(value)));
    this.#expanded.set(name, lists);

    return lists;
  }
}

function newCommand(isPiped: boolean): MutableCommand {
  return { words: [], input: null, isPiped, outputs: [] };
}

/** whether a command puts all it reads into its one variable, as `IFS= read -r -d '' text` does */
function readsWhole(program: string, words: readonly ShellWord[]): boolean {
  const texts = words.map((word) => word.map((part) => (typeof part === "string" ? part : UNKNOWN)).join(""));

  return program === "read" && texts.some((text) => /^-[a-z]*d$/u.test(text)) && !texts.some((text) => /^(?:-[a-z]*a|IFS=.)/su.test(text));
}

/** puts an unknown value in place of each brace list, such as `{1..3}` or `{a,b}`, which the shell turns into several words */
function hideBraceLists(parts: ShellWord, bare: ReadonlySet<number>): ShellWord {
  const skeleton = parts.map((part, index) => (bare.has(index) ? (part as string) : String.fromCharCode(FIRST_PLACEHOLDER + index))).join("");
  const lists = [...skeleton.matchAll(BRACES)].filter(([text]) => /,|\.\./u.test(text));
  if (lists.length === 0) return parts;
  const restore = (text: string): ShellWord => [...text].map((character) => parts[character.charCodeAt(0) - FIRST_PLACEHOLDER] ?? character);
  let end = 0;
  const visible = lists.flatMap((list) => {
    const before = skeleton.slice(end, list.index);
    end = list.index + list[0].length;

    return [...restore(before), ...UNKNOWN_VALUE];
  });

  return [...visible, ...restore(skeleton.slice(end))];
}

/** joins neighboring literal parts, keeping an empty word as one empty part */
function joinText(parts: ShellWord): ShellWord {
  const joined: (ShellExpansion | string)[] = [];
  let text: string[] | null = null;
  for (const part of parts) {
    if (typeof part === "string") {
      (text ??= []).push(part);
      continue;
    }
    if (text !== null && text.some((piece) => piece !== "")) joined.push(text.join(""));
    text = null;
    joined.push(part);
  }
  if (text !== null && (joined.length === 0 || text.some((piece) => piece !== ""))) joined.push(text.join(""));

  return joined;
}

/** drops alternatives that differ only in their numbers, which name the same kind of thing, and gives up past the limits */
function boundAlternatives(alternatives: readonly ResolvedWord[][]): ResolvedWord[][] {
  const distinct = new Map<string, ResolvedWord[]>();
  for (const words of alternatives) {
    if (words.reduce((length, { text }) => length + text.length, 0) > MAX_EXPANDED_LENGTH) return [[UNKNOWN_WORD]];
    distinct.set(words.map(({ text }) => text.replace(/\d+/gu, "0")).join("\0"), words);
    if (distinct.size > MAX_ALTERNATIVES) return [[UNKNOWN_WORD]];
  }

  return [...distinct.values()];
}

/** a word whose expansions all stay unknown */
function unknownWord(word: ShellWord): ResolvedWord {
  return {
    text: word.map((part) => (typeof part === "string" ? part : UNKNOWN)).join(""),
    hasUnknown: true,
    isOpen: word.some((part) => typeof part !== "string" && (!part.isQuoted || part.isList)),
  };
}

/** splits an unquoted value where the shell splits it */
function splitOnBlanks(word: ResolvedWord): ResolvedWord[] {
  if (!/\s/u.test(word.text)) return [word];

  return word.text.split(/\s+/u).filter((text) => text !== "").map((text) => ({ ...word, text, hasUnknown: word.hasUnknown && text.includes(UNKNOWN) }));
}
