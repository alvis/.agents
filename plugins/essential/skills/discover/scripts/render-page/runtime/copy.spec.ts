import { describe, expect, it, vi } from "vitest";

import { presentAs, StubElement } from "../../dom-support.ts";
import { installCopy } from "./copy.ts";

/** the throwaway field the fallback copies through. */
class CopyField {
  /** the text the field holds */
  value = "";
  /** whether the field refuses typing */
  readOnly = false;
  /** whether the field's own text is selected */
  selected = false;
  /** whether the field is still in the document */
  attached = false;
  /** the inline style, which is what moves the field off-screen */
  readonly style = { cssText: "" };

  /** selects the field's text, as the DOM call does. */
  select(): void {
    this.selected = true;
  }

  /** takes the field out of the document, as the DOM call does. */
  remove(): void {
    this.attached = false;
  }
}

/** the control, and what the page did for it. */
interface Installed {
  /** the copy control in the collapsed bar */
  button: StubElement;
  /** the span the outcome is reported through */
  status: StubElement;
  /** every throwaway field the run created, in creation order */
  fields: CopyField[];
  /** runs the pending report timer, as the browser does once its time is up */
  expire: () => void;
}

/**
 * presses the copy control as the renderer emits it, and lets the clipboard promise settle
 * @param page what the browser offers for copying
 * @param page.writeText what the async clipboard does, or null where it is absent
 * @param page.command what `document.execCommand("copy")` does
 * @returns the control and what the page did for it
 */
async function pressCopy({
  writeText = () => Promise.resolve(),
  command = () => true,
}: {
  writeText?: ((text: string) => Promise<void>) | null;
  command?: () => boolean;
}): Promise<Installed> {
  const fields: CopyField[] = [];
  const timers: (() => void)[] = [];
  vi.stubGlobal("document", {
    createElement: () => {
      const field = new CopyField();
      fields.push(field);

      return field;
    },
    body: { append: (field: CopyField) => void (field.attached = true) },
    execCommand: command,
  });
  vi.stubGlobal("navigator", writeText ? { clipboard: { writeText } } : {});
  vi.stubGlobal("setTimeout", (run: () => void) => timers.push(run));
  const status = new StubElement("span", { "data-copy-status": "" });
  const button = new StubElement("button", { "data-copy": "" }, [status]);
  const reply = new StubElement("pre", { "data-reply": "" });
  reply.textContent = "the reply";
  installCopy(presentAs(button), presentAs(reply));

  button.dispatch("click");
  await Promise.resolve();
  await Promise.resolve();

  return { button, status, fields, expire: () => timers.forEach((run) => run()) };
}

describe("fn:installCopy", () => {
  it("should copy the reply and report it without touching the control's own name", async () => {
    // the control is a glyph, so its accessible name has to keep saying what
    // pressing it does while the tick says what pressing it did
    const writeText = vi.fn(async (_text: string) => {});

    const { button, status } = await pressCopy({ writeText });

    expect(writeText).toHaveBeenCalledExactlyOnceWith("the reply");
    expect(status.textContent).toBe("Copied");
    expect(button.dataset.copyState).toBe("copied");
  });

  it("should return the control to its resting state once the report expires", async () => {
    const { button, status, expire } = await pressCopy({});

    expire();

    expect(status.textContent).toBe("");
    expect(button.dataset.copyState).toBeUndefined();
  });

  it("should copy through an off-screen field where the async clipboard is absent entirely", async () => {
    // `file://` has no `navigator.clipboard`, and reading `.writeText` off
    // undefined throws before any rejection handler could run. The reply itself
    // may be `display:none` behind the collapsed bar, and a range over a hidden
    // element selects nothing, which would report a copy that never happened
    const { status, fields } = await pressCopy({ writeText: null });

    expect(status.textContent).toBe("Copied");
    expect(fields).toMatchObject([
      {
        value: "the reply",
        style: { cssText: expect.stringContaining("position:fixed") },
        selected: true,
        readOnly: true,
        attached: false,
      },
    ]);
  });

  it("should fall back where the async clipboard refuses", async () => {
    const { status } = await pressCopy({
      writeText: () => Promise.reject(new Error("denied")),
    });

    expect(status.textContent).toBe("Copied");
  });

  it("should name the shortcut when the field copy fails too, and keep the field while the message shows", async () => {
    const { button, status, fields, expire } = await pressCopy({
      writeText: null,
      command: () => false,
    });

    expect(status.textContent).toBe("Press ⌘C to copy");
    expect(button.dataset.copyState).toBe("manual");
    // the named keys need a selection to act on
    expect(fields[0]?.attached).toBe(true);

    expire();

    expect(fields[0]?.attached).toBe(false);
  });

  it("should read a throwing execCommand as a failed copy, not a crash", async () => {
    const { status } = await pressCopy({
      writeText: null,
      command: () => {
        throw new Error("unsupported");
      },
    });

    expect(status.textContent).toBe("Press ⌘C to copy");
  });
});
