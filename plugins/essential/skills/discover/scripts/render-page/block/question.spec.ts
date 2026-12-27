import { describe, expect, it } from "vitest";

import { renderBlock } from "../block.ts";
import { RenderError } from "../error.ts";

import { emptyContext } from "../context.ts";
import { CARD_CSS } from "../style/card.ts";
import { ruleFor } from "../../test-support.ts";

import type { Block } from "../types.ts";

/**
 * renders one block at a fixed path, with a fresh id ledger each time
 * @param block the block to render
 * @returns the rendered HTML
 */
function html(block: unknown): string {
  return renderBlock(block as Block, "b", emptyContext());
}

/** the smallest decision a board can ask. */
const DECISION = {
  type: "decision",
  id: "d",
  ref: "D1",
  label: "L",
  ask: "A?",
  undo: { how: "easy", why: "One flag turns it off." },
};

/** the words a newcomer board puts on a decision it only offers to explain. */
const EXPLAIN = {
  approve: "I'm good with it",
  change: "Tell me more about it",
  note: "What would you like to know? (optional)",
};

/** the smallest checklist a board can ask, short of its options */
const CHECKLIST = { type: "checklist", id: "c", ref: "Q1", label: "L", ask: "A?" };

/**
 * lists the answers a drawn checklist offers
 * @param drawn the rendered HTML
 * @returns each box's value, in the order they are drawn
 */
function listOffered(drawn: string): string[] {
  return [...drawn.matchAll(/type="checkbox" name="c" value="([^"]*)"/g)].map(
    ([, value]) => value!,
  );
}

describe("fn:renderBlock decision", () => {
  it("should name an unlabelled decision's buttons and note in the words the reply reads back", () => {
    const drawn = html({ ...DECISION, placeholder: "p" });

    expect(drawn).toContain(
      '<div class="verdicts"><button type="button" class="verdict" data-verdict="approve" aria-pressed="false">Approve</button><button type="button" class="verdict" data-verdict="change" aria-pressed="false">Change</button></div>',
    );
    expect(drawn).toContain(
      '<div class="verdict-note" data-verdict-note hidden><label for="q-d">What to change</label><textarea id="q-d" placeholder="p"></textarea></div>',
    );
  });

  it("should draw each label on its button and name it for the runtime", () => {
    const drawn = html({ ...DECISION, labels: EXPLAIN });

    expect(drawn).toContain(
      '<button type="button" class="verdict" data-verdict="approve" aria-pressed="false" data-verdict-label="I&#39;m good with it">I&#39;m good with it</button>',
    );
    expect(drawn).toContain(
      'data-verdict="change" aria-pressed="false" data-verdict-label="Tell me more about it">Tell me more about it</button>',
    );
    expect(drawn).toContain(
      '<label for="q-d">What would you like to know? (optional)</label>',
    );
  });

  it("should fall back per label, so one renamed button leaves the other as it was", () => {
    const drawn = html({ ...DECISION, labels: { change: "Ask" } });

    expect(drawn).toContain('data-verdict="approve" aria-pressed="false">Approve</button>');
    expect(drawn).toContain('data-verdict-label="Ask">Ask</button>');
    expect(drawn).toContain(">What to change</label>");
  });

  it("should draw each button in a colour of its own once pressed", () => {
    const words = [...html(DECISION).matchAll(/data-verdict="(\w+)"/gu)].map(([, word]) => word);
    const rules = words.map((word) =>
      ruleFor(CARD_CSS, `.verdict[data-verdict="${word}"][aria-pressed="true"]`),
    );

    expect(new Set(rules).size).toBe(2);
  });

  it("should escape a label, which is author text drawn into markup", () => {
    const drawn = html({ ...DECISION, labels: { approve: '<b>"ok"</b>' } });

    expect(drawn).toContain(
      'data-verdict-label="&lt;b&gt;&quot;ok&quot;&lt;/b&gt;">&lt;b&gt;&quot;ok&quot;&lt;/b&gt;</button>',
    );
    expect(drawn).not.toContain("<b>");
  });

  it("should refuse labels that are not an object", () => {
    expect(() => html({ ...DECISION, labels: "Yes" })).toThrow(
      new RenderError('b.labels: required object, received "Yes"'),
    );
  });

  it("should refuse a label that is not a non-empty string", () => {
    expect(() => html({ ...DECISION, labels: { approve: "" } })).toThrow(
      new RenderError('b.labels.approve: required non-empty string, received ""'),
    );
  });

  it("should refuse two buttons that say the same thing", () => {
    // the reply reads the verdict back from the words, so a change would be
    // filed as the approval it reads as
    expect(() => html({ ...DECISION, labels: { approve: "Change" } })).toThrow(
      new RenderError('b.labels: approve and change must differ, both read "Change"'),
    );
  });

  it("should mark the approve button as the default only on a follow-up that declares one", () => {
    // a follow-up left alone means the reader needs nothing more only when the
    // board says so; the words on its buttons must not decide what a press means
    const declared = html({ ...DECISION, response: "follow-up", default: "approve", labels: EXPLAIN });
    const plain = html({ ...DECISION, response: "follow-up", default: "approve" });
    const relabelled = html({ ...DECISION, response: "follow-up", labels: EXPLAIN });

    expect(declared).toContain(
      'data-verdict-label="I&#39;m good with it" data-default>I&#39;m good with it<span class="badge">Default</span></button>',
    );
    expect(declared.match(/class="badge"/g)).toHaveLength(1);
    expect(declared.match(/data-default/g)).toHaveLength(1);
    expect(plain).toContain('data-default>Approve<span class="badge">Default</span></button>');
    expect(relabelled).not.toMatch(/Default|data-default/);
  });

  it("should refuse a default on a decision, which leaving alone cannot settle", () => {
    expect(() => html({ ...DECISION, default: "approve" })).toThrow(
      new RenderError('b.default: only a "follow-up" may declare a default, this asks a "decision"'),
    );
  });

  it("should refuse a default other than approve", () => {
    expect(() => html({ ...DECISION, response: "follow-up", default: "change" })).toThrow(
      new RenderError('b.default: required one of "approve", received "change"'),
    );
  });
});

