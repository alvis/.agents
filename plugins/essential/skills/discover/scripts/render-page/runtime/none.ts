import { NONE } from "./reply.ts";

/**
 * keeps a checklist's None box from being ticked together with another
 *
 * "none, and also the second one" is not an answer anybody can act on, so
 * ticking either side clears the other and the reader's latest tick stands;
 * the listener sits on each box rather than on the document, so the cleared
 * boxes are already clear when the page's own listener records the answer
 * @param fields every question on the page
 */
export function installNone(fields: HTMLElement[]): void {
  for (const field of fields) {
    if (field.dataset.questionKind !== "checklist") continue;

    const boxes = [...field.querySelectorAll<HTMLInputElement>("input")];
    for (const box of boxes)
      box.addEventListener("input", () => {
        if (!box.checked) return;

        const isNone = NONE.test(box.value);
        for (const other of boxes)
          if (other !== box && (isNone || NONE.test(other.value)))
            other.checked = false;
      });
  }
}
