import { describe, expect, it, vi } from "vitest";

import { parseState } from "./store-read.ts";
import { emptyState, hasAnswer, loadState, safeStore, saveState, storageKey } from "./store.ts";

import type { SavedState, Store } from "./store.ts";

/**
 * builds an in-memory store
 * @param seed entries the store starts with
 * @returns the store, with its backing map readable
 */
function memory(seed: Record<string, string> = {}): Store & {
  entries: Map<string, string>;
} {
  const entries = new Map(Object.entries(seed));

  return {
    entries,
    getItem: (key) => entries.get(key) ?? null,
    setItem: (key, value) => void entries.set(key, value),
    removeItem: (key) => void entries.delete(key),
  };
}

describe("fn:storageKey", () => {
  it("should namespace by skill and schema, so two pages never collide", () => {
    expect(storageKey("board-a")).toBe("essential.discover.v1:board-a");
    expect(storageKey("board-b")).not.toBe(storageKey("board-a"));
  });
});

describe("fn:parseState", () => {
  it("should read every question kind back in its own shape", () => {
    // the reason the store keeps control state and not the rendered sentence:
    // round-tripping through "a, b" would split the first option in two
    const saved: SavedState = {
      ...emptyState(),
      answers: {
        pick: { kind: "choice", value: "b" },
        rate: { kind: "scale", value: "3" },
        note: { kind: "note", value: "typed" },
        list: { kind: "checklist", values: ["cost, then speed", "b"] },
        call: { kind: "decision", verdict: "change", note: "hold" },
      },
      touched: ["pick", "call"],
    };

    expect(parseState(JSON.stringify(saved))).toStrictEqual(saved);
  });

  it("should read what was never saved, or cannot be read, as empty", () => {
    for (const raw of [null, "{not json", "[]", '"text"', "7", "null"])
      expect(parseState(raw)).toStrictEqual(emptyState());
  });

  it("should drop only the entries it cannot trust", () => {
    // a reader who has answered a long board must not lose all of it to one
    // bad entry, so an unknown kind and a malformed one drop alone
    const state = parseState(
      JSON.stringify({
        ...emptyState(),
        answers: {
          good: { kind: "choice", value: "b" },
          unknown: { kind: "spinner", value: "b" },
          malformed: "not an object",
          missing: {},
        },
        touched: ["good", 7, null],
      }),
    );

    expect(Object.keys(state.answers)).toStrictEqual(["good"]);
    expect(state.touched).toStrictEqual(["good"]);
  });

  it("should fill a field of the wrong type with its empty value", () => {
    const state = parseState(
      JSON.stringify({
        ...emptyState(),
        answers: {
          call: { kind: "decision", verdict: 7, note: null },
          list: { kind: "checklist", values: "a,b" },
          pick: { kind: "choice" },
        },
      }),
    );

    expect(state.answers.call).toStrictEqual({
      kind: "decision",
      verdict: "",
      note: "",
    });
    expect(state.answers.list).toStrictEqual({ kind: "checklist", values: [] });
    expect(state.answers.pick).toStrictEqual({ kind: "choice", value: "" });
  });
});

describe("fn:hasAnswer", () => {
  it("should read an untouched control of every kind as holding nothing", () => {
    expect(hasAnswer({ kind: "choice", value: "" })).toBe(false);
    expect(hasAnswer({ kind: "scale", value: "" })).toBe(false);
    expect(hasAnswer({ kind: "note", value: "  \n " })).toBe(false);
    expect(hasAnswer({ kind: "checklist", values: [] })).toBe(false);
    expect(hasAnswer({ kind: "decision", verdict: "", note: " " })).toBe(false);
  });

  it("should read any real input as worth keeping", () => {
    expect(hasAnswer({ kind: "choice", value: "b" })).toBe(true);
    expect(hasAnswer({ kind: "checklist", values: ["a"] })).toBe(true);
    expect(hasAnswer({ kind: "decision", verdict: "approve", note: "" })).toBe(
      true,
    );
  });

  it("should keep a note typed before any verdict was pressed", () => {
    expect(hasAnswer({ kind: "decision", verdict: "", note: "hold" })).toBe(
      true,
    );
  });
});

