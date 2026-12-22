import { describe, expect, it } from "vitest";

import { StubElement } from "../../dom-support.ts";
import { installTies } from "./tie.ts";

describe("fn:installTies", () => {
  it("should light what shares a tie, and nothing of another family under the same name", () => {
    const pin = new StubElement("button", { "data-sync": "pin:1" });
    const card = new StubElement("li", { "data-sync": "pin:1" });
    const tie = new StubElement("span", { "data-sync": "tie:1" });
    const root = new StubElement("div", {}, [pin, card, tie]);
    installTies(root as unknown as ParentNode);

    pin.dispatch("mouseenter");

    expect(card.classList.contains("is-active")).toBe(true);
    expect(tie.classList.contains("is-active")).toBe(false);
  });

  it("should make a tied span reachable without a pointer", () => {
    const term = new StubElement("span", { "data-sync": "term:quorum" });
    const root = new StubElement("div", {}, [term]);
    installTies(root as unknown as ParentNode);

    expect(term.tabIndex).toBe(0);
  });
});
