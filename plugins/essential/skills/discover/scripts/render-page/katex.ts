import { createHash } from "node:crypto";
import { join } from "node:path";
import { createContext, runInContext } from "node:vm";

import { RenderError } from "./error.ts";
import { katexStylesheet } from "./katex/font.ts";
import { CACHE_ROOT, getVendorBytes, getVendorRuntime } from "./vendor.ts";
import { mathOf } from "./walk.ts";

import type { PlacedMath } from "./walk.ts";
import type { PageData } from "./types.ts";

/** what the builder does with KaTeX once its pinned files have loaded. */
export interface Katex {
  /** typesets one equation, throwing KaTeX's own error for TeX it cannot parse */
  typeset: (tex: string, display: boolean) => string;
  /** KaTeX's stylesheet, its font faces still naming files beside it */
  css: string;
  /** reads one font file the stylesheet names, checked against its pin */
  font: (file: string) => Promise<Uint8Array>;
}

/** the release every pinned digest below was taken from. */
const KATEX_VERSION = "0.19.1";

/** the release's `dist/` directory, which every pinned file is named against. */
const KATEX_CDN_ROOT = `https://cdn.jsdelivr.net/npm/katex@${KATEX_VERSION}/dist/`;

/** where the release's files are kept between runs, beside every other bundle. */
export const KATEX_CACHE = join(CACHE_ROOT, `katex-${KATEX_VERSION}`);

/**
 * the digest of every file this build is willing to use, keyed by its path
 * under `dist/`.
 *
 * the script is evaluated in the builder and the stylesheet and fonts are
 * inlined into every board that sets an equation, so each is checked by its
 * bytes rather than by a version pin: a pin says which release was asked for,
 * and only a digest says which one arrived. Only the woff2 faces are pinned,
 * because a board inlines nothing else. A `Map` rather than an object, because
 * a file name read from the stylesheet must not be answered by
 * `Object.prototype`.
 */
const KATEX_SHA256 = new Map<string, string>(
  Object.entries({
    "katex.min.js":
      "fa140498b8cfc8302cbe5e7cb1bdbc1f952bc38b3fa258ede09e73edbf9a74bc",
    "katex.min.css":
      "00e0b094171b07f58422075f469b4feac2b2f7bce1aeec943c08da4d697f4dcf",
    "fonts/KaTeX_AMS-Regular.woff2":
      "0cdd387c9590a1a9f9794560022dbb59654a7d86f187aa0c81495ad42d3a7308",
    "fonts/KaTeX_Caligraphic-Bold.woff2":
      "de7701e42cf1f4cf0b766c03fb27977207eee2f4fd5d76fa82188406da43ea4c",
    "fonts/KaTeX_Caligraphic-Regular.woff2":
      "5d53e70ad607c2352162dec9e0923fb54ecdafaccbf604cd8dcf7d00facb989b",
    "fonts/KaTeX_Fraktur-Bold.woff2":
      "74444efd593c005e3f4573b44524704c0af0a937fe911cca9e94068d0d140d3f",
    "fonts/KaTeX_Fraktur-Regular.woff2":
      "51814d270d06ff0255dba0799994fa4d8c84d11f09951d47595f4abb1f3602dc",
    "fonts/KaTeX_Main-Bold.woff2":
      "0f60d1b897938ec918c8ce073092411baf9438f6739465693ff18b0f9d20b021",
    "fonts/KaTeX_Main-BoldItalic.woff2":
      "99cd42a3c072d918f2f44984a807cf7aa16e13545fd0875fc07c6c65f99e715b",
    "fonts/KaTeX_Main-Italic.woff2":
      "97479ca6cce906abc961ecac96faa5f9ca2e61b8e7670d475826bcdee9a7c267",
    "fonts/KaTeX_Main-Regular.woff2":
      "c2342cd8b869e01752a9321dc17213fc40d4d04c79688c1d43f2cf316abd7866",
    "fonts/KaTeX_Math-BoldItalic.woff2":
      "dc47344dbb6cb5b655c8460d561f4df5f501b90c804ad3c6cec65fe322351ab1",
    "fonts/KaTeX_Math-Italic.woff2":
      "7af58c5ec8f132a2ddde9027c6d7814decce4d3b822a11192a42a20e2e973264",
    "fonts/KaTeX_SansSerif-Bold.woff2":
      "e99ae51144bf1232efcc1bfe5add36262c6866b0faab24fa75740e1b98577a62",
    "fonts/KaTeX_SansSerif-Italic.woff2":
      "00b26ac825e2095056396e0553b8ac26d3f8ad158c3826e28b4c45b385c4714a",
    "fonts/KaTeX_SansSerif-Regular.woff2":
      "68e8c73ef42afd3ccec58bf0fba302cce448938e7fc020a5e31f8a952eee1342",
    "fonts/KaTeX_Script-Regular.woff2":
      "036d4e95149b69ff9bcc0cd55771efeb25ffa3947293e69acd78d5ac328c684b",
    "fonts/KaTeX_Size1-Regular.woff2":
      "6b47c40166b6dbe21a5dfca7718413f2147fd2399be1ba605d8ad39cedf25dfe",
    "fonts/KaTeX_Size2-Regular.woff2":
      "d04c54219f9eaec6d4d4fd42dfb28785975a4794d6b2fc71e566b9cd6db842dd",
    "fonts/KaTeX_Size3-Regular.woff2":
      "73d591271b1604960cb10bb90fee021670af7297017e0e98480b332d11f51995",
    "fonts/KaTeX_Size4-Regular.woff2":
      "a4af7d414440a1c1790825cfb700cf9cf43b0f2c4b04f0ebc523011ad9853ec0",
    "fonts/KaTeX_Typewriter-Regular.woff2":
      "71d517d67827787cfabdf186914cc3358eda539e37931941f2b2fd4a21f68c0b",
  }),
);

