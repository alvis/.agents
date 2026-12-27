import { describe, expect, it, vi } from "vitest";

import { presentAs, StubElement } from "../../dom-support.ts";
import { installKeys } from "./keys.ts";

/**
 * builds a choice question with three options
 * @param id the question's id
 * @returns the question
 */
function choice(id: string): StubElement {
  const options = ["keep", "change", "drop"].map((value) => {
    const input = new StubElement("input", { type: "radio", value });

    return new StubElement("label", {}, [input]);
  });

  return new StubElement(
    "fieldset",
    { "data-question": "", "data-question-kind": "choice", "data-question-id": id },
    options,
  );
}

/**
 * builds a five-point scale question
 * @param id the question's id
 * @returns the question
 */
function scale(id: string): StubElement {
  const points = [1, 2, 3, 4, 5].map((point) => {
    const input = new StubElement("input", { type: "radio", value: `${point}` });

    return new StubElement("label", { class: "scale-point" }, [input]);
  });

  return new StubElement(
    "fieldset",
    { "data-question": "", "data-question-kind": "scale", "data-question-id": id },
    points,
  );
}

/**
 * builds a decision question
 * @param id the question's id
 * @returns the question
 */
function decision(id: string): StubElement {
  return new StubElement(
    "fieldset",
    { "data-question": "", "data-question-kind": "decision", "data-question-id": id },
    [
      new StubElement("button", { "data-verdict": "approve" }),
      new StubElement("button", { "data-verdict": "change" }),
    ],
  );
}

/**
 * folds a question inside a disclosure that starts closed
 * @param field the question
 * @returns the disclosure, which holds the question
 */
function fold(field: StubElement): StubElement {
  return new StubElement("details", {}, [field]);
}

/**
 * puts a pin on a drawing whose frame has been laid out
 * @param frame how much of the drawing the frame shows and holds, and its `overflow-x`
 * @param frame.shown the width the frame shows
 * @param frame.held the width of what the frame holds
 * @param frame.overflowX what the frame does with the rest
 * @returns the pin
 */
function pinIn(frame: { shown: number; held: number; overflowX: string }): StubElement {
  const pin = new StubElement("button", { class: "pin" });
  Object.assign(new StubElement("div", { class: "svg-frame" }, [pin]), {
    clientWidth: frame.shown,
    scrollWidth: frame.held,
  });
  vi.stubGlobal("getComputedStyle", () => ({ overflowX: frame.overflowX }));

  return pin;
}

/** the page the keys were installed on. */
interface Installed {
  /** the event types the installer listens for */
  listening: string[];
  /** raises an event on the document */
  raise: (type: string, event: Record<string, unknown>) => void;
  /** presses a key wherever focus is, unless the event says where it landed */
  press: (key: string, event?: Record<string, unknown>) => void;
}

/**
 * installs the keys over some questions
 * @param fields the questions
 * @returns the page they were installed on
 */
function install(fields: StubElement[]): Installed {
  const handlers: Record<string, ((event: unknown) => void)[]> = {};
  let focused: unknown = null;
  for (const field of fields) {
    const focus = field.focus.bind(field);
    field.focus = (options) => {
      focused = field;
      focus(options);
    };
  }
  vi.stubGlobal("document", {
    addEventListener: (type: string, handler: (event: unknown) => void) => {
      (handlers[type] ??= []).push(handler);
    },
  });
  installKeys(presentAs(fields));
  const raise: Installed["raise"] = (type, event) => {
    if (type === "focusin") focused = event.target;
    handlers[type]?.forEach((handler) => handler(event));
  };

  return {
    listening: Object.keys(handlers),
    raise,
    press: (key, event = {}) =>
      raise("keydown", { key, target: focused, preventDefault: () => undefined, ...event }),
  };
}