describe("fn:saveState", () => {
  it("should round-trip through load", () => {
    const store = memory();
    const state: SavedState = {
      ...emptyState(),
      answers: { pick: { kind: "choice", value: "b" } },
      touched: ["pick"],
      annotations: { scope: "worth a second look" },
      excerpts: { scope: [{ id: "e1", quote: "the passage", note: "why" }] },
    };

    saveState(store, "board", state);

    expect(loadState(store, "board")).toStrictEqual(state);
  });

  it("should drop the entry entirely once nothing is held", () => {
    // an empty write leaves a key that reads as "this reader has been here",
    // which is the one thing `touched` is for. The caller reads every question
    // on every refresh, so an untouched page reaches this with one empty entry
    // per question, not an empty map
    const store = memory({
      [storageKey("board")]: '{"answers":{},"touched":["pick"]}',
    });

    saveState(store, "board", {
      ...emptyState(),
      answers: {
        pick: { kind: "choice", value: "" },
        rate: { kind: "scale", value: "" },
        list: { kind: "checklist", values: [] },
        call: { kind: "decision", verdict: "", note: "" },
        note: { kind: "note", value: "" },
      },
    });

    expect(store.entries.size).toBe(0);
  });

  it("should keep only the questions the reader actually answered", () => {
    const store = memory();

    saveState(store, "board", {
      ...emptyState(),
      answers: {
        pick: { kind: "choice", value: "b" },
        rate: { kind: "scale", value: "" },
      },
      touched: [],
    });

    expect(Object.keys(loadState(store, "board").answers)).toStrictEqual([
      "pick",
    ]);
  });

  it("should keep touched even when every answer was cleared", () => {
    const store = memory();

    saveState(store, "board", { ...emptyState(), touched: ["pick"] });

    expect(loadState(store, "board").touched).toStrictEqual(["pick"]);
  });
});

describe("fn:safeStore", () => {
  it("should hand back the browser's store when it works", () => {
    const kept = memory();
    vi.stubGlobal("localStorage", kept);

    safeStore().setItem("k", "v");

    expect(kept.entries.get("k")).toBe("v");
  });

  it("should fall back when the store accepts reads but refuses writes", () => {
    // private browsing hands back a store that looks usable and throws on the
    // first write, so a read-only probe would not have caught it
    vi.stubGlobal("localStorage", {
      ...memory(),
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
    });
    const store = safeStore();
    store.setItem("k", "v");

    expect(store.getItem("k")).toBe("v");
  });

  it("should leave the store as it found it, a board named probe included", () => {
    // E-115 — the probe was `storageKey("")` plus "probe", which spells
    // `storageKey("probe")` exactly, so a board with that id had its whole
    // saved state removed by the probe's own cleanup on every single load
    const kept = memory({ [storageKey("probe")]: "saved" });
    vi.stubGlobal("localStorage", kept);

    safeStore();

    expect([...kept.entries]).toStrictEqual([[storageKey("probe"), "saved"]]);
  });

  it("should survive a store that only refuses once it is full", () => {
    // E-116 — the probe passes on an empty quota and says nothing about the
    // write that fills it; unguarded, that write throws out of the module body
    // and every install after it never runs
    const kept = memory();
    let accepting = true;
    vi.stubGlobal("localStorage", {
      ...kept,
      setItem: (key: string, value: string) => {
        if (!accepting) throw new Error("QuotaExceededError");
        kept.setItem(key, value);
      },
    });
    const store = safeStore();
    accepting = false;

    expect(() => store.setItem("k", "v")).not.toThrow();
    // and the reader still sees what they just did, for this visit at least
    expect(store.getItem("k")).toBe("v");
  });

  it.each([
    ["the page has no store at all", () => null],
    [
      "reading the store throws",
      () => {
        throw new Error("SecurityError");
      },
    ],
  ])("should hold everything in memory where %s", (_, read) => {
    // a board is a file, and a file opened from disk is where the property
    // itself is refused; without the fallback the runtime dies on line one
    vi.stubGlobal("localStorage", undefined);
    Object.defineProperty(globalThis, "localStorage", { configurable: true, get: read });
    const store = safeStore();
    store.setItem("k", "v");
    const kept = store.getItem("k");
    store.removeItem("k");

    expect(kept).toBe("v");
    expect(store.getItem("k")).toBeNull();
  });
});

describe("saved annotations as they are read", () => {
  it("should read a board saved before notes and probes existed as simply having none", () => {
    // this is the whole of that migration: the keys are absent, not wrong
    expect(parseState('{"answers":{},"touched":["pick"]}')).toStrictEqual({
      ...emptyState(),
      touched: ["pick"],
    });
  });

  it("should keep the section notes it can read and drop the rest", () => {
    const { annotations } = parseState(
      '{"annotations":{"scope":"a note","bad":7,"gone":null}}',
    );

    expect(annotations).toStrictEqual({ scope: "a note" });
  });

  it("should default an excerpt's text fields rather than dropping the whole note", () => {
    const { excerpts } = parseState('{"excerpts":{"scope":[{"id":"e1","quote":5}]}}');

    expect(excerpts.scope).toStrictEqual([{ id: "e1", quote: "", note: "" }]);
  });

  it("should drop an excerpt with no id, and a section left with none", () => {
    // nothing could edit or remove a note that has no id
    const { excerpts } = parseState(
      '{"excerpts":{"scope":[{"note":"orphan"}],"kept":[{"quote":"q","note":"n"},{"id":"e1","quote":"q","note":"n"}]}}',
    );

    expect(excerpts).toStrictEqual({ kept: [{ id: "e1", quote: "q", note: "n" }] });
  });

  it("should survive excerpts saved as something other than a map", () => {
    expect(parseState('{"excerpts":["nope"]}').excerpts).toStrictEqual({});
  });
});

