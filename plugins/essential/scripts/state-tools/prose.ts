/**
 * the narrow-field prose renderer behind `state_read`: markup and escapes
 * stripped, hashes never printed, commit ids cut to seven characters, narrow
 * default fields per node type, and lists as positional fields under one
 * header line per node type. PRB2 measured these defaults (`report-r14.md`).
 */

/** a parsed MDCX node as `select` and `json()` hand it out */
export interface NodeView {
  readonly type: string;
  readonly kind?: string;
  readonly ref?: string;
  readonly depth?: number;
  readonly value?: unknown;
  readonly attributes?: Readonly<Record<string, unknown>>;
  readonly children?: readonly NodeView[];
}

/** which fields to render: one list for every type, or a list per node type */
export type FieldSpec = readonly string[] | Readonly<Record<string, readonly string[]>>;

/** what a render needs beyond the nodes themselves */
export interface RenderContext {
  /** words for any receipt that no longer matches its cited content; empty for a node with none */
  readonly receipts?: (node: NodeView) => readonly string[];
  /** words for a legacy receipt, asked only when the reader requested the `locator` field */
  readonly legacyReceipts?: (node: NodeView) => readonly string[];
  /** text of the node a link names, so an acceptance link reads as its criterion */
  readonly resolveText?: (link: string, node: NodeView) => string | undefined;
}

/** how one render treats its nodes */
export interface RenderParams {
  /** fields to show; narrow per-type defaults when absent */
  readonly fields?: FieldSpec;
  /** every field of each node, ignoring `fields` */
  readonly full?: boolean;
  /** cut {@link CAPPED_FIELDS} at {@link SUMMARY_CAP}: list reads only */
  readonly capped?: boolean;
  /** receipt and link lookups */
  readonly context?: RenderContext;
}

/** length of a capped summary: the p95 of task and evidence summaries in the PRB2 sample, so a cap rarely cuts */
export const SUMMARY_CAP = 170;

/** fields cut at {@link SUMMARY_CAP} on list reads */
const CAPPED_FIELDS: ReadonlySet<string> = new Set(["summary", "what", "why", "quote"]);

/** fields that print on their own line in a one-node read, since they run long */
const LONG_FIELDS: ReadonlySet<string> = new Set([
  "summary",
  "acceptance",
  "body",
  "text",
  "what",
  "why",
  "quote",
]);

/** the default fields of each node type PRB2 measured; any other type uses {@link genericFields} */
const DEFAULT_FIELDS: Readonly<Record<string, readonly string[]>> = {
  task: ["status", "summary"],
  event: ["at", "eventType", "summary"],
  evidence: ["summary"],
  revision: ["at", "what"],
  criterion: ["text"],
  note: ["body"],
  preamble: ["body"],
  scope: ["body"],
  approval: ["state", "approver", "decidedAt", "quote"],
};

/** attributes tried, in order, for a node type with no measured default */
const GENERIC_PRIORITY: readonly string[] = [
  "status",
  "state",
  "disposition",
  "severity",
  "at",
  "title",
  "name",
  "summary",
  "headline",
  "text",
  "what",
];

/** most fields a generic default shows, so an unmeasured type stays narrow */
const GENERIC_FIELD_LIMIT = 3;

/** attributes `full` leaves out: schema bookkeeping and migration traces carry no state */
const HIDDEN_ATTRIBUTES: ReadonlySet<string> = new Set(["schema", "origin"]);

/** keys whose values hold receipt data a reader never sees */
const HIDDEN_VALUE_KEYS = /^(?:hash|origin|receipt)$/i;

/** fields that name no attribute but a reader may still ask for */
const PSEUDO_FIELDS: readonly string[] = ["ref", "body", "text", "owner", "acceptance"];

/** front-matter attributes a whole-document read shows when present */
const ROOT_FIELDS: readonly string[] = [
  "status",
  "phase",
  "role",
  "owner",
  "supersededBy",
  "nextOwner",
  "nextAction",
  "currentTask",
  "syncState",
  "reviewState",
];