describe("fn:installKeys", () => {
  it("should move to the first question on the first arrow", () => {
    const fields = [choice("a"), choice("b")];
    const { press } = install(fields);

    press("ArrowRight");

    expect(fields[0]!.focused).toBe(true);
    expect(fields[0]!.scrolled).toBe(true);
  });

  it("should walk forward one question at a time", () => {
    const fields = [choice("a"), choice("b")];
    const { press } = install(fields);

    press("ArrowRight");
    press("ArrowRight");

    expect(fields[1]!.focused).toBe(true);
  });

  it("should stop at the last question rather than wrapping", () => {
    const fields = [choice("a"), choice("b")];
    const { press } = install(fields);

    press("ArrowRight");
    press("ArrowRight");
    press("ArrowRight");
    fields[0]!.focused = false;
    press("ArrowLeft");

    expect(fields[0]!.focused).toBe(true);
  });

  it("should move by letter as it does by arrow", () => {
    const fields = [choice("a"), choice("b")];
    const { press } = install(fields);

    press("j");
    press("j");
    expect(fields[1]!.focused).toBe(true);
    fields[0]!.focused = false;
    press("k");

    expect(fields[0]!.focused).toBe(true);
  });

  it("should leave the arrows to a control that already moves by them", () => {
    const fields = [choice("a"), choice("b")];
    const { press } = install(fields);
    press("ArrowRight");
    // the stand-in keeps the control's type as an attribute alone
    const radio = Object.assign(fields[0]!.querySelector("input")!, { type: "radio" });

    press("ArrowRight", { target: radio });
    expect(fields[1]!.focused).toBe(false);
    press("j", { target: radio });

    expect(fields[1]!.focused).toBe(true);
  });

  it("should leave the arrows to a drawing that scrolls sideways", () => {
    const fields = [choice("a"), choice("b")];
    const { press } = install(fields);
    press("ArrowRight");

    press("ArrowRight", { target: pinIn({ shown: 335, held: 720, overflowX: "auto" }) });

    expect(fields[1]!.focused).toBe(false);
  });

  it.each([
    { drawing: "fits its frame", shown: 720, held: 720, overflowX: "auto" },
    { drawing: "has a pin past the edge of a frame that stays still", shown: 720, held: 735, overflowX: "visible" },
  ])("should move on from a drawing that $drawing", (frame) => {
    const fields = [choice("a"), choice("b")];
    const { press } = install(fields);
    press("ArrowRight");

    press("ArrowRight", { target: pinIn(frame) });

    expect(fields[1]!.focused).toBe(true);
  });

  it("should step over a question an earlier answer made unnecessary", () => {
    const fields = [choice("a"), choice("b"), choice("c")];
    new StubElement("details", { "data-ask": "", "data-status": "unneeded", open: "" }, [fields[1]!]);
    const { press } = install(fields);

    press("ArrowRight");
    press("ArrowRight");

    expect(fields[1]!.focused).toBe(false);
    expect(fields[2]!.focused).toBe(true);
  });

  it("should choose an option by its letter", () => {
    const fields = [choice("a")];
    const { press } = install(fields);

    press("ArrowRight");
    // the arrow put focus on the question, so that is where the letter lands
    press("b", { target: fields[0] });

    expect(fields[0]!.querySelectorAll("input")[1]!.checked).toBe(true);
  });

  it("should raise the events the page records an answer from", () => {
    const fields = [choice("a")];
    const { press } = install(fields);
    const seen: string[] = [];
    for (const type of ["click", "input", "change"])
      fields[0]!.querySelectorAll("input")[0]!.addEventListener(type, () => seen.push(type));

    press("ArrowRight");
    press("a");

    expect(seen).toEqual(["click", "input", "change"]);
  });

  it("should leave an accepted decision accepted on a second A", () => {
    const fields = [decision("d")];
    const { press } = install(fields);
    const approve = fields[0]!.querySelector('[data-verdict="approve"]')!;
    let presses = 0;
    approve.addEventListener("click", () => {
      presses += 1;
      approve.setAttribute("aria-pressed", "true");
    });

    press("ArrowRight");
    press("A");
    press("A");

    // the second press must not reach the button: it is a toggle, and reaching
    // it again would withdraw an acceptance the reader believes they gave
    expect(presses).toBe(1);
    expect(approve.getAttribute("aria-pressed")).toBe("true");
  });

  it("should read A as the first option where a question has options", () => {
    const fields = [choice("a")];
    const { press } = install(fields);

    press("ArrowRight");
    press("A");

    expect(fields[0]!.querySelectorAll("input")[0]!.checked).toBe(true);
  });

  it("should do nothing until the reader has said which question they are in", () => {
    const fields = [choice("a")];
    const { press } = install(fields);

    press("b");

    expect(fields[0]!.querySelectorAll("input")[1]!.checked).toBe(false);
  });

  it("should take focus as a statement of where the reader is", () => {
    const fields = [choice("a"), choice("b")];
    const { raise, press } = install(fields);
    raise("focusin", { target: fields[1] });

    press("a");

    expect(fields[1]!.querySelectorAll("input")[0]!.checked).toBe(true);
  });

  it("should stay out of the way while the reader is typing", () => {
    const fields = [choice("a")];
    const { press } = install(fields);
    const box = new StubElement("textarea");

    press("ArrowRight");
    press("b", { target: box });

    expect(fields[0]!.querySelectorAll("input")[1]!.checked).toBe(false);
  });

  it("should stay out of the way while a dialog holds the reader", () => {
    // a modal traps focus but not keystrokes, and the board behind it is not
    // what the reader is looking at
    const fields = [choice("a")];
    const { press } = install(fields);
    const inside = new StubElement("button", {}, []);
    new StubElement("dialog", { open: "" }, [inside]);

    press("ArrowRight");
    press("b", { target: inside });

    expect(fields[0]!.querySelectorAll("input")[1]!.checked).toBe(false);
  });

  it("should answer again once the dialog has closed and given focus back", () => {
    const fields = [choice("a")];
    const { press } = install(fields);
    const inside = new StubElement("button", {}, []);
    const dialog = new StubElement("dialog", { open: "" }, [inside]);

    press("ArrowRight");
    press("b", { target: inside });
    dialog.close();
    press("b");

    expect(fields[0]!.querySelectorAll("input")[1]!.checked).toBe(true);
  });

  it("should not answer a question the reader has left", () => {
    // the arrow remembers where to go on from, but a letter acts only on the
    // question holding focus: this one may have scrolled out of sight
    const fields = [choice("a")];
    const { press } = install(fields);

    press("ArrowRight");
    press("b", { target: null });

    expect(fields[0]!.querySelectorAll("input")[1]!.checked).toBe(false);
  });

  it("should leave a modified key to the browser", () => {
    const fields = [choice("a"), choice("b")];
    const { press } = install(fields);

    press("ArrowRight", { metaKey: true });

    expect(fields[0]!.focused).toBe(false);
  });

  it.each([
    ["a letter past the end of a question's options", choice, "z"],
    ["a number past the end of a scale", scale, "9"],
  ])("should ignore %s", (_, question, key) => {
    const field = question("a");
    const { press } = install([field]);

    press("ArrowRight");
    press(key);

    expect(field.querySelectorAll("input").some((option) => option.checked)).toBe(false);
  });

  it("should choose a scale point by its own number", () => {
    const fields = [scale("s")];
    const { press } = install(fields);

    press("ArrowRight");
    press("4");

    expect(fields[0]!.querySelectorAll("input")[3]!.checked).toBe(true);
  });

  it("should leave a page with no questions alone", () => {
    const { listening } = install([]);

    expect(listening).toEqual([]);
  });
});