/**
 * the console the bundle sees, defined inside its own realm.
 *
 * `\message`, `\show` and `\errmessage` write to the console from TeX, and a
 * board's build prints nothing per equation; defining the console in the
 * realm rather than handing one in keeps every host object out of it.
 */
const SILENT_CONSOLE =
  "globalThis.console = { log() {}, info() {}, warn() {}, error() {}, debug() {} };";

/**
 * the one call the builder makes, compiled inside the bundle's realm.
 *
 * the options object is built there too, so the bundle is handed nothing but
 * primitives. `strict: "ignore"` is what keeps non-LaTeX input from warning,
 * and `trust` throws rather than answering `false`. A `false` answer
 * does not refuse `\href`, `\url`, `\includegraphics` or `\htmlClass`: KaTeX
 * draws the command's name as red literal text and the build passes, so the
 * reader meets a stray "\href" mid-equation. Throwing turns that into the
 * same refusal by JSON path as any other TeX KaTeX cannot typeset. The markup
 * is inlined verbatim, so nothing in it may come from the author but text
 * KaTeX escaped.
 */
const TYPESET = `(function (tex, displayMode) {
  return katex.renderToString(tex, {
    displayMode: displayMode,
    output: "htmlAndMathml",
    throwOnError: true,
    trust: function (context) {
      throw new Error(
        context.command + " is not allowed on a board: it would draw a link, an image or raw markup",
      );
    },
    strict: "ignore",
  });
})`;

/**
 * refuses any bytes but the ones this build pinned for a file.
 * @param file the file's path under `dist/`
 * @returns a validator naming the file, its cache copy and its URL
 */
export function acceptKatexFile(
  file: string,
): (body: string | Uint8Array, origin?: string) => void {
  return (body, origin = "downloaded") => {
    const pinned = KATEX_SHA256.get(file);
    if (pinned === undefined)
      throw new RenderError(
        `KaTeX ${file} is not one of the files this build pinned, so it cannot be used`,
      );
    const digest = createHash("sha256").update(body).digest("hex");
    if (digest === pinned) return;
    const remedy =
      origin === "cached"
        ? `delete ${join(KATEX_CACHE, file)} so the next run downloads a fresh copy`
        : `check ${KATEX_CDN_ROOT}${file} by hand before trusting it`;
    throw new RenderError(
      `the ${origin} KaTeX ${file} hashes to ${digest}, not the pinned ${pinned}; ${remedy}`,
    );
  };
}

