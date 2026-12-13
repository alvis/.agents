/**
 * renders a decoded state graph as one self-contained HTML dashboard; pure and
 * deterministic (no clock, stable ordering), and every interpolated value is escaped
 * @module
 */

import { parse } from "contextual-markdown@1.1.0";
import {
  approvalOf,
  documentReferences,
  entitiesOf,
  resolveLink,
  streamOf,
} from "./state-codec.ts";

import type {
  AnyDecodedDocument,
  DecodedDocument,
  StateGraph,
  StateIssue,
} from "./state-codec.ts";

/** a Markdown node as the contextual-markdown parser emits it */
interface MarkdownNode {
  readonly type: string;
  readonly value?: string;
  readonly depth?: number;
  readonly ordered?: boolean;
  readonly url?: string;
  readonly alt?: string;
  readonly children?: readonly MarkdownNode[];
}

/** the dashboard id of every rendered document and entity */
interface Anchors {
  /** id of a document, by state-root-relative path */
  readonly documents: ReadonlyMap<string, string>;
  /** id of a document, or of an entity inside it when a ref is given */
  of(path: string, ref?: string): string;
}

/** how to render the values of one document: which strings link where */
interface ValueContext {
  /** dashboard anchor of each link value, keyed by owning ref ("" for the root) */
  readonly links: ReadonlyMap<string, ReadonlyMap<string, string>>;
  /** dashboard anchor of each entity ref a value may name: the document's own, then its root registry's */
  readonly refs: ReadonlyMap<string, string>;
}

/**
 * renders the dashboard of a decoded state graph
 * @param graph graph whose documents passed decoding, graph safety, and invariants
 * @param title what the dashboard shows: a state root, a stream, or a document
 * @param legacy the `legacy_stream` issues of legacy Markdown documents met on the walk; each is listed with its path and left otherwise unread
 * @returns a complete HTML document
 */
export function renderStateDashboard(
  graph: StateGraph,
  title: string,
  legacy: readonly StateIssue[] = [],
): string {
  const documents = [...graph.documents.values()].sort((left, right) =>
    compareCodeUnits(left.path, right.path),
  );
  const anchors = anchorsOf(documents);
  const streams = documents.filter(
    (document): document is DecodedDocument<"stream"> =>
      document.kind === "stream",
  );

  return [
    "<!doctype html>",
    `<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><title>${escapeHtml(title)} · State</title><style>${DASHBOARD_CSS}</style></head>`,
    `<body><a class="skip-link" href="#main-content">Skip to content</a><main id="main-content" class="state-page">`,
    `<header class="state-hero"><p class="eyebrow">Essential state</p><h1>${escapeHtml(title)}</h1>${renderMetrics(
      [
        ["Documents", String(documents.length)],
        ["Streams", String(streams.length)],
        ["Links", String(graph.links.length)],
        ...(legacy.length
          ? [
              ["Legacy streams", String(legacy.filter(isLegacyRoot).length)] as const,
              ["Legacy files", String(legacy.length)] as const,
            ]
          : []),
      ],
    )}</header>`,
    `<nav aria-label="Documents"><ol>${documents.map((document) => `<li><a href="#${anchors.of(document.path)}">${escapeHtml(document.path)}</a></li>`).join("")}</ol></nav>`,
    streams.length
      ? `<section aria-labelledby="streams-heading"><h2 id="streams-heading">Streams</h2>${streams.map((stream) => renderStream(stream, graph, anchors)).join("")}</section>`
      : "",
    legacy.length
      ? `<section aria-labelledby="legacy-heading"><h2 id="legacy-heading">Legacy Markdown state</h2><ul>${legacy.map((issue) => `<li><code>${escapeHtml(issue.path)}</code> ${escapeHtml(isLegacyRoot(issue) ? issue.message : "is a legacy Markdown document, left as written")}</li>`).join("")}</ul></section>`
      : "",
    `<section aria-labelledby="documents-heading"><h2 id="documents-heading">Documents</h2>${documents.map((document) => renderDocument(document, graph, anchors)).join("")}</section>`,
    "</main></body></html>",
  ].join("");
}

/**
 * tells a legacy stream's root from any other legacy file
 * @param issue a `legacy_stream` issue
 * @returns true when the issue names a stream's `state.md`
 */
function isLegacyRoot(issue: StateIssue): boolean {
  return /^(?:works|archive)\/[^/]+\/state\.md$/.test(issue.path);
}

