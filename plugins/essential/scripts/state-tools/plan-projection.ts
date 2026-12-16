import { decodeDocument, encodeDocument } from "../state-codec.ts";
import { checkpointOf, headingTitle, HEADINGS, isFence, placesSubheading, REQUIRED, sectionHeading } from "./plan-headings.ts";

import type { DocumentInput } from "../state-codec.ts";
import type { PlanHeading } from "./plan-headings.ts";

/** the task states a plan row may introduce; any other needs evidence or a reason only execution can supply */
const NEW_TASK_STATES = new Set(["planned", "working"]);

/** what the builder needs: the approved plan and the stream's current documents */
export interface ProjectionInput {
  readonly workId: string;
  /** the approved plan, exactly as approved */
  readonly plan: string;
  /** the stream's current `goal.mdcx`, absent for a first approval */
  readonly goal: string | undefined;
  /** the stream's current `state.mdcx` */
  readonly state: string;
  /** the stream's current `plan.mdcx`, absent for a first approval */
  readonly remainder: string | undefined;
  /** the stream's other documents that may cite a criterion or scope id: decisions, reviews, and journal segments, each with its path under the stream */
  readonly citations?: readonly { readonly path: string; readonly text: string }[];
  /** the instant the build stamps on what changed, as ISO-8601 UTC without milliseconds */
  readonly now: string;
}

/** the three projections, or every heading, task, or document problem that stopped the build, each one a repair the agent can make */
export type ProjectionOutcome =
  | {
      readonly status: "built";
      readonly goal: string;
      readonly state: string;
      readonly remainder: string;
      /** what the build did, one line each, for the reply */
      readonly notes: readonly string[];
    }
  | { readonly status: "refused"; readonly findings: readonly string[] };

/** one block of a decoded document, loosely typed so the builder can reuse blocks it does not change */
type Block = { readonly prose: string } | { readonly type: string; readonly ref: string; readonly attributes: Readonly<Record<string, unknown>>; readonly body?: string };

/** a section of the plan: its canonical heading, or undefined for text before the first heading and under headings the plan direction does not name */
interface Section {
  readonly name: PlanHeading | undefined;
  readonly heading: string | undefined;
  readonly lines: string[];
}

/** one task row of the plan's table */
interface TaskRow {
  readonly ref: string;
  readonly summary: string;
  readonly status: string;
  readonly role: string;
  readonly agent: string | undefined;
  readonly model: string | undefined;
  readonly effort: string | undefined;
  readonly review: readonly string[];
  readonly checkpoint: string | undefined;
}

/**
 * splits the approved plan by the plan direction's canonical headings and builds `goal.mdcx`, `state.mdcx`, and `plan.mdcx` through the codec
 * @param input the plan and the stream's current documents
 * @returns the three documents, or every heading and task problem found; the goal's citation findings arrive once these are fixed, and the helper's codec and size findings once the set builds
 */
export function buildProjections(input: ProjectionInput): ProjectionOutcome {
  const sections = split(input.plan);
  const named = new Map(sections.filter((section) => section.name !== undefined).map((section) => [section.name as string, section]));
  const text = (name: string): string => bodyOf(named.get(name));
  const existing = decodeDocument(input.state, "stream", `works/${input.workId}/state.mdcx`);

  if (existing.status !== "decoded") return { status: "refused", findings: [`works/${input.workId}/state.mdcx does not parse, so the plan cannot be merged into it; run check`] };

  const blocks = existing.document.blocks as readonly Block[];
  // a plan without its Tasks heading already has that finding, so its missing table is not reported again
  const { rows, findings: rowFindings } = named.has("tasks") ? taskRows(text("tasks")) : { rows: [], findings: [] };
  const findings = [...headingFindings(sections), ...rowFindings, ...statusFindings(blocks, rows)];

  if (findings.length > 0) return { status: "refused", findings };

  const goal = buildGoal(input, titleOf(blocks, input.workId), text, text("working environment"));

  if (typeof goal === "string") return { status: "refused", findings: [goal] };

  const state = buildState(input, existing.document.attributes as unknown as Readonly<Record<string, unknown>>, blocks, text("context"), rows);
  const rest = sections.filter((section) => section.name === "direction" || (section.name === undefined && bodyOf(section) !== ""));
  const remainder = buildRemainder(input, rest);

  return {
    status: "built",
    goal: goal.text,
    state: state.text,
    remainder,
    notes: [...goal.notes, ...state.notes, `plan.mdcx · ${rest.length} section(s) from the Direction on`],
  };
}

