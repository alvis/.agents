/**
 * the one reader of legacy Markdown state: every kind migration reads its
 * legacy document through {@link readLegacyMarkdown} and never parses Markdown
 * itself. The vendored contextual-markdown parser is a GFM superset, so it
 * reads plain legacy Markdown (tables included); this module only shapes its
 * tree into the sections, metadata, tables, lists, and links converters need,
 * each with the source lines it came from for residue locators.
 */

import { createHash } from "node:crypto";
import { posix } from "node:path";

import { parse } from "contextual-markdown@1.0.0";
import { isLegacyStatePath } from "../../../../scripts/state-codec.ts";

import type { LegacyDocument } from "./contract.ts";

/** inclusive 1-based source line span */
export interface LineRange {
  readonly start: number;
  readonly end: number;
}

/** one Markdown link with its target normalized to the state root */
export interface LegacyLink {
  /** plain text of the label */
  readonly text: string;
  /** destination exactly as written */
  readonly raw: string;
  /**
   * state-root-relative `path[#anchor]` with a legacy state `.md` rewritten to
   * `.mdcx`; for an external link, {@link raw} unchanged
   */
  readonly href: string;
  /** state-root-relative path without anchor; for an external link, {@link raw} without anchor */
  readonly path: string;
  readonly anchor?: string;
  /** a URL, an absolute filesystem path, or a relative path escaping the state root */
  readonly external: boolean;
  readonly line: number;
}

/** inline Markdown content: a table cell, a list item head, or a metadata value */
export interface InlineContent {
  /** Markdown source, trimmed */
  readonly raw: string;
  /** plain text: code spans unwrapped, links reduced to their labels, escapes resolved */
  readonly text: string;
  readonly links: readonly LegacyLink[];
}

/** one `- Key: value` line of the leading metadata list */
export interface MetadataEntry {
  readonly key: string;
  /** the value's Markdown source with code-span backticks removed, trimmed */
  readonly value: string;
  /** the value's Markdown source, trimmed */
  readonly raw: string;
  readonly links: readonly LegacyLink[];
  readonly line: number;
}

/** one heading and the source it governs */
export interface Section {
  /** heading depth, 1–6 */
  readonly level: number;
  /** plain text of the heading */
  readonly title: string;
  /** titles from the outermost enclosing heading down to this one */
  readonly path: readonly string[];
  /** the heading line */
  readonly line: number;
  /** the heading through the last line before the next heading of the same or a higher level */
  readonly range: LineRange;
  /** non-blank lines after the heading and before its first subsection; undefined when it has none */
  readonly body?: LineRange;
  readonly children: readonly Section[];
}

/** one table row */
export interface TableRow {
  readonly line: number;
  /** cells in column order; GFM pads a short row with empty cells */
  readonly cells: readonly InlineContent[];
  /** cells keyed by the plain text of their header cell */
  readonly values: ReadonlyMap<string, InlineContent>;
}

/** one GFM table */
export interface Table {
  readonly range: LineRange;
  /** heading path of the section holding the table */
  readonly path: readonly string[];
  readonly header: readonly InlineContent[];
  readonly rows: readonly TableRow[];
}

/** one list item */
export interface ListItem extends InlineContent {
  readonly range: LineRange;
  /** `true`/`false` for a `[x]`/`[ ]` task item */
  readonly checked?: boolean;
  /** nested list items */
  readonly items: readonly ListItem[];
}

/** one top-level bullet or ordered list */
export interface BulletList {
  readonly range: LineRange;
  /** heading path of the section holding the list */
  readonly path: readonly string[];
  readonly ordered: boolean;
  readonly items: readonly ListItem[];
}

/** a legacy Markdown document shaped for converters */
export interface LegacyMarkdown {
  /** state-root-relative path of the document */
  readonly path: string;
  /** source lines; `lines[n - 1]` is line `n` */
  readonly lines: readonly string[];
  /** YAML front matter, when the document opens with one */
  readonly frontMatter?: Readonly<Record<string, unknown>>;
  /** non-blank content before the first heading; undefined when there is none */
  readonly lead?: LineRange;
  /** every section in document order; nested ones also appear in their parent's `children` */
  readonly sections: readonly Section[];
  /** `- Key: value` entries of the lists before the first level-2 heading */
  readonly metadata: readonly MetadataEntry[];
  readonly tables: readonly Table[];
  readonly lists: readonly BulletList[];
  /** every link in document order, wherever it sits */
  readonly links: readonly LegacyLink[];
}

