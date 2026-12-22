import { describe, expect, it } from "vitest";

import { StubElement } from "../../dom-support.ts";
import { answerText, readField } from "./answer.ts";
import { installNone } from "./none.ts";

/**
 * draws a wired question
 * @param values the value of each box, in order
 * @param kind the question's `data-question-kind`
 * @returns the question, and its boxes by value
 */
function drawQuestion(
  values: string[],
  kind = "checklist",
): { field: HTMLElement; boxes: Record<string, StubElement> } {
  const boxes = Object.fromEntries(
    values.map((value) => {
      const box = new StubElement("input", { type: "checkbox", value });
      box.value = value;

      return [value, box];
    }),
  );
  const field = new StubElement(
    "fieldset",
    { "data-question": "", "data-question-kind": kind },
    Object.values(boxes),
  ) as unknown as HTMLElement;
  installNone([field]);

  return { field, boxes };
}

describe("fn:installNone", () => {
  it("should answer None alone when it is ticked after others", () => {
    const { field, boxes } = drawQuestion(["Outage policy", "Comparison view", "None"]);

    boxes["Outage policy"]!.click();
    boxes["Comparison view"]!.click();
    boxes.None!.click();

    expect(answerText(readField(field))).toBe("None");
  });

  it("should clear None when another option is ticked, keeping the rest", () => {
    const { field, boxes } = drawQuestion(["Outage policy", "Comparison view", "None"]);

    boxes.None!.click();
    boxes["Outage policy"]!.click();
    boxes["Comparison view"]!.click();

    expect(answerText(readField(field))).toBe("Outage policy, Comparison view");
  });

  it("should leave the question unanswered when None is unticked", () => {
    const { field, boxes } = drawQuestion(["Outage policy", "None"]);

    boxes.None!.click();
    boxes.None!.click();

    expect(answerText(readField(field))).toBe("");
  });

  it("should have cleared the other boxes before the page hears of the tick", () => {
    // the page records on the document, after every listener on the box itself,
    // so a handler added to the box later stands where the page's does
    const { field, boxes } = drawQuestion(["Outage policy", "None"]);
    const recorded: string[] = [];
    boxes["Outage policy"]!.click();
    for (const type of ["input", "change"])
      boxes.None!.addEventListener(type, () => {
        recorded.push(answerText(readField(field)));
      });

    boxes.None!.click();

    expect(recorded).toEqual(["None", "None"]);
  });
});