/**
 * assigns every document a distinct id derived from its path, in path order, so
 * paths that slug alike (`works/x/state/plan.mdcx`, `works/x-state/plan.mdcx`)
 * still get their own anchors
 * @param documents documents in code-unit path order
 * @returns the anchors
 */
function anchorsOf(documents: readonly AnyDecodedDocument[]): Anchors {
  const ids = new Map<string, string>();
  const taken = new Set<string>();

  for (const { path } of documents) {
    const slug = `doc-${path.replace(/[^A-Za-z0-9]+/gu, "-")}`;
    let id = slug;

    for (let suffix = 2; taken.has(id); suffix += 1) id = `${slug}-${suffix}`;
    taken.add(id);
    ids.set(path, id);
  }

  // a slug never holds "--", so the first "--" separates document from ref
  return {
    documents: ids,
    of: (path, ref) =>
      `${ids.get(path) ?? ""}${ref === undefined ? "" : `--${ref}`}`,
  };
}

/**
 * maps each entity ref a document's values may name to its anchor; a child
 * stream's dependencies also name tasks of the root registry it mirrors
 * @param document decoded document
 * @param graph graph holding the root registry
 * @param anchors dashboard ids
 * @returns anchor by ref, the document's own refs winning
 */
function refAnchors(
  document: AnyDecodedDocument,
  graph: StateGraph,
  anchors: Anchors,
): ReadonlyMap<string, string> {
  const registry =
    document.kind === "stream" && document.attributes.role === "child"
      ? graph.documents.get(`${streamOf(document.path) ?? ""}/state.mdcx`)
      : undefined;

  return new Map(
    [registry, document].flatMap((owner) =>
      (owner?.blocks ?? []).flatMap((block) =>
        "ref" in block
          ? [[block.ref, anchors.of(owner!.path, block.ref)] as const]
          : [],
      ),
    ),
  );
}

/**
 * renders one stream's headline state and task board
 * @param stream decoded stream document
 * @param graph graph the stream belongs to, for its root registry
 * @param anchors dashboard ids
 * @returns the stream card
 */
function renderStream(
  stream: DecodedDocument<"stream">,
  graph: StateGraph,
  anchors: Anchors,
): string {
  const anchor = anchors.of(stream.path);
  const attributes = stream.attributes;
  const tasks = entitiesOf(stream, "task");
  const refs = refAnchors(stream, graph, anchors);
  const refLink = (ref: string): string => {
    const target = refs.get(ref);

    return target
      ? `<a href="#${escapeHtml(target)}">${escapeHtml(ref)}</a>`
      : escapeHtml(ref);
  };
  const rows = tasks.map(
    (task) =>
      `<tr><th scope="row">${refLink(task.ref)}</th><td>${renderBadge(task.attributes.status)}${task.attributes.required ? "" : " <small>optional</small>"}</td><td>${escapeHtml(task.attributes.summary)}</td><td>${task.attributes.dependsOn.map(refLink).join(", ") || '<span class="muted">None</span>'}</td><td>${escapeHtml(task.attributes.owner.role)}</td></tr>`,
  );

  return `<article class="card stream" aria-labelledby="${anchor}-stream"><header><h3 id="${anchor}-stream"><a href="#${anchor}">${escapeHtml(attributes.workId)}</a></h3>${"phase" in attributes ? renderBadge(attributes.phase) : renderBadge(attributes.role)}</header>${renderMetrics(
    [
      ["Role", attributes.role],
      ["State revision", String(attributes.stateRevision)],
      [
        "Current task",
        "currentTask" in attributes ? attributes.currentTask : undefined,
      ],
      [
        "Next action",
        "nextAction" in attributes ? attributes.nextAction : undefined,
      ],
      ["Updated", attributes.updated],
      // a child stream mirrors its root, which carries the stream's approvals
      ...(attributes.role === "root"
        ? ([
            ["Charter", approvalLabel(graph, `${streamOf(stream.path) ?? ""}/goal.mdcx`)],
            ["Plan", approvalLabel(graph, `${streamOf(stream.path) ?? ""}/plan.mdcx`)],
          ] as const)
        : []),
    ],
  )}${rows.length ? `<div class="table-wrap"><table><thead><tr><th scope="col">Task</th><th scope="col">Status</th><th scope="col">Summary</th><th scope="col">Depends on</th><th scope="col">Owner</th></tr></thead><tbody>${rows.join("")}</tbody></table></div>` : '<p class="empty">No tasks recorded.</p>'}</article>`;
}

