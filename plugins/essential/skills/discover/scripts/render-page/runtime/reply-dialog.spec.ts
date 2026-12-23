import { describe, expect, it, vi } from "vitest";

import { presentAs, StubElement } from "../../dom-support.ts";
import { installReplyDialog } from "./reply-dialog.ts";

/**
 * installs the reply dialog as the renderer emits it, already open
 * @param focused what the page reports as focused when the reply is opened
 * @returns the dialog and the control that opens it
 */
function installed(focused: "opener" | "nothing"): { dialog: StubElement; open: StubElement } {
  const dialog = new StubElement("dialog", { "data-reply-dialog": "", open: "" }, [
    new StubElement("pre", { "data-reply": "" }),
  ]);
  const open = new StubElement("button", { "data-reply-open": "", hidden: "" });
  vi.stubGlobal("document", { activeElement: focused === "opener" ? open : null });
  installReplyDialog(presentAs(dialog), presentAs(open));

  return { dialog, open };
}

describe("fn:installReplyDialog", () => {
  it("should close the panel it was emitted as, and reveal the control that opens it", () => {
    // the control ships hidden: without a runtime there is no modal to open
    const { dialog, open } = installed("nothing");

    expect(dialog.open).toBe(false);
    expect(open.hidden).toBe(false);
  });

  it("should open the reply, then return focus to wherever the reader opened it from", () => {
    const { dialog, open } = installed("opener");

    open.dispatch("click");
    const opened = dialog.open;
    dialog.close();

    expect(opened).toBe(true);
    expect(open.focused).toBe(true);
  });

  it("should return focus once and not to a stale opener", () => {
    // Escape, the close control and the backdrop all raise the same event, and
    // a second one must not pull the reader back out of wherever they went
    const { dialog, open } = installed("opener");
    open.dispatch("click");
    dialog.close();
    open.focused = false;

    dialog.dispatch("close");

    expect(open.focused).toBe(false);
  });

  it("should survive an open with nothing focused", () => {
    const { dialog, open } = installed("nothing");

    open.dispatch("click");

    expect(() => dialog.close()).not.toThrow();
  });
});