describe("a folded question", () => {
  it("should open the disclosure around a question it arrows onto", () => {
    const field = choice("a");
    const details = fold(field);
    const { press } = install([field]);

    press("ArrowRight");

    // focus and scroll on a hidden card show the reader nothing, and the next
    // key would then answer a question they cannot see
    expect(details.open).toBe(true);
    expect(field.focused).toBe(true);
    expect(field.scrolled).toBe(true);
  });

  it("should open every disclosure around it, however deep", () => {
    const field = choice("a");
    const inner = fold(field);
    const outer = fold(inner);
    const { press } = install([field]);

    press("ArrowRight");

    expect([inner.open, outer.open]).toEqual([true, true]);
  });

  it("should leave a disclosure the reader already opened open", () => {
    const field = choice("a");
    const details = fold(field);
    details.open = true;
    const { press } = install([field]);

    press("ArrowRight");

    expect(details.open).toBe(true);
    expect(field.focused).toBe(true);
  });

  it("should not answer a question whose disclosure was closed after the arrow", () => {
    const field = choice("a");
    const details = fold(field);
    const { press } = install([field]);
    press("ArrowRight");
    details.open = false;

    press("b");

    expect(field.querySelectorAll("input").some((option) => option.checked)).toBe(false);
  });

  it("should not accept a decision whose disclosure was closed after the arrow", () => {
    const field = decision("d");
    const details = fold(field);
    const { press } = install([field]);
    let pressed = false;
    field.querySelector('[data-verdict="approve"]')!.addEventListener("click", () => {
      pressed = true;
    });
    press("ArrowRight");
    details.open = false;

    press("a");

    expect(pressed).toBe(false);
  });

  it("should answer again once the question is open", () => {
    const field = choice("a");
    const details = fold(field);
    const { press } = install([field]);
    press("ArrowRight");
    details.open = false;
    press("b");

    details.open = true;
    press("b");

    expect(field.querySelectorAll("input")[1]!.checked).toBe(true);
  });
});