/**
 * names a stream document's approval status, derived from its stream's approval nodes
 * @param graph graph that may hold the document and its stream's `approvals.mdcx`
 * @param path state-root-relative document path
 * @returns `approved`, `approval lapsed`, or `not approved`; undefined where the graph lacks the document
 */
function approvalLabel(graph: StateGraph, path: string): string | undefined {
  if (!graph.documents.has(path)) return undefined;

  const { approved, lapsed } = approvalOf(graph, path);

  if (approved) return "approved";

  return lapsed ? "approval lapsed" : "not approved";
}

/**
 * renders one document: its root attributes, then its prose and entities in source order
 * @param document decoded document
 * @param graph graph the document belongs to, for link anchors
 * @param anchors dashboard ids
 * @returns the document section
 */
function renderDocument(
  document: AnyDecodedDocument,
  graph: StateGraph,
  anchors: Anchors,
): string {
  const anchor = anchors.of(document.path);
  const context: ValueContext = {
    links: linkAnchors(document, graph, anchors),
    refs: refAnchors(document, graph, anchors),
  };
  // every document repeats its schema version, so only the root drops it; nested values keep every key
  const { schema: _schema, ...attributes } = document.attributes;
  const blocks = document.blocks.map((block) =>
    "prose" in block
      ? `<div class="prose">${renderMarkdown(block.prose)}</div>`
      : `<article class="entity" id="${escapeHtml(anchors.of(document.path, block.ref))}"><header>${renderBadge(block.type)} <code>#${escapeHtml(block.ref)}</code></header>${renderAttributes(block.attributes, context, block.ref)}${block.body ? `<div class="prose">${renderMarkdown(block.body)}</div>` : ""}</article>`,
  );

  return `<section class="document" id="${anchor}" aria-labelledby="${anchor}-heading"><header><p class="eyebrow">${escapeHtml(document.kind)}</p><h3 id="${anchor}-heading">${escapeHtml(document.path)}</h3></header>${renderAttributes(attributes, context, "")}${blocks.join("")}</section>`;
}

/**
 * maps each link value of a document to the dashboard anchor of its loaded target
 * @param document decoded document
 * @param graph graph holding the targets
 * @param anchors dashboard ids
 * @returns anchor by link value, grouped by owning ref
 */
function linkAnchors(
  document: AnyDecodedDocument,
  graph: StateGraph,
  anchors: Anchors,
): ReadonlyMap<string, ReadonlyMap<string, string>> {
  const links = new Map<string, Map<string, string>>();

  for (const { ref = "", link } of documentReferences(document)) {
    const resolved = resolveLink(document.path, link);

    if (!resolved || !graph.documents.has(resolved.target)) continue;

    const owned = links.get(ref) ?? new Map<string, string>();
    owned.set(link, anchors.of(resolved.target, resolved.targetRef));
    links.set(ref, owned);
  }

  return links;
}

/**
 * renders attributes as a definition list
 * @param attributes decoded attributes
 * @param context link context of the owning document
 * @param ref owning entity ref, "" for the root
 * @returns the definition list, or "" when there are none
 */
function renderAttributes(
  attributes: object,
  context: ValueContext,
  ref: string,
): string {
  const entries = Object.entries(attributes);

  return entries.length
    ? `<dl class="attributes">${entries.map(([key, value]) => `<div><dt>${escapeHtml(key)}</dt><dd>${renderValue(value, context, ref)}</dd></div>`).join("")}</dl>`
    : "";
}

/**
 * renders one attribute value: links become anchors, structures nest
 * @param value decoded value
 * @param context link context of the owning document
 * @param ref owning entity ref, "" for the root
 * @returns HTML
 */
function renderValue(
  value: unknown,
  context: ValueContext,
  ref: string,
): string {
  if (value === undefined || value === null)
    return '<span class="muted">—</span>';

  if (Array.isArray(value)) {
    return value.length
      ? `<ul>${value.map((item) => `<li>${renderValue(item, context, ref)}</li>`).join("")}</ul>`
      : '<span class="muted">None</span>';
  }

  if (typeof value === "object") return renderAttributes(value, context, ref);

  const text = String(value);
  const linked = context.links.get(ref)?.get(text);

  if (linked) return `<a href="#${escapeHtml(linked)}">${escapeHtml(text)}</a>`;

  const named = context.refs.get(text);

  if (named) return `<a href="#${escapeHtml(named)}">${escapeHtml(text)}</a>`;

  return /^https?:\/\//iu.test(text) && isSafeUrl(text)
    ? `<a href="${escapeHtml(text)}" rel="noreferrer">${escapeHtml(text)}</a>`
    : escapeHtml(text);
}

