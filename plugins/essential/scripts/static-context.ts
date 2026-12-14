import { readFileSync } from "node:fs";
import { join } from "node:path";

/** inputs for rendering one static payload registration */
export interface StaticContextParams {
  /** invoking plugin root, substituted for {{PLUGIN_DIR}} */
  readonly root: string;
  /** native hook event the payload answers */
  readonly event: string;
  /** payload basename under the plugin's hooks directory */
  readonly payloadName: string;
  /** raw hook input the harness wrote to standard input */
  readonly input: string;
}

const PAYLOAD_NAMES = new Set(["ALLAGENT", "MAINAGENT", "SUBAGENT"]);

/**
 * renders a static payload as native hook output
 * @param params plugin root, event, payload, and raw hook input
 * @returns the hook output, or an empty string when a resumed or compacted session keeps its context
 */
export function renderStaticContext(params: StaticContextParams): string {
  const { root, event, payloadName, input } = params;
  if (!root) throw new Error("plugin root unset");
  if (!PAYLOAD_NAMES.has(payloadName))
    throw new Error(`invalid context payload: ${payloadName}`);
  if (event === "SessionStart" && isContinuedSession(input)) return "";
  const context = readFileSync(
    join(root, "hooks", `${payloadName}.md`),
    "utf8",
  ).replaceAll("{{PLUGIN_DIR}}", () => root);
  // jq escapes DEL, which JSON.stringify leaves raw; harnesses received jq's bytes
  return `${JSON.stringify(
    { hookSpecificOutput: { hookEventName: event, additionalContext: context } },
    null,
    2,
  ).replaceAll("\u007f", "\\u007f")}\n`;
}

/**
 * runs one static payload registration from its hook command arguments
 * @param argv plugin root, event, and payload basename
 * @returns zero on success, one when the payload cannot be rendered
 */
export function main(argv = process.argv.slice(2)): number {
  const [root = "", event = "", payloadName = ""] = argv;
  try {
    process.stdout.write(
      renderStaticContext({
        root,
        event,
        payloadName,
        input: readFileSync(0, "utf8"),
      }),
    );
    return 0;
  } catch (error) {
    process.stderr.write(
      `static context unavailable: ${(error as Error).message}\n`,
    );
    return 1;
  }
}

/** a whole-input JSON object whose source resumes or compacts a session; anything else starts one */
function isContinuedSession(input: string): boolean {
  try {
    const parsed: unknown = JSON.parse(input);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed))
      return false;
    const { source } = parsed as { source?: unknown };
    return source === "resume" || source === "compact";
  } catch {
    return false;
  }
}

if (import.meta.main) process.exit(main());
