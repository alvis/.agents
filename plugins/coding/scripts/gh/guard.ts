/**
 * shell parsing and decision output shared by the coding plugin's PreToolUse
 * guards over `gh` commands; kept free of runtime-specific imports so each
 * guard loads only what it needs
 */

/** a guard decision on one shell command; `ignore` marks a command the guard does not govern */
export interface GuardDecision {
  readonly decision: "allow" | "deny" | "ignore";
  readonly reason: string;
}

/** one `gh <group> <subcommand>` or coding `gh-<group>-<subcommand>.ts` drop-in run found in a simple command */
export interface GhInvocation {
  /** the arguments after the subcommand, with any repository flag given before the group */
  readonly argv: readonly string[];
  /** where the invocation starts among the command's words */
  readonly index: number;
  /** whether it runs the coding drop-in rather than gh itself */
  readonly viaDropIn: boolean;
  /** the drop-in's path as the command spells it, or undefined when gh itself runs */
  readonly script: string | undefined;
}

/** which spellings of a command a command-position pattern matches */
export type CommandForm = "both" | "gh" | "drop-in";

/** the native harness running a hook */
export type Harness = "claude" | "codex" | "grok";

// shell keywords and launchers that run the command after them, so a gh command behind one still runs
export const LAUNCHERS = ["do", "then", "else", "elif", "time", "xargs", "nohup", "exec", "sudo", "doas", "env", "command", "builtin", "nice", "timeout", "rtk", "proxy", "!", "{"];
// a leading shell assignment such as `FOO=1`, which still leaves the command at the command position
export const ASSIGNMENT = /^[A-Za-z_]\w*=/u;
// text the shell expands after a guard has read the command, so a word holding it names nothing the guard can check
export const UNEXPANDED = /[$`]/u;
// whitespace between words, including a backslash-newline line continuation
const GAP = String.raw`(?:\s|\\\n)+`;
// repository flags gh accepts around a command group, each followed by its gap
const REPOSITORY_FLAGS = String.raw`(?:(?:-R(?:\s|\\\n)*|--repo(?:=|${GAP}))\S+${GAP})*`;
// quotes and backslashes the shell removes from inside a word, so `"ready"`, `re""ady`, and `re\ady` all run `ready`
const QUOTING = String.raw`["'\\]*`;
// a shell's `-c` flag, alone or ending a run of short flags such as `-lc`
export const SHELL_COMMAND_FLAG = /^-[A-Za-z]*c$/u;
// a help flag, which prints usage and runs nothing else
const HELP = /^(?:-h|--help)$/u;

/**
 * names the harness from its native plugin-root variable, which takes precedence over the Claude compatibility alias
 * @returns the running harness
 */
export function hookHarness(): Harness {
  if (process.env.PLUGIN_ROOT) return "codex";
  if (process.env.GROK_PLUGIN_ROOT) return "grok";
  return "claude";
}

/**
 * matches every spelling of the given `gh <group>` subcommands, so any other command skips parsing
 * @param group the gh command group, such as `pr`
 * @param subcommands the subcommands, such as `close`
 * @returns a pattern over the raw command text
 */
export function ghCommandText(group: string, subcommands: readonly string[]): RegExp {
  const names = subcommands.join("|");
  return new RegExp(
    String.raw`\b${unquoted(group)}${GAP}${REPOSITORY_FLAGS}${QUOTING}(?:${subcommands.map(unquoted).join("|")})(?!\w)|gh-${group}-(?:${names})\.ts`,
    "u",
  );
}

/**
 * spells a word as the shell may write it, with quotes or backslashes around and between its characters
 * @param word a command word made of letters
 * @returns a pattern matching each spelling
 */
function unquoted(word: string): string {
  return `${[...word].join(QUOTING)}${QUOTING}`;
}

/**
 * matches a `gh <group>` subcommand at a command position, behind any assignments, launchers, and their flags, for a command the segment splitter cannot read
 * @param group the gh command group, such as `pr`
 * @param subcommands the subcommands, such as `close`
 * @param form whether gh itself, the coding drop-in, or both count
 * @returns a pattern over the raw command text
 */
export function ghCommandAtPosition(group: string, subcommands: readonly string[], form: CommandForm = "both"): RegExp {
  const viaGh = String.raw`${QUOTING}${unquoted("gh")}${GAP}${REPOSITORY_FLAGS}${unquoted(group)}${GAP}${REPOSITORY_FLAGS}${QUOTING}(?:${subcommands.map(unquoted).join("|")})(?!\w)`;
  const viaDropIn = String.raw`(?:bun\s+(?:run\s+)?)?\S*gh-${group}-(?:${subcommands.join("|")})\.ts\b`;
  const forms = { both: [viaGh, viaDropIn], gh: [viaGh], "drop-in": [viaDropIn] }[form];
  return new RegExp(
    String.raw`(?:^|[\n;&|(\x60]|\$\(|-[A-Za-z]*c\s+['"])\s*(?:(?:[A-Za-z_]\w*=\S*|-\S+|\d\S*|(?:\S*\/)?(?:${LAUNCHERS.join("|").replace("{", "\\{")}))${GAP})*` +
      String.raw`(?:\S*\/)?(?:${forms.join("|")})`,
    "u",
  );
}

/**
 * finds `gh [-R <repo>] <group> [-R <repo>] <subcommand> …` at any word, or a run of the coding
 * `gh-<group>-<subcommand>.ts` drop-in, so a launcher or loop keyword in front of either cannot hide it
 * @param words one unwrapped simple command
 * @param group the gh command group, such as `pr` or `stack`
 * @param subcommands the subcommands to find
 * @returns the first invocation, or null when the command runs none
 */
export function findGhInvocation(words: readonly string[], group: string, subcommands: readonly string[]): GhInvocation | null {
  const dropIn = new RegExp(`^gh-${group}-([a-z]+)\\.ts$`, "u");
  for (let index = 0; index < words.length; index += 1) {
    const program = basename(words[index]!);
    const dropInSubcommand = dropIn.exec(program)?.[1];
    if (dropInSubcommand !== undefined && subcommands.includes(dropInSubcommand)) {
      const start = index - (words[index - 1] === "run" && words[index - 2] === "bun" ? 2 : words[index - 1] === "bun" ? 1 : 0);
      if (runsDropIn(words.slice(0, start)))
        return { argv: words.slice(index + 1), index: start, viaDropIn: true, script: words[index] };
      continue;
    }
    if (program !== "gh") continue;
    // gh accepts the repository flag before the group and before its subcommand
    const beforeGroup = readRepositoryFlags(words, index + 1);
    if (words[beforeGroup.next] !== group) continue;
    const beforeSubcommand = readRepositoryFlags(words, beforeGroup.next + 1);
    const subcommand = words[beforeSubcommand.next];
    if (subcommand !== undefined && subcommands.includes(subcommand))
      return {
        argv: [...words.slice(beforeSubcommand.next + 1), ...beforeGroup.flags, ...beforeSubcommand.flags],
        index,
        viaDropIn: false,
        script: undefined,
      };
  }
  return null;
}

/**
 * reads a run of `-R <repo>`, `-R<repo>`, `--repo <repo>`, and `--repo=<repo>` flags
 * @param words one unwrapped simple command
 * @param start the first word to inspect
 * @returns the index of the first word that is not a repository flag, and the flags read, in `--repo` form
 */
function readRepositoryFlags(words: readonly string[], start: number): { readonly next: number; readonly flags: readonly string[] } {
  const flags: string[] = [];
  let next = start;
  while (next < words.length) {
    const word = words[next]!;
    if (word === "-R" || word === "--repo") {
      flags.push("--repo", words[next + 1] ?? "");
      next += 2;
    } else if (word.startsWith("--repo=")) {
      flags.push(word);
      next += 1;
    } else if (word.startsWith("-R")) {
      flags.push("--repo", word.slice(2));
      next += 1;
    } else break;
  }
  return { next, flags };
}

/**
 * tells whether the words before a drop-in run it, rather than name it as a
 * file for a reader such as `grep` or `git add`
 * @param before the words before the drop-in or its `bun` launcher
 * @returns true when nothing but assignments precede it, or when the nearest word that is not a flag is a launcher
 */
function runsDropIn(before: readonly string[]): boolean {
  if (before.every((word) => ASSIGNMENT.test(word))) return true;
  const launcher = before.findLast((word) => !/^[-\d]/u.test(word));
  return launcher !== undefined && LAUNCHERS.includes(basename(launcher));
}

/**
 * returns the last path component of a word, without importing a runtime path module
 * @param word a program or path
 * @returns the text after the last slash
 */
function basename(word: string): string {
  return word.slice(word.lastIndexOf("/") + 1);
}

/**
 * strips the env, command, rtk, and one literal shell `-c` (or `-lc`-style) wrappers from a parsed command
 * @param input words of one simple command
 * @returns the words of the command those wrappers run, or ["command-query"] for command -v
 */
export function unwrapCommand(input: readonly string[]): readonly string[] {
  let words = [...input];
  let changed = true;
  while (changed) {
    changed = false;
    if (words[0] === "env") {
      let index = 1;
      while (index < words.length) {
        const word = words[index]!;
        if (word === "--") {
          index += 1;
          break;
        }
        if (
          word === "-u" ||
          word === "--unset" ||
          word === "-C" ||
          word === "--chdir"
        ) {
          if (words[index + 1] === undefined)
            throw new Error("incomplete env wrapper");
          index += 2;
          continue;
        }
        if (
          word === "-S" ||
          word === "--split-string" ||
          word.startsWith("--split-string=")
        ) {
          throw new Error("env split-string wrapper is unsupported");
        }
        if (
          word.includes("=") ||
          word === "-i" ||
          word === "--ignore-environment" ||
          word.startsWith("--unset=") ||
          word.startsWith("--chdir=")
        ) {
          index += 1;
          continue;
        }
        break;
      }
      words = words.slice(index);
      changed = true;
    }
    if (words[0] === "command") {
      if (words[1] === "-v" || words[1] === "-V") return ["command-query"];
      let index = 1;
      while (words[index] === "-p" || words[index] === "--") index += 1;
      words = words.slice(index);
      changed = true;
    }
    if (words[0] === "rtk") {
      words = words[1] === "proxy" ? words.slice(2) : words.slice(1);
      changed = true;
    }
    if (["bash", "sh", "zsh"].includes(words[0] ?? "") && SHELL_COMMAND_FLAG.test(words[1] ?? "")) {
      if (words.length !== 3) throw new Error("ambiguous shell wrapper");
      words = [...parseShellWords(words[2]!)];
      changed = true;
    }
  }
  return words;
}

/**
 * splits one simple command into words under shell quoting and escaping
 * @param command one simple command, without operators or newlines
 * @returns the words, unquoted
 */
export function parseShellWords(command: string): readonly string[] {
  const words: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  let escaped = false;
  for (const character of command) {
    if (escaped) {
      // a backslash-newline continues the line and joins no character
      if (character !== "\n") current += character;
      escaped = false;
      continue;
    }
    if (character === "\\" && quote !== "'") {
      escaped = true;
      continue;
    }
    if (quote !== null) {
      if (character === quote) quote = null;
      else current += character;
      continue;
    }
    if (character === "'" || character === '"') {
      quote = character;
      continue;
    }
    if (character === "\n" || character === "\r") {
      throw new Error("compound shell command");
    }
    if (/\s/.test(character)) {
      if (current !== "") {
        words.push(current);
        current = "";
      }
      continue;
    }
    if ([";", "|", "&"].includes(character)) {
      throw new Error("compound shell command");
    }
    current += character;
  }
  if (escaped || quote !== null) throw new Error("unterminated shell token");
  if (current !== "") words.push(current);
  return words;
}

/** the `&1` or `&-` tail of a `>&1`-style descriptor duplication, which writes no file */
const DESCRIPTOR_DUPLICATION = /^&(?:[0-9]+|-)(?![^\s;|&<>()])/;

/** the `/dev/null` target of a discarding redirection, which writes no file */
const DISCARD_TARGET = /^>?\s*\/dev\/null(?![^\s;|&<>()])/;

/** one simple command of a compound shell command */
export interface ShellSegment {
  readonly text: string;
  /** whether the segment reads the previous segment's output through a pipe */
  readonly piped: boolean;
  /** whether the segment writes output to a file */
  readonly redirectsOutput: boolean;
}

/**
 * splits a command on unquoted `;`, `&`, `|`, `|&`, `&&`, `||` and newlines, dropping
 * `2>&1`-style descriptor duplications and flagging redirections to anything but `/dev/null`; rejects comments, heredocs, subshells, function definitions, process substitution
 * and ANSI-C quoting, whose quote and word rules this splitter does not model
 * @param command shell command without command substitutions
 * @returns the segments in order
 */
export function splitShellSegments(command: string): readonly ShellSegment[] {
  const segments: ShellSegment[] = [];
  let current = "";
  let piped = false;
  let redirectsOutput = false;
  let quote: "'" | '"' | null = null;
  let escaped = false;
  const flush = (nextPiped: boolean): void => {
    segments.push({ text: current, piped, redirectsOutput });
    current = "";
    piped = nextPiped;
    redirectsOutput = false;
  };
  for (let index = 0; index < command.length; index += 1) {
    const character = command[index]!;
    if (escaped || quote !== null) {
      if (!escaped && character === quote) quote = null;
      escaped = !escaped && character === "\\" && quote !== "'";
      current += character;
      continue;
    }
    const previous = command[index - 1];
    const next = command[index + 1];
    if (character === "\\") escaped = true;
    if (character === "'" || character === '"') {
      if (previous === "$") throw new Error("ANSI-C or locale quoting is unsupported");
      quote = character;
    }
    if ((character === "<" || character === ">") && next === "(") throw new Error("process substitution is unsupported");
    if (character === "(" || character === ")") throw new Error("subshells and function definitions are unsupported");
    if (character === "<" && next === "<") throw new Error("heredocs and here-strings are unsupported");
    if (character === "#" && (previous === undefined || /[\s;|&()<>]/.test(previous))) throw new Error("comments are unsupported");
    if (character === "&" && next === ">") {
      redirectsOutput = true;
      continue;
    }
    if (character === "&" && (previous === ">" || previous === "<")) {
      if (DESCRIPTOR_DUPLICATION.test(command.slice(index))) {
        current = current.replace(/[0-9]*[<>]$/, "");
        while (/[0-9-]/.test(command[index + 1] ?? "")) index += 1;
      }
      continue;
    }
    if (character === ">") {
      const target = command.slice(index + 1);
      if (!DESCRIPTOR_DUPLICATION.test(target) && !DISCARD_TARGET.test(target)) redirectsOutput = true;
      if (next === "|") index += 1;
    }
    if (character === "|" && next !== "|") {
      if (next === "&") index += 1;
      flush(true);
      continue;
    }
    if (character === "\n" || character === "\r" || character === ";" || character === "|" || character === "&") {
      if (next === character) index += 1;
      flush(false);
      continue;
    }
    current += character;
  }
  if (escaped || quote !== null) throw new Error("unterminated shell token");
  flush(false);
  return segments;
}

/** a `gh` command group and the subcommands of it a check governs */
export interface GhCommandSet {
  readonly group: string;
  readonly subcommands: readonly string[];
}

/**
 * tells whether a shell command runs any of the given `gh` subcommands, or their coding drop-ins, for more than usage
 * @param command exact command string supplied to the shell tool
 * @param sets the command groups and subcommands to find
 * @returns true when any part of it may run one, including a part the parser cannot read
 */
export function runsGhCommand(command: string, sets: readonly GhCommandSet[]): boolean {
  const matches = (patterns: readonly RegExp[], text: string): boolean => patterns.some((pattern) => pattern.test(text));
  if (!matches(sets.map(({ group, subcommands }) => ghCommandText(group, subcommands)), command)) return false;
  const atCommand = sets.map(({ group, subcommands }) => ghCommandAtPosition(group, subcommands));
  let segments: readonly ShellSegment[];
  try {
    segments = splitShellSegments(command);
  } catch {
    // a heredoc or substitution that only mentions the command, such as a commit message, runs nothing
    return matches(atCommand, command);
  }
  for (const segment of segments) {
    let words: readonly string[];
    try {
      words = unwrapCommand(parseShellWords(segment.text));
    } catch {
      if (matches(atCommand, segment.text)) return true;
      continue;
    }
    for (const { group, subcommands } of sets) {
      const invocation = findGhInvocation(words, group, subcommands);
      if (invocation !== null && !asksForHelp(invocation.argv)) return true;
    }
  }
  return false;
}

/** one gh invocation with the directory it runs in */
export interface PinnedInvocation {
  readonly invocation: GhInvocation;
  /** the directory it runs in, or null when a `cd`, `pushd`, `popd`, or `env -C` left it unknown */
  readonly cwd: string | null;
}

/** what reading a shell command for one gh subcommand found */
export type InvocationScan =
  | { readonly status: "pinned"; readonly invocations: readonly PinnedInvocation[] }
  /** the command, or a segment running the subcommand, could not be parsed */
  | { readonly status: "unreadable"; readonly error: Error }
  /** the subcommand runs inside another command, such as `sudo` or `xargs`, so its arguments cannot be pinned */
  | { readonly status: "nested" }
  /** a `GH_REPO` or `GH_HOST` assignment changes which repository it runs in */
  | { readonly status: "retargeted" };

// an assignment that silently changes which repository gh runs in
const TARGET_ASSIGNMENT = /^GH_(?:REPO|HOST)=/u;
// an env option that runs the command in another directory
const CHDIR = /^(?:-C|--chdir(?:=.*)?)$/u;

/**
 * finds every run of one `gh` subcommand, or its coding drop-in, in a shell command and pins each to the directory it runs in,
 * so a guard can check the exact pull request each one targets
 * @param command exact command string supplied to the shell tool
 * @param group the gh command group, such as `pr`
 * @param subcommands the subcommands to find, such as `close`
 * @param cwd the directory the command starts in
 * @returns the pinned runs, or why they cannot be pinned
 */
export function scanGhInvocations(command: string, group: string, subcommands: readonly string[], cwd: string): InvocationScan {
  const text = ghCommandText(group, subcommands);
  if (!text.test(command)) return { status: "pinned", invocations: [] };
  let segments: readonly ShellSegment[];
  try {
    segments = splitShellSegments(command);
  } catch (error) {
    // a heredoc or substitution that only mentions the subcommand, such as a commit message, runs nothing
    return ghCommandAtPosition(group, subcommands).test(command) ? { status: "unreadable", error: error as Error } : { status: "pinned", invocations: [] };
  }
  const invocations: PinnedInvocation[] = [];
  let directory: string | null = cwd;
  for (const segment of segments) {
    let words: readonly string[];
    let unwrapped: readonly string[];
    try {
      words = parseShellWords(segment.text);
      unwrapped = unwrapCommand(words);
    } catch (error) {
      if (text.test(segment.text)) return { status: "unreadable", error: error as Error };
      continue;
    }
    if (unwrapped[0] === "pushd" || unwrapped[0] === "popd") {
      directory = null;
      continue;
    }
    if (unwrapped[0] === "cd") {
      const target = unwrapped[1];
      directory = directory !== null && unwrapped.length === 2 && target !== "-" && !/[$`~]/u.test(target!) ? joinDirectory(directory, target!) : null;
      continue;
    }
    const invocation = findGhInvocation(unwrapped, group, subcommands);
    if (invocation === null) continue;
    if (!unwrapped.slice(0, invocation.index).every((word) => ASSIGNMENT.test(word))) return { status: "nested" };
    if (words.some((word) => TARGET_ASSIGNMENT.test(word))) return { status: "retargeted" };
    const moved = words[0] === "env" && words.some((word) => CHDIR.test(word));
    invocations.push({ invocation, cwd: moved ? null : directory });
  }
  return { status: "pinned", invocations };
}

/**
 * resolves a `cd` target against the directory it runs in, without importing a runtime path module
 * @param directory the current directory
 * @param target the `cd` operand
 * @returns the directory the `cd` enters
 */
function joinDirectory(directory: string, target: string): string {
  return target.startsWith("/") ? target : `${directory.replace(/\/+$/u, "")}/${target}`;
}

/**
 * tells whether arguments only ask for usage: a help flag that no flag before it could take as its value
 * @param argv the arguments after the subcommand
 * @returns true when the command prints help and runs nothing else
 */
export function asksForHelp(argv: readonly string[]): boolean {
  const help = argv.findIndex((argument) => HELP.test(argument));
  // flags are not modelled per subcommand, so any earlier flag without an inline value may consume the help flag
  return help !== -1 && argv.slice(0, help).every((argument) => !argument.startsWith("-") || argument.includes("="));
}

/**
 * renders a PreToolUse decision in the envelope the running harness reads
 * @param decision allow or deny, with the reason shown to the agent
 * @returns one line of hook output
 */
export function hookEnvelope(decision: GuardDecision): string {
  if (hookHarness() === "grok") {
    return `${JSON.stringify({ decision: decision.decision === "deny" ? "deny" : "allow", reason: decision.reason })}\n`;
  }
  return `${JSON.stringify({
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: decision.decision === "deny" ? "deny" : "allow",
      permissionDecisionReason: decision.reason,
    },
  })}\n`;
}
