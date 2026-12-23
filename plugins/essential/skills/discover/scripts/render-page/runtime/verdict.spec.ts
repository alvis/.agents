import { describe, expect, it, vi } from "vitest";

import { StubElement } from "../../dom-support.ts";
import { installVerdicts } from "./verdict.ts";

/**
 * builds a decision question with both verdicts, a note field, and a textarea
 * @returns the field
 */
function decision(): StubElement {
  return new StubElement(
    "fieldset",
    { "data-question": "", "data-question-kind": "decision" },
    [
      new StubElement("button", {
        "data-verdict": "approve",
        "aria-pressed": "false",
      }),
      new StubElement("button", {
        "data-verdict": "change",
        "aria-pressed": "false",
      }),
      new StubElement("div", { "data-verdict-note": "" }, [
        new StubElement("textarea"),
      ]),
    ],
  );
}

/**
 * reads which verdicts are currently pressed
 * @param field the decision field
 * @returns the `aria-pressed` value of each verdict, in document order
 */
function pressed(field: StubElement): string[] {
  return field
    .querySelectorAll("[data-verdict]")
    .map((button) => button.attributes["aria-pressed"]);
}

/** a click as the document's own listener receives it. */
type Click = (event: { target: StubElement }) => void;

/**
 * installs the verdicts on a document that hands back its click listener
 * @returns the listener, and every field the installer reported an answer for, in order
 */
function installed(): { click: Click; answered: unknown[] } {
  const clicks: Click[] = [];
  const answered: unknown[] = [];
  vi.stubGlobal("document", {
    addEventListener: (type: string, handler: Click) => {
      if (type === "click") clicks.push(handler);
    },
  });
  installVerdicts((field) => void answered.push(field));

  return { click: (event) => clicks.forEach((handler) => handler(event)), answered };
}

describe("fn:installVerdicts", () => {
  it("should press the verdict clicked and clear the other, because the two are exclusive", () => {
    const { click, answered } = installed();
    const field = decision();
    const [approve, change] = field.querySelectorAll("[data-verdict]");

    click({ target: approve });
    const first = pressed(field);
    click({ target: change });

    expect(first).toStrictEqual(["true", "false"]);
    expect(pressed(field)).toStrictEqual(["false", "true"]);
    expect(answered).toStrictEqual([field, field]);
  });

  it("should unmark the field when the pressed verdict is clicked again", () => {
    const { click } = installed();
    const field = decision();
    const [approve] = field.querySelectorAll("[data-verdict]");

    click({ target: approve });
    click({ target: approve });

    expect(pressed(field)).toStrictEqual(["false", "false"]);
  });

  it("should reveal and focus the note only when change is newly pressed", () => {
    const { click } = installed();
    const field = decision();
    const [, change] = field.querySelectorAll("[data-verdict]");

    click({ target: change });

    // a bare Change reads "- <label>: Change", which tells the reader nothing
    // actionable, so the field is revealed and focused straight away
    expect(field.querySelector("[data-verdict-note]")?.hidden).toBe(false);
    expect(field.querySelector("textarea")?.focused).toBe(true);
  });

  it("should hide the note again when change is un-pressed", () => {
    const { click } = installed();
    const field = decision();
    const [, change] = field.querySelectorAll("[data-verdict]");

    click({ target: change });
    click({ target: change });

    expect(field.querySelector("[data-verdict-note]")?.hidden).toBe(true);
  });

  it("should keep the note hidden for approve", () => {
    const { click } = installed();
    const field = decision();
    const [approve] = field.querySelectorAll("[data-verdict]");

    click({ target: approve });

    expect(field.querySelector("[data-verdict-note]")?.hidden).toBe(true);
    expect(field.querySelector("textarea")?.focused).toBe(false);
  });

  it("should ignore a click that reached no verdict", () => {
    const { click, answered } = installed();
    const field = decision();

    click({ target: field.querySelector("textarea")! });

    expect(pressed(field)).toStrictEqual(["false", "false"]);
    expect(answered).toStrictEqual([]);
  });

  it("should keep one decision block out of another's state", () => {
    // the listener is delegated from the document, so it must survive however
    // many decision blocks a page carries
    const { click } = installed();
    const first = decision();
    const second = decision();

    click({ target: first.querySelectorAll("[data-verdict]")[0] });
    click({ target: second.querySelectorAll("[data-verdict]")[1] });

    expect(pressed(first)).toStrictEqual(["true", "false"]);
    expect(pressed(second)).toStrictEqual(["false", "true"]);
  });
});