/** loosely typed node of the parser's semantic tree */
interface TreeNode {
  readonly type: string;
  readonly value?: string;
  readonly url?: string;
  readonly depth?: number;
  readonly ordered?: boolean;
  readonly checked?: boolean | null;
  readonly attributes?: Readonly<Record<string, unknown>>;
  readonly range?: {
    readonly start: { readonly line: number; readonly offset: number };
    readonly end: { readonly line: number; readonly offset: number };
  };
  readonly children?: readonly TreeNode[];
}

/** a destination with a URL scheme (`https:`, `mailto:`) or protocol-relative `//` */
const URL_DESTINATION = /^(?:[a-z][a-z\d+.-]*:|\/\/)/i;

/** `Key: value` with a key that starts with a letter, so dated journal lines never read as metadata */
const METADATA_ITEM = /^([A-Za-z][^:`[\]\n]*?):(?:[ \t]+([\s\S]*))?$/;

/** a code span, whose backticks a metadata value drops */
const CODE_SPAN = /(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/g;

/**
 * wraps the exact bytes of one legacy file
 * @param path state-root-relative `.md` path
 * @param bytes the file's bytes
 * @returns the document with its utf8 text and hex SHA-256
 */
export function toLegacyDocument(
  path: string,
  bytes: Uint8Array,
): LegacyDocument {
  return {
    path,
    bytes,
    source: new TextDecoder().decode(bytes),
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
}

/**
 * formats a line span as a residue locator
 * @param range line span
 * @returns `L<start>-L<end>`
 */
export function locator(range: LineRange): string {
  return `L${range.start}-L${range.end}`;
}

/**
 * normalizes a link destination written inside one legacy document
 * @param from state-root-relative path of the document holding the link
 * @param destination destination as written
 * @returns the destination resolved against the state root
 */
export function normalizeLink(
  from: string,
  destination: string,
): Pick<LegacyLink, "href" | "path" | "anchor" | "external"> {
  const hash = destination.indexOf("#");
  const target = hash < 0 ? destination : destination.slice(0, hash);
  const anchor = hash < 0 ? undefined : destination.slice(hash + 1);
  const withAnchor = (path: string): string =>
    anchor === undefined ? path : `${path}#${anchor}`;
  const external = (): Pick<LegacyLink, "href" | "path" | "anchor" | "external"> => ({
    href: destination,
    path: target,
    ...(anchor === undefined ? {} : { anchor }),
    external: true,
  });

  if (URL_DESTINATION.test(destination) || target.startsWith("/")) {
    return external();
  }

  const joined =
    target === "" ? from : posix.normalize(posix.join(posix.dirname(from), target));

  if (destination === "" || joined === ".." || joined.startsWith("../")) {
    return external();
  }

  const path = isLegacyStatePath(joined) ? `${joined}cx` : joined;

  return {
    href: withAnchor(path),
    path,
    ...(anchor === undefined ? {} : { anchor }),
    external: false,
  };
}

/**
 * reads one legacy Markdown state document
 * @param document state-root-relative path and utf8 source
 * @returns the document's sections, metadata, tables, lists, and links
 * @throws {ParseError} when the source is not Markdown the parser accepts
 */
export function readLegacyMarkdown(
  document: Pick<LegacyDocument, "path" | "source">,
): LegacyMarkdown {
  const { path, source } = document;
  const tree = parse(source).json() as TreeNode;
  const lines = source.split(/\r?\n/);
  const blocks = tree.children ?? [];
  const links: LegacyLink[] = [];
  const sections = outline(blocks, lines);
  const firstHeading = blocks.find((node) => node.type === "heading");
  const read: BlockRead = {
    path,
    links,
    inline: inlineReader(path, source, links),
    pathAt: (line) =>
      sections.findLast((section) => section.line <= line && line <= section.range.end)
        ?.path ?? [],
    firstLevel2: blocks.find(
      (node) => node.type === "heading" && (node.depth ?? 1) >= 2,
    ),
    metadata: [],
    tables: [],
    lists: [],
  };

  for (const node of blocks) readBlock(node, read);

  const leadEnd = firstHeading ? rangeOf(firstHeading).start - 1 : lines.length;
  const lead = trimBlank(
    lines,
    { start: frontMatterEnd(lines) + 1, end: leadEnd },
  );
  const frontMatter = tree.attributes;
  const { metadata, tables, lists } = read;

  return {
    path,
    lines,
    ...(frontMatter && Object.keys(frontMatter).length > 0 ? { frontMatter } : {}),
    ...(lead ? { lead } : {}),
    sections,
    metadata,
    tables,
    lists,
    links: links.sort((left, right) => left.line - right.line),
  };
}

/** reads one run of inline nodes, booking its links */
type InlineReader = (nodes: readonly TreeNode[]) => InlineContent;

/** what reading each top-level block shares, and the blocks read so far */
interface BlockRead {
  readonly path: string;
  /** every link read so far, in reading order */
  readonly links: LegacyLink[];
  readonly inline: InlineReader;
  /** heading path of the section holding a line */
  readonly pathAt: (line: number) => readonly string[];
  /** the first level-2 heading, before which unordered lists are metadata */
  readonly firstLevel2: TreeNode | undefined;
  readonly metadata: MetadataEntry[];
  readonly tables: Table[];
  readonly lists: BulletList[];
}

/**
 * builds the reader of inline content for one document
 * @param path state-root-relative path of the document
 * @param source the document's utf8 source
 * @param links the document's links, which each read extends
 * @returns the inline reader
 */
function inlineReader(path: string, source: string, links: LegacyLink[]): InlineReader {
  return (nodes) => {
    const first = nodes[0]?.range;
    const last = nodes.at(-1)?.range;
    const owned: LegacyLink[] = [];

    collectLinks(nodes, path, owned);
    links.push(...owned);

    return {
      raw:
        first && last ? source.slice(first.start.offset, last.end.offset).trim() : "",
      text: plainText(nodes).trim(),
      links: owned,
    };
  };
}

/**
 * reads one top-level block: a table, a list, or the links of any other block
 * @param node the block
 * @param read the document's shared reading state
 */
function readBlock(node: TreeNode, read: BlockRead): void {
  if (node.type === "table") read.tables.push(readTable(node, read));
  else if (node.type === "list") readList(node, read);
  else if (node.type !== "heading") {
    // links in prose, quotes, and other blocks still count toward the document's links
    collectLinks([node], read.path, read.links);
  } else {
    collectLinks(node.children ?? [], read.path, read.links);
  }
}

/**
 * reads one table with its header and rows
 * @param node the table block
 * @param read the document's shared reading state
 * @returns the table
 */
function readTable(node: TreeNode, read: BlockRead): Table {
  const range = rangeOf(node);
  const [head, ...body] = node.children ?? [];
  const header = (head?.children ?? []).map((cell) => read.inline(cell.children ?? []));

  return {
    range,
    path: read.pathAt(range.start),
    header,
    rows: body.map((row) => {
      const cells = (row.children ?? []).map((cell) => read.inline(cell.children ?? []));

      return {
        line: rangeOf(row).start,
        cells,
        values: new Map(
          header.flatMap((name, index) =>
            cells[index] ? [[name.text, cells[index]] as const] : [],
          ),
        ),
      };
    }),
  };
}

/**
 * reads one list, and its `Key: value` items as metadata when it is unordered and leads the first level-2 heading
 * @param node the list block
 * @param read the document's shared reading state
 */
function readList(node: TreeNode, read: BlockRead): void {
  const range = rangeOf(node);
  const items = (node.children ?? []).map((item) => listItem(item, read.inline));
  const leading =
    !read.firstLevel2 || range.start < rangeOf(read.firstLevel2).start;

  read.lists.push({
    range,
    path: read.pathAt(range.start),
    ordered: node.ordered === true,
    items,
  });

  if (leading && node.ordered !== true) {
    read.metadata.push(...items.flatMap(metadataEntry));
  }
}

/**
 * returns the source lines of a span
 * @param markdown read document
 * @param range line span
 * @returns the lines, joined with `\n`
 */
export function sliceLines(markdown: LegacyMarkdown, range: LineRange): string {
  return markdown.lines.slice(range.start - 1, range.end).join("\n");
}

/**
 * finds the first section with a title
 * @param markdown read document
 * @param title exact plain-text heading
 * @param level heading depth to require, any when omitted
 * @returns the section, or undefined
 */
export function findSection(
  markdown: LegacyMarkdown,
  title: string,
  level?: number,
): Section | undefined {
  return markdown.sections.find(
    (section) =>
      section.title === title && (level === undefined || section.level === level),
  );
}

/**
 * reads the value of one leading metadata key
 * @param markdown read document
 * @param key exact key
 * @returns the first entry with the key, or undefined
 */
export function metadataOf(
  markdown: LegacyMarkdown,
  key: string,
): MetadataEntry | undefined {
  return markdown.metadata.find((entry) => entry.key === key);
}

/**
 * builds the heading tree from the flat block sequence
 * @param blocks root children
 * @param lines source lines
 * @returns every section in document order, children linked
 */
function outline(blocks: readonly TreeNode[], lines: readonly string[]): Section[] {
  const headings = blocks.filter((node) => node.type === "heading");
  const drafts = headings.map((node, index) => {
    const level = node.depth ?? 1;
    const line = rangeOf(node).start;
    const next = headings
      .slice(index + 1)
      .find((other) => (other.depth ?? 1) <= level);
    const following = headings[index + 1];

    return {
      level,
      title: plainText(node.children ?? []).trim(),
      line,
      end: next ? rangeOf(next).start - 1 : lines.length,
      bodyEnd: following ? rangeOf(following).start - 1 : lines.length,
      children: [] as Section[],
      path: [] as string[],
    };
  });
  const stack: (typeof drafts)[number][] = [];
  const sections: Section[] = [];

  for (const draft of drafts) {
    while (stack.length > 0 && stack.at(-1)!.level >= draft.level) stack.pop();

    draft.path.push(...(stack.at(-1)?.path ?? []), draft.title);

    const body = trimBlank(lines, { start: draft.line + 1, end: draft.bodyEnd });
    const section: Section = {
      level: draft.level,
      title: draft.title,
      path: draft.path,
      line: draft.line,
      range: trimBlank(lines, { start: draft.line, end: draft.end }) ?? {
        start: draft.line,
        end: draft.line,
      },
      ...(body ? { body } : {}),
      children: draft.children,
    };

    stack.at(-1)?.children.push(section);
    stack.push(draft);
    sections.push(section);
  }

  return sections;
}

/**
 * shapes one list item
 * @param node listItem node
 * @param inline inline shaper that also records the item's links
 * @returns the item with its nested items
 */
function listItem(
  node: TreeNode,
  inline: (nodes: readonly TreeNode[]) => InlineContent,
): ListItem {
  const children = node.children ?? [];
  const nested = children.filter((child) => child.type === "list");
  const own = children.filter((child) => child.type !== "list");
  // a paragraph's phrasing children are the item's inline content; other blocks are kept whole
  const content =
    own.length === 1 && own[0]!.type === "paragraph" ? (own[0]!.children ?? []) : own;

  return {
    ...inline(content),
    range: rangeOf(node),
    ...(typeof node.checked === "boolean" ? { checked: node.checked } : {}),
    items: nested.flatMap((list) =>
      (list.children ?? []).map((child) => listItem(child, inline)),
    ),
  };
}

/**
 * reads a `Key: value` item as metadata
 * @param item list item
 * @returns the entry, or nothing when the item is not `Key: value`
 */
function metadataEntry(item: ListItem): MetadataEntry[] {
  const match = METADATA_ITEM.exec(item.raw);

  if (!match) return [];

  const raw = (match[2] ?? "").trim();

  return [
    {
      key: match[1]!.trim(),
      value: raw.replace(CODE_SPAN, (_, __: string, code: string) => code).trim(),
      raw,
      links: item.links,
      line: item.range.start,
    },
  ];
}

/**
 * collects every link under some nodes
 * @param nodes nodes to walk
 * @param from path of the document holding them
 * @param into receives each link
 */
function collectLinks(
  nodes: readonly TreeNode[],
  from: string,
  into: LegacyLink[],
): void {
  for (const node of nodes) {
    if (node.type === "link" && node.url !== undefined) {
      into.push({
        text: plainText(node.children ?? []).trim(),
        raw: node.url,
        ...normalizeLink(from, node.url),
        line: rangeOf(node).start,
      });
    }

    collectLinks(node.children ?? [], from, into);
  }
}

/**
 * flattens nodes to their visible text
 * @param nodes phrasing or flow nodes
 * @returns concatenated text and code values
 */
function plainText(nodes: readonly TreeNode[]): string {
  return nodes
    .map((node) =>
      node.value !== undefined && node.type !== "html"
        ? node.value
        : plainText(node.children ?? []),
    )
    .join("");
}

/**
 * reads a node's line span
 * @param node parsed node
 * @returns its lines; a node without a range sits on line 1
 */
function rangeOf(node: TreeNode): LineRange {
  return {
    start: node.range?.start.line ?? 1,
    end: node.range?.end.line ?? 1,
  };
}

/**
 * narrows a span to its first and last non-blank lines
 * @param lines source lines
 * @param range span to narrow
 * @returns the narrowed span, or undefined when every line is blank
 */
function trimBlank(lines: readonly string[], range: LineRange): LineRange | undefined {
  let { start, end } = range;

  while (start <= end && !lines[start - 1]?.trim()) start++;
  while (end >= start && !lines[end - 1]?.trim()) end--;

  return start <= end ? { start, end } : undefined;
}

/**
 * finds the closing fence of a leading YAML front matter block
 * @param lines source lines
 * @returns the closing fence's line, or 0 without front matter
 */
function frontMatterEnd(lines: readonly string[]): number {
  if (lines[0] !== "---") return 0;

  const close = lines.indexOf("---", 1);

  return close < 0 ? 0 : close + 1;
}
