/** the headings `directions/plan.md` fixes, in its order; the heading text after any emoji prefix names the section */
export const HEADINGS = ["goal", "context", "requirements", "boundary", "out of scope", "working environment", "tasks", "direction"] as const;

/** a heading `directions/plan.md` fixes */
export type PlanHeading = (typeof HEADINGS)[number];

/** the headings every approved plan carries; Working environment is presentation metadata the saved projections omit */
export const REQUIRED: readonly PlanHeading[] = HEADINGS.filter((heading) => heading !== "working environment");

/** the checkpoints `directions/plan.md` groups task rows under, each a heading over its own table inside Tasks */
const CHECKPOINTS = ["EXPLORE", "IMPLEMENTATION", "REVIEW", "FOLLOWUP"] as const;

/** the subheadings `directions/plan.md` places inside a canonical section, by that section */
const SUBHEADINGS: Readonly<Partial<Record<PlanHeading, (title: string) => boolean>>> = {
  requirements: (title) => title.toLowerCase() === "expected delivery",
  tasks: (title) => checkpointOf(title) !== undefined,
};

/**
 * reads a line as a section heading; a level-one title opens the plan itself, so only levels two and three open sections
 * @param line one line outside code fences
 * @returns the heading's text without its emoji prefix and the canonical heading it names, if any, or undefined when the line is no level-two or level-three heading
 */
export function sectionHeading(line: string): { readonly name: PlanHeading | undefined; readonly title: string } | undefined {
  const heading = /^#{2,3}\s+(.+?)\s*$/.exec(line);

  if (heading === null) return undefined;

  const title = headingTitle(heading[1] as string);

  return { name: HEADINGS.find((candidate) => candidate === title.toLowerCase()), title };
}

/**
 * tells whether the plan direction places a subheading inside a canonical section, such as a checkpoint inside Tasks
 * @param section the canonical section
 * @param title the subheading's text without its emoji prefix
 * @returns true when the subheading belongs to the section's body
 */
export function placesSubheading(section: PlanHeading, title: string): boolean {
  return SUBHEADINGS[section]?.(title) === true;
}

/**
 * names the checkpoint a Tasks subheading opens: the checkpoint's whole name, alone or followed by punctuation such as `Review — after GEN`
 * @param title the heading's text without its emoji prefix
 * @returns the checkpoint, or undefined when the heading names none
 */
export function checkpointOf(title: string): (typeof CHECKPOINTS)[number] | undefined {
  return CHECKPOINTS.find((candidate) => new RegExp(`^${candidate}(?:\\s*[^\\p{L}\\p{N}\\s].*)?$`, "iu").test(title));
}

/**
 * the text of a heading without its emoji or other symbol prefix
 * @param text what follows the heading's hashes
 * @returns the trimmed text
 */
export function headingTitle(text: string): string {
  return text.replace(/^[^\p{L}\p{N}]+/u, "").trim();
}

/**
 * tells whether a line opens or closes a code fence, inside which headings do not count
 * @param line one line
 * @returns true when it is a fence
 */
export function isFence(line: string): boolean {
  return /^\s*(```|~~~)/.test(line);
}
