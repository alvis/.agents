import { describe, expect, it } from "vitest";

import { compareFacts, unexplainedFacts } from "./parity.ts";

import type { ParityFacts, Residue } from "./contract.ts";

const NONE: ParityFacts = { ids: [], statuses: [], edges: [], evidence: [], links: [] };

const facts = (partial: Partial<ParityFacts>): ParityFacts => ({ ...NONE, ...partial });

const residue = (...explained: string[]): Residue => ({
  path: "works/sample-work/state.md",
  locator: "L3-L5",
  reason: "invalid_value",
  detail: "a refused row",
  facts: explained,
});

const EMPTY_MISSING = { ids: [], statuses: [], edges: [], evidence: [], links: [] };

describe("fn:compareFacts", () => {
  it("should report nothing when every legacy fact reached the converted document", () => {
    const legacy = facts({
      ids: ["task:ABC"],
      statuses: ["task:ABC=done"],
      edges: ["depends:task:ABC->task:DEF"],
      evidence: ["task:ABC~tests pass"],
      links: ["works/sample-work/goal.mdcx#sc-1"],
    });

    expect(compareFacts(legacy, legacy, [])).toEqual(EMPTY_MISSING);
  });

  it.each([
    ["the converted document", facts({ ids: ["trap:the index drops a title when"] }), []],
    ["its residue", NONE, [residue("trap:the index drops a title when")]],
  ])("should count two rows whose truncated keys match, so %s accounts for one only", (_, converted, explained) => {
    const legacy = facts({ ids: ["trap:the index drops a title when", "trap:the index drops a title when"] });

    expect(compareFacts(legacy, converted, explained)).toEqual({ ...EMPTY_MISSING, ids: ["trap:the index drops a title when"] });
  });

  it("should accept two rows whose truncated keys match once the document and residue account for both", () => {
    const legacy = facts({ ids: ["claim:node runs on version twenty two", "claim:node runs on version twenty two"] });

    expect(compareFacts(legacy, facts({ ids: ["claim:node runs on version twenty two"] }), [residue("claim:node runs on version twenty two")])).toEqual(EMPTY_MISSING);
  });

  it("should report a legacy fact the converted document dropped under its own family", () => {
    const legacy = facts({ ids: ["task:ABC", "task:DEF"], statuses: ["task:DEF=planned"] });
    const converted = facts({ ids: ["task:ABC"] });

    expect(compareFacts(legacy, converted, [])).toEqual({
      ...EMPTY_MISSING,
      ids: ["task:DEF"],
      statuses: ["task:DEF=planned"],
    });
  });

  it("should count a fact a residue entry names as accounted for", () => {
    const legacy = facts({ ids: ["task:T1"], statuses: ["task:T1=done"] });

    expect(compareFacts(legacy, NONE, [residue("task:T1", "task:T1=done")])).toEqual(
      EMPTY_MISSING,
    );
  });

  it("should not let a residue entry without facts explain anything", () => {
    const legacy = facts({ ids: ["task:T1"] });
    const silent: Residue = { ...residue(), facts: undefined };

    expect(compareFacts(legacy, NONE, [silent]).ids).toEqual(["task:T1"]);
  });

  it("should accept facts the converted document adds", () => {
    const legacy = facts({ ids: ["event:a"] });
    const converted = facts({ ids: ["event:a", "event:sweep"] });

    expect(compareFacts(legacy, converted, [])).toEqual(EMPTY_MISSING);
  });

  it("should report a fact carried only under another family as missing", () => {
    const legacy = facts({ statuses: ["task:ABC=done"] });
    const converted = facts({ ids: ["task:ABC=done"] });

    expect(compareFacts(legacy, converted, []).statuses).toEqual(["task:ABC=done"]);
  });

  it("should compare facts exactly, so a different status is missing", () => {
    const legacy = facts({ statuses: ["task:ABC=done"] });
    const converted = facts({ statuses: ["task:ABC=working"] });

    expect(compareFacts(legacy, converted, []).statuses).toEqual(["task:ABC=done"]);
  });

  it("should report a repeated legacy fact once", () => {
    const legacy = facts({ links: ["overview.mdcx", "overview.mdcx"] });

    expect(compareFacts(legacy, NONE, []).links).toEqual(["overview.mdcx"]);
  });
});

describe("fn:unexplainedFacts", () => {
  it("should list missing facts prefixed by family in family order", () => {
    const legacy = facts({
      links: ["overview.mdcx"],
      ids: ["task:ABC"],
      evidence: ["task:ABC~ok"],
    });

    expect(unexplainedFacts(legacy, NONE, [])).toEqual([
      "ids task:ABC",
      "evidence task:ABC~ok",
      "links overview.mdcx",
    ]);
  });

  it("should list nothing when parity holds", () => {
    const legacy = facts({ ids: ["task:ABC"] });

    expect(unexplainedFacts(legacy, legacy, [])).toEqual([]);
  });
});
