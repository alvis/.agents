/** one `@font-face` rule of KaTeX's stylesheet, with its declarations. */
const FONT_FACE = /@font-face\{([^{}]*)\}/g;

/**
 * one ordinary rule: a selector list and its declarations.
 *
 * the pinned stylesheet is flat — no `@media`, no nesting, no brace inside a
 * string — so a rule is everything up to the next closing brace. The digest is
 * what holds that true: a release that changed shape would be refused before
 * it reached this.
 */
const RULE = /([^{}]+)\{([^{}]*)\}/g;

/** a KaTeX family named in a declaration, quoted or not. */
const FAMILY = /KaTeX_[A-Za-z0-9]+/g;

/** the woff2 file a face names, relative to the stylesheet. */
const WOFF2 = /url\((fonts\/[^)]+\.woff2)\)/;

/** a face's whole `src` declaration, every format it lists. */
const SOURCE = /src:[^;}]+/;

/** a class attribute in KaTeX's markup. */
const CLASS = /class="([^"]*)"/g;

/** a class named in a selector. */
const SELECTOR_CLASS = /\.([A-Za-z0-9_-]+)/g;

/**
 * the family every equation is set in, whatever else it uses.
 *
 * the base `.katex` rule names it, and that rule matches every equation, so it
 * is kept by name rather than left to the match to find.
 */
const BASE_FAMILY = "KaTeX_Main";

/**
 * KaTeX's stylesheet, carrying only the font families a board's equations use.
 *
 * every font family is a few dozen kilobytes once inlined, and a board that
 * sets a fraction has no use for the blackboard, fraktur or script faces. A
 * family is kept when some rule naming it has a selector whose classes all
 * appear in the typeset markup — the same test the browser would apply, asked
 * of the markup the board actually carries — and every face of a kept family
 * is kept, because KaTeX switches weight and style by class within a family.
 * Kept faces name their woff2 file only, as a data URL, so the board stays one
 * file; every rule that is not a face is kept as it was.
 * @param css KaTeX's stylesheet as pinned
 * @param markup every equation the board carries, typeset and concatenated
 * @param font reads one font file the stylesheet names
 * @returns the stylesheet to inline into the board
 */
export async function katexStylesheet(
  css: string,
  markup: string,
  font: (file: string) => Promise<Uint8Array>,
): Promise<string> {
  const used = usedFamilies(css, classesOf(markup));
  const kept = [...css.matchAll(FONT_FACE)]
    .map(([, body]) => body!)
    .filter((body) => used.has(familyOf(body)));
  const urls = new Map(
    await Promise.all(
      kept.map(async (body) => {
        // every face of the pinned release lists a woff2 file first
        const file = WOFF2.exec(body)![1]!;
        const bytes = await font(file);

        return [
          body,
          `data:font/woff2;base64,${Buffer.from(bytes).toString("base64")}`,
        ] as const;
      }),
    ),
  );

  return css.replace(FONT_FACE, (_, body: string) => {
    const url = urls.get(body);

    return url === undefined
      ? ""
      : `@font-face{${body.replace(SOURCE, `src:url(${url}) format("woff2")`)}}`;
  });
}

/**
 * names every KaTeX font family some equation on the board is drawn in.
 * @param css KaTeX's stylesheet as pinned
 * @param classes every class the board's typeset markup carries
 * @returns the families to keep, the base family always among them
 */
function usedFamilies(css: string, classes: Set<string>): Set<string> {
  const used = new Set([BASE_FAMILY]);
  for (const [, selectors, body] of css.matchAll(RULE)) {
    if (selectors!.trimStart().startsWith("@")) continue;
    const families = body!.match(FAMILY) ?? [];
    const matches = selectors!
      .split(",")
      .some((selector) =>
        [...selector.matchAll(SELECTOR_CLASS)].every(([, name]) =>
          classes.has(name!),
        ),
      );
    if (matches) for (const family of families) used.add(family);
  }

  return used;
}

/**
 * collects every class the typeset markup carries.
 * @param markup the board's equations, typeset
 * @returns each class once
 */
function classesOf(markup: string): Set<string> {
  return new Set(
    [...markup.matchAll(CLASS)].flatMap(([, names]) =>
      names!.split(/\s+/).filter(Boolean),
    ),
  );
}

/**
 * reads the family a face declares, without the quotes some faces carry.
 * @param body the face's declarations
 * @returns the family's name
 */
function familyOf(body: string): string {
  // every face of the pinned release declares its family before its files
  return body.match(FAMILY)![0];
}
