/** the headings `directions/plan.md` fixes, in its order; the heading text after any emoji prefix names the section */
export const HEADINGS = ["goal", "context", "requirements", "boundary", "out of scope", "working environment", "tasks", "direction"] as const;

/** a heading `directions/plan.md` fixes */
export type PlanHeading = (typeof HEADINGS)[number];

/** the headings every approved plan carries; Working environment is presentation metadata the saved projections omit */
export const REQUIRED: readonly PlanHeading[] = HEADINGS.filter((heading) => heading !== "working environment");

/**
 * reads a line as a section heading; a level-one title opens the plan itself, so only levels two and three open sections
 * @param line one line outside code fences
 * @returns the section it opens, naming the canonical heading when it is one, or undefined when the line opens no section
 */
export function sectionHeading(line: string): { readonly name: PlanHeading | undefined } | undefined {
  const heading = /^#{2,3}\s+(.+?)\s*$/.exec(line);

  if (heading === null) return undefined;

  const name = (heading[1] as string).replace(/^[^\p{L}\p{N}]+/u, "").trim().toLowerCase();

  return { name: HEADINGS.find((candidate) => candidate === name) };
}

/**
 * tells whether a line opens or closes a code fence, inside which headings do not count
 * @param line one line
 * @returns true when it is a fence
 */
export function isFence(line: string): boolean {
  return /^\s*(```|~~~)/.test(line);
}
