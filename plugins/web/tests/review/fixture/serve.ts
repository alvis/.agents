#!/usr/bin/env bun
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, normalize } from "node:path";
import { parseArgs } from "node:util";

import { VARIANTS } from "./variants.ts";

import type { IncomingMessage, ServerResponse } from "node:http";

import type { SiteVariant, VariantName } from "./variants.ts";

/** one routed page of the site */
interface Page {
  /** document title shown in the tab */
  readonly title: string;
  /** meta description for search engines and link previews */
  readonly description: string;
  /** file under `pages/` holding the main content */
  readonly file: string;
  /** primary navigation entry this page belongs to, if any */
  readonly section?: NavSection;
}

/** one searchable document */
interface SearchEntry {
  /** address of the document */
  readonly path: string;
  /** document heading */
  readonly title: string;
  /** body text searched when matching full text */
  readonly text: string;
  /** one-line summary shown under the result */
  readonly summary: string;
}

/** parsed command-line options */
interface ServeOptions {
  /** site build to render */
  readonly variant: VariantName;
  /** TCP port bound on localhost */
  readonly port: number;
}

/** outcome of parsing the command line */
type ParsedOptions =
  | { readonly ok: true; readonly options: ServeOptions }
  | { readonly ok: false; readonly message: string };

/** primary navigation entries */
type NavSection = "home" | "docs" | "search" | "signup";

const FIXTURE_ROOT = import.meta.dirname;
/** images arrive this long after the request, as they would from an image host over a real connection */
const IMAGE_LATENCY_MS = 1500;
const MIME_TYPES: Readonly<Record<string, string>> = {
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".html": "text/html; charset=utf-8",
};
const IMAGE_EXTENSIONS = new Set([".svg", ".png", ".jpg", ".webp"]);
const NAV: readonly { readonly section: NavSection; readonly label: string; readonly href: string }[] = [
  { section: "docs", label: "Docs", href: "/docs" },
  { section: "search", label: "Search", href: "/search" },
];
const PAGES: Readonly<Record<string, Page>> = {
  "/": {
    title: "Cairnfile — release checklists that run",
    description: "Cairnfile turns the release checklist in your repository into a check that passes or fails.",
    file: "home.html",
    section: "home",
  },
  "/docs": {
    title: "Docs — Cairnfile",
    description: "Guides and reference for Cairnfile.",
    file: "docs.html",
    section: "docs",
  },
  "/docs/quickstart": {
    title: "Quickstart — Cairnfile",
    description: "Run your first Cairnfile check in five steps, in any empty folder.",
    file: "quickstart.html",
    section: "docs",
  },
  "/docs/checklists": {
    title: "Writing checklists — Cairnfile",
    description: "How Cairnfile reads checklist items.",
    file: "checklists.html",
    section: "docs",
  },
  "/docs/config": {
    title: "Configuration reference — Cairnfile",
    description: "Every key in cairn.toml.",
    file: "config.html",
    section: "docs",
  },
  "/docs/ci": {
    title: "Running in CI — Cairnfile",
    description: "Fail a pipeline while release items are still open.",
    file: "ci.html",
    section: "docs",
  },
  "/search": {
    title: "Search — Cairnfile",
    description: "Search the Cairnfile docs.",
    file: "search.html",
    section: "search",
  },
  "/signup": {
    title: "Start your trial — Cairnfile",
    description: "Create a free 14-day Cairnfile trial workspace.",
    file: "signup.html",
    section: "signup",
  },
};
const SEARCH_INDEX: readonly SearchEntry[] = [
  {
    path: "/docs/quickstart",
    title: "Quickstart",
    summary: "Run your first check in five steps, in any empty folder.",
    text: "install get started first check setup folder checklist cairn.toml run shell terminal command",
  },
  {
    path: "/docs/checklists",
    title: "Writing checklists",
    summary: "How Cairnfile reads open and done items in Markdown.",
    text: "markdown items open done task list format checkbox release notes changelog",
  },
  {
    path: "/docs/config",
    title: "Configuration reference",
    summary: "The keys cairn.toml needs and what each one does.",
    text: "cairn.toml config settings project checklist path keys defaults options toml",
  },
  {
    path: "/docs/ci",
    title: "Running in CI",
    summary: "Fail a pipeline while release items are still open.",
    text: "continuous integration pipeline github actions gitlab exit code automation ci fail failing check gate block stop deploy release",
  },
];

