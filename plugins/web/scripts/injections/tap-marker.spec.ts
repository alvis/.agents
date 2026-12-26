import { readFileSync } from "node:fs";
import { join } from "node:path";

import { Window } from "happy-dom@20.14.6";
import { describe, expect, it, vi } from "vitest";

const SOURCE = readFileSync(join(import.meta.dirname, "tap-marker.js"), "utf8");
const TIME_ORIGIN = 1_000_000;

interface Installed {
  readonly installed: boolean;
  readonly layout_shift_supported: boolean;
}

interface MarkedWindow extends Window {
  readonly __walkthroughTaps: unknown[];
  readonly __walkthroughLayoutShifts: unknown[];
  readonly __walkthroughTapMarker: { readonly mark: (x: number, y: number) => Promise<void> };
}

type ReportShifts = (list: { readonly getEntries: () => readonly unknown[] }) => void;

vi.useFakeTimers();

/**
 * opens a page with a clock the test controls and layout shifts it can report.
 * a restricted page refuses storage and layout-shift entries
 */
function openPage(body: string, restricted = false): {
  readonly page: MarkedWindow;
  readonly clock: { now: number };
  readonly inject: () => Installed;
  readonly reportShifts: (entries: readonly unknown[]) => void;
} {
  const page = new Window({ url: "http://fixture/" }) as MarkedWindow;
  const refuse = (): never => {
    throw new Error("refused");
  };
  page.document.body.innerHTML = body;
  const clock = { now: 1000 };
  const observers: ReportShifts[] = [];
  class PerformanceObserver {
    constructor(report: ReportShifts) {
      observers.push(report);
    }
    observe = restricted ? refuse : (): void => {};
  }
  // the recorder evaluates the file as one expression in the page
  const evaluate = new Function(
    ...["window", "document", "performance", "PerformanceObserver", "sessionStorage"],
    `return (${SOURCE}\n);`,
  );

  return {
    page,
    clock,
    inject: () =>
      evaluate(
        page,
        page.document,
        { now: () => clock.now, timeOrigin: TIME_ORIGIN },
        PerformanceObserver,
        restricted ? { setItem: refuse } : page.sessionStorage,
      ) as Installed,
    reportShifts: (entries) => observers.forEach((report) => report({ getEntries: () => entries })),
  };
}

/** presses the pointer on a page */
function press(page: Window, x: number, y: number, pointerType: string): void {
  page.dispatchEvent(new page.PointerEvent("pointerdown", { clientX: x, clientY: y, pointerType }));
}

/** starts a touch on a page the way an engine without pointer events reports it */
function touch(page: Window, touches: ReadonlyArray<{ readonly clientX: number; readonly clientY: number }>): void {
  page.dispatchEvent(Object.assign(new page.Event("touchstart"), { touches }));
}

/** counts the rings on screen */
function rings(page: Window): number {
  return page.document.querySelectorAll("[data-walkthrough-marker] > div").length;
}

describe("tap marker", () => {
  it("should install once per document and say so", () => {
    const { page, inject } = openPage("");

    expect([inject(), inject()]).toEqual([
      { installed: true, layout_shift_supported: true },
      { installed: false, layout_shift_supported: true },
    ]);
    expect(page.document.querySelectorAll("[data-walkthrough-marker]")).toHaveLength(1);
  });

  it("should ring and log each press once, telling a mouse from a finger", () => {
    const { page, clock, inject } = openPage("");
    inject();

    press(page, 10.4, 20, "touch");
    // the same finger, reported a second time as a touch
    touch(page, [{ clientX: 10, clientY: 20 }]);
    // a second finger elsewhere
    touch(page, [{ clientX: 200, clientY: 20 }]);
    touch(page, []);
    clock.now = 2000;
    press(page, 200, 20, "mouse");

    expect(page.__walkthroughTaps).toEqual([
      { at: TIME_ORIGIN + 1000, x: 10, y: 20, input: "tap" },
      { at: TIME_ORIGIN + 1000, x: 200, y: 20, input: "tap" },
      { at: TIME_ORIGIN + 2000, x: 200, y: 20, input: "click" },
    ]);
    expect(rings(page)).toBe(3);
  });

  it("should take each ring away once its animation ends, or after its time where nothing animates", () => {
    const { page, inject } = openPage("");
    inject();
    const animation: { onfinish?: () => void } = {};

    Object.assign(page.HTMLElement.prototype, { animate: () => animation });
    press(page, 10, 20, "touch");
    const whileAnimating = rings(page);
    animation.onfinish?.();
    const afterAnimation = rings(page);
    Object.assign(page.HTMLElement.prototype, { animate: null });
    press(page, 300, 20, "touch");
    const whileTimed = rings(page);
    vi.advanceTimersByTime(450);

    expect([whileAnimating, afterAnimation, whileTimed, rings(page)]).toEqual([1, 0, 1, 0]);
  });

  it("should draw a requested ring without logging a tap, even after the page replaced its body", async () => {
    const { page, inject } = openPage("");
    inject();
    page.document.body.innerHTML = "<main></main>";

    const drawn = page.__walkthroughTapMarker.mark(50, 60);
    vi.advanceTimersByTime(200);
    await drawn;

    expect({ rings: rings(page), taps: page.__walkthroughTaps }).toEqual({ rings: 1, taps: [] });
  });

  it("should draw on a document that has no body", () => {
    const { page, inject } = openPage("");
    page.document.body.remove();
    inject();
    page.document.querySelector("[data-walkthrough-marker]")?.remove();

    press(page, 10, 20, "touch");

    expect(rings(page)).toBe(1);
  });

  it("should still ring on a page that refuses storage and layout-shift entries", () => {
    const { page, inject } = openPage("", true);

    const installed = inject();
    press(page, 10, 20, "touch");
    page.dispatchEvent(new page.Event("pagehide"));

    expect(installed).toEqual({ installed: true, layout_shift_supported: false });
    expect(rings(page)).toBe(1);
  });

  it("should leave the tap that opens another page in storage for that page", () => {
    const { page, inject } = openPage("");
    inject();
    page.dispatchEvent(new page.Event("pagehide"));
    const afterNoTap = page.sessionStorage.getItem("__walkthroughTaps");

    press(page, 10, 20, "touch");
    page.dispatchEvent(new page.Event("pagehide"));

    expect(afterNoTap).toBeNull();
    expect(JSON.parse(page.sessionStorage.getItem("__walkthroughTaps") ?? "")).toEqual([
      { at: TIME_ORIGIN + 1000, x: 10, y: 20, input: "tap" },
    ]);
    expect(page.__walkthroughTaps).toEqual([]);
  });

  it("should name what moved in each layout shift", () => {
    const { page, inject, reportShifts } = openPage('<p id="late" class="a b c d">hi</p><b>x</b>');
    inject();
    const { document } = page;

    reportShifts([
      {
        value: 0.2,
        startTime: 650,
        hadRecentInput: false,
        sources: [
          { node: document.querySelector("p") },
          { node: document.querySelector("b") },
          { node: document.querySelector("b")?.firstChild },
          { node: null },
        ],
      },
      { value: 0.1, startTime: 700, hadRecentInput: true },
    ]);

    expect(page.__walkthroughLayoutShifts).toEqual([
      { value: 0.2, start_time: 650, had_recent_input: false, sources: ["p#late.a.b.c", "b", "#text", null] },
      { value: 0.1, start_time: 700, had_recent_input: true, sources: [] },
    ]);
  });
});
