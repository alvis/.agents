/**
 * finds the question something on the page belongs to.
 *
 * a card's row carries the question's name and sits outside the question, so
 * a reader who is on the row is looked up through the card they share.
 * @param target what an event reached, or where a passage starts
 * @returns the innermost question around it, or null outside every question
 */
export function questionOf(target: EventTarget | null): HTMLElement | null {
  // an event can also land on the document, which has nothing around it
  const element = target as Partial<Element> | null;
  const around = element?.closest?.<HTMLElement>("[data-question], [data-ask]");
  if (!around) return null;

  return around.dataset.ask === undefined
    ? around
    : around.querySelector<HTMLElement>("[data-question]");
}
