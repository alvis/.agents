import { createHash } from "node:crypto";

/** a hook-fenced agent cannot be projected safely */
export class OpenCodePolicyError extends Error {}

/** one entry of a V2 agent `permissions` list; OpenCode applies the last entry whose action and resource match */
export interface PermissionRule {
  readonly action: string;
  /** glob whose `*` crosses `/`; OpenCode expands a leading `~/` for path actions */
  readonly resource: string;
  readonly effect: "allow" | "ask" | "deny";
}

/**
 * actions a fenced reviewer keeps under its deny-all base: the built-in reading tools, and the
 * projected read-only MCP tools, whose action is `<server>_<tool>`; every other action, such as
 * `subagent`, worktree, automation or a generator, stays denied so no delegate can write for it
 */
const READ_ONLY_ACTIONS = [
  "read",
  "glob",
  "grep",
  "webfetch",
  "websearch",
  "skill",
  "question",
  "state_state_read",
  "state_state_find",
  "state_state_stream",
  "context7_*",
  "grep_*",
] as const;

/** the host's own secret-file read rules, restated because the reviewer's later `read *` allow would otherwise win over them */
const SECRET_READ_RULES: readonly PermissionRule[] = [
  { action: "read", resource: "*.env", effect: "ask" },
  { action: "read", resource: "*.env.*", effect: "ask" },
  { action: "read", resource: "*.env.example", effect: "allow" },
];

/** the home state root; edit and external_directory resources outside the project are absolute paths */
const STATE_ROOT_GLOB = "~/.agents/states";

/** path forms that could step out of the memory folder if a resource is matched before normalisation; mirrors the Claude fence's refusals */
const TRAVERSAL_GLOBS = ["*/../*", "*/..", "*/./*", "*//*"] as const;

/** state-root subtrees a critic's memory glob could otherwise reach before its own folder, because OpenCode's `*` crosses `/`; mirrors the Claude fence */
const MEMORY_GLOB_ESCAPES = [
  "memories/*",
  "works",
  "archive",
  "journals",
  "backlogs",
  "notion",
] as const;

/** characters that would turn a checkout path into a wider glob or a second rule */
const GLOB_METACHARACTERS = /[*?[\]{}\r\n]/;

/** digest of the Claude hooks each fenced agent's fence was derived from; a changed hook must be reviewed before it projects */
const FENCED_AGENT_HOOK_SHA256: Readonly<Record<string, string>> = {
  "aesthetic-evaluator":
    "c77063f84800825f7ee3e573d322b3f1f1d3846c416d01e93313582be473cd28",
  "code-quality-critic":
    "a99f2110f85073954a688ad15eee1a9b64580b749b75525c69524d74f21038cc",
};

/**
 * renders non-ASCII as lowercase \uXXXX escapes, like json.dumps(ensure_ascii=True)
 * @param text JSON text
 * @returns the same text with every non-ASCII character escaped
 */
export function ensureAscii(text: string): string {
  return text.replace(/[\u0080-\u{10FFFF}]/gu, (character) => {
    const code = character.codePointAt(0)!;
    if (code <= 0xffff) return `\\u${code.toString(16).padStart(4, "0")}`;
    const offset = code - 0x10000;
    const high = 0xd800 + (offset >> 10);
    const low = 0xdc00 + (offset & 0x3ff);
    return `\\u${high.toString(16).padStart(4, "0")}\\u${low.toString(16).padStart(4, "0")}`;
  });
}

function renderCanonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(renderCanonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${renderCanonical(record[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** rules that reopen only a fenced critic's own memory folder, under `essential:templates/memory.md`, after the deny-all base */
function memoryRules(action: string, name: string): readonly PermissionRule[] {
  const deny = (resource: string): PermissionRule => ({
    action,
    resource,
    effect: "deny",
  });
  return [
    {
      action,
      resource: `${STATE_ROOT_GLOB}/*/memories/${name}/*`,
      effect: "allow",
    },
    ...MEMORY_GLOB_ESCAPES.map((subtree) =>
      deny(`${STATE_ROOT_GLOB}/*/${subtree}/*memories/${name}/*`),
    ),
    ...TRAVERSAL_GLOBS.map(deny),
  ];
}

/**
 * derives the OpenCode permissions of an agent whose Claude definition carries hooks
 *
 * the fence is a deny-all base that keeps reading and reopens writes to the agent's own
 * memory folder alone, so every edit deny of the Claude hook is kept. Every fenced agent
 * also gets the one `external_directory` allow on `<repo>/plugins/*`, the checkout's plugins
 * folder, because the plugin sources it reviews live outside its project
 * @param name agent name
 * @param hooks the agent's Claude `hooks` value
 * @param marketplaceRoot canonical marketplace checkout the agents are installed from
 * @returns ordered rules, or undefined when the agent has no hooks
 * @throws OpenCodePolicyError when the hooks are unsupported or differ from the reviewed fence
 */
export function openCodeAgentPermissions(
  name: string,
  hooks: unknown,
  marketplaceRoot: string,
): readonly PermissionRule[] | undefined {
  if (hooks === undefined || hooks === null) return undefined;
  const hookSha256 = FENCED_AGENT_HOOK_SHA256[name];
  if (
    hookSha256 === undefined ||
    typeof hooks !== "object" ||
    Array.isArray(hooks)
  )
    throw new OpenCodePolicyError(
      `unsupported security-sensitive hooks for agent ${name}`,
    );
  if (
    createHash("sha256")
      .update(ensureAscii(renderCanonical(hooks)), "utf8")
      .digest("hex") !== hookSha256
  )
    throw new OpenCodePolicyError(
      `changed security-sensitive hooks for agent ${name}`,
    );
  if (GLOB_METACHARACTERS.test(marketplaceRoot))
    throw new OpenCodePolicyError(
      `marketplace checkout path cannot be a permission glob: ${JSON.stringify(marketplaceRoot)}`,
    );
  return [
    // V2 allows every action, outside folders included, unless a later rule denies it
    { action: "*", resource: "*", effect: "deny" },
    ...READ_ONLY_ACTIONS.map(
      (action): PermissionRule => ({ action, resource: "*", effect: "allow" }),
    ),
    ...SECRET_READ_RULES,
    {
      action: "external_directory",
      resource: `${marketplaceRoot}/plugins/*`,
      effect: "allow",
    },
    ...memoryRules("edit", name),
    ...memoryRules("external_directory", name),
  ];
}