/** a node's refs are written as `../x.mdcx#ref`; the document part is noise once shortened */
const PARENT_DOCUMENT_LINK = /(?:\.\.\/)+[\w.-]*\.mdcx(?=#)/g;

/** a receipt hash, with or without its normalizer tag */
const TAGGED_HASH = /(?:[a-z][a-z0-9-]*:)+[0-9a-f]{64}\b|\b[0-9a-f]{64}\b/g;

/** a full commit id: forty hex digits with at least one digit and one letter; shorter hex runs are refs, words, or uuid parts and stay whole */
const COMMIT_ID = /\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{40}\b/g;

/**
 * strips what a reader never needs from a value: parent-document link prefixes, receipt hashes, and the tail of a commit id
 * @param text raw text
 * @returns the text with whitespace runs collapsed
 */
export function clean(text: string): string {
  return text
    .replace(PARENT_DOCUMENT_LINK, "")
    .replace(TAGGED_HASH, "")
    .replace(COMMIT_ID, (id) => id.slice(0, 7))
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * cuts text at a word boundary in its last 40%, ending in an ellipsis
 * @param text the text
 * @param limit longest length kept
 * @returns the text, cut when longer than the limit
 */
export function cap(text: string, limit: number = SUMMARY_CAP): string {
  if (text.length <= limit) return text;

  const head = text.slice(0, limit - 1);
  const space = head.lastIndexOf(" ");

  return `${space > limit * 0.6 ? head.slice(0, space) : head}…`;
}

/**
 * reads the text of a node and everything inside it, one line per block
 * @param node the node
 * @returns plain text with no markup
 */
export function textOf(node: NodeView): string {
  const inner = (node.children ?? []).map(textOf).join("");

  if (node.type === "text" || node.type === "inlineCode" || node.type === "code") {
    return typeof node.value === "string" ? node.value : inner;
  }

  if (node.type === "listItem") return `- ${inner.trim()}\n`;

  if (node.type === "tableRow") return `${(node.children ?? []).map(textOf).join(" | ")}\n`;

  if (node.type === "paragraph" || node.type === "heading") return `${inner}\n`;

  return inner;
}

/**
 * reads a node's prose body
 * @param node the node
 * @returns its text, blocks separated by one newline
 */
export function bodyOf(node: NodeView): string {
  return (node.children ?? [])
    .map(textOf)
    .join("")
    .replace(/\n{2,}/g, "\n")
    .trim();
}

/**
 * cleans each line of a text apart, so line breaks survive
 * @param text raw multi-line text
 * @returns the non-empty cleaned lines
 */
export function cleanLines(text: string): string {
  return text.split("\n").map(clean).filter(Boolean).join("\n");
}

/**
 * reads a heading's text
 * @param node a heading node
 * @returns its text on one line
 */
export function headingText(node: NodeView): string {
  return bodyOf(node).replace(/\s+/g, " ");
}

/**
 * shortens a commit-like revision to seven characters
 * @param revision a revision as written
 * @returns the first seven characters of a hex revision, any other revision whole
 */
function shortRevision(revision: string): string {
  return /^[0-9a-f]{8,40}$/.test(revision) ? revision.slice(0, 7) : revision;
}

/**
 * renders one attribute value as prose
 * @param value any attribute value
 * @returns text with receipt data left out
 */
export function valueText(value: unknown): string {
  if (value === undefined || value === null) return "";

  if (Array.isArray(value)) return value.map(valueText).filter(Boolean).join(", ");

  if (typeof value !== "object") return clean(String(value));

  const record = value as Readonly<Record<string, unknown>>;

  if (typeof record.uri === "string") {
    const revision = typeof record.revision === "string" ? `@${shortRevision(clean(record.revision))}` : "";

    return `${clean(record.uri)}${revision}`;
  }

  return Object.entries(record)
    .filter(([key]) => !HIDDEN_VALUE_KEYS.test(key))
    .map(([key, inner]) => {
      const text = valueText(inner);

      return typeof inner === "object" && inner !== null ? text : text && `${key} ${text}`;
    })
    .filter(Boolean)
    .join(" ");
}

/**
 * reads the owner of a task as role, agent, and planned model
 * @param owner the owner attribute
 * @returns `role/agent/model/effort`, skipping what is absent
 */
function ownerText(owner: unknown): string {
  const record = (typeof owner === "object" && owner !== null ? owner : {}) as Readonly<
    Record<string, unknown>
  >;
  const planned = (typeof record.planned === "object" && record.planned !== null
    ? record.planned
    : {}) as Readonly<Record<string, unknown>>;

  return [record.role, record.agent, planned.model, planned.effort]
    .filter((part): part is string => typeof part === "string" && part !== "")
    .join("/");
}

/**
 * reads one field of a node as prose
 * @param node the node
 * @param field attribute name, or `ref`, `body`, `text`, `owner`, `acceptance`, `locator`
 * @param context lookups for acceptance links
 * @returns the field as one cleaned string, empty when absent
 */
export function fieldText(node: NodeView, field: string, context: RenderContext = {}): string {
  const attributes = node.attributes ?? {};

  switch (field) {
    case "ref":
      return node.ref ?? "";
    case "body":
    case "text":
    return cleanLines(bodyOf(node));
    case "owner":
      return ownerText(attributes.owner);
    case "acceptance":
      return acceptanceText(node, context);
    default:
      return valueText(attributes[field]);
  }
}

/**
 * reads what a task must satisfy: its own `Acceptance:` line, otherwise the criteria its links name
 * @param node a task
 * @param context resolves a link to the criterion's text
 * @returns the acceptance text
 */
function acceptanceText(node: NodeView, context: RenderContext): string {
  const line = /^Acceptance:\s*(.*)$/m.exec(bodyOf(node))?.[1];

  if (line) return clean(line);

  const links = node.attributes?.acceptance;

  if (!Array.isArray(links)) return valueText(links);

  return links
    .map((link) => {
      const text = typeof link === "string" ? context.resolveText?.(link, node) : undefined;

      return text === undefined ? valueText(link) : clean(text);
    })
    .join("; ");
}

/**
 * names the fields a node type shows when the reader asks for nothing more
 * @param type node type
 * @param nodes the nodes being rendered, whose attributes steer an unmeasured type
 * @returns field names
 */
function defaultFields(type: string, nodes: readonly NodeView[]): readonly string[] {
  const measured = DEFAULT_FIELDS[type];

  if (measured) return measured;

  const present = GENERIC_PRIORITY.filter((field) =>
    nodes.some((node) => node.attributes?.[field] !== undefined),
  ).slice(0, GENERIC_FIELD_LIMIT);

  return present.length > 0 ? present : ["body"];
}

/**
 * lists every field the nodes of one type carry, for a `full` read
 * @param nodes nodes of one type
 * @returns attribute names in first-seen order, then `body` when any node has prose
 */
function fullFields(nodes: readonly NodeView[]): readonly string[] {
  const names = new Set<string>();

  for (const node of nodes) {
    for (const key of Object.keys(node.attributes ?? {})) {
      if (!HIDDEN_ATTRIBUTES.has(key)) names.add(key);
    }
  }

  return [...names, ...(nodes.some((node) => bodyOf(node) !== "") ? ["body"] : [])];
}

/**
 * chooses the fields to show for one node type
 * @param type node type
 * @param nodes nodes of that type
 * @param params the render parameters
 * @returns field names
 */
function fieldsFor(type: string, nodes: readonly NodeView[], params: RenderParams): readonly string[] {
  if (params.full) return fullFields(nodes);

  const { fields } = params;

  if (Array.isArray(fields)) return fields as readonly string[];

  const byType = fields as Readonly<Record<string, readonly string[]>> | undefined;

  return byType?.[type] ?? byType?.[`state:${type}`] ?? defaultFields(type, nodes);
}

/**
 * renders a node's value for one field, capped when the render asks for it
 * @param node the node
 * @param field the field
 * @param params the render parameters
 * @returns the text
 */
function cell(node: NodeView, field: string, params: RenderParams): string {
  const text = fieldText(node, field, params.context);

  return params.capped && CAPPED_FIELDS.has(field) ? cap(text) : text;
}

/**
 * words a node's receipt problems as a parenthesized note
 * @param node the node
 * @param fields the fields shown, which decide whether legacy receipts are worth saying
 * @param context receipt lookups
 * @returns the note, empty when every receipt is fine
 */
function receiptNote(node: NodeView, fields: readonly string[], context: RenderContext | undefined): string {
  const words = [
    ...(context?.receipts?.(node) ?? []),
    ...(fields.includes("locator") ? (context?.legacyReceipts?.(node) ?? []) : []),
  ];

  return words.length > 0 ? ` (${words.join("; ")})` : "";
}

/**
 * renders entity nodes of one type: labelled for one node, positional rows under a header line for several
 * @param type node type
 * @param nodes nodes of that type, in order
 * @param params the render parameters
 * @returns the lines
 */
function renderType(
  type: string,
  nodes: readonly NodeView[],
  params: RenderParams,
  alone: boolean,
): readonly string[] {
  const fields = fieldsFor(type, nodes, params);
  const [only] = nodes;

  if (alone && only) {
    const note = receiptNote(only, fields, params.context);
    const short = fields.filter((field) => !LONG_FIELDS.has(field));
    const long = fields.filter((field) => LONG_FIELDS.has(field));
    const labelled = short
      .map((field) => [field, cell(only, field, params)] as const)
      .filter(([, text]) => text !== "")
      .map(([field, text]) => `${field[0]?.toUpperCase()}${field.slice(1)}: ${text}`);
    const lines = long
      .map((field) => [field, cell(only, field, params)] as const)
      .filter(([, text]) => text !== "")
      .map(([field, text]) => (field === "acceptance" ? `Acceptance: ${text}` : text));

    return [[`${only.ref}${note}`, ...labelled].join(" · "), ...lines];
  }

  return [
    `${type}: ref | ${fields.join(" | ")}`,
    ...nodes.map((node) =>
      [
        `${node.ref}${receiptNote(node, fields, params.context)}`,
        ...fields.map((field) => cell(node, field, params).replace(/\n/g, " / ") || "-"),
      ].join(" | "),
    ),
  ];
}

/**
 * renders state entity nodes, grouped by node type in order of first appearance
 * @param nodes entity nodes
 * @param params the render parameters
 * @returns prose
 */
export function renderEntities(nodes: readonly NodeView[], params: RenderParams = {}): string {
  const groups = new Map<string, NodeView[]>();

  for (const node of nodes) groups.set(node.type, [...(groups.get(node.type) ?? []), node]);

  return [...groups]
    .flatMap(([type, members]) => renderType(type, members, params, nodes.length === 1))
    .join("\n");
}

/**
 * notes the requested fields no node carries, so a typo does not read as an empty value
 * @param nodes the nodes rendered
 * @param fields the fields requested
 * @returns one line per unknown field, with what is available
 */
export function unknownFields(nodes: readonly NodeView[], fields: FieldSpec | undefined): readonly string[] {
  if (fields === undefined) return [];

  const requested = Array.isArray(fields) ? (fields as readonly string[]) : Object.values(fields as Record<string, readonly string[]>).flat();
  const available = [...new Set(nodes.flatMap((node) => Object.keys({ ...node.attributes })))];

  return requested
    .filter((field) => !PSEUDO_FIELDS.includes(field) && !available.includes(field))
    .map((field) => `unknown field: ${field} (available: ${[...available, ...PSEUDO_FIELDS].join(", ")})`);
}

/**
 * tells whether a node is a state entity block, the unit selectors and fields address
 * @param node the node
 * @returns true for a node with a kind of `state` and a ref
 */
export function isEntity(node: NodeView): node is NodeView & { readonly ref: string } {
  return node.kind === "state" && node.ref !== undefined;
}

/**
 * renders a run of nodes in document order: headings and prose as plain text, consecutive entity blocks as one rendered group
 * @param nodes nodes in document order
 * @param params the render parameters
 * @returns prose
 */
export function renderSequence(nodes: readonly NodeView[], params: RenderParams = {}): string {
  const out: string[] = [];
  let run: NodeView[] = [];

  const flush = (): void => {
    if (run.length > 0) out.push(renderEntities(run, params));

    run = [];
  };

  for (const node of nodes) {
    if (isEntity(node)) {
      run = [...run, node];
    } else {
      flush();
      out.push(proseOf(node));
    }
  }

  flush();

  return out.filter((part) => part !== "").join("\n");
}

/**
 * renders one non-entity node: a heading as its text, anything else as its cleaned lines
 * @param node the node
 * @returns plain text
 */
function proseOf(node: NodeView): string {
  return node.type === "heading" ? clean(headingText(node)) : cleanLines(bodyOf({ type: "root", children: [node] }));
}

/**
 * renders the front matter of a whole document as its type, headline, and the few attributes that matter
 * @param type document root type
 * @param attributes the root's attributes
 * @param params the render parameters
 * @returns one line, or the labelled attributes of a `full` read
 */
export function renderRoot(
  type: string,
  attributes: Readonly<Record<string, unknown>>,
  params: RenderParams = {},
): string {
  const headline = valueText(attributes.headline);
  const keys = params.full
    ? Object.keys(attributes).filter((key) => !HIDDEN_ATTRIBUTES.has(key) && key !== "headline")
    : ROOT_FIELDS.filter((key) => attributes[key] !== undefined);
  const labelled = keys.map((key) => `${key}: ${valueText(attributes[key])}`).filter((text) => !text.endsWith(": "));

  const receipts = params.context?.receipts?.({ type, attributes }) ?? [];
  const note = receipts.length > 0 ? ` (${receipts.join("; ")})` : "";

  return [`${headline ? `${type} · ${headline}` : type}${note}`, ...labelled].join(" · ");
}

/**
 * renders the headings as an indented tree
 * @param headings heading nodes in document order
 * @returns one line per heading, indented by depth
 */
export function renderOutline(headings: readonly NodeView[]): string {
  return headings.map((heading) => `${"  ".repeat((heading.depth ?? 1) - 1)}${headingText(heading)}`).join("\n");
}