/**
 * splits a plan at its level-two and level-three headings; a heading inside a code fence stays in the open section, and a subheading the plan direction places inside the last canonical section, such as a Tasks checkpoint, returns to that section's body even after another heading
 * @param plan the plan
 * @returns the sections in document order
 */
function split(plan: string): Section[] {
  let current: Section = { name: undefined, heading: undefined, lines: [] };
  let canonical: Section | undefined;
  const sections: Section[] = [current];
  let fenced = false;

  for (const line of plan.split("\n")) {
    if (isFence(line)) fenced = !fenced;

    const heading = fenced ? undefined : sectionHeading(line);

    if (heading !== undefined && heading.name === undefined && canonical?.name !== undefined && placesSubheading(canonical.name, heading.title)) {
      current = canonical;
    } else if (heading !== undefined) {
      current = { name: heading.name, heading: line.trim(), lines: [] };
      sections.push(current);
      canonical = heading.name === undefined ? canonical : current;
      continue;
    }

    current.lines.push(line);
  }

  return sections;
}

/**
 * checks the canonical headings are all present, once, and in the plan direction's order
 * @param sections the plan's sections
 * @returns each heading problem, empty when there is none
 */
function headingFindings(sections: readonly Section[]): string[] {
  const found = sections.flatMap((section) => (section.name === undefined ? [] : [section.name]));
  const missing = REQUIRED.filter((heading) => !found.includes(heading)).map((heading) => `the plan has no '${title(heading)}' heading; essential:directions/plan.md requires it, so add the section`);
  const doubled = HEADINGS.filter((heading) => found.filter((name) => name === heading).length > 1).map((heading) => `the plan has the '${title(heading)}' heading twice`);
  const order = found.map((name) => HEADINGS.indexOf(name));
  const misplaced = order.findIndex((position, index) => index > 0 && position < (order[index - 1] as number));
  const ordered = misplaced === -1 ? [] : [`the '${title(found[misplaced] as string)}' heading is out of order; essential:directions/plan.md fixes it as ${HEADINGS.map(title).join(", ")}`];

  return [...missing, ...doubled, ...ordered];
}

/**
 * checks each task row the registry does not hold yet starts in a state a plan may introduce
 * @param blocks the stream's blocks
 * @param rows the plan's task rows
 * @returns each new row whose status only execution can record
 */
function statusFindings(blocks: readonly Block[], rows: readonly TaskRow[]): string[] {
  const known = new Set(blocks.flatMap((block) => ("type" in block && block.type === "task" ? [block.ref] : [])));

  return rows.filter((row) => !known.has(row.ref) && !NEW_TASK_STATES.has(row.status)).map((row) => `${row.ref} is new and marked '${row.status}', but only execution can record that; list it as planned or working`);
}

/**
 * capitalizes a heading for a message
 * @param heading the canonical lowercase heading
 * @returns the heading as the plan direction writes it
 */
function title(heading: string): string {
  return `${heading.charAt(0).toUpperCase()}${heading.slice(1)}`;
}

/**
 * the text under a section's heading
 * @param section the section, if any
 * @returns its body with surrounding blank lines trimmed
 */
function bodyOf(section: Section | undefined): string {
  return section === undefined ? "" : section.lines.join("\n").trim();
}

/**
 * reads the task rows of the plan's Tasks section, with each row's checkpoint from the heading above its table
 * @param tasks the Tasks section's text
 * @returns the rows it could take, and why each other row, or the section, cannot be taken
 */