/**
 * renders Markdown prose through the contextual-markdown parser, escaping every text value
 * @param source canonical Markdown
 * @returns HTML
 */
function renderMarkdown(source: string): string {
  const root = parse(source).json() as MarkdownNode;

  return (root.children ?? []).map(renderNode).join("");
}

/**
 * renders one Markdown node; headings sit below the document heading, unknown nodes keep their text
 * @param node Markdown node
 * @returns HTML
 */
function renderNode(node: MarkdownNode): string {
  const inner = (): string => (node.children ?? []).map(renderNode).join("");

  switch (node.type) {
    case "heading": {
      const level = Math.min((node.depth ?? 1) + 3, 6);

      return `<h${level}>${inner()}</h${level}>`;
    }
    case "paragraph":
      return `<p>${inner()}</p>`;
    case "list":
      return node.ordered ? `<ol>${inner()}</ol>` : `<ul>${inner()}</ul>`;
    case "listItem":
      return `<li>${inner()}</li>`;
    case "blockquote":
      return `<blockquote>${inner()}</blockquote>`;
    case "emphasis":
      return `<em>${inner()}</em>`;
    case "strong":
      return `<strong>${inner()}</strong>`;
    case "inlineCode":
      return `<code>${escapeHtml(node.value ?? "")}</code>`;
    case "code":
      return `<pre><code>${escapeHtml(node.value ?? "")}</code></pre>`;
    case "link":
      return node.url && isSafeUrl(node.url)
        ? `<a href="${escapeHtml(node.url)}" rel="noreferrer">${inner()}</a>`
        : inner();
    // a dashboard never fetches what state prose points at, so an image shows as its alt text, linked when safe
    case "image": {
      const alt = escapeHtml(node.alt || node.url || "image");

      return node.url && isSafeUrl(node.url)
        ? `<a href="${escapeHtml(node.url)}" rel="noreferrer">${alt}</a>`
        : alt;
    }
    case "table": {
      const [head, ...body] = node.children ?? [];
      const row = (cells: MarkdownNode | undefined, tag: "th" | "td"): string =>
        `<tr>${(cells?.children ?? [])
          .map(
            (cell) =>
              `<${tag}${tag === "th" ? ' scope="col"' : ""}>${(cell.children ?? []).map(renderNode).join("")}</${tag}>`,
          )
          .join("")}</tr>`;

      return `<div class="table-wrap"><table><thead>${row(head, "th")}</thead><tbody>${body.map((cells) => row(cells, "td")).join("")}</tbody></table></div>`;
    }
    case "thematicBreak":
      return "<hr>";
    case "break":
      return "<br>";
    default:
      return node.value === undefined ? inner() : escapeHtml(node.value);
  }
}

/**
 * renders labelled metrics, omitting absent values
 * @param metrics label and value pairs
 * @returns the metric list
 */
function renderMetrics(
  metrics: readonly (readonly [string, string | undefined])[],
): string {
  return `<dl class="metrics">${metrics
    .filter((metric): metric is readonly [string, string] => !!metric[1])
    .map(
      ([label, value]) =>
        `<div><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value)}</dd></div>`,
    )
    .join("")}</dl>`;
}

/**
 * renders a status-like value as a badge whose class carries its slug
 * @param value status text
 * @returns the badge
 */
function renderBadge(value: string): string {
  const slug = value.toLowerCase().replace(/[^a-z0-9]+/gu, "-");

  return `<span class="badge status-${slug}">${escapeHtml(value)}</span>`;
}

/**
 * orders strings by UTF-16 code units, independent of the runtime's locale data
 * @param left first string
 * @param right second string
 * @returns negative, zero, or positive as for a sort comparator
 */
function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * tells whether a URL is safe to place in an href: it must be exactly what a
 * browser resolves, so a value that changes when trimmed (browsers strip the
 * padding before reading the scheme) or when its character references are
 * decoded is refused outright, as is any scheme outside http, https, and mailto
 * @param uri candidate URL
 * @returns true for relative, http, https, and mailto URLs without control characters
 */
