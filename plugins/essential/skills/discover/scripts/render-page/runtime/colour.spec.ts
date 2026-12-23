import { describe, expect, it, vi } from "vitest";

import { toHex, tokenHex } from "./colour.ts";

/**
 * gives the page a canvas to paint on
 * @param pixel what the context hands back for the single pixel
 * @returns every fill the context was told to use, in order
 */
function openCanvas(pixel: number[]): string[] {
  const fills: string[] = [];
  const context = {
    set fillStyle(value: string) {
      fills.push(value);
    },
    fillRect: () => undefined,
    getImageData: () => ({ data: pixel }),
  };
  vi.stubGlobal("document", {
    createElement: () => ({ width: 0, height: 0, getContext: () => context }),
  });

  return fills;
}

describe("fn:toHex", () => {
  it("should read the colour back off a pixel painted opaque first", () => {
    // a context hands back the string it was given, so oklch would survive the
    // round trip unconverted; painting is the only place the browser resolves it
    const fills = openCanvas([1, 2, 3, 255]);

    expect(toHex("oklch(.5 .1 265)")).toBe("#010203");
    // without the opaque undercoat a token the browser rejects would leave the
    // previous token's colour on the pixel and read back as that instead
    expect(fills).toStrictEqual(["#000000", "oklch(.5 .1 265)"]);
  });

  it("should fall back to black when there is no context to paint on", () => {
    vi.stubGlobal("document", { createElement: () => ({ getContext: () => null }) });

    expect(toHex("#ffffff")).toBe("#000000");
  });
});

describe("fn:tokenHex", () => {
  it("should trim the value a custom property reads back with", () => {
    // getPropertyValue keeps the authored leading space, and a colour with one
    // is not a colour any parser accepts
    const asked: string[] = [];
    vi.stubGlobal("getComputedStyle", () => ({
      getPropertyValue: (token: string) => {
        asked.push(token);

        return " oklch(.5 .1 265) ";
      },
    }));
    const fills = openCanvas([255, 255, 255, 255]);

    expect(tokenHex({} as Element, "--ui-accent")).toBe("#ffffff");
    expect(asked).toStrictEqual(["--ui-accent"]);
    expect(fills).toStrictEqual(["#000000", "oklch(.5 .1 265)"]);
  });
});