describe("which of a card's words can carry a note", () => {
  it("should leave out only the state, which changes as the reader answers", () => {
    const [row] = /<summary[\s\S]*?<\/summary>/.exec(html({ ...DECISION, label: "Rollout" }))!;

    // a mark's place is counted in the words that are not live
    expect(row).toContain('<span class="ask-label">Rollout</span>');
    expect([...row.matchAll(/<(\w+)([^>]*) data-live>/g)].map(([, , held]) => held)).toStrictEqual([" data-ask-state"]);
  });
});

describe("the mark on an answer the board recommends", () => {
  it.each([
    {
      kind: "checklist",
      block: {
        ...CHECKLIST,
        undo: DECISION.undo,
        options: [{ value: "Lint" }, { value: "Tests", recommended: true }],
      },
      before: "Tests",
    },
    {
      kind: "scale",
      block: {
        type: "scale",
        id: "s",
        ref: "S1",
        label: "L",
        ask: "A?",
        undo: DECISION.undo,
        points: [{ value: "1 s" }, { value: "5 s", recommended: true }],
      },
      before: "5 s",
    },
  ])("should tag that answer alone on a $kind", ({ block, before }) => {
    const [ahead, ...rest] = html(block).split('<span class="tag" data-tag="Recommended">');

    expect(rest).toHaveLength(1);
    expect(ahead!.replace(/<[^>]*>/g, " ").trim().endsWith(before)).toBe(true);
  });
});

describe("fn:renderBlock checklist", () => {
  it("should offer None last, so wanting none of them is an answer", () => {
    const drawn = html({ ...CHECKLIST, options: [{ value: "a" }, { value: "b" }] });

    expect(listOffered(drawn)).toEqual(["a", "b", "None"]);
  });

  it.each(["none", "None of these", "None of them", "None of the above"])(
    "should keep an authored %s rather than offer a second",
    (value) => {
      const drawn = html({
        ...CHECKLIST,
        options: [{ value: "a" }, { value, summary: "The plan stays as cut." }],
      });

      expect(listOffered(drawn)).toEqual(["a", value]);
      expect(drawn).toContain("<small>The plan stays as cut.</small>");
    },
  );

  it("should still offer None beside an option that only starts with the word", () => {
    const drawn = html({
      ...CHECKLIST,
      options: [{ value: "None of the callers retries" }],
    });

    expect(listOffered(drawn)).toEqual(["None of the callers retries", "None"]);
  });
});
