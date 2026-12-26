/**
 * the state guard's raw-access rule (ADR-4): no file tool, shell command, search, or qmd query reaches a state `.mdcx` file except through the state tools, and nothing but the hooks writes the approval-record or caller-record directories (SEC-3). Every refusal names the state tool to use instead. A command the guard cannot read where it may touch state is refused, never let through.
 */
import { realpathSync } from "node:fs";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";

import { readShell } from "./state-guard-shell.ts";

import type { ShellCommand, Word } from "./state-guard-shell.ts";
import type { GuardDecision, HookPayload } from "./state-guard.ts";

/** what the rule reads from the environment; a test seam */
export interface AccessContext {
  /** the user's home: every state root is under `<home>/.agents/states`, as `resolve-state-workspace` derives it from HOME (ADR-3) */
  readonly home: string;
}

const GUIDE = "Usage: essential:references/state-tools.md.";
const READ = "read it with state_read, or search with state_find";
const WRITE = "change it with state_update, or state_stream for the lifecycle";
const SEARCH = "search state with state_find";

/** the directories only the hooks write: the approval records (`state-tools/approval-record.ts`) and the caller records (`state-tools/caller-record.ts`), under whichever temporary base */
const PROTECTED = /essential-(?:state-callers|plan-approval)-/;