function taskRows(tasks: string): { readonly rows: TaskRow[]; readonly findings: string[] } {
  const rows: TaskRow[] = [];
  const findings: string[] = [];
  let checkpoint: string | undefined;
  let columns: string[] | undefined;
  let legend = false;

  for (const line of tasks.split("\n")) {
    const heading = /^#{3,6}\s+(.+?)\s*$/.exec(line);

    if (heading !== null) {
      const name = headingTitle(heading[1] as string);

      legend = /^declare reviews/i.test(name);
      checkpoint = checkpointOf(name) ?? checkpoint;
      columns = undefined;
      continue;
    }

    if (legend || !line.trim().startsWith("|")) {
      columns = line.trim().startsWith("|") ? columns : undefined;
      continue;
    }

    const cells = line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((cell) => cell.trim().replaceAll("`", ""));

    if (cells.every((cell) => /^:?-{2,}:?$/.test(cell))) continue;

    if (columns === undefined) {
      const header = cells.map((cell) => cell.toLowerCase());

      columns = header.includes("id") && header.includes("delivery role") ? header : [];
      continue;
    }

    if (columns.length === 0) continue;

    const cell = (name: string): string | undefined => {
      const value = cells[columns?.indexOf(name) ?? -1];

      return value === undefined || value === "" || /^[—–-]+$/.test(value) ? undefined : value;
    };
    const id = cell("id") ?? "";
    const ref = /^task-([A-Z]{3}(?:0[1-9]|[1-9][0-9])?)$/.exec(id)?.[0] ?? (/^[A-Z]{3}(?:0[1-9]|[1-9][0-9])?$/.test(id) ? `task-${id}` : undefined);

    if (ref === undefined) {
      findings.push(`the task id '${id}' is not a task ID such as ENG05; give each Tasks row a stable ID`);
      continue;
    }

    if (rows.some((row) => row.ref === ref)) {
      findings.push(`${ref} appears twice in the Tasks tables`);
      continue;
    }

    const role = cell("delivery role");

    if (role === undefined || /^(unassigned|tbd|unknown|none|n\/a)$/i.test(role)) {
      findings.push(`${ref} has no owner: the Delivery role column is empty, and ownership is never guessed; name the role the approved plan gives it`);
      continue;
    }

    rows.push({
      ref,
      summary: cell("description") ?? ref,
      status: (cell("status") ?? "planned").replace(/^[^\p{L}]+/u, "").toLowerCase(),
      role,
      agent: cell("agent"),
      model: cell("model"),
      effort: cell("effort"),
      review: (cell("review") ?? "").split(/[\s,]+/).filter((code) => code !== "" && !/^(none|n\/a)$/i.test(code)),
      checkpoint,
    });
  }

  return { rows, findings: rows.length === 0 && findings.length === 0 ? ["the Tasks section has no task table with a Delivery role column"] : findings };
}

/**
 * the stream's title, from its first level-one heading
 * @param blocks the stream's blocks
 * @param workId the fallback
 * @returns the title
 */
function titleOf(blocks: readonly Block[], workId: string): string {
  for (const block of blocks) {
    const heading = "prose" in block ? /^#\s+(.+)$/m.exec(block.prose) : null;

    if (heading !== null) return (heading[1] as string).trim();
  }

  return workId;
}

/**
 * the top-level list items of a section, or its whole text as one item when it lists none
 * @param section the section's text
 * @returns each item on one line; empty for `None`
 */
function itemsOf(section: string): string[] {
  const items: string[] = [];

  for (const line of section.split("\n")) {
    const bullet = /^(?:[-*]|\d+[.)])\s+(.*)$/.exec(line);

    if (bullet !== null) items.push((bullet[1] as string).trim());
    else if (items.length > 0 && /^\s+\S/.test(line)) items[items.length - 1] += ` ${line.trim()}`;
  }

  const items2 = items.length > 0 ? items : [section.replace(/\s+/g, " ").trim()];

  return items2.filter((item) => item !== "" && !/^none\b/i.test(item));
}

/**
 * builds `goal.mdcx`: Goal, Requirements, Boundary, and Out of Scope, keeping the references of every item the plan carries over
 * @param input the build input
 * @param heading the stream's title
 * @param text reads a canonical section
 * @param environment the Working environment section, which anchors a new charter
 * @returns the document and what changed, or why it cannot be built
 */