describe("saved annotations as they are written", () => {
  it("should drop a section note the reader emptied", () => {
    const store = memory();

    saveState(store, "board", {
      ...emptyState(),
      annotations: { scope: "kept", cleared: "   " },
    });

    expect(loadState(store, "board").annotations).toStrictEqual({ scope: "kept" });
  });

  it("should keep annotations alive even when no question was ever answered", () => {
    // a reader can annotate a board without answering it, and that must survive
    const store = memory();

    saveState(store, "board", {
      ...emptyState(),
      excerpts: { scope: [{ id: "e1", quote: "the passage", note: "" }] },
    });

    expect(loadState(store, "board").excerpts.scope).toHaveLength(1);
  });

  it("should drop an excerpt that lost its quote, since a note about nothing has no anchor", () => {
    const store = memory();

    saveState(store, "board", {
      ...emptyState(),
      excerpts: { scope: [{ id: "e1", quote: "", note: "orphan" }] },
    });

    expect(store.getItem(storageKey("board"))).toBeNull();
  });
});

describe("saved orders", () => {
  it("should keep a side taken and a reason alone, and drop a principle that holds neither", () => {
    const store = memory();
    const stances: SavedState["stances"] = {
      agreed: { stance: "agree", reason: "", filled: ["C1"] },
      reasoned: { stance: "", reason: "Batch jobs differ.", filled: [] },
      silent: { stance: "", reason: " ", filled: [] },
    };

    saveState(store, "board", { ...emptyState(), stances });

    expect(loadState(store, "board").stances).toStrictEqual({
      agreed: stances.agreed,
      reasoned: stances.reasoned,
    });
  });

  it("should read what it can of a side saved in another shape", () => {
    const { stances } = parseState(
      JSON.stringify({ stances: { a: null, b: { stance: "maybe", reason: 4, filled: "C1" }, c: { stance: "disagree", reason: "r", filled: ["C1", 2] } } }),
    );

    expect(stances).toStrictEqual({
      b: { stance: "", reason: "", filled: [] },
      c: { stance: "disagree", reason: "r", filled: ["C1"] },
    });
  });

  it("should keep a ranking the reader made, so a reload does not undo it", () => {
    const store = memory();

    saveState(store, "board", {
      ...emptyState(),
      orders: { "rollout-order": ["rollout-order-2", "rollout-order-0"] },
    });

    expect(loadState(store, "board").orders).toStrictEqual({
      "rollout-order": ["rollout-order-2", "rollout-order-0"],
    });
  });

  it("should drop a probe whose saved order says nothing", () => {
    const store = memory();

    saveState(store, "board", { ...emptyState(), orders: { probe: [] } });

    expect(store.getItem(storageKey("board"))).toBeNull();
  });
});

describe("where a saved excerpt sits", () => {
  it("should keep where a passage sits and the card holding it across a reload", () => {
    const { excerpts } = parseState(
      JSON.stringify({
        excerpts: {
          diffs: [{ id: "e1", quote: "five", note: "n", at: { start: 40, end: 44 }, card: { ref: "P04", label: "Step order" } }],
        },
      }),
    );

    expect(excerpts.diffs).toStrictEqual([
      { id: "e1", quote: "five", note: "n", at: { start: 40, end: 44 }, card: { ref: "P04", label: "Step order" } },
    ]);
  });

  it.each([
    ["a reversed span", { start: 9, end: 3 }],
    ["a fractional offset", { start: 1.5, end: 3 }],
    ["a negative offset", { start: -1, end: 3 }],
    ["a span of the wrong shape", "3-9"],
  ])("should drop %s while keeping the note", (_, at) => {
    const { excerpts } = parseState(JSON.stringify({ excerpts: { s: [{ id: "e1", quote: "q", note: "n", at }] } }));

    expect(excerpts.s).toStrictEqual([{ id: "e1", quote: "q", note: "n" }]);
  });

  it("should drop a card with no label while keeping the note", () => {
    const { excerpts } = parseState(
      JSON.stringify({ excerpts: { s: [{ id: "e1", quote: "q", note: "n", card: { ref: "P04" } }] } }),
    );

    expect(excerpts.s).toStrictEqual([{ id: "e1", quote: "q", note: "n" }]);
  });
});
