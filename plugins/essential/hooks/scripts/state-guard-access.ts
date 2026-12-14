/**
 * the state guard's raw-access rule (ADR-4): no file tool, shell command, search, or qmd query reaches a state `.mdcx` file except through the state tools, and nothing but the hooks writes the approval-record or caller-record directories (SEC-3). Every refusal names the state tool to use instead. A command the guard cannot read where it may touch state is refused, never let through.
 */
import { realpathSync } from "node:fs";
import { basename, extname, isAbsolute, join, relative, resolve, sep } from "node:path";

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
const PLAIN_DIRECTORIES = new Set(["artifacts", "spec"]);
/** commands that read a whole tree */
const RECURSIVE = new Set(["rg", "find", "fd", "tree", "ag", "ack"]);
/** words that run the next word as the command */
const WRAPPERS = new Set(["sudo", "env", "command", "exec", "nohup", "time", "xargs", "nice"]);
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

/**
 * the refusal of a shell command that names a state document, reads the states directory recursively, queries qmd's state collections, or touches the hooks' record directories
 * @param scope the states directory
 * @param command the command text
 * @param cwd the directory the command starts in
 * @returns the refusal, or undefined
 */
function shellRefusal(states: Scope, command: string, cwd: string | undefined): string | undefined {
  if (PROTECTED.test(command)) return "the command names a directory only the hooks write";

  let segments: readonly (readonly string[])[];

  try {
    segments = splitCommand(command);
  } catch (exception) {
    return /mdcx|\.agents|states|qmd/.test(command) ? `the command cannot be read safely (${(exception as Error).message}) and may reach state; ${READ}` : undefined;
  }

  let directory = cwd;

  for (const segment of segments) {
    const words = unwrap(segment);
    const name = basename(words[0] ?? "");

    if (name === "cd" || name === "pushd") {
      const target = words[1] === undefined ? states.home : expandHome(words[1], states.home);

      directory = words.length <= 2 && !/[$`*?]/.test(target) && target !== "-" ? resolve(directory ?? "/", target) : undefined;

      if (directory !== undefined && !isAbsolute(target) && cwd === undefined) directory = undefined;
      continue;
    }

    if (name === "popd") {
      directory = undefined;
      continue;
    }

    if (name === "qmd") {
      const refusal = qmdRefusal(words.slice(1));

      if (refusal !== undefined) return refusal;
    }

    const recursive = RECURSIVE.has(name) || (/^[ef]?grep$/.test(name) && words.some((word) => /^(?:-[A-Za-z]*[rR][A-Za-z]*|--recursive|--dereference-recursive|--directories=recurse)$/.test(word))) || (name === "ls" && words.some((word) => /^-[A-Za-z]*R/.test(word)));
    let operands = 0;

    for (const word of words.slice(1)) {
      for (const candidate of new Set([word, word.slice(word.indexOf("=") + 1)])) {
        const refusal = wordRefusal(states, candidate, directory, recursive, name);

        if (refusal !== undefined) return refusal;
      }

      if (!word.startsWith("-")) operands += 1;
    }

    // a recursive read with no directory operand searches where it runs
    if (recursive && (name === "find" || name === "fd" || name === "tree" ? operands === 0 || words.slice(1).every((word) => word.startsWith("-")) : operands <= 1)) {
      if (directory === undefined) return `${name} runs recursively from a directory the guard cannot follow and may reach state; run it from a literal directory, or ${SEARCH}`;

      if (states.inside(directory) || states.holds(directory)) return `${name} from ${directory} reaches state documents; ${SEARCH}`;
    }
  }

  return undefined;
}

/**
 * the refusal one shell word earns
 * @param scope the states directory
 * @param word the word, unquoted
 * @param directory the directory it is relative to, if known
 * @param recursive whether the command reads trees
 * @param name the command
 * @returns the refusal, or undefined
 */
function wordRefusal(scope: Scope, word: string, directory: string | undefined, recursive: boolean, name: string): string | undefined {
  if (word === "") return undefined;

  const expanded = expandHome(word, scope.home);

  if (/[$`]/.test(expanded)) return /mdcx|\.agents|states/.test(word) ? `${word} is a shell expression the guard reads before the shell expands it, and may name state; spell the path literally, or ${READ}` : undefined;

  const path = isAbsolute(expanded) ? resolve(expanded) : directory === undefined ? undefined : resolve(directory, expanded);

  if (path === undefined) {
    if (/mdcx/.test(word)) return `${word} is relative to a directory the guard cannot follow; ${READ}`;

    return recursive && !word.startsWith("-") ? `${name} runs recursively from a directory the guard cannot follow and may reach state; run it from a literal directory, or ${SEARCH}` : undefined;
  }

  if (scope.inside(path)) {
    if (path.endsWith(".mdcx") || /[*?[]/.test(word)) return `${path} reaches state documents; ${READ}, or ${WRITE}`;

    const parts = relative(scope.roots[0] ?? "", path).split(sep);
    // a file of another kind, a plain directory, or a non-recursive listing never opens a state document
    const plain = extname(path) !== "" || parts.some((part) => PLAIN_DIRECTORIES.has(part)) || ((name === "ls" || name === "cd") && !recursive);

    if (!plain) return `${path} is a state directory, which holds state documents; ${SEARCH}`;
  }

  if (recursive && scope.holds(path) && !word.startsWith("-")) return `${name} over ${path} reaches state documents; ${SEARCH}`;

  return undefined;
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
 * splits a command into simple commands and their unquoted words; quoting is honoured, so a separator inside quotes stays in its word
 * @param command the command text
 * @returns each simple command's words
 * @throws {Error} on an unterminated quote
 */
export function splitCommand(command: string): readonly (readonly string[])[] {
  const segments: string[][] = [[]];
  let word: string | undefined;
  let quote: "'" | '"' | undefined;
  const end = (): void => {
    if (word !== undefined) segments.at(-1)?.push(word);

    word = undefined;
  };

  for (let index = 0; index < command.length; index += 1) {
    const char = command[index] ?? "";

    if (quote !== undefined) {
      if (char === quote) quote = undefined;
      else if (char === "\\" && quote === '"' && index + 1 < command.length) word = (word ?? "") + command[(index += 1)];
      else word = (word ?? "") + char;
    } else if (char === "'" || char === '"') {
      quote = char;
      word ??= "";
    } else if (char === "\\" && index + 1 < command.length) {
      const next = command[(index += 1)] ?? "";

      if (next !== "\n") word = (word ?? "") + next;
    } else if (/[\s]/.test(char) && char !== "\n") {
      end();
    } else if (/[;&|()\n<>]/.test(char)) {
      end();

      if (/[;&|()\n]/.test(char) && (segments.at(-1)?.length ?? 0) > 0) segments.push([]);
    } else {
      word = (word ?? "") + char;
    }
  }

  if (quote !== undefined) throw new Error(`unterminated ${quote} quote`);

  end();

  return segments.filter((segment) => segment.length > 0);
}

/**
 * drops leading assignments and wrapper commands, so the first word is the command that runs
 * @param words a simple command's words
 * @returns the words from the command on
 */
function unwrap(words: readonly string[]): readonly string[] {
  let index = 0;

  while (index < words.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[index] ?? "") || WRAPPERS.has(basename(words[index] ?? "")) || (index > 0 && WRAPPERS.has(basename(words[index - 1] ?? "")) && (words[index] ?? "").startsWith("-")))) index += 1;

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
