/**
 * plugin root as every native harness passes it to a hook command
 *
 * Codex sets `PLUGIN_ROOT`; Claude Code and Grok Build set `CLAUDE_PLUGIN_ROOT`,
 * and Grok Build's identical `GROK_PLUGIN_ROOT` is never needed for the path.
 * Grok Build rewrites `$` forms in an inline command before the shell runs it:
 * it deletes a `${...}` nested in a default, turns `$$` into `$`, and replaces
 * `${NAME}` and launch-environment `$NAME` with its own values. This form
 * survives that rewrite, so a command holds no other expansion; script files are
 * never rewritten, which is where harness identity is decided.
 */
export const PLUGIN_ROOT_ANCHOR = "${PLUGIN_ROOT:-$CLAUDE_PLUGIN_ROOT}";

/**
 * native roots must precede Claude's compatibility alias: Codex and Grok set both
 * the first nonempty variable determines harness identity as well as the path
 * checking Claude first can resolve the correct directory but misidentify Codex as Claude,
 * causing its Codex-only Stop validator to exit successfully without feedback
 * scripts read these in this order; keep resolve_harness in Essential's context.sh,
 * the resolver header, and derived consumers aligned
 */
export const HARNESS_ROOT_VARIABLES = [
  "PLUGIN_ROOT",
  "GROK_PLUGIN_ROOT",
  "CLAUDE_PLUGIN_ROOT",
] as const;

/**
 * the only shell a command may carry before its script call: blocks the hooked call
 * when no harness supplied a plugin root or the script is not executable there, so a
 * fail-closed hook never degrades to the shell's non-blocking "not found" status
 * @param script script path relative to the plugin root
 * @returns the guard prefix
 */
export function pluginRootGuard(script: string): string {
  return `[ -x ${anchoredPath(script)} ] || exit 2; `;
}

/** canonical domain runtime inside every plugin's required Essential dependency */
export const DOMAIN_RUNTIME_RESOURCE = "scripts/domain-context.ts";

/** canonical static payload runtime inside Essential */
export const STATIC_RUNTIME_RESOURCE = "scripts/static-context.ts";

/** payload token of Essential's registration that delivers every plugin's context before a tool call */
const SHARED_DELIVERY_PAYLOAD = "SHARED";

/** Essential's script for the events that only Grok Build's delivery needs, which any other harness leaves at once */
const GROK_DELIVERY_SCRIPT = "grok-delivery";

/** argument with which a plugin's registration leaves its context on tool calls to Essential's shared delivery */
const ENROLLMENT_ARGUMENT = "--enroll";

/** generated installed-plugin resolver local to every plugin */
export const PLUGIN_ROOT_RESOLVER_RESOURCE = "scripts/plugin-root";

/** location of Essential's canonical domain runtime, relative to the marketplace plugins folder */
export const DOMAIN_RUNTIME_PLUGIN_RESOURCE = `essential/${DOMAIN_RUNTIME_RESOURCE}`;

/** one argument of a hook command: a literal word, or a path under the invoking plugin root ("" for the root itself) */
export type NativeHookArgument =
  | { readonly word: string }
  | { readonly pluginPath: string };

/** the whole of a native hook command: one script call anchored on the invoking plugin root */
export interface NativeHookCommand {
  /** whether an unset plugin root or a missing script blocks the hooked call through the guard prefix */
  readonly failClosed: boolean;
  /** interpreter for a script that is not executable itself */
  readonly interpreter?: "bash";
  /** script path relative to the invoking plugin root */
  readonly script: string;
  /** arguments passed to the script */
  readonly arguments: readonly NativeHookArgument[];
}