main();

/** parses the command line, then serves the chosen variant on localhost */
function main(): void {
  const parsed = parseOptions(process.argv.slice(2));
  if (!parsed.ok) {
    process.stderr.write(`${parsed.message}\nusage: bun serve.ts --variant seeded|clean --port <n>\n`);
    process.exit(2);
  }
  const { variant, port } = parsed.options;
  const site = VARIANTS[variant];
  const server = createServer((request, response) => {
    handle(site, request, response);
  });
  server.listen(port, "127.0.0.1", () => {
    process.stdout.write(`Cairnfile (${variant}) on http://localhost:${port}\n`);
  });
}

/**
 * validates `--variant` and `--port`
 * @param argv arguments after the script path
 * @returns the options, or a message naming the first invalid argument
 */
function parseOptions(argv: readonly string[]): ParsedOptions {
  const { values } = parseArgs({
    args: [...argv],
    options: { variant: { type: "string" }, port: { type: "string" } },
    strict: true,
  });
  if (values.variant !== "seeded" && values.variant !== "clean") {
    return { ok: false, message: `--variant must be seeded or clean, got ${values.variant ?? "nothing"}` };
  }
  const port = Number(values.port);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    return { ok: false, message: `--port must be an integer from 1 to 65535, got ${values.port ?? "nothing"}` };
  }

  return { ok: true, options: { variant: values.variant, port } };
}

/**
 * answers one request with a page, an asset, or a 404
 * @param site variant being served
 * @param request incoming request
 * @param response response to write
 */
function handle(site: SiteVariant, request: IncomingMessage, response: ServerResponse): void {
  const address = `http://localhost${request.url ?? "/"}`;
  if (!URL.canParse(address)) {
    serveNotFound(site, address, response);

    return;
  }
  const url = new URL(address);
  const path = url.pathname.length > 1 ? url.pathname.replace(/\/+$/, "") : url.pathname;
  if (path.startsWith("/assets/")) {
    serveAsset(path, response);

    return;
  }
  const page = PAGES[path];
  if (page === undefined) {
    serveNotFound(site, path, response);

    return;
  }
  const query = (url.searchParams.get("q") ?? "").trim();
  const blankSearch = url.searchParams.has("q") && query === "";
  const main = render(page.file, {
    ...site.slots,
    query: escapeHtml(query),
    results: query === "" ? docsIndex(blankSearch) : searchResults(site, query),
    searchFocus: blankSearch ? "autofocus" : "",
  });
  send(response, 200, MIME_TYPES[".html"], layout(site, page, main));
}

/**
 * wraps page content in the shared document shell
 * @param site variant being served
 * @param page routed page
 * @param main rendered main content
 * @returns the complete HTML document
 */
function layout(site: SiteVariant, page: Page, main: string): string {
  const flags = Object.entries(site.flags)
    .map(([name, value]) => ` data-${name}="${value}"`)
    .join("");

  const headerAction =
    page.section === "signup" ? "" : '<a class="button button-primary header-action" href="/signup">Start free trial</a>';

  return render("layout.html", {
    flags,
    title: escapeHtml(page.title),
    description: escapeHtml(page.description),
    nav: navigation(page.section),
    headerAction,
    main,
  });
}

/**
 * builds the primary navigation, marking the current section while keeping it a link to the section's start
 * @param current section of the page being rendered
 * @returns navigation list items
 */
function navigation(current: NavSection | undefined): string {
  return NAV.map(({ section, label, href }) =>
    section === current
      ? `<li><a class="nav-link" href="${href}" aria-current="page">${label}</a></li>`
      : `<li><a class="nav-link" href="${href}">${label}</a></li>`,
  ).join("");
}

/**
 * lists every document for a search page that has no query yet
 * @param blankSearch whether the visitor submitted an empty search field
 * @returns a prompt followed by the documents
 */
