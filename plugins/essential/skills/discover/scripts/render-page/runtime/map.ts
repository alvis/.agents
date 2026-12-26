import { attributeOf } from "./attribute.ts";
import { dispositionOf } from "./disposition.ts";
import { citedStanding, shapeOf } from "./standing.ts";

import type { AnswerLine } from "./reply.ts";

/**
 * wires the questions drawn on the map and on any other diagram.
 *
 * a pin is a link to its card, so what is left to do is keep its state current
 * and let the reader see one principle's questions at a time.
 * @param fields every question on the page, in reading order
 * @returns a repaint taking the same lines the reply is drawn from
 */
export function installMap(
  fields: HTMLElement[],
): (lines: AnswerLine[]) => void {
  const pins = [...document.querySelectorAll<Element>("[data-ask-pin]")];
  const filter = document.querySelector<HTMLElement>("[data-map-filter]");

  if (filter) {
    filter.hidden = false;
    const choices = [...filter.querySelectorAll<HTMLElement>("[data-map-section]")];
    filter.addEventListener("click", (event) => {
      const pressed = (event.target as HTMLElement).closest<HTMLElement>(
        "[data-map-section]",
      );
      if (!pressed) return;

      const section = attributeOf(pressed, "data-map-section");
      for (const choice of choices)
        choice.setAttribute("aria-pressed", String(choice === pressed));
      // dimmed rather than hidden, so the map keeps its shape and the reader
      // sees where the rest of the questions sit
      for (const pin of pins)
        pin.toggleAttribute(
          "data-dimmed",
          section !== "" && pin.getAttribute("data-pin-section") !== section,
        );
    });
  }

  return (lines) => {
    for (const [index, line] of lines.entries()) {
      const id = attributeOf(fields[index], "data-question-id");
      for (const pin of pins) {
        if (pin.getAttribute("data-ask-pin") !== id) continue;
        pin.setAttribute("data-status", dispositionOf(line));
        pin.querySelector("[data-pin-shape]")!.innerHTML = shapeOf(line);
        pin.querySelector("[data-pin-name]")!.textContent = citedStanding(line);
      }
    }
  };
}
