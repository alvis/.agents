import { describe, expect, it, vi } from "vitest";

import { presentAs, StubElement } from "../../dom-support.ts";
import { installBulkApprove } from "./bulk.ts";

/**
 * builds a decision question
 * @param pressed which verdict is already pressed, if any
 * @param preset whether the renderer marked its approve button as the default
 * @returns the question
 */
function decision(pressed = "", preset = false): StubElement {
  return new StubElement(
    "fieldset",
    { "data-question": "", "data-question-kind": "decision" },
    ["approve", "change"].map(
      (verdict) =>
        new StubElement("button", {
          "data-verdict": verdict,
          "aria-pressed": String(verdict === pressed),
          ...(preset && verdict === "approve" ? { "data-default": "" } : {}),
        }),
    ),
  );
}

/**
 * builds a choice question whose middle option is recommended
 * @param checked which option is already checked, if any
 * @param recommends whether the board recommends one at all
 * @returns the question
 */
function choice(checked = "", recommends = true): StubElement {
  return new StubElement(
    "fieldset",
    { "data-question": "", "data-question-kind": "choice" },
    ["keep", "change", "drop"].map((value) => {
      const input = new StubElement("input", {
        type: "radio",
        value,
        ...(recommends && value === "change" ? { "data-recommended": "" } : {}),
      });
      input.checked = value === checked;

      return input;
    }),
  );
}

/**
 * installs the offer over some questions
 * @param fields the questions
 * @param agrees what the reader answers the confirm with
 * @returns the button, the repaint, and what each confirm asked
 */
function install(
  fields: StubElement[],
  agrees = true,
): {
  button: StubElement;
  paint: () => void;
  asked: string[];
} {
  const button = new StubElement("button");
  const asked: string[] = [];
  vi.stubGlobal("window", {
    confirm: (message: string) => {
      asked.push(message);

      return agrees;
    },
  });

  return {
    button,
    paint: installBulkApprove(presentAs(button), presentAs(fields)),
    asked,
  };
}

describe("fn:installBulkApprove", () => {
  it("should say how many questions the press would answer", () => {
    const { button } = install([decision(), choice()]);

    expect(button.textContent).toBe("Approve 2 recommended answers");
    expect(button.hidden).toBe(false);
  });

  it("should offer nothing when every question is answered", () => {
    expect(install([decision("approve"), choice("keep")]).button.hidden).toBe(true);
  });

  it("should not offer to answer a follow-up its default already answers", () => {
    // pressing it would change nothing the reply says, so counting it would
    // only tell the reader they have work left that they do not
    expect(install([decision("", true), decision()]).button.textContent).toBe(
      "Approve 1 recommended answer",
    );
    expect(install([decision("", true)]).button.hidden).toBe(true);
  });

  it("should not offer to answer a question an earlier answer made unnecessary", () => {
    const field = decision();
    // the card holds the question, and is where the page writes that it is not needed
    new StubElement("details", { "data-ask": "", "data-status": "unneeded" }, [field]);

    expect(install([field]).button.hidden).toBe(true);
  });

  it("should not offer to write the reader's own words for them", () => {
    const note = new StubElement("fieldset", { "data-question": "", "data-question-kind": "note" });

    expect(install([note]).button.hidden).toBe(true);
  });

  it("should approve every unmarked decision", () => {
    const fields = [decision(), decision()];
    const pressed: boolean[] = [];
    for (const field of fields)
      field
        .querySelector('[data-verdict="approve"]')!
        .addEventListener("click", () => pressed.push(true));

    install(fields).button.click();

    expect(pressed).toEqual([true, true]);
  });

  it("should choose the recommended option on an unmarked choice", () => {
    const fields = [choice()];

    install(fields).button.click();

    expect(fields[0]!.querySelectorAll("input")[1]!.checked).toBe(true);
  });

  it("should never overwrite an answer the reader already gave", () => {
    const fields = [choice("keep")];

    install(fields).button.click();

    expect(fields[0]!.querySelectorAll("input")[0]!.checked).toBe(true);
    expect(fields[0]!.querySelectorAll("input")[1]!.checked).toBe(false);
  });

  it("should leave a question the board recommends nothing for alone", () => {
    // filling it would put an answer in the reply nobody chose or suggested
    const fields = [choice("", false)];

    install(fields).button.click();

    expect(fields[0]!.querySelectorAll("input").some((input) => input.checked)).toBe(
      false,
    );
  });

  it("should say how many it will answer before it answers them", () => {
    const { button, asked } = install([decision(), choice()]);

    button.click();

    expect(asked).toEqual([expect.stringContaining("2 questions")]);
  });

  it("should do nothing when the reader declines", () => {
    const fields = [decision()];
    let pressed = false;
    fields[0]!
      .querySelector('[data-verdict="approve"]')!
      .addEventListener("click", () => {
        pressed = true;
      });

    install(fields, false).button.click();

    expect(pressed).toBe(false);
  });

  it("should withdraw the offer once nothing is left unmarked", () => {
    const { button } = install([choice()]);

    button.click();

    expect(button.hidden).toBe(true);
  });

  it("should shrink the offer as the reader answers by hand", () => {
    const fields = [choice(), choice()];
    const { button, paint } = install(fields);
    fields[0]!.querySelectorAll("input")[0]!.checked = true;

    paint();

    expect(button.textContent).toBe("Approve 1 recommended answer");
  });
});