/**
 * evaluates the bundle and hands back the one function this build wants.
 *
 * the digest above is the boundary: only the pinned bytes ever run. The
 * fresh realm is not a second one — `node:vm` is not a security mechanism,
 * and code that sets out to can reach this process from inside it. What the
 * realm does is keep the bundle's globals, and the silenced console, apart
 * from this process's, so a typeset leaves nothing behind and prints nothing.
 * @param source the bundle source
 * @returns the typesetter it published
 */
export function evaluateKatex(source: string): Katex["typeset"] {
  const context = createContext({});
  runInContext(SILENT_CONSOLE, context);
  runInContext(source, context, { timeout: 10_000 });
  if (runInContext("typeof globalThis.katex?.renderToString", context) !== "function")
    throw new RenderError(
      "the KaTeX bundle ran but published no renderToString function, so it is not the typesetter",
    );

  return runInContext(TYPESET, context) as Katex["typeset"];
}

/**
 * loads KaTeX at most once, however many boards ask for it.
 *
 * unlike colour, an equation is content: a board whose equations reach the
 * reader as raw TeX says something other than what its author wrote, so every
 * way this can fail — no cache and no network, a digest that moved, a bundle
 * that does not run — stops the build with a refusal naming the fix.
 * @param load where the typesetter comes from, already checked
 * @returns a thunk that resolves the typesetter
 */
export function katexOnce(
  load: () => Promise<Katex> = loadKatex,
): () => Promise<Katex> {
  let pending: Promise<Katex> | undefined;

  return () => (pending ??= load());
}

/**
 * typesets every equation on a board and builds the stylesheet they need.
 *
 * the markup is assigned on every equation rather than only on the ones that
 * typeset, so a data file that wrote `typeset` itself never survives to the
 * page: what the renderer inlines is what KaTeX produced, or nothing, and an
 * equation whose TeX is not a string is left for the renderer to refuse by its
 * own path.
 * @param data the parsed board, mutated in place
 * @param katex the typesetter and the files it reads
 * @returns KaTeX's stylesheet with only the font families the board uses
 */
export async function typesetMath(data: PageData, katex: Katex): Promise<string> {
  const equations = mathOf(data);
  for (const equation of equations)
    equation.holder.typeset =
      typeof equation.tex === "string"
        ? typesetOne(katex, equation.tex, equation)
        : undefined;

  return katexStylesheet(
    katex.css,
    equations.map(({ holder }) => holder.typeset ?? "").join(""),
    katex.font,
  );
}

/**
 * typesets one equation, refusing TeX KaTeX cannot parse by its JSON path.
 * @param katex the typesetter
 * @param tex the TeX source
 * @param equation where the source sits, named by the refusal
 * @returns the equation's HTML and MathML
 */
function typesetOne(katex: Katex, tex: string, equation: PlacedMath): string {
  try {
    return katex.typeset(tex, equation.display);
  } catch (error) {
    // the error comes from the bundle's realm, so it is no `Error` of this
    // one; its message is KaTeX's own account of where the TeX went wrong
    throw new RenderError(
      `${equation.path}: KaTeX cannot typeset this TeX: ${(error as Error).message}`,
    );
  }
}

/**
 * loads the pinned script and stylesheet, and the way to the pinned fonts.
 * @returns the typesetter and the files it reads
 */
async function loadKatex(): Promise<Katex> {
  const [script, css] = await Promise.all([
    pinnedText("katex.min.js"),
    pinnedText("katex.min.css"),
  ]);

  return {
    typeset: evaluateKatex(script),
    css,
    font: async (file) =>
      getVendorBytes(
        `KaTeX ${file}`,
        `${KATEX_CDN_ROOT}${file}`,
        join(KATEX_CACHE, file),
        acceptKatexFile(file),
      ),
  };
}

/**
 * reads one pinned text file of the release, preferring the cache.
 * @param file the file's path under `dist/`
 * @returns its text, checked against its pin
 */
async function pinnedText(file: string): Promise<string> {
  return getVendorRuntime(
    `KaTeX ${file}`,
    `${KATEX_CDN_ROOT}${file}`,
    join(KATEX_CACHE, file),
    acceptKatexFile(file),
  );
}