/** a relative path whose segments carry no shell syntax and never leave the plugin root */
const PLUGIN_PATH = /^(?!\.{1,2}(?:\/|$))(?!.*\/\.{1,2}(?:\/|$))[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/u;

/** a bare argument word that no shell or Grok Build rewrite can expand */
const LITERAL_WORD = /^[A-Za-z0-9._/:@%+-]+$/u;

/**
 * renders a hook command from its descriptor
 * @param command script call to render
 * @returns the command text registered in hooks.json or skill frontmatter
 */
export function renderNativeHookCommand(command: NativeHookCommand): string {
  if (!PLUGIN_PATH.test(command.script))
    throw new Error(`invalid hook script path: ${command.script}`);
  const words = [
    ...(command.interpreter ? [command.interpreter] : []),
    anchoredPath(command.script),
    ...command.arguments.map((argument) => {
      if ("word" in argument) {
        if (!LITERAL_WORD.test(argument.word))
          throw new Error(`invalid hook argument: ${argument.word}`);
        return argument.word;
      }
      if (argument.pluginPath !== "" && !PLUGIN_PATH.test(argument.pluginPath))
        throw new Error(`invalid hook argument path: ${argument.pluginPath}`);
      return anchoredPath(argument.pluginPath);
    }),
  ];
  if (command.failClosed && command.interpreter)
    throw new Error("a fail-closed hook runs an executable script");
  return `${command.failClosed ? pluginRootGuard(command.script) : ""}${words.join(" ")}`;
}

/**
 * recovers the script call a hook command makes, refusing any other shell
 * @param text command text from hooks.json or skill frontmatter
 * @returns the descriptor, or undefined when the text is not exactly one anchored script call
 */
export function parseNativeHookCommand(
  text: string,
): NativeHookCommand | undefined {
  const guard = /^\[ -x "[^"]*" \] \|\| exit 2; /u.exec(text)?.[0];
  const failClosed = guard !== undefined;
  const words = text.slice(guard?.length ?? 0).split(" ");
  const interpreter = words[0] === "bash" ? "bash" : undefined;
  if (interpreter) words.shift();
  const script = anchoredPathOf(words.shift() ?? "");
  if (script === undefined || script === "") return undefined;
  const parsedArguments: NativeHookArgument[] = [];
  for (const word of words) {
    const pluginPath = anchoredPathOf(word);
    if (pluginPath !== undefined) parsedArguments.push({ pluginPath });
    else if (LITERAL_WORD.test(word)) parsedArguments.push({ word });
    else return undefined;
  }
  const command: NativeHookCommand = {
    failClosed,
    ...(interpreter ? { interpreter } : {}),
    script,
    arguments: parsedArguments,
  };
  return renderNativeHookCommand(command) === text ? command : undefined;
}

/**
 * builds the command that runs one of the invoking plugin's hook scripts
 * @param script hook script basename under hooks/scripts
 * @param options fail-closed guard and arguments
 * @param options.failClosed whether an unset plugin root or a missing script blocks the hooked call
 * @param options.words literal arguments, passed first
 * @param options.pluginPaths arguments resolved under the invoking plugin root
 * @returns the hook command
 */
export function nativeScriptCommand(
  script: string,
  options: {
    readonly failClosed?: boolean;
    readonly words?: readonly string[];
    readonly pluginPaths?: readonly string[];
  } = {},
): string {
  return renderNativeHookCommand({
    failClosed: options.failClosed ?? false,
    script: `hooks/scripts/${script}`,
    arguments: [
      ...(options.words ?? []).map((word) => ({ word })),
      ...(options.pluginPaths ?? []).map((pluginPath) => ({ pluginPath })),
    ],
  });
}

/**
 * builds the command a skill's frontmatter hook registers for one of its scripts
 * @param skill skill directory name
 * @param script shell script basename under the skill's scripts directory
 * @returns the hook command
 */
export function nativeSkillScriptCommand(skill: string, script: string): string {
  return renderNativeHookCommand({
    failClosed: false,
    interpreter: "bash",
    script: `skills/${skill}/scripts/${script}`,
    arguments: [],
  });
}

/**
 * builds static hook commands shared by native registrations and projection receipts
 *
 * Essential's static runtime renders the payload and skips SessionStart on resume or compact.
 * @param event hook event selecting the context lifetime
 * @param payloadName static payload basename
 * @returns the hook command registered by each plugin
 */
export function nativePayloadCommand(
  event: string,
  payloadName: string,
): string {
  return essentialRuntimeCommand(STATIC_RUNTIME_RESOURCE, event, payloadName);
}

/**
 * invokes the canonical runtime from the current plugin's Essential dependency
 *
 * The plugin registers no tool event, so every command enrolls it in Essential's shared delivery.
 * @param event native hook event
 * @param payloadName selected static payload basename
 * @returns a command supporting versioned native installs and source-shaped bundles
 */
export function nativeDomainPayloadCommand(
  event: string,
  payloadName: string,
): string {
  return essentialRuntimeCommand(
    DOMAIN_RUNTIME_RESOURCE,
    event,
    payloadName,
    ENROLLMENT_ARGUMENT,
  );
}

/**
 * builds Essential's own registration that delivers every plugin's context
 * @param event native hook event; every event but PreToolUse carries Grok Build's delivery alone
 * @returns the hook command
 */
export function nativeDeliveryCommand(event: string): string {
  return event === "PreToolUse"
    ? essentialRuntimeCommand(
        DOMAIN_RUNTIME_RESOURCE,
        event,
        SHARED_DELIVERY_PAYLOAD,
      )
    : nativeScriptCommand(GROK_DELIVERY_SCRIPT, { words: [event] });
}

function essentialRuntimeCommand(
  runtime: string,
  event: string,
  payloadName: string,
  ...words: readonly string[]
): string {
  return renderNativeHookCommand({
    failClosed: false,
    script: PLUGIN_ROOT_RESOLVER_RESOURCE,
    arguments: [
      { word: "essential" },
      { word: "--exec" },
      { word: runtime },
      { pluginPath: "" },
      ...[event, payloadName, ...words].map((word) => ({ word })),
    ],
  });
}

function anchoredPath(pluginPath: string): string {
  return `"${PLUGIN_ROOT_ANCHOR}${pluginPath === "" ? "" : `/${pluginPath}`}"`;
}

function anchoredPathOf(word: string): string | undefined {
  const prefix = `"${PLUGIN_ROOT_ANCHOR}`;
  if (!word.startsWith(prefix) || !word.endsWith('"') || word.length <= prefix.length)
    return undefined;
  const rest = word.slice(prefix.length, -1);
  if (rest === "") return "";
  if (!rest.startsWith("/") || !PLUGIN_PATH.test(rest.slice(1))) return undefined;
  return rest.slice(1);
}