function isSafeUrl(uri: string): boolean {
  if (
    !uri ||
    uri !== uri.trim() ||
    CHARACTER_REFERENCE.test(uri) ||
    uri.startsWith("//") ||
    uri.includes("\\") ||
    /[\u0000-\u001f\u007f]/u.test(uri)
  )
    return false;

  const scheme = /^([a-z][a-z0-9+.-]*):/iu.exec(uri)?.[1]?.toLowerCase();

  return (
    scheme === undefined ||
    scheme === "http" ||
    scheme === "https" ||
    scheme === "mailto"
  );
}

/** an HTML character reference: numeric with or without its `;`, named with it */
const CHARACTER_REFERENCE = /&(?:#(?:x[0-9a-f]+|[0-9]+)|[a-z][a-z0-9]*;)/iu;

/**
 * escapes text for HTML element content and quoted attribute values
 * @param value raw text
 * @returns escaped text
 */
function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

const DASHBOARD_CSS = `:root{color-scheme:light dark;--canvas:#f5f3ed;--surface:#fffdfa;--ink:#171612;--muted:#68645b;--border:#d9d4c8;--accent:#c65f40;--good:#38714c;--warn:#a25137;font-family:"Avenir Next",Avenir,"Segoe UI",sans-serif}*{box-sizing:border-box}html{scroll-behavior:smooth}body{margin:0;background:var(--canvas);color:var(--ink)}a{color:inherit;text-decoration-color:var(--accent);text-underline-offset:.2em}.skip-link{position:absolute;left:-9999px}.skip-link:focus{left:1rem;top:1rem;background:var(--surface);padding:.75rem;z-index:2}.state-page{width:min(82rem,calc(100% - 2rem));margin:auto;padding:3rem 0 6rem}.state-hero{border-bottom:1px solid var(--border);padding-bottom:2rem}.eyebrow,.badge{text-transform:uppercase;letter-spacing:.08em;font-size:.72rem;font-weight:750;color:var(--accent)}h1,h2,h3{font-family:"Iowan Old Style",Georgia,serif}h1{font-size:clamp(2rem,6vw,4rem);line-height:1;margin:.25rem 0 1rem;overflow-wrap:anywhere}h2{font-size:2rem;margin-top:3rem}h3{font-size:1.4rem;margin:.35rem 0;overflow-wrap:anywhere}nav ol{display:flex;flex-wrap:wrap;gap:.4rem 1rem;padding:0;list-style:none;font-size:.85rem}.card,.document{background:var(--surface);border:1px solid var(--border);border-radius:1rem;padding:clamp(1rem,3vw,1.5rem);margin-bottom:1.25rem}.card header{display:flex;justify-content:space-between;gap:.5rem;align-items:center}.entity{border-top:1px solid var(--border);padding:.75rem 0}.metrics{display:flex;flex-wrap:wrap;gap:.7rem 1.5rem;margin:0}.metrics dt,.attributes dt,small,.muted{color:var(--muted);font-size:.78rem}.metrics dd{margin:0;font-weight:700}.attributes{display:grid;grid-template-columns:minmax(7rem,max-content) 1fr;gap:.3rem 1rem;margin:.5rem 0}.attributes div{display:contents}.attributes dd{margin:0;overflow-wrap:anywhere}.attributes ul{margin:0;padding-left:1.1rem}.badge{display:inline-block;border:1px solid currentColor;border-radius:999px;padding:.2rem .45rem}.status-done,.status-completed,.status-merged,.status-approved,.status-fixed{color:var(--good)}.status-blocked,.status-failed,.status-open{color:var(--warn)}.table-wrap{overflow-x:auto}table{border-collapse:collapse;width:100%;font-size:.9rem}th,td{text-align:left;vertical-align:top;border-bottom:1px solid var(--border);padding:.6rem}pre{overflow-x:auto}.empty{color:var(--muted);font-style:italic}@media(max-width:48rem){.state-page{width:calc(100% - 2rem);padding-top:2rem}.attributes{grid-template-columns:1fr}}@media(prefers-color-scheme:dark){:root{--canvas:#1e1d1a;--surface:#292722;--ink:#f3efe5;--muted:#c0b9aa;--border:#4b473e;--accent:#ea8968;--good:#7bc28e;--warn:#f19a78}}@media(prefers-reduced-motion:reduce){html{scroll-behavior:auto}}`;
