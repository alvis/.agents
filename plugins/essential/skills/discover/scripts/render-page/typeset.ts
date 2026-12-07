import { RenderError } from "./error.ts";

/**
 * reads the markup the builder wrote on an equation, refusing one it did not.
 *
 * a module of its own rather than a part of `katex.ts`, because the renderer
 * reads it and must stay a pure function of its data: the loader beside it
 * reaches the cache, the network and a script realm.
 * @param typeset the equation's `typeset` field
 * @param path JSON path of the field, named verbatim by the refusal
 * @returns the markup, ready to inline
 */
export function readTypeset(typeset: unknown, path: string): string {
  // inlining nothing would draw a sentence with a hole in it; the field is
  // builder output, so its absence means the data skipped the build
  if (typeof typeset !== "string")
    throw new RenderError(
      `${path}: this equation was never typeset; the CLI layer typesets every equation before rendering, so renderPage was handed data that did not pass through it`,
    );

  return typeset;
}
