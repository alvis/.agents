import { describe, expect, it } from "vitest";

import { presentAs, StubElement } from "../../dom-support.ts";
import { ruledOutBy } from "./depend.ts";

/**
 * builds a question as the renderer emits it
 * @param id its id
 * @param on the earlier question it rests on
 * @param mode whether it matters only with that answer, or only without it
 * @returns the question
 */
function ask(id: string, on?: string, mode: "only" | "unless" = "only"): HTMLElement {
  return presentAs(
    new StubElement("fieldset", {
      "data-question-id": id,
      ...(on
        ? {
            "data-depends-on": on,
            "data-depends-mode": mode,
            "data-depends-answer": "yes",
            "data-depends-reason": `because of ${on}`,
          }
        : {}),
    }),
  );
}

describe("fn:ruledOutBy", () => {
  it("should rule nothing out while the earlier question is open", () => {
    expect(ruledOutBy([ask("a"), ask("b", "a"), ask("c", "a", "unless")], ["", "", ""])).toStrictEqual(["", "", ""]);
  });

  it.each([
    ["only", "yes", ""],
    ["only", "no", "because of a"],
    ["unless", "yes", "because of a"],
    ["unless", "no", ""],
  ] as const)("should settle a question that matters %s with an answer when it is %s", (mode, answer, reason) => {
    expect(ruledOutBy([ask("a"), ask("b", "a", mode)], [answer, ""])).toStrictEqual(["", reason]);
  });

  it("should rule out what rests on a question already ruled out, for the same reason", () => {
    expect(ruledOutBy([ask("a"), ask("b", "a"), ask("c", "b")], ["no", "yes", ""])).toStrictEqual([
      "", "because of a", "because of a",
    ]);
  });

  it("should keep a question that matters unless one nobody needs is answered", () => {
    expect(ruledOutBy([ask("a"), ask("b", "a"), ask("c", "b", "unless")], ["no", "yes", ""])).toStrictEqual([
      "", "because of a", "",
    ]);
  });
});