function buildGoal(input: ProjectionInput, heading: string, text: (name: string) => string, environment: string): { readonly text: string; readonly notes: string[] } | string {
  const current = input.goal === undefined ? undefined : decodeDocument(input.goal, "charter", `works/${input.workId}/goal.mdcx`);

  if (current !== undefined && current.status !== "decoded") return `works/${input.workId}/goal.mdcx does not parse; repair it before approving a plan`;

  const kept = current === undefined ? [] : (current.document.blocks as readonly Block[]);
  const attributes = current === undefined ? newCharter(input, environment) : (current.document.attributes as unknown as Readonly<Record<string, unknown>>);

  if (typeof attributes === "string") return attributes;

  const keep = (type: string): Extract<Block, { type: string }>[] => kept.filter((block): block is Extract<Block, { type: string }> => "type" in block && block.type === type);
  /**
   * binds each item of a section to the entry it carries over, then names the rest above every ordinal ever held. An id is never reassigned to unrelated text: an item ending in `(<id>)` keeps that id, identical text keeps its entry, an edited item takes the entry at its position only when nothing cites that entry, and a cited entry whose text changed without the marker refuses the approval. A new item takes an ordinal above the highest one the charter holds or any document cites, so a retired id is not reissued while something still cites it.
   * @param existing the section's entries in the charter now
   * @param items the section's items in the plan, a keep marker included
   * @param prefix the ref prefix, such as `sc-`
   * @returns the entry, the ref, and the text without its marker for each item, in order, or why the plan cannot be bound
   */
  const bind = (existing: readonly Extract<Block, { type: string }>[], items: readonly string[], prefix: string): { readonly old: Extract<Block, { type: string }> | undefined; readonly ref: string; readonly body: string }[] | string => {
    const marker = new RegExp(`\\s*\\((${prefix}\\d+)\\)\\s*$`);
    const bodies = items.map((item) => item.replace(marker, "").trim());
    const taken = new Set<number>();
    const bound: (number | undefined)[] = bodies.map(() => undefined);
    let refusal: string | undefined;
    const sources = [{ path: "state.mdcx", text: input.state }, { path: "plan.mdcx", text: input.remainder ?? "" }, ...(input.citations ?? [])];
    const citersOf = (ref: string): string[] => sources.flatMap(({ path, text }) => {
      const count = text.match(new RegExp(`\\b${ref}\\b`, "g"))?.length ?? 0;

      return count === 0 ? [] : [`${path} (${count})`];
    });

    for (const [index, item] of items.entries()) {
      const ref = marker.exec(item)?.[1];

      if (ref === undefined) continue;

      const at = existing.findIndex((entry, position) => !taken.has(position) && entry.ref === ref);

      if (at === -1) return `${ref} is marked to be kept but the charter holds no unclaimed entry with that id; remove the marker or name an id the charter holds`;

      taken.add(at);
      bound[index] = at;
    }

    bodies.forEach((body, index) => {
      if (bound[index] !== undefined) return;

      const at = existing.findIndex((entry, position) => !taken.has(position) && entry.body?.trim() === body);

      if (at !== -1) {
        taken.add(at);
        bound[index] = at;
      }
    });

    if (bodies.length === existing.length) {
      bodies.forEach((_, index) => {
        if (bound[index] === undefined && !taken.has(index)) {
          const entry = existing[index] as { ref: string };
          const citers = citersOf(entry.ref);

          if (citers.length > 0) {
            refusal ??= `${entry.ref} is cited by ${citers.join(", ")} and its text changed; add (${entry.ref}) at the end of the item if it is the same ${prefix === "sc-" ? "requirement" : "entry"}, or drop ${entry.ref} from what cites it with state_update before approving the new one`;

            return;
          }

          taken.add(index);
          bound[index] = index;
        }
      });
    }

    if (refusal !== undefined) return refusal;

    const pattern = new RegExp(`\\b${prefix}\\d+\\b`, "g");
    const cited = [...existing.map((entry) => entry.ref), ...sources.flatMap(({ text }) => text.match(pattern) ?? [])];
    let top = cited.reduce((most, ref) => Math.max(most, Number(ref.slice(prefix.length)) || 0), 0);

    return bodies.map((body, index) => {
      const at = bound[index];

      return at === undefined ? { old: undefined, ref: `${prefix}${(top += 1)}`, body } : { old: existing[at], ref: (existing[at] as { ref: string }).ref, body };
    });
  };
  const blocks: Block[] = [
    { prose: `# ${titleOfCharter(kept) ?? heading}` },
    { type: "preamble", ref: keep("preamble")[0]?.ref ?? "preamble-goal", attributes: {}, body: text("goal") },
    { prose: "## Success criteria" },
  ];

  const requirements = itemsOf(text("requirements"));

  const criteria = bind(keep("criterion"), requirements, "sc-");

  if (typeof criteria === "string") return criteria;

  for (const { old, ref, body } of criteria) blocks.push({ type: "criterion", ref, attributes: old?.attributes ?? { expectedEvidence: body }, body });

  blocks.push({ prose: "## Scope" });

  for (const [disposition, section] of [["in", text("boundary")], ["out", text("out of scope")]] as const) {
    const items = itemsOf(section);

    const bound = bind(keep("scope").filter((block) => block.attributes.disposition === disposition), items, `scope-${disposition}-`);

    if (typeof bound === "string") return bound;

    for (const { old, ref, body } of bound) blocks.push({ type: "scope", ref, attributes: { ...old?.attributes, disposition }, body });
  }

  const built = encodeDocument("charter", { attributes: attributes as never, blocks: blocks as unknown as DocumentInput<"charter">["blocks"] });
  const criterionCount = blocks.filter((block) => "type" in block && block.type === "criterion").length;
  const scoped = blocks.filter((block) => "type" in block && block.type === "scope").length;
  const unchanged = input.goal !== undefined && built === input.goal;

  return { text: built, notes: [`goal.mdcx · ${current === undefined ? "created" : unchanged ? "unchanged" : "rebuilt"} with ${criterionCount} criteria and ${scoped} scope entries`] };
}

