import { readFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import { describe, expect, it } from "vitest";

import { readRun, renderRun } from "./render-page/run.ts";
import { removeDirectory, temporaryDirectory } from "./test-support.ts";

/** the scripts directory, which every path below is relative to. */
const scripts = import.meta.dirname;

/** the example set, which is what the skill ships as its own documentation. */
const RUN = join(scripts, "..", "examples", "data", "run.json");

/** the block dispatcher, read for the list of types it actually handles. */
const DISPATCHER = join(scripts, "render-page", "block.ts");

/** the inline vocabulary, read for the list of run kinds it actually accepts. */
const INLINE = join(scripts, "render-page", "types", "inline.ts");

/** the reference whose mode table is how a reader reaches each board. */

/**
 * elements whose reference is fetched without the reader doing anything.
 *
 * an `<a href>` is deliberately not here: a link costs nothing until it is
 * followed, and counting it as a network request would forbid a board from
 * citing anything that lives on the web.
 */
const SUBRESOURCE = new Set([
  "audio",
  "embed",
  "iframe",
  "image",
  "img",
  "input",
  "link",
  "object",
  "script",
  "source",
  "track",
  "use",
  "video",
]);

/** every opening tag, so a subresource can be told from a link. */
const TAG = /<([a-z][a-z0-9-]*)\b([^>]*)>/gi;

/** one reference attribute, in any of the three shapes HTML allows. */
const REFERENCE =
  /\s(?:src|href|srcset|data|poster)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;

/** a reference that names a scheme or a protocol-relative host. */
const REMOTE = /^\s*(?:[a-z][a-z0-9+.-]*:|\/\/)/i;

/** a reference that resolves without leaving the document. */
const LOCAL = /^\s*(?:data:|mailto:|about:blank|#|$)/i;

/** a stylesheet reaching for another file. */
const CSS_URL = /url\(\s*['"]?\s*((?:https?:|\/\/)[^'")]+)/gi;

/** the packed prototype inside a frame, which is a document of its own. */
const SRCDOC = /srcdoc="([^"]*)"/gi;

/** undoes the escaping a value went through to sit inside an attribute. */
function unescapeHtml(text: string): string {
  return text
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&amp;", "&");
}

/**
 * lists every reference in a document that would cost a network request.
 *
 * the frame's packed document is unescaped and scanned as a document rather
 * than trusted, because that is where a prototype's own stylesheets and
 * scripts end up and it is the one place a missed reference would hide.
 * @param html the rendered document
 * @returns each fetched remote reference, as `<element> value`
 */
function fetchedRemotely(html: string): string[] {
  const found: string[] = [];
  for (const [, element, attributes] of html.matchAll(TAG)) {
    for (const match of attributes!.matchAll(REFERENCE)) {
      const value = unescapeHtml(match[1] ?? match[2] ?? match[3] ?? "");
      // an SVG namespace is an identifier the parser reads, never a fetch
      if (element!.toLowerCase() === "svg") continue;
      if (value.startsWith("http://www.w3.org/")) continue;
      if (LOCAL.test(value) || !REMOTE.test(value)) continue;
      if (SUBRESOURCE.has(element!.toLowerCase()))
        found.push(`<${element}> ${value}`);
    }
  }
  for (const [, url] of html.matchAll(CSS_URL)) found.push(`url() ${url}`);
  for (const [, frame] of html.matchAll(SRCDOC))
    found.push(...fetchedRemotely(unescapeHtml(frame!)));

  return found;
}

/**
 * every stylesheet the CLI layer ships only to the boards that need it.
 *
 * the marker is a rule the sheet opens with rather than the whole sheet,
 * because what is being asked is whether the bytes arrived at all. One block
 * per sheet, never a list: the quiz row once read `["quiz", "gate"]`, and
 * because the single board using either uses both, no fixture in the set could
 * tell the disjunction from either half of it. A gate now refuses a page that
 * asks no quiz questions, so the question alone decides the sheet.
 */
const SHEETS = [
  { type: "observations", marker: ".observation-tick{" },
  { type: "deviations", marker: ".deviation-pair{" },
  { type: "ledger", marker: ".ledger-entry{" },
  { type: "quiz", marker: ".quiz-option{" },
  { type: "variants", marker: ".variants-grid{" },
];

/** collects every `type` and `kind` an authored board uses, at any depth. */
function vocabularyOf(node: unknown, into: Record<string, Set<string>>): void {
  if (Array.isArray(node)) {
    for (const value of node) vocabularyOf(value, into);

    return;
  }
  if (!node || typeof node !== "object") return;

  const record = node as Record<string, unknown>;
  for (const [field, bucket] of [
    ["type", "block"],
    ["kind", "run"],
  ] as const)
    if (typeof record[field] === "string") into[bucket]!.add(record[field]);
  for (const value of Object.values(record)) vocabularyOf(value, into);
}

/** renders the whole example set and returns each board's HTML. */
async function renderExamples(): Promise<Record<string, string>> {
  const out = await temporaryDirectory();
  try {
    const written = await renderRun(RUN, out);
    const boards = await Promise.all(
      written.map(async (file) => [file, await readFile(file, "utf8")] as const),
    );

    return Object.fromEntries(boards);
  } finally {
    await removeDirectory(out);
  }
}

/** reads the vocabulary every board in the set actually uses. */
async function usedVocabulary(): Promise<Record<string, Set<string>>> {
  const into = { block: new Set<string>(), run: new Set<string>() };
  const run = readRun(await readFile(RUN, "utf8"), RUN);
  for (const board of run.boards)
    vocabularyOf(
      JSON.parse(await readFile(join(dirname(RUN), board.data), "utf8")),
      into,
    );

  return into;
}

// rendered at load rather than per test: one render takes about two seconds
// alone, several times that under a parallel full run, and file loading is not
// bound by the test timeout. Every assertion reads the first render; the
// determinism test compares it with the second, independent one
const boards = await renderExamples();
const again = await renderExamples();

describe("the example board set", () => {
  it("should render every board the run declares", async () => {
    const declared = readRun(await readFile(RUN, "utf8"), RUN).boards.map(
      ({ out }) => basename(out),
    );

    const rendered = Object.keys(boards).map((file) => basename(file));

    expect(rendered.sort()).toEqual(declared.sort());
    for (const [file, html] of Object.entries(boards))
      expect(html, file).toMatch(/^<!doctype html>/u);
  });

  it("should render the same bytes twice, from two directories", () => {
    // a rendered board is reviewable only where a diff that shows a change is
    // a change. Nothing in the render path reads a clock today, but three
    // formatters run as subprocesses and the output directory is handed in,
    // so a stamp, a random id or a leaked path would all land here. The two
    // renders go to two temporary directories, which is why the comparison is
    // by name: a directory that reached the bytes shows up as a difference
    const named = (set: Record<string, string>): Map<string, string> =>
      new Map(Object.entries(set).map(([file, html]) => [basename(file), html]));
    const before = named(boards);
    const after = named(again);

    expect([...after.keys()]).toStrictEqual([...before.keys()]);
    for (const [name, html] of before) expect(after.get(name), name).toBe(html);
  });

  it("should fetch nothing over the network, in any board", () => {
    for (const [file, html] of Object.entries(boards))
      expect(fetchedRemotely(html), file).toEqual([]);
  });

  it("should emit no presentation marker on any board", () => {
    // `directions/presentation/coverage.md` used to require a
    // `data-presentation-pattern` on every demonstration and named a template
    // test that read them; the test does not exist and the renderer stopped
    // emitting them, so the document said both things at once. It now says
    // there are none, and this is what holds that sentence true
    for (const [file, html] of Object.entries(boards))
      expect(html.includes("data-presentation-pattern"), file).toBe(false);
  });

  it("should render every block type the dispatcher handles", async () => {
    // read from the dispatcher rather than listed here: a hand-kept list is
    // one somebody forgets to extend, and a block type that reaches no board
    // is exactly the thing this test exists to catch
    const dispatcher = await readFile(DISPATCHER, "utf8");
    const handled = [...dispatcher.matchAll(/case "([a-z-]+)":/gu)].map(
      ([, type]) => type!,
    );
    const { block } = await usedVocabulary();

    expect(handled.filter((type) => !block!.has(type))).toEqual([]);
  });

  it("should carry a format's sheet only into a board that draws it", async () => {
    // the sheets are appended per board, which is what keeps a board holding
    // no card, no excerpt and no departure at exactly the bytes it rendered
    // before those formats existed. Every conditional sheet is checked, not
    // one of them: the first was written against one sheet and the two added
    // beside it inherited no cover at all
    const run = readRun(await readFile(RUN, "utf8"), RUN);
    const drawn = SHEETS.map(() => new Set<string>());
    for (const board of run.boards) {
      const into = { block: new Set<string>(), run: new Set<string>() };
      vocabularyOf(
        JSON.parse(await readFile(join(dirname(RUN), board.data), "utf8")),
        into,
      );
      for (const [index, sheet] of SHEETS.entries())
        if (into.block.has(sheet.type))
          drawn[index]!.add(basename(board.out));
    }
    for (const [index, sheet] of SHEETS.entries()) {
      const carrying = Object.entries(boards)
        .filter(([, html]) => html.includes(sheet.marker))
        .map(([file]) => basename(file));

      expect(drawn[index]!.size, sheet.marker).toBeGreaterThan(0);
      expect(carrying.sort(), sheet.marker).toEqual([...drawn[index]!].sort());
    }
  });

  it("should use every inline run kind the format accepts", async () => {
    const inline = await readFile(INLINE, "utf8");
    const accepted = [...inline.matchAll(/kind: "([a-z]+)"/gu)].map(
      ([, kind]) => kind!,
    );
    const { run } = await usedVocabulary();

    expect(accepted.filter((kind) => !run!.has(kind))).toEqual([]);
  });
});
