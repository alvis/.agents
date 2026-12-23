import { describe, expect, it } from "vitest";

import { malformed, refusalOf } from "../../test-support.ts";
import { RenderError } from "../error.ts";
import { pinFrame, renderPins } from "./pin.ts";

describe("fn:renderPins", () => {
  it("should draw nothing at all when a figure carries no pins", () => {
    expect(renderPins([], "blocks[0].pins", "im-1")).toEqual({ layer: "", cards: "" });
  });

  it("should number pins from one, in the order the author wrote them", () => {
    const { layer } = renderPins(
      [{ x: 10, y: 20, text: "first" }, { x: 30, y: 40, text: "second" }],
      "blocks[0].pins",
      "im-1",
    );

    expect(layer).toContain(">1</button>");
    expect(layer).toContain(">2</button>");
    expect(layer.indexOf(">1</button>")).toBeLessThan(layer.indexOf(">2</button>"));
  });

  it("should draw a pin as a button placed on the figure and tied to its own card", () => {
    const { layer, cards } = renderPins([{ x: 34, y: 52, text: "n" }], "blocks[0].pins", "im-7");

    // a real button, so the keyboard reaches it
    expect(layer).toContain('<button type="button" class="pin"');
    expect(layer).toContain('style="--pin-x:34%;--pin-y:52%"');
    // the key and the description are scoped to the figure
    expect(layer).toContain('data-sync="pin:im-7:1"');
    expect(cards).toContain('data-sync="pin:im-7:1"');
    expect(layer).toContain('aria-describedby="im-7-pin-1"');
    expect(cards).toContain('id="im-7-pin-1"');
  });

  it("should carry a card's own rich text", () => {
    const { cards } = renderPins(
      [{ x: 1, y: 1, text: [{ kind: "provenance", text: "inline triage", level: "assumed" }] }],
      "blocks[0].pins",
      "im-1",
    );

    expect(cards).toContain('data-provenance="assumed"');
  });

  it("should refuse a position that would put a pin outside its figure", () => {
    expect(() => renderPins([{ x: 140, y: 10, text: "n" }], "blocks[0].pins", "im-1")).toThrow(
      new RenderError("blocks[0].pins[0].x: required a percentage from 0 to 100, received 140"),
    );
  });

  it("should refuse a position written as text, which would reach the style attribute", () => {
    expect(
      refusalOf(() =>
        renderPins([{ x: malformed("0;background:url(http://x)"), y: 1, text: "n" }], "blocks[0].pins", "im-1"),
      ),
    ).toBe('blocks[0].pins[0].x: required a number, received "0;background:url(http://x)"');
  });

  it("should refuse a pin that is not an object", () => {
    expect(refusalOf(() => renderPins(["1"], "blocks[0].pins", "im-1"))).toBe('blocks[0].pins[0]: required object, received "1"');
  });
});

describe("fn:pinFrame", () => {
  it("should leave an unpinned picture unwrapped", () => {
    expect(pinFrame("<img>", "")).toBe("<img>");
  });

  it("should frame a pinned picture so its pins position against it", () => {
    expect(pinFrame("<img>", "<div class=\"pin-layer\"></div>")).toBe(
      '<div class="pin-frame"><img><div class="pin-layer"></div></div>',
    );
  });
});