/** the file tools: Claude Code's, plus Codex's `apply_patch` (codex-rs/core/src/tools/hook_names.rs) */
// Grok Build names its file tools `read_file`, `write`, and `search_replace`, and its shell `run_terminal_command`
const FILE_READ = new Set(["Read", "read_file"]);
const FILE_WRITE = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit", "write", "search_replace"]);
/** Claude Code's `Bash`, which Codex also names its shell calls (codex-rs/core/src/tools/handlers/unified_exec/exec_command.rs), and the shell tool names the coding gates match */
const SHELL = new Set(["Bash", "exec_command", "shell_command", "run_terminal_command"]);
/** directories under a stream that hold no MDCX and stay directly reachable (ADR-4, Other files in the state root) */
const PLAIN_DIRECTORY = /\/(?:works|archive)\/[^/]+\/(?:artifacts|spec)(?:\/|$)/;
/** commands that read a whole tree */
const RECURSIVE = new Set(["rg", "find", "fd", "tree", "ag", "ack"]);
/** words that run the next word as the command */
const WRAPPERS = new Set(["sudo", "env", "command", "exec", "nohup", "time", "xargs", "nice"]);
/** shell keywords that may stand before a command */
const KEYWORDS = new Set(["if", "then", "elif", "else", "while", "until", "do", "!", "{"]);
/** commands that assign the names they are given */
const DECLARES = new Set(["export", "local", "readonly", "declare", "typeset"]);
/** shells, which run a here-document as commands */
const SHELLS = /^(?:ba|da|k|z)?sh$/;
/** programs that run a script the guard does not parse, and may run one the same command wrote */
const INTERPRETERS = /^(?:python[\d.]*|node|bunx?|deno|tsx|perl|ruby|osascript)$/;
/** a shell's option that takes the script to run as its value */
const SCRIPT_OPTION = /^-[A-Za-z]*c[A-Za-z]*$/;
/** an interpreter's option that takes code to run as its value */
const CODE_OPTION = /^(?:-[A-Za-z]*[ceEp]|--eval|--print)$/;
/** commands that print, test, or create what they are given and never read a document in it; the plugin's own `state-lease` writes only the lease file */
const NAMING = new Set(["ls", "cd", "echo", "printf", "test", "[", "[[", "mkdir", "stat", "du", "basename", "dirname", "realpath", "return", "state-lease"]);
/** a path into the states directory, as text names it */
const STATE_PATH = /\.agents\/+states(?![\w-])[^\s'"`)\],;]*/g;
/** the states directory, or a host, owner, or project directory in it, whose name may hold a dot as `github.com` does */
const PROJECT_DIRECTORY = /\.agents\/+states(?:\/+[^/]+){0,3}\/*$/;
/** text naming an MDCX file */
const NAMES_DOCUMENT = /\.mdcx(?![A-Za-z0-9])/;
/** a word with an expansion left in it that may name state: a document under an unknown directory, or a path through the states directory */
const MAY_NAME_STATE = /\$\S*\.mdcx(?![A-Za-z0-9])|\.agents\/+(?:states(?![\w-])|[$*?[{])|\$\S*\/states(?:\/|$)/;
/** qmd subcommands that search every collection unless `-c` narrows them */
const QMD_SEARCH = new Set(["query", "search", "vsearch"]);
/** a qmd collection or address naming the state collections, as `qmd-index` names them */
const STATE_COLLECTION = /-(?:streams|history|memory)(?:$|[/?:])/;

/**
 * decides whether a call reaches state outside the state tools
 * @param payload the hook payload
 * @param context the user's home
 * @returns deny with the tool to use instead, or ignore
 */
export function decideRawAccess(payload: HookPayload, context: AccessContext): GuardDecision {
  const tool = typeof payload.tool_name === "string" ? payload.tool_name : "";
  const input = (typeof payload.tool_input === "object" && payload.tool_input !== null ? payload.tool_input : {}) as Readonly<Record<string, unknown>>;
  const cwd = typeof payload.cwd === "string" && isAbsolute(payload.cwd) ? payload.cwd : undefined;
  const scope = new Scope(context.home);
  const refusal =
    FILE_READ.has(tool) || FILE_WRITE.has(tool)
      ? fileRefusal(scope, [input.file_path, input.notebook_path, input.target_file], cwd, FILE_WRITE.has(tool))
      : tool === "apply_patch"
        ? fileRefusal(scope, patchedPaths(String(input.command ?? input.patch ?? "")), cwd, true)
        : tool === "Glob" || tool === "Grep"
          ? searchRefusal(scope, tool, input, cwd)
          : SHELL.has(tool)
            ? shellRefusal(scope, shellText(input.command ?? input.cmd), typeof input.workdir === "string" ? resolve(cwd ?? "/", input.workdir) : cwd)
            : /^mcp__.*qmd.*__/i.test(tool)
              ? qmdToolRefusal(tool, input)
              : undefined;

  return refusal === undefined ? { decision: "ignore" } : { decision: "deny", reason: `refused · ${refusal}. ${GUIDE}` };
}

/** where state lives, as written and as the file system resolves it */
class Scope {
  readonly roots: readonly string[];

  readonly home: string;

  constructor(home: string) {
    const states = join(home, ".agents", "states");

    this.home = home;
    this.roots = [states, ...realOf(states)];
  }

  /**
   * whether a path is the states directory or inside it
   * @param path an absolute path
   * @returns true when inside
   */
  inside(path: string): boolean {
    return this.roots.some((root) => within(root, path));
  }

  /**
   * whether a path is an ancestor of the states directory, so a recursive read from it reaches state
   * @param path an absolute path
   * @returns true when it holds the states directory
   */
  holds(path: string): boolean {
    return this.roots.some((root) => within(path, root));
  }
}

/**
 * the refusal of a file tool on given paths
 * @param scope the states directory
 * @param paths the paths the call names
 * @param cwd the working directory
 * @param writes whether the tool writes
 * @returns the refusal, or undefined
 */
function fileRefusal(scope: Scope, paths: readonly unknown[], cwd: string | undefined, writes: boolean): string | undefined {
  for (const raw of paths) {
    if (typeof raw !== "string" || raw === "") continue;

    const expanded = expandHome(raw, scope.home);
    const path = isAbsolute(expanded) ? resolve(expanded) : cwd === undefined ? undefined : resolve(cwd, expanded);

    if (path === undefined) return `${raw} is relative and the hook payload names no working directory; spell it absolute`;

    if (writes && PROTECTED.test(path)) return `${path} is in a directory only the hooks write`;

    if (scope.inside(path) && path.endsWith(".mdcx")) return `${path} is a state document; ${writes ? WRITE : READ}`;
  }

  return undefined;
}

/**
 * the paths an `apply_patch` patch adds, updates, deletes, or moves to
 * @param patch the patch text
 * @returns the paths
 */
function patchedPaths(patch: string): readonly string[] {
  return [...patch.matchAll(/^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+)$/gm)].map(([, path]) => String(path).trim());
}

/**
 * the refusal of a Glob or Grep call aimed into the states directory where it can reach `.mdcx` files
 * @param scope the states directory
 * @param tool `Glob` or `Grep`
 * @param input the call's arguments
 * @param cwd the working directory
 * @returns the refusal, or undefined
 */
function searchRefusal(scope: Scope, tool: string, input: Readonly<Record<string, unknown>>, cwd: string | undefined): string | undefined {
  const base = typeof input.path === "string" && input.path !== "" ? expandHome(input.path, scope.home) : cwd;

  if (base === undefined) return `${tool} names no directory and the hook payload no working directory`;

  const root = isAbsolute(base) ? resolve(base) : resolve(cwd ?? "/", base);
  // a Glob pattern may itself climb or name an absolute directory: search from its literal prefix
  const pattern = typeof input.pattern === "string" ? input.pattern : "";
  const start = tool === "Glob" ? literalPrefix(resolve(root, expandHome(pattern, scope.home))) : root;
  const filter = tool === "Glob" ? pattern : typeof input.glob === "string" ? input.glob : "";
  // a type filter or a glob ending in a concrete extension other than .mdcx cannot reach a state document
  const narrowed = (tool === "Grep" && typeof input.type === "string" && input.type !== "") || /\.(?!mdcx$)[A-Za-z0-9]+$/.test(filter);

  if ((scope.inside(start) || scope.holds(start)) && !narrowed) return `${tool} from ${start} can reach state documents; ${SEARCH}`;

  return undefined;
}

/** what the guard knows about the shell at one point of a command */
interface ShellPosition {
  /** the working directory, or undefined once it cannot be followed */
  directory: string | undefined;
  /** the variables the command assigns so far; undefined once a value is unknown */
  readonly variables: Map<string, string | undefined>;
}

/** a word as far as the guard can expand it */
interface ExpandedWord {
  /** the text, with every expansion the guard cannot follow left as `$…` */
  readonly text: string;
  /** whether nothing is left to expand */
  readonly known: boolean;
}

/**
 * the refusal of a shell command that names a state document, reads the states directory recursively, queries qmd's state collections, or touches the hooks' record directories
 * @param states the states directory
 * @param command the command text
 * @param cwd the directory the command starts in
 * @returns the refusal, or undefined
 */
function shellRefusal(states: Scope, command: string, cwd: string | undefined): string | undefined {
  if (PROTECTED.test(command)) return "the command names a directory only the hooks write";

  return scriptRefusal(states, command, { directory: cwd, variables: new Map([["HOME", states.home], ["PWD", cwd]]) });
}

/**
 * the refusal of a script's text
 * @param states the states directory
 * @param script the text
 * @param position where it starts
 * @returns the refusal, or undefined
 */
function scriptRefusal(states: Scope, script: string, position: ShellPosition): string | undefined {
  let commands: readonly ShellCommand[];

  try {
    commands = readShell(script);
  } catch (exception) {
    return /mdcx|\.agents|states|qmd/.test(script) ? `the command cannot be read safely (${(exception as Error).message}) and may reach state; ${READ}` : undefined;
  }

  return commandsRefusal(states, commands, position);
}

/**
 * the refusal of commands run in order
 * @param states the states directory
 * @param commands the commands
 * @param start where they start; what they change about it ends with them
 * @returns the refusal, or undefined
 */
function commandsRefusal(states: Scope, commands: readonly ShellCommand[], start: ShellPosition): string | undefined {
  const position: ShellPosition = { directory: start.directory, variables: new Map(start.variables) };
  const runsScripts = commands.some(({ words }) => words.some((word) => isInterpreter(expand(word, position.variables).text))) || runsWritten(commands, position.variables);

  for (const { words, documents } of commands) {
    for (const part of [...words, ...documents.map(({ parts }) => parts)].flat()) {
      const refusal = part.kind === "script" ? commandsRefusal(states, part.commands, position) : undefined;

      if (refusal !== undefined) return refusal;
    }

    const expanded = unwrap(words.map((word) => expand(word, position.variables)));
    const refusal = commandRefusal(states, expanded, position) ?? documentRefusal(states, basename(expanded[0]?.text ?? ""), documents, runsScripts, position);

    if (refusal !== undefined) return refusal;

    assign(words, expanded, position.variables);
  }

  return undefined;
}

/**
 * the refusal of one simple command; a `cd` moves the position
 * @param states the states directory
 * @param words the command's words, from the command on
 * @param position where it runs
 * @returns the refusal, or undefined
 */
function commandRefusal(states: Scope, words: readonly ExpandedWord[], position: ShellPosition): string | undefined {
  const texts = words.map(({ text }) => text);
  const name = basename(texts[0] ?? "");

  if (name === "cd" || name === "pushd" || name === "popd") {
    position.directory = name === "popd" ? undefined : directoryAfter(states, words.slice(1), position.directory);
    position.variables.set("PWD", position.directory);

    return undefined;
  }

  if (name === "qmd") {
    const refusal = qmdRefusal(texts.slice(1));

    if (refusal !== undefined) return refusal;
  }

  const run = ranScript(name, texts);
  const scripted = run === undefined ? undefined : scriptRefusal(states, run, position);

  if (scripted !== undefined) return scripted;

  const { directory } = position;
  // an interpreter may follow a program that runs it, such as `uv run` or `find -exec`
  const interpreter = texts.findIndex((text) => INTERPRETERS.test(basename(text)));
  const recursive = RECURSIVE.has(name) || (/^[ef]?grep$/.test(name) && texts.some((word) => /^(?:-[A-Za-z]*[rR][A-Za-z]*|--recursive|--dereference-recursive|--directories=recurse)$/.test(word))) || (name === "ls" && texts.some((word) => /^-[A-Za-z]*R/.test(word)));
  // a content search's first operand is its pattern, unless an option gives one
  const patterned = /^(?:[ef]?grep|rg|ag|ack)$/.test(name) && !texts.some((word) => /^(?:-[A-Za-z]*[ef]|--regexp|--file|--files)(?:=|$)/.test(word));
  let operands = 0;

  for (const [index, { text, known }] of words.slice(1).entries()) {
    // already judged as commands
    if (text === run) continue;

    if (interpreter !== -1 && index > interpreter && CODE_OPTION.test(texts[index] ?? "") && codeReaches(states, text, directory)) return `the code ${texts[interpreter]} is given names state; ${READ}`;

    const searched = recursive && !(patterned && operands === 0);

    for (const candidate of new Set([text, text.slice(text.indexOf("=") + 1)])) {
      const refusal = wordRefusal(states, { text: candidate, known }, directory, searched, name);

      if (refusal !== undefined) return refusal;
    }

    if (!text.startsWith("-")) operands += 1;
  }

  // a recursive read with no directory operand searches where it runs
  if (recursive && (name === "find" || name === "fd" || name === "tree" ? operands === 0 : operands <= 1)) {
    if (directory === undefined) return `${name} runs recursively from a directory the guard cannot follow and may reach state; run it from a literal directory, or ${SEARCH}`;

    if (states.inside(directory) || states.holds(directory)) return `${name} from ${directory} reaches state documents; ${SEARCH}`;
  }

  return undefined;
}

/**
 * the refusal of the here-documents a command reads: a shell's is read as commands, and any other is data unless the whole command also runs an interpreter, which may execute a script that opens state
 * @param states the states directory
 * @param name the command they feed
 * @param documents the here-documents
 * @param runsScripts whether the whole command runs an interpreter
 * @param position where the command runs
 * @returns the refusal, or undefined
 */
function documentRefusal(states: Scope, name: string, documents: ShellCommand["documents"], runsScripts: boolean, position: ShellPosition): string | undefined {
  for (const { text } of documents) {
    const refusal = SHELLS.test(name) ? scriptRefusal(states, text, position) : runsScripts && codeReaches(states, text, position.directory) ? `a here-document names state and the command runs a script; ${READ}` : undefined;

    if (refusal !== undefined) return refusal;
  }

  return undefined;
}

/**
 * whether code the guard does not parse names a state document: by its path, or by its file name alone while it runs beside it
 * @param states the states directory
 * @param code the code
 * @param directory the directory it runs in, if known
 * @returns true when it names one
 */
function codeReaches(states: Scope, code: string, directory: string | undefined): boolean {
  return [...code.matchAll(STATE_PATH)].some(([path]) => !isPlain(path)) || ((directory === undefined || states.inside(directory)) && NAMES_DOCUMENT.test(code));
}

/**
 * the commands a command is given as text
 * @param name the command
 * @param texts its words, from the command on
 * @returns the script after `eval`, or after the `-c` of a shell, which may follow a program that runs it, such as `xargs`; undefined when there is none
 */
function ranScript(name: string, texts: readonly string[]): string | undefined {
  if (name === "eval") return texts.slice(1).join(" ");

  const shell = texts.findIndex((text) => SHELLS.test(basename(text)));
  const option = texts.findIndex((text, index) => shell !== -1 && index > shell && SCRIPT_OPTION.test(text));

  return option === -1 ? undefined : texts[option + 1];
}

/**
 * whether commands run a file that one of them wrote from a here-document, by its own path or through `source`
 * @param commands the commands
 * @param variables the variables known where they start
 * @returns true when they do
 */
function runsWritten(commands: readonly ShellCommand[], variables: ReadonlyMap<string, string | undefined>): boolean {
  const texts = commands.map(({ words, documents }) => ({ documents, words: unwrap(words.map((word) => expand(word, variables))).map(({ text }) => text) }));
  const written = new Set(texts.filter(({ documents }) => documents.length > 0).flatMap(({ words }) => words.slice(1).map((word) => basename(word))));

  return texts.some(({ words: [name = "", operand = ""] }) => written.has(basename(name === "source" || name === "." ? operand : name)));
}

/**
 * whether a word names a program that runs a script
 * @param word the word
 * @returns true for a shell or an interpreter
 */
function isInterpreter(word: string): boolean {
  const name = basename(word);

  return SHELLS.test(name) || INTERPRETERS.test(name);
}

/**
 * the directory a `cd` or `pushd` leaves the shell in
 * @param states the states directory
 * @param args the words after the command
 * @param directory the directory before it
 * @returns the new directory, or undefined when it cannot be followed
 */
function directoryAfter(states: Scope, args: readonly ExpandedWord[], directory: string | undefined): string | undefined {
  const target = args.find(({ text }) => !/^-[A-Za-z]/.test(text)) ?? { text: states.home, known: true };
  const path = expandHome(target.text, states.home);

  if (!target.known || path === "-" || path.includes("{") || (directory === undefined && !isAbsolute(path))) return undefined;

  const next = resolve(directory ?? "/", path);
  const literal = literalPrefix(next);

  // a wildcard below a directory that neither is nor holds state cannot lead into it
  return literal !== next && (states.inside(literal) || states.holds(literal)) ? undefined : next;
}

/**
 * expands a word as far as the command itself settles it
 * @param word the word
 * @param variables the variables known so far
 * @returns the expanded word
 */
function expand(word: Word, variables: ReadonlyMap<string, string | undefined>): ExpandedWord {
  let known = true;

  const text = word
    .map((part) => {
      if (part.kind === "text") return part.text;

      const value = part.kind === "variable" ? variables.get(part.name) : undefined;

      known &&= value !== undefined;

      return value ?? (part.kind === "variable" ? `$${part.name}` : part.kind === "opaque" ? part.source : "$()");
    })
    .join("");

  return { text, known };
}

/**
 * records the variables a command assigns; a name given two different values, an empty one such as an array's, or one the guard cannot read is unknown
 * @param words the command's words as written
 * @param expanded the words from the command on, expanded
 * @param variables the variables, updated
 */
function assign(words: readonly Word[], expanded: readonly ExpandedWord[], variables: Map<string, string | undefined>): void {
  const name = expanded[0]?.text ?? "";
  const set = (variable: string, value: string | undefined): void => {
    variables.set(variable, value === "" || (variables.has(variable) && variables.get(variable) !== value) ? undefined : value);
  };

  if (name === "for" || name === "select") set(expanded[1]?.text ?? "", undefined);
  else if (name === "read" || name === "mapfile" || name === "readarray") for (const { text } of expanded.slice(1)) set(text, undefined);
  else if (name === "" || DECLARES.has(name)) {
    for (const word of words) {
      const { text, known } = expand(word, variables);
      const [whole, variable, appends] = /^([A-Za-z_]\w*)(\+?)=/.exec(text) ?? [];

      if (whole !== undefined && variable !== undefined) set(variable, known && appends === "" ? expandHome(text.slice(whole.length), variables.get("HOME") ?? "~") : undefined);
    }
  }
}

/**
 * the refusal one shell word earns
 * @param scope the states directory
 * @param word the word, expanded as far as the guard can
 * @param directory the directory it is relative to, if known
 * @param recursive whether the command reads trees
 * @param name the command
 * @returns the refusal, or undefined
 */
function wordRefusal(scope: Scope, { text: word, known }: ExpandedWord, directory: string | undefined, recursive: boolean, name: string): string | undefined {
  if (word === "") return undefined;

  if (!known) return !leadsElsewhere(scope, word, directory) && !isPlain(word) && (MAY_NAME_STATE.test(word) || (recursive && /\/\.agents\/*$/.test(word))) ? `${word} is a shell expression the guard reads before the shell expands it, and may name state; spell the path literally, or ${READ}` : undefined;

  const expanded = expandHome(word, scope.home);
  const path = isAbsolute(expanded) ? resolve(expanded) : directory === undefined ? undefined : resolve(directory, expanded);

  if (path === undefined) {
    if (/^\S*\.mdcx(?![A-Za-z0-9])\S*$/.test(word)) return `${word} is relative to a directory the guard cannot follow; ${READ}`;

    return recursive && !word.startsWith("-") ? `${name} runs recursively from a directory the guard cannot follow and may reach state; run it from a literal directory, or ${SEARCH}` : undefined;
  }

  if (scope.inside(path) && !isPlain(path)) {
    if (path.endsWith(".mdcx") || /[*?[]/.test(word)) return `${path} reaches state documents; ${READ}, or ${WRITE}`;

    // an option or a text with spaces is no path relative to the directory
    const names = isAbsolute(expanded) || !/^-|\s/.test(word);

    if (names && (recursive || !NAMING.has(name))) return `${path} is a state directory, which holds state documents; ${SEARCH}`;
  }

  if (recursive && scope.holds(path) && !word.startsWith("-")) return `${name} over ${path} reaches state documents; ${SEARCH}`;

  return undefined;
}

/**
 * whether a path leads to files of another kind: into a directory that holds no state document, or to a file name with a concrete extension, which a leading dot is not
 * @param path the path, in the states directory
 * @returns true when no state document can be meant
 */
function isPlain(path: string): boolean {
  return !path.endsWith(".mdcx") && !path.split(sep).includes("..") && (PLAIN_DIRECTORY.test(path) || (/[^/]\.[A-Za-z0-9]+$/.test(path) && !PROJECT_DIRECTORY.test(path)));
}

/**
 * whether the literal directory before a word's first expansion already rules state out
 * @param scope the states directory
 * @param word the word, with an expansion left in it
 * @param directory the directory it is relative to, if known
 * @returns true when that directory neither is nor holds state and nothing climbs out of it
 */
function leadsElsewhere(scope: Scope, word: string, directory: string | undefined): boolean {
  const prefix = expandHome(word.slice(0, word.indexOf("$")), scope.home);

  // a space, a quote, or a bracket marks text or code rather than a path
  if (prefix === "" || /[\s'"(]/.test(prefix) || word.includes("..") || (directory === undefined && !isAbsolute(prefix))) return false;

  const base = resolve(directory ?? "/", prefix.slice(0, prefix.lastIndexOf("/") + 1));

  return !scope.inside(base) && !scope.holds(base);
}

/**
 * the refusal of a qmd command line that reaches the state collections
 * @param args the words after `qmd`
 * @returns the refusal, or undefined
 */
function qmdRefusal(args: readonly string[]): string | undefined {
  const collections: string[] = [];
  let subcommand: string | undefined;

  for (let index = 0; index < args.length; index += 1) {
    const word = args[index] ?? "";

    if (word === "-c" || word === "--collection") collections.push(args[(index += 1)] ?? "");
    else if (word.startsWith("--collection=")) collections.push(word.slice("--collection=".length));
    else if (word === "--index" || word === "-n") index += 1;
    else if (!word.startsWith("-") && subcommand === undefined) subcommand = word;
    else if (word.startsWith("qmd://")) collections.push(word.slice("qmd://".length));
  }

  if (collections.some((collection) => STATE_COLLECTION.test(collection))) return `qmd ${subcommand ?? ""} names a state collection; ${SEARCH}`;

  if (subcommand !== undefined && QMD_SEARCH.has(subcommand) && collections.length === 0) return `qmd ${subcommand} without -c searches the state collections too; name the collections with -c, or ${SEARCH}`;

  return undefined;
}

/**
 * the refusal of a qmd MCP call that reaches the state collections
 * @param tool the tool's name
 * @param input its arguments
 * @returns the refusal, or undefined
 */
// unverified: the qmd MCP server's argument names; any collection-like value naming a state collection is refused, and a search naming none is refused as reaching every collection
function qmdToolRefusal(tool: string, input: Readonly<Record<string, unknown>>): string | undefined {
  const text = JSON.stringify(input);

  if (STATE_COLLECTION.test(text.replaceAll('"', "/"))) return `${tool} names a state collection; ${SEARCH}`;

  const searches = /(?:query|search)/i.test(tool.slice(tool.lastIndexOf("__")));

  if (searches && !Object.keys(input).some((key) => /^(?:c|collections?)$/i.test(key))) return `${tool} without a collection searches the state collections too; name the collections, or ${SEARCH}`;

  return undefined;
}

/**
 * a shell tool's command as text
 * @param command the `command` or `cmd` field, a string or an argument vector
 * @returns the text
 */
function shellText(command: unknown): string {
  return Array.isArray(command) ? command.map(String).join(" ") : typeof command === "string" ? command : "";
}

/**
 * drops leading keywords, assignments, and wrapper commands, so the first word is the command that runs
 * @param words a simple command's words
 * @returns the words from the command on
 */
function unwrap(words: readonly ExpandedWord[]): readonly ExpandedWord[] {
  const texts = words.map(({ text }) => text);
  let index = 0;

  while (index < texts.length && (KEYWORDS.has(texts[index] ?? "") || /^[A-Za-z_]\w*\+?=/.test(texts[index] ?? "") || WRAPPERS.has(basename(texts[index] ?? "")) || (index > 0 && WRAPPERS.has(basename(texts[index - 1] ?? "")) && (texts[index] ?? "").startsWith("-")))) index += 1;

  return words.slice(index);
}

/**
 * expands the home forms a shell expands: `~`, `~/`, `$HOME`, `${HOME}`
 * @param word the word
 * @param home the user's home
 * @returns the word with its home expanded
 */
function expandHome(word: string, home: string): string {
  return word.replace(/^~(?=$|\/)/, home).replaceAll(/\$\{HOME\}|\$HOME(?![A-Za-z0-9_])/g, home);
}

/**
 * the directory part of a glob before its first wildcard
 * @param path an absolute glob
 * @returns the literal directory prefix
 */
function literalPrefix(path: string): string {
  const parts = path.split(sep);
  const wild = parts.findIndex((part) => /[*?[{]/.test(part));

  return wild === -1 ? path : parts.slice(0, wild).join(sep) || sep;
}

/**
 * whether a path is a directory or inside it
 * @param directory the directory
 * @param path the path
 * @returns true when inside
 */
function within(directory: string, path: string): boolean {
  const offset = relative(directory, path);

  return offset === "" || (!offset.startsWith("..") && !isAbsolute(offset));
}

/**
 * the real path of a directory, when it differs from the one written
 * @param path the path
 * @returns the real path alone, or nothing
 */
function realOf(path: string): readonly string[] {
  try {
    const real = realpathSync(path);

    return real === path ? [] : [real];
  } catch {
    return [];
  }
}