function docsIndex(blankSearch: boolean): string {
  const prompt = blankSearch ? "Type a word to search for, or open one of these pages:" : "Or open one of these pages:";

  return `<p class="search-count" role="status">${prompt}</p>${resultList(SEARCH_INDEX)}`;
}

/**
 * renders documents as a list of links with their summaries
 * @param entries documents in display order
 * @returns list markup
 */
function resultList(entries: readonly SearchEntry[]): string {
  const items = entries.map(
    (entry) =>
      `<li class="result"><a class="result-link" href="${entry.path}">${entry.title}</a><p class="result-summary">${entry.summary}</p></li>`,
  );

  return `<ol class="results">${items.join("")}</ol>`;
}

/**
 * renders search results, title matches first, or the empty state for a query
 * @param site variant being served
 * @param query trimmed search text
 * @returns result markup
 */
function searchResults(site: SiteVariant, query: string): string {
  const terms = query.toLowerCase().split(/\s+/);
  const fullText = site.flags["search-match"] === "text";
  const hits = SEARCH_INDEX.filter((entry) => {
    const haystack = fullText ? `${entry.title} ${entry.text}`.toLowerCase() : entry.title.toLowerCase();

    return terms.every((term) => haystack.includes(term));
  });
  if (hits.length === 0) return render("search-empty.html", { ...site.slots, query: escapeHtml(query) });
  const inTitle = (entry: SearchEntry): boolean => terms.every((term) => entry.title.toLowerCase().includes(term));
  const ranked = [...hits.filter(inTitle), ...hits.filter((hit) => !inTitle(hit))];
  const count = hits.length === 1 ? "1 page matches" : `${hits.length} pages match`;

  return `<p class="search-count" role="status">${count} “${escapeHtml(query)}”</p>${resultList(ranked)}`;
}

/**
 * serves a file from `assets/`, delaying images to model a real connection
 * @param path request path starting with `/assets/`
 * @param response response to write
 */
function serveAsset(path: string, response: ServerResponse): void {
  const relative = normalize(path.slice("/assets/".length));
  const type = MIME_TYPES[extname(relative)];
  const file = join(FIXTURE_ROOT, "assets", relative);
  if (relative.startsWith("..") || type === undefined || !existsSync(file)) {
    send(response, 404, "text/plain; charset=utf-8", "Not Found");

    return;
  }
  const body = readFileSync(file);
  const delay = IMAGE_EXTENSIONS.has(extname(relative)) ? IMAGE_LATENCY_MS : 0;
  setTimeout(() => {
    send(response, 200, type, body);
  }, delay);
}

/**
 * answers an unknown address with a real 404 status
 * @param site variant being served
 * @param path requested path, echoed on the page
 * @param response response to write
 */
function serveNotFound(site: SiteVariant, path: string, response: ServerResponse): void {
  if (site.notFound === "text") {
    send(response, 404, "text/plain; charset=utf-8", "Not Found");

    return;
  }
  const page: Page = {
    title: "Page not found — Cairnfile",
    description: "This address does not match a Cairnfile page.",
    file: "not-found.html",
  };
  send(response, 404, MIME_TYPES[".html"], layout(site, page, render(page.file, { ...site.slots, path: escapeHtml(path) })));
}

/**
 * fills `{{name}}` placeholders in a page source; an unknown name renders empty and is logged
 * @param file file under `pages/`
 * @param values markup for each placeholder
 * @returns the filled markup
 */
function render(file: string, values: Readonly<Record<string, string>>): string {
  const source = readFileSync(join(FIXTURE_ROOT, "pages", file), "utf8");

  return source.replace(/\{\{(\w+)\}\}/g, (placeholder, name: string) => {
    const value = values[name];
    if (value === undefined) process.stderr.write(`${file}: no value for ${placeholder}\n`);

    return value ?? "";
  });
}

/**
 * writes a complete response with caching disabled so every visit sees fresh files
 * @param response response to write
 * @param status HTTP status code
 * @param type Content-Type header value
 * @param body response body
 */
function send(response: ServerResponse, status: number, type: string, body: string | Buffer): void {
  response.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store" });
  response.end(body);
}

/**
 * escapes text for HTML element and attribute content
 * @param text untrusted text
 * @returns text safe to embed in markup
 */
function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