/**
 * the first level-one heading a charter keeps
 * @param blocks the charter's blocks
 * @returns the title, or undefined
 */
function titleOfCharter(blocks: readonly Block[]): string | undefined {
  const first = blocks.find((block): block is { readonly prose: string } => "prose" in block && /^#\s/m.test(block.prose));

  return first === undefined ? undefined : /^#\s+(.+)$/m.exec(first.prose)?.[1]?.trim();
}

/**
 * the front matter of a first charter: the plan names no specification, and its Working environment names the workspace anchor
 * @param input the build input
 * @param environment the Working environment section
 * @returns the attributes, or why the charter cannot be started
 */
function newCharter(input: ProjectionInput, environment: string): Readonly<Record<string, unknown>> | string {
  const locator = /(\/[^\s`'"),;]+)/.exec(environment)?.[1];
  const kind = /\bjj\b/i.test(environment) ? "jj" : /\bgit\b|worktree/i.test(environment) ? "git" : undefined;

  if (locator === undefined || kind === undefined) {
    return "a first approval starts the charter, which needs a workspace anchor: name the absolute working directory and its version control (jj or git) under Working environment";
  }

  return {
    schema: "essential.state/v1",
    workId: input.workId,
    revision: 1,
    created: input.now,
    specification: { sourceKind: "none", verificationStatus: "not-applicable" },
    anchors: [{ kind, locator, revisionSemantics: kind === "jj" ? "Change ids" : "Commit SHAs" }],
  };
}

/**
 * builds `state.mdcx`: the Context as its preamble and the task rows merged into the registry; ids, evidence, status, and every other node stay as the stream recorded them
 * @param input the build input
 * @param attributes the stream's front matter
 * @param blocks the stream's blocks
 * @param context the plan's Context
 * @param rows the plan's task rows
 * @returns the document and what changed
 */
function buildState(input: ProjectionInput, attributes: Readonly<Record<string, unknown>>, blocks: readonly Block[], context: string, rows: readonly TaskRow[]): { readonly text: string; readonly notes: string[] } {
  const merged: Block[] = [...blocks];
  let added = 0;
  let updated = 0;

  const preamble = merged.findIndex((block) => "type" in block && block.type === "preamble");

  if (preamble === -1) merged.splice(1, 0, { type: "preamble", ref: "preamble-summary", attributes: {}, body: context });
  else merged[preamble] = { ...(merged[preamble] as Extract<Block, { type: string }>), body: context };

  for (const row of rows) {
    const at = merged.findIndex((block) => "type" in block && block.type === "task" && block.ref === row.ref);
    const planned = row.model === undefined || row.effort === undefined || /^unavailable/i.test(row.model) || /^unavailable/i.test(row.effort) ? undefined : { model: row.model, effort: row.effort };
    const owner = {
      role: row.role,
      ...(row.agent === undefined ? {} : { agent: row.agent }),
      ...(planned === undefined ? {} : { planned }),
      ...(row.checkpoint === undefined ? {} : { checkpoint: row.checkpoint }),
      ...(row.review.length === 0 ? {} : { review: row.review }),
    };

    if (at !== -1) {
      const old = merged[at] as Extract<Block, { type: string }>;

      merged[at] = { ...old, attributes: { ...old.attributes, summary: row.summary, owner: { ...(old.attributes.owner as Record<string, unknown>), ...owner } }, body: old.body === undefined || old.body.trim() === String(old.attributes.summary ?? "").trim() ? row.summary : old.body };
      updated += 1;
      continue;
    }

    const last = merged.map((block, index) => ("type" in block && block.type === "task" ? index : -1)).reduce((most, index) => Math.max(most, index), -1);
    const entry: Block = { type: "task", ref: row.ref, attributes: { status: row.status, summary: row.summary, targets: [], dependsOn: [], required: true, acceptance: [], owner }, body: row.summary };

    if (last === -1) merged.push({ prose: "## Tasks" }, entry);
    else merged.splice(last + 1, 0, entry);

    added += 1;
  }

  const build = (front: Readonly<Record<string, unknown>>): string => encodeDocument("stream", { attributes: front as never, blocks: merged as unknown as DocumentInput<"stream">["blocks"] });
  const asIs = build(attributes);

  if (asIs === input.state) return { text: asIs, notes: ["state.mdcx · unchanged"] };

  const stateRevision = Number(attributes.stateRevision) + 1;
  const planRevision = Number(attributes.planRevision) + 1;

  return {
    text: build({ ...attributes, stateRevision, planRevision, updated: input.now }),
    notes: [`state.mdcx · ${added} task(s) added, ${updated} updated; stateRevision ${stateRevision}, planRevision ${planRevision}`],
  };
}

/**
 * builds `plan.mdcx`: the Direction and every section the plan direction does not name, with the Working environment left out
 * @param input the build input
 * @param rest the sections that stay with the plan
 * @returns the document
 */
function buildRemainder(input: ProjectionInput, rest: readonly Section[]): string {
  const current = input.remainder === undefined ? undefined : decodeDocument(input.remainder, "plan", `works/${input.workId}/plan.mdcx`);
  const attributes = current?.status === "decoded" ? (current.document.attributes as unknown as Readonly<Record<string, unknown>>) : { schema: "essential.state/v1", workId: input.workId };
  const body = rest.map((section) => [section.heading, ...section.lines].filter((line): line is string => line !== undefined).join("\n").trim()).filter((text) => text !== "").join("\n\n");
  const ref = current?.status === "decoded" ? ((current.document.blocks as readonly Block[]).find((block) => "type" in block) as { readonly ref: string } | undefined)?.ref : undefined;

  return encodeDocument("plan", {
    attributes: attributes as never,
    blocks: [{ prose: "# Plan" }, { type: "preamble", ref: ref ?? "preamble-remainder", attributes: {}, body }] as unknown as DocumentInput<"plan">["blocks"],
  });
}
