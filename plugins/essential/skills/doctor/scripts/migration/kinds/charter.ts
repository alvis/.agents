/**
 * the charter migration (option E): `works/<id>/goal.md` becomes `goal.mdcx`
 * with its criteria, scope, and prose; the legacy approval words (`Charter:
 * approved…`/`confirmed`, `Approved:`/`Confirmed:` lines) become one legacy
 * approval node for the stream's `approvals.mdcx`, linked to the `unrecorded`
 * actor because no legacy charter names a verifiable approver. A charter whose
 * header or provenance the schema refuses yields history only: the header as
 * an unverified charter node, its criteria, scope, and prose in their own
 * types. A lane charter whose provenance defers to its coordinator's takes the
 * coordinator's provenance, so the decision on it is made once.
 */

import { existsSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";

import { entitiesOf } from "../../../../../scripts/state-codec.ts";
import { STATE_DOCUMENTS } from "../../../../../scripts/state-model.ts";
import { HistoryBuilder } from "../history.ts";
import { readLegacyMarkdown, toLegacyDocument } from "../legacy-markdown.ts";
import {
  actorLink,
  Coverage,
  headingSlug,
  notMarkdown,
  rootOrigin,
  sectionText,
  UNRECORDED,
  UNRECORDED_ACTOR,
} from "./coverage.ts";

import type { EntityBlockInput, ProseBlock } from "../../../../../scripts/state-codec.ts";
import type {
  ApprovalOutput,
  Conversion,
  ConvertContext,
  KindMigration,
  LegacyDocument,
  ParityFacts,
  Residue,
  SideOutputs,
} from "../contract.ts";
import type { Span } from "../history.ts";
import type { LegacyMarkdown, ListItem, MetadataEntry, Section, Table } from "../legacy-markdown.ts";

type CharterBlock = ProseBlock | EntityBlockInput<"charter">;

const ROOT_SCHEMA = STATE_DOCUMENTS.charter.nodes["state:charter"].attributes;
const ANCHOR_KINDS = new Set(["git", "jj", "media-project", "asset-store", "requirements-authority"]);

/** header keys that link to sibling documents the layout recomputes */
const RECOMPUTED_KEYS = new Set(["state", "plan", "coordinator"]);

/** a `Key: value` bullet, bold keys allowed */
const KEY_VALUE = /^\**([A-Za-z][^:*]*?)\**:\**\s*([\s\S]*)$/;

/** the leading instant of a header value */
const LEADING_INSTANT = /^`?(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z)`?/;

/** a value that means "nothing recorded" */
const NOTHING = /^(?:none|not applicable|n\/a|—|-)\.?$/i;

/** a scope bullet label and the disposition it declares */
const SCOPE_LABELS: Readonly<Record<string, "in" | "out">> = {
  "in scope": "in",
  inside: "in",
  "non-goals": "out",
  "out of scope": "out",
  outside: "out",
};

/** what the header and the provenance section map to */
interface Mapped {
  readonly attributes: Record<string, unknown>;
  readonly original: Record<string, string>;
  /** lines the mapping placed */
  readonly lines: number[];
  /** the coordinator's provenance section a lane defers to, which an unmet specification keeps as its text */
  readonly inheritedText?: string;
  /** attributes the schema would accept but the state root contradicts, with why */
  readonly refused: readonly { name: string; detail: string }[];
}

/**
 * strips code spans and surrounding whitespace from a value
 * @param value Markdown value
 * @returns the plain value
 */
function plain(value: string): string {
  return value.replace(/`/g, "").trim();
}

/**
 * every `Key: value` bullet of a section's top-level lists
 * @param markdown the read file
 * @param section the section
 * @returns the entries with their line
 */
function sectionEntries(
  markdown: LegacyMarkdown,
  section: Section,
): { key: string; value: string; item: ListItem }[] {
  return markdown.lists
    .filter((list) => list.range.start > section.line && list.range.end <= section.range.end)
    .flatMap((list) => list.items)
    .flatMap((item) => {
      const match = KEY_VALUE.exec(item.raw);

      return match ? [{ key: match[1]!.trim(), value: match[2]!.trim(), item }] : [];
    });
}

/**
 * maps legacy provenance words onto the schema's vocabulary, as the user decided on the probe board
 * (Q3, Q5–Q8); the caller keeps every changed word in `origin.original`
 * @param sourceKind legacy source kind word
 * @param status legacy verification status word
 * @returns the words the schema knows, or the legacy words when no decision covers them
 */
function mapProvenanceWords(sourceKind: string, status: string): { sourceKind: string; verificationStatus: string } {
  // Q5, Q7: a conversation or an unconfirmed Notion page is no canonical source yet
  if ((sourceKind === "conversation" || sourceKind === "notion") && status === "pending")
    return { sourceKind: "pending", verificationStatus: "pending" };

  // Q8: a confirmation that no specification exists is the not-applicable state
  if (sourceKind === "none" && status === "confirmed") return { sourceKind, verificationStatus: "not-applicable" };

  // Q3: an external source someone read against its base is verified
  if (sourceKind === "external" && status === "read") return { sourceKind, verificationStatus: "verified" };

  // Q6: a local document is a repository source
  return { sourceKind: sourceKind === "local" ? "repo" : sourceKind, verificationStatus: status };
}

/**
 * maps the specification provenance bullets onto `SpecificationProvenance`, as written
 * @param entries the section's `Key: value` bullets
 * @returns the provenance (the schema judges it) and the legacy values it changed
 */
function provenanceOf(entries: ReturnType<typeof sectionEntries>): Pick<Mapped, "original" | "lines"> & {
  specification: Record<string, unknown>;
} {
  const value = (key: string) => entries.find((entry) => entry.key.toLowerCase() === key);
  const original: Record<string, string> = {};
  const word = (text = "") => /^[a-z-]+/i.exec(plain(text))?.[0] ?? plain(text);
  const legacyKind = word(value("source kind")?.value);
  const legacyStatus = word(value("last verification status")?.value);
  const { sourceKind, verificationStatus: status } = mapProvenanceWords(legacyKind, legacyStatus);
  const specification: Record<string, unknown> = { sourceKind, verificationStatus: status };
  const keep = (key: string, name: string) => {
    const entry = value(key);

    if (entry && !NOTHING.test(plain(entry.value))) original[name] = plain(entry.value);
  };

  if (sourceKind === legacyKind && plain(value("source kind")?.value ?? "") !== sourceKind)
    original.sourceKind = plain(value("source kind")!.value);
  if (status === legacyStatus && plain(value("last verification status")?.value ?? "") !== status)
    original.verificationStatus = plain(value("last verification status")!.value);

  if (sourceKind !== legacyKind) original.sourceKind = plain(value("source kind")?.value ?? legacyKind);
  if (status !== legacyStatus) original.verificationStatus = plain(value("last verification status")?.value ?? legacyStatus);

  if (sourceKind === "external" || sourceKind === "inline" || sourceKind === "repo") {
    const canonical = value("canonical specification");
    const base = value("accepted revision/base");
    const stamp = plain(value("last verified at")?.value ?? "");
    const day = /^(\d{4}-\d{2}-\d{2})$/.exec(stamp)?.[1];
    // Q2: a verified source dated only by its day is stored at that day's first instant
    const verifiedAt = LEADING_INSTANT.exec(stamp)?.[1] ?? (day && status === "verified" ? `${day}T00:00:00Z` : undefined);

    if (canonical) {
      // Q3: an external source names one canonical URL, the first the text cites
      const url = sourceKind === "external" ? /https?:\/\/[^\s,)>\]]+/.exec(canonical.value)?.[0] : undefined;

      specification.canonical = url ?? canonical.item.links[0]?.raw ?? plain(canonical.value);
      if (url && url !== plain(canonical.value)) original.canonical = plain(canonical.value);
    }
    if (base) specification.acceptedBase = plain(base.value);
    if (verifiedAt) specification.verifiedAt = verifiedAt;
    keep("last verified at", "verifiedAt");
  } else {
    keep("canonical specification", "canonical");
    keep("accepted revision/base", "acceptedBase");
    keep("last verified at", "verifiedAt");
  }

  // the legacy files never hold a materialization receipt under `artifacts/spec-sync/`, so the words stay as written
  keep("local materialization", "materialization");
  keep("materialization receipt", "materializationReceipt");

  return { specification, original, lines: entries.map(({ item }) => item.range.start) };
}

/**
 * the provenance bullets of the coordinator charter a lane's provenance defers
 * to (`Source kind: \`external\` — the coordinator's provenance applies ([goal.md](../<coordinator>/goal.md#…))`)
 * @param entries the lane's provenance bullets
 * @param document the lane's legacy charter
 * @param context the scope's converter context
 * @returns the coordinator's bullets, path, and section text, or undefined when the lane states its own provenance
 */
function inheritedProvenance(
  entries: ReturnType<typeof sectionEntries>,
  document: LegacyDocument,
  context: ConvertContext,
): { entries: ReturnType<typeof sectionEntries>; path: string; text: string } | undefined {
  const kind = entries.find((entry) => entry.key.toLowerCase() === "source kind");
  const link = kind?.item.links.find((candidate) => /(?:^|\/)goal\.md(?:#|$)/.test(candidate.raw));

  if (!kind || !link || !/provenance applies/i.test(kind.value)) return undefined;

  const path = posix.normalize(posix.join(posix.dirname(document.path), link.raw.replace(/#.*$/, "")));

  if (path === document.path) return undefined;

  let bytes = context.documents.get(path)?.bytes;

  try {
    // a coordinator sits in another scope, so its charter is read from the state root
    bytes ??= new Uint8Array(readFileSync(join(context.stateRoot, path)));
  } catch {
    return undefined;
  }

  const markdown = readLegacyMarkdown(toLegacyDocument(path, bytes));
  const section = markdown.sections.find((candidate) => /^specification provenance/i.test(candidate.title));

  return section ? { entries: sectionEntries(markdown, section), path, text: sectionText(markdown, section) } : undefined;
}

/**
 * maps one anchor bullet `kind: \`k\` · locator: \`l\` · revision semantics: s[ · …]`
 * @param item the bullet
 * @returns the anchor and what it left out, or undefined when the bullet is no valid anchor
 */
function anchorOf(item: ListItem): { anchor: Record<string, string>; rest?: string } | undefined {
  const labelled = labelledAnchorOf(item);

  if (labelled) return labelled;

  const parts = item.raw.split(/\s+·\s+/).map((part) => part.trim());
  const field = (name: string) =>
    parts.find((part) => part.toLowerCase().startsWith(`${name}:`))?.slice(name.length + 1).trim();
  // a kind written as a code span followed by prose (`jj` workspace) keeps the prose in origin.original
  const [, kind, qualifier = ""] = /^`([^`]+)`(.*)$/.exec(field("kind") ?? "") ?? [];
  const locator = field("locator");
  const semantics = field("revision semantics");

  if (!kind || !ANCHOR_KINDS.has(kind) || !locator || !semantics) return undefined;

  const rest = [
    ...(qualifier.trim() ? [`kind: ${field("kind")}`] : []),
    ...parts.filter((part) => !/^(?:kind|locator|revision semantics):/i.test(part)),
  ].join(" · ");

  return { anchor: { kind, locator: plain(locator), revisionSemantics: semantics }, ...(rest && { rest }) };
}

/**
 * maps one labelled prose anchor bullet `**<label> (<status>):** kind \`k\`, locator \`l\`, … Revision semantics: s.`
 * (lead change 3)
 * @param item the bullet
 * @returns the anchor with the whole bullet kept as its rest, or undefined when the bullet names no kind, locator, and semantics
 */
function labelledAnchorOf(item: ListItem): { anchor: Record<string, string>; rest: string } | undefined {
  if (!/^\*\*[^*]+\*\*/.test(item.raw)) return undefined;

  const kind = /\bkind\s+`([^`]+)`/i.exec(item.raw)?.[1];
  const locator = /\blocator\s+`([^`]+)`/i.exec(item.raw)?.[1];
  const semantics = /\brevision semantics:\s*([^.;\n]+)/i.exec(item.raw)?.[1]?.trim();

  if (!kind || !ANCHOR_KINDS.has(kind) || !locator || !semantics) return undefined;

  return { anchor: { kind, locator, revisionSemantics: semantics }, rest: item.raw };
}

/**
 * the lane Work IDs a coordinator's anchors section names by linking each lane's charter (Q4)
 * @param items the section's bullets
 * @returns the lane ids in the order first linked
 */
function lanesOf(items: readonly ListItem[]): string[] {
  const lanes = items.flatMap((item) =>
    item.links.flatMap((link) => {
      const id = /^\.\.\/([a-z0-9]+(?:-[a-z0-9]+)*)\/goal\.md(?:#.*)?$/.exec(link.raw)?.[1];

      return id ? [id] : [];
    }),
  );

  return [...new Set(lanes)];
}

/**
 * the legacy approval node a charter's approval words yield, if any
 * @param document the legacy charter
 * @param markdown the read charter
 * @param context the scope's converter context
 * @param revision the charter revision as written
 * @returns the approval node and the lines it holds, or undefined when the charter records no approval
 */
function approvalOf(
  document: LegacyDocument,
  markdown: LegacyMarkdown,
  context: ConvertContext,
  revision: string,
): { approval: ApprovalOutput; lines: number[] } | undefined {
  const charter = markdown.metadata.find((entry) => entry.key === "Charter");
  const stamp = markdown.metadata.find((entry) => entry.key === "Approved" || entry.key === "Confirmed");
  const claims = charter !== undefined && /^(?:approved|confirmed)/i.test(plain(charter.value));

  if (!claims && !stamp) return undefined;

  const words = [charter, stamp].flatMap((entry) => (entry ? [`${entry.key}: ${entry.raw}`] : []));
  const recordedAt = stamp ? LEADING_INSTANT.exec(stamp.value)?.[1] : undefined;
  const approver = stamp ? /\bby (.+?)(?:\s+in session\b|\s+\(|;|$)/.exec(stamp.value)?.[1] : undefined;
  const subject = { uri: "goal.md", hash: document.sha256 };
  const approvals = `${context.scope}/approvals.mdcx`;
  const line = (claims ? charter : stamp)!.line;

  return {
    approval: {
      type: "approval",
      ref: `approval-charter-${/^\d+$/.test(revision) ? revision : "legacy"}`,
      attributes: {
        state: "legacy",
        subject,
        approver: actorLink(approvals, UNRECORDED),
        quote: words.join("\n"),
        ...(recordedAt && { recordedAt }),
        origin: {
          source: subject,
          migratedAt: context.plannedAt,
          line,
          ...(approver && { original: { approver } }),
        },
      },
    } as ApprovalOutput,
    lines: [charter, stamp].flatMap((entry) => (entry && (entry === stamp || claims) ? [entry.line] : [])),
  };
}

/** the header mapping's accumulators, which each mapping step extends */
interface HeaderMapping {
  readonly attributes: Record<string, unknown>;
  readonly original: Record<string, string>;
  readonly lines: number[];
  readonly refused: { name: string; detail: string }[];
}

/**
 * maps the header, provenance, and anchors onto the charter root's attributes
 * @param markdown the read charter
 * @param history the charter's history
 * @param coverage line bookkeeping
 * @returns attributes as written (the schema judges them), changed legacy values, and placed lines
 */
function headerOf(
  document: LegacyDocument,
  context: ConvertContext,
  markdown: LegacyMarkdown,
  history: HistoryBuilder,
  coverage: Coverage,
): Mapped {
  const mapping: HeaderMapping = { attributes: { schema: "essential.state/v1" }, original: {}, lines: [], refused: [] };

  for (const entry of markdown.metadata) mapHeaderField(entry, mapping, history, coverage);

  const inheritedText = mapProvenance(document, context, markdown, mapping);

  mapAnchors(context, markdown, mapping);

  return { ...mapping, ...(inheritedText && { inheritedText }) };
}

/**
 * maps one header field onto a charter attribute, keeps it under its old name, or leaves it raw
 * @param entry the header field
 * @param mapping the header mapping's accumulators
 * @param history the charter's history
 * @param coverage line bookkeeping
 */
function mapHeaderField(entry: MetadataEntry, mapping: HeaderMapping, history: HistoryBuilder, coverage: Coverage): void {
  const { attributes, original, lines } = mapping;
  const value = plain(entry.value);

  switch (entry.key.toLowerCase()) {
    case "work id":
      attributes.workId = value;
      lines.push(entry.line);
      break;
    case "charter revision": {
      const match = /^(\d+)/.exec(value);

      attributes.revision = match ? Number(match[1]) : value;
      if (!match || match[0] !== value) original.revision = entry.raw;
      lines.push(entry.line);
      break;
    }
    case "created":
      attributes.created = value;
      lines.push(entry.line);
      break;
    case "charter":
      if (/^reconstructed/i.test(value)) {
        attributes.reconstructed = true;
        lines.push(entry.line);
      } else if (!/^(?:approved|confirmed)/i.test(value)) {
        // `present`/`absent` say whether the file exists, not who approved it
        original.charter = value;
        lines.push(entry.line);
      }
      break;
    case "approved":
    case "confirmed":
      break;
    default:
      // a field with no charter property keeps its value under its old name (lead change 1); navigation is recomputed, and an empty field has no value to keep
      if (!RECOMPUTED_KEYS.has(entry.key.toLowerCase()) && (entry.value || entry.raw).trim()) {
        original[entry.key] = (entry.value || entry.raw).trim();
        lines.push(entry.line);
        break;
      }
      history.raw(
        { start: entry.line, end: entry.line },
        RECOMPUTED_KEYS.has(entry.key.toLowerCase()) ? "recomputed-field" : "unmapped-field",
        `charter header "${entry.key}" has no charter attribute`,
        { intended: "charter", fields: { [entry.key]: entry.value || "(empty)" } },
      );
      coverage.mark(entry.line);
  }
}

/**
 * maps the specification provenance section, following a lane's deferral to its coordinator
 * @param document the legacy `goal.md`
 * @param context the scope's converter context
 * @param markdown the read charter
 * @param mapping the header mapping's accumulators
 * @returns the coordinator's provenance text a lane defers to, when it defers
 */
function mapProvenance(document: LegacyDocument, context: ConvertContext, markdown: LegacyMarkdown, mapping: HeaderMapping): string | undefined {
  const provenance = markdown.sections.find((section) => /^specification provenance/i.test(section.title));

  if (!provenance) return undefined;

  const { attributes, original, lines } = mapping;
  const own = sectionEntries(markdown, provenance);
  const inherited = inheritedProvenance(own, document, context);
  const mapped = provenanceOf(inherited?.entries ?? own);

  attributes.specification = mapped.specification;
  Object.assign(original, mapped.original);
  // the lane's own words stay with the node; the values are the coordinator's
  if (inherited) original.specification = `inherited from ${inherited.path}: ${own.map(({ item }) => plain(item.raw)).join("; ")}`;
  lines.push(provenance.line, ...own.map(({ item }) => item.range.start));

  return inherited?.text;
}

/**
 * maps the workspace anchors section onto anchors, or onto the lanes a coordinator names
 * @param context the scope's converter context
 * @param markdown the read charter
 * @param mapping the header mapping's accumulators
 */
function mapAnchors(context: ConvertContext, markdown: LegacyMarkdown, mapping: HeaderMapping): void {
  const anchors = markdown.sections.find((section) => /^workspace anchors/i.test(section.title));

  if (!anchors) return;

  const { attributes, original, lines, refused } = mapping;
  const items = markdown.lists
    .filter((list) => list.range.start > anchors.line && list.range.end <= anchors.range.end)
    .flatMap((list) => list.items);
  const mapped = items.map((item) => ({ item, anchor: anchorOf(item) }));
  const lanes = mapped.some(({ anchor }) => anchor) ? [] : lanesOf(items);

  if (lanes.length) {
    // Q4: a coordinator names the lanes that own its workspaces; a lane id with no stream in this root is refused
    const missing = lanes.filter(
      (id) => !["works", "archive"].some((folder) => existsSync(join(context.stateRoot, folder, id))),
    );

    attributes.lanes = missing.length ? sectionText(markdown, anchors) : lanes;
    if (missing.length) refused.push({ name: "lanes", detail: `the lanes ${missing.join(", ")} name no works/<id> or archive/<id> of this state root` });
    else original.anchors = sectionText(markdown, anchors);

    for (let line = anchors.line; line <= anchors.range.end; line += 1) lines.push(line);
  } else attributes.anchors = mapped.flatMap(({ anchor }) => (anchor ? [anchor.anchor] : []));
  mapped.forEach(({ item, anchor }, index) => {
    if (anchor?.rest) original[`anchor${index + 1}`] = anchor.rest;

    if (anchor) {
      lines.push(item.range.start);

      for (let line = item.range.start; line <= item.range.end; line += 1) lines.push(line);
    }
  });
  lines.push(anchors.line);
}

/** one typed charter entity and the legacy lines it came from */
interface PlacedBlock {
  readonly block: Extract<CharterBlock, { readonly type: string }>;
  readonly span: Span;
}

/** the body placement's inputs and accumulators, which each placement step extends */
interface BodyPlacement {
  readonly markdown: LegacyMarkdown;
  readonly history: HistoryBuilder;
  readonly coverage: Coverage;
  readonly blocks: PlacedBlock[];
  readonly refs: Set<string>;
  /** scope entities placed so far of each disposition, which number the next one's ref */
  readonly counters: { in: number; out: number };
}

/**
 * places the charter's sections: criteria, scope, and prose
 * @param markdown the read charter
 * @param history the charter's history
 * @param coverage line bookkeeping
 * @returns the typed entities with their legacy spans
 */
function bodyOf(markdown: LegacyMarkdown, history: HistoryBuilder, coverage: Coverage): PlacedBlock[] {
  const placement: BodyPlacement = { markdown, history, coverage, blocks: [], refs: new Set(), counters: { in: 0, out: 0 } };

  // criteria tables sit under `Success criteria` or `Requirements`, so the header, not the heading, names them
  for (const table of markdown.tables.filter(({ header }) => header[0]?.text === "ID" && header[1]?.text === "Criterion")) placeCriteria(placement, table);

  for (const section of markdown.sections.filter((candidate) => candidate.level === 2)) placeSection(placement, section);

  return placement.blocks;
}

/**
 * places one scope entity and marks its lines
 * @param placement the body placement
 * @param disposition whether the item is in or out of scope
 * @param body the item's Markdown
 * @param span the item's legacy lines
 */
function placeScope(placement: BodyPlacement, disposition: "in" | "out", body: string, span: Span): void {
  placement.counters[disposition] += 1;
  placement.blocks.push({
    block: { type: "scope", ref: `scope-${disposition}-${placement.counters[disposition]}`, attributes: { disposition }, body },
    span,
  });
  placement.coverage.mark(span.start, span.end);
}

/**
 * places each row of a success-criteria table as a criterion, or raw when it has no id or evidence
 * @param placement the body placement
 * @param table the criteria table
 */
function placeCriteria(placement: BodyPlacement, table: Table): void {
  const { history, coverage, blocks, refs } = placement;

  for (const row of table.rows) {
    const id = /^SC-([1-9]\d*)$/.exec(row.cells[0]?.text.trim() ?? "")?.[1];
    const expected = row.cells[2]?.raw.trim();

    if (!id || !expected || refs.has(`sc-${id}`)) {
      history.raw(
        { start: row.line, end: row.line },
        "off-grammar",
        "success-criterion row with no `SC-<n>` id or acceptance evidence",
        { intended: "criterion" },
      );
    } else {
      refs.add(`sc-${id}`);
      blocks.push({
        block: {
          type: "criterion",
          ref: `sc-${id}`,
          attributes: { expectedEvidence: expected },
          body: row.cells[1]?.raw.trim() ?? "",
        },
        span: { start: row.line, end: row.line },
      });
    }
  }
  coverage.mark(table.range.start, table.range.end);
}

/**
 * places one level-two section: its scope items when it is a scope section, then its remaining prose as a preamble
 * @param placement the body placement
 * @param section the section
 */
function placeSection(placement: BodyPlacement, section: Section): void {
  const { markdown, coverage, blocks, refs } = placement;
  const title = section.title.toLowerCase();

  // provenance and anchor lines the header mapped are placed already; what is left falls through to a preamble
  if (/scope|non-goals/.test(title) && !/^(?:specification provenance|workspace anchors)/.test(title)) {
    placeScopeLists(placement, section, /^out of scope/.test(title));
    placeScopeTables(placement, section);
  }

  const body = markdown.lines
    .slice(section.line, section.range.end)
    .filter((_, index) => !coverage.has(section.line + 1 + index))
    .join("\n")
    .trim();

  coverage.mark(section.range.start, section.range.end);

  if (!body) return;

  let ref = `preamble-${headingSlug(section.title)}`;

  for (let suffix = 2; refs.has(ref); suffix += 1) ref = `preamble-${headingSlug(section.title)}-${suffix}`;
  refs.add(ref);
  blocks.push({ block: { type: "preamble", ref, attributes: {}, body }, span: { start: section.line, end: section.range.end } });
}

/**
 * places the labelled items of a scope section's lists
 * @param placement the body placement
 * @param section the scope section
 * @param outOnly whether the section lists only out-of-scope items
 */
function placeScopeLists(placement: BodyPlacement, section: Section, outOnly: boolean): void {
  const { markdown, coverage } = placement;

  for (const list of markdown.lists.filter((candidate) => candidate.range.start > section.line && candidate.range.end <= section.range.end)) {
    // an unlabelled list takes the disposition of the `In scope:` or `Non-goals:` line that leads it
    let leadLine = list.range.start - 1;

    while (leadLine > section.line && markdown.lines[leadLine - 1]!.trim() === "") leadLine -= 1;

    const lead = markdown.lines[leadLine - 1]?.trim() ?? "";
    const led = leadLine > section.line ? SCOPE_LABELS[/^\**([^:*]+?)\**:\**\s*$/.exec(lead)?.[1]?.toLowerCase() ?? ""] : undefined;

    if (led) coverage.mark(leadLine);

    for (const item of list.items) {
      const label = /^\**([^:*]+?)\**:/.exec(item.raw)?.[1]?.toLowerCase();
      const disposition = (label && SCOPE_LABELS[label]) ?? led ?? (outOnly ? "out" : undefined);

      if (disposition) placeScope(placement, disposition, markdown.lines.slice(item.range.start - 1, item.range.end).join("\n").trim(), { start: item.range.start, end: item.range.end });
    }
  }
}

/**
 * places each row of a scope section's `Item` tables as an out-of-scope entity
 * @param placement the body placement
 * @param section the scope section
 */
function placeScopeTables(placement: BodyPlacement, section: Section): void {
  const { markdown, coverage } = placement;

  for (const table of markdown.tables.filter((candidate) => candidate.range.start > section.line && candidate.range.end <= section.range.end)) {
    const columns = table.header.map(({ text }) => text);

    if (columns[0] !== "Item") continue;

    for (const row of table.rows)
      placeScope(placement, "out", columns.map((column, index) => `${column}: ${row.cells[index]?.raw.trim() ?? ""}`).join("\n\n"), { start: row.line, end: row.line });
    coverage.mark(table.range.start, table.range.end);
  }
}

/**
 * converts one legacy charter
 * @param document the legacy `goal.md`
 * @param context the scope's converter context
 * @returns the live charter with its approval and history, or history and approval only
 */
function convert(document: LegacyDocument, context: ConvertContext): Conversion<"charter"> {
  const refused = notMarkdown(document);

  if (refused) return refused;

  const markdown = readLegacyMarkdown(document);
  const workId = /^(?:works|archive)\/([^/]+)\//.exec(document.path)?.[1];
  const history = new HistoryBuilder(document, context, workId);
  const coverage = new Coverage(markdown);
  const header = headerOf(document, context, markdown, history, coverage);
  const legacy = approvalOf(document, markdown, context, String(header.attributes.revision ?? ""));
  const read: CharterRead = {
    document,
    context,
    markdown,
    workId,
    history,
    coverage,
    header,
    title: markdown.sections.find((section) => section.level === 1),
    sides: legacy ? { approvals: [legacy.approval], actors: [UNRECORDED_ACTOR] } : {},
    approvalResidue: approvalResidueOf(document, context, legacy),
  };

  for (const line of [...header.lines, ...(legacy?.lines ?? [])]) coverage.mark(line);

  const verdict = ROOT_SCHEMA.safeParse({ ...header.attributes, origin: rootOrigin(document, context.plannedAt) });

  if (!verdict.success || header.refused.length) {
    const unmet = [
      ...new Set([
        ...(verdict.success ? [] : verdict.error.issues.map((issue) => String(issue.path[0] ?? "specification"))),
        ...header.refused.map(({ name }) => name),
      ]),
    ] as [string, ...string[]];

    return unconvertibleCharter(read, unmet);
  }

  return convertedCharter(read);
}

/** what a charter conversion read and derived before the schema's verdict */
interface CharterRead {
  readonly document: LegacyDocument;
  readonly context: ConvertContext;
  readonly markdown: LegacyMarkdown;
  readonly workId: string | undefined;
  readonly history: HistoryBuilder;
  readonly coverage: Coverage;
  readonly header: Mapped;
  /** the file's level-one heading, which names the charter */
  readonly title: Section | undefined;
  /** the legacy approval and its unrecorded approver, when the charter claims one */
  readonly sides: Pick<SideOutputs, "approvals" | "actors">;
  readonly approvalResidue: readonly Residue[];
}

/**
 * books the legacy approval node the charter's approval words became
 * @param document the legacy `goal.md`
 * @param context the scope's converter context
 * @param legacy the legacy approval, when the charter claims one
 * @returns the residue, empty without an approval
 */
function approvalResidueOf(
  document: LegacyDocument,
  context: ConvertContext,
  legacy: { readonly approval: ApprovalOutput; readonly lines: readonly number[] } | undefined,
): Residue[] {
  return legacy
    ? [
        {
          path: document.path,
          locator: `L${legacy.lines[0] ?? 1}`,
          reason: "unmapped_field" as const,
          detail: "the charter's approval words became a legacy approval node; the approver was never recorded",
          placement: { form: "approval" as const, path: `${context.scope}/approvals.mdcx`, ref: legacy.approval.ref },
        },
      ]
    : [];
}

/**
 * keeps a charter the schema refuses in history: the header and provenance unverified, the content in its own types
 * @param read what the conversion read
 * @param unmet the root properties the schema or the state root refuses
 * @returns the unconvertible conversion with its history and approval
 */
function unconvertibleCharter(read: CharterRead, unmet: [string, ...string[]]): Conversion<"charter"> {
  const { markdown, workId, history, coverage, header, title } = read;
  const { schema: _schema, ...attributes } = header.attributes;
  const first = markdown.metadata[0]?.line ?? 1;
  const last = keepUnmetSections(read, attributes, unmet, first);

  // the file's title names the charter, so the unverified charter node carries it as its body
  if (title) coverage.mark(title.line);
  history.unverified(
    { start: Math.min(title?.line ?? first, first), end: last },
    "charter",
    `charter-${/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(workId ?? "") ? workId : "root"}`,
    attributes,
    unmet,
    [`the charter refuses ${unmet.join(", ")}`, ...header.refused.map(({ detail }) => detail)].join("; ") +
      "; the header and provenance are kept unverified",
    {
      origin: Object.keys(header.original).length ? { original: header.original } : {},
      ...(title && { body: title.title }),
    },
  );
  // the content keeps its own types; only the header waits on the refused values
  for (const { block, span } of bodyOf(markdown, history, coverage))
    history.node(span, block.type, block.ref, block.attributes, `charter ${block.type} kept in history because the charter refuses ${unmet.join(", ")}`, {
      ...(block.body && { body: block.body }),
      ...(block.type === "criterion" && { facts: [`criterion:${block.ref}`] }),
    });
  coverage.rawRest(history, "unmapped-section", `charter text no node type fits; the charter refuses ${unmet.join(", ")}`);
  const output = history.build();

  return { status: "unconvertible", residue: [...read.approvalResidue, ...history.residue], ...(output && { history: output }), ...read.sides };
}

/**
 * keeps each unmet provenance or anchor property as its section's text, the only form an unmet property takes
 * @param read what the conversion read
 * @param attributes the unverified node's attributes, which this sets or drops each unmet section property in
 * @param unmet the root properties the schema or the state root refuses
 * @param first the header's first line
 * @returns the last line the unverified node spans
 */
function keepUnmetSections(read: CharterRead, attributes: Record<string, unknown>, unmet: readonly string[], first: number): number {
  const { markdown, coverage, header } = read;
  const sections = { specification: /^specification provenance/i, anchors: /^workspace anchors/i } as const;
  let last = markdown.metadata.at(-1)?.line ?? first;

  for (const [name, pattern] of Object.entries(sections)) {
    const section = markdown.sections.find((candidate) => pattern.test(candidate.title));

    // the node holds the section either way: typed when met, as its text when unmet
    if (section) last = Math.max(last, section.range.end);

    if (!unmet.includes(name)) continue;

    // a lane that defers to its coordinator keeps the coordinator's words, the values it was judged by
    const text = name === "specification" && header.inheritedText ? header.inheritedText : section && sectionText(markdown, section);

    if (section && text) {
      attributes[name] = text;
      coverage.mark(section.range.start, section.range.end);
    } else delete attributes[name];
  }

  return last;
}

/**
 * converts a charter the schema accepts into the live charter
 * @param read what the conversion read
 * @returns the converted conversion with its approval and history
 */
function convertedCharter(read: CharterRead): Conversion<"charter"> {
  const { document, context, markdown, history, coverage, header, title } = read;

  if (title) coverage.mark(title.line);

  const blocks: CharterBlock[] = [...(title ? [{ prose: markdown.lines[title.line - 1]!.trim() }] : []), ...bodyOf(markdown, history, coverage).map(({ block }) => block)];

  coverage.rawRest(history, "unmapped-section", "charter content with no charter attribute or entity");
  const output = history.build();

  return {
    status: "converted",
    kind: "charter",
    input: {
      attributes: { ...header.attributes, origin: rootOrigin(document, context.plannedAt, header.original) } as never,
      blocks,
    },
    residue: [...read.approvalResidue, ...history.residue],
    ...(output && { history: output }),
    ...read.sides,
  };
}

/** the criterion ids a charter's success-criteria rows name */
const CRITERION_ROW = /^\|\s*SC-([1-9]\d*)\s*\|/;

/** the charter's migration */
export const charterMigration: KindMigration<"charter"> = {
  kind: "charter",
  convert,
  legacyFacts: (document): ParityFacts => ({
    ids: legacyCriteria(document.source).map((ref) => `criterion:${ref}`),
    statuses: [],
    edges: [],
    evidence: [],
    links: [],
  }),
  convertedFacts: (document): ParityFacts => ({
    ids: entitiesOf(document, "criterion").map(({ ref }) => `criterion:${ref}`),
    statuses: [],
    edges: [],
    evidence: [],
    links: [],
  }),
};

/**
 * reads the success criteria a legacy charter's criterion rows define, independently of `convert`'s table parser
 * @param source the legacy charter's text
 * @returns each defined criterion's ref, `sc-<n>`, once, in file order
 */
export function legacyCriteria(source: string): string[] {
  return [
    ...new Set(
      source.split(/\r?\n/).flatMap((line) => {
        const id = CRITERION_ROW.exec(line)?.[1];

        return id ? [`sc-${id}`] : [];
      }),
    ),
  ];
}
