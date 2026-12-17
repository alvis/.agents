/**
 * what a subagent may do through the state tools, shared by the server, which stays the authority, and the state guard, which refuses the same calls before they reach it
 */

/** the `state_stream` actions a subagent may run: neither writes state */
export const SUBAGENT_ACTIONS: ReadonlySet<string> = new Set(["status", "check"]);

/** Permissions are narrower than the set of non-mutating actions. */
export const READ_ONLY = new Set([...SUBAGENT_ACTIONS, "check-plan"]);

/**
 * the refusal of a subagent's `state_update`
 * @param what the document the call writes, as a kind or a path
 * @returns the reply's wording
 */
export function subagentWriteRefusal(what: string): string {
  return `only the main agent writes ${what}; return the result to the main agent`;
}

/**
 * the refusal of a subagent's writing `state_stream` action
 * @param action the action
 * @returns the reply's wording
 */
export function subagentStreamRefusal(action: string): string {
  if (action === "check-plan") return "only the main agent may preview a plan";
  return `'${action}' writes state, which only the main agent's session may do; return the result to the main agent`;
}
