import { attributeOf } from "./attribute.ts";
import { dispositionOf } from "./disposition.ts";
import { isInDialog } from "./selection.ts";
import { glyphOf, standingOf } from "./standing.ts";

import type { Drawer } from "./drawer.ts";
import type { AnswerLine } from "./reply.ts";

/**
 * the width from which the index stands beside the page.
 *
 * it repeats the sheet's own breakpoint, because the two have to agree: a panel
 * the sheet has laid out as a column may not also be inert.
 */
export const WIDE = "(min-width:60.01rem)";

/**
 * most questions the index lists at once.
 *
 * a row is 28px tall and a principle's own row about 44px, so past sixteen
 * questions under four principles the list outgrows the 900px of a laptop
 * screen less the index's head and foot, and the reader scrolls a list that
 * exists to save them scrolling. Beyond it only the principle being read lists
 * its questions.
 */
export const MOST_LISTED = 16;

/**
 * wires the index as the page's drawer.
 *
 * wide, it stands open beside the page and there is nothing to toggle. Narrow,
 * its bar opens it over the page, and it is inert while it is shut so nothing
 * behind the bar can be tabbed to.
 * @param root the index's `[data-spine]` element
 * @returns the drawer, shut
 */
export function installSpine(root: HTMLElement): Drawer {
  const toggle = root.querySelector<HTMLElement>("[data-drawer-toggle]")!;
  const hint = root.querySelector<HTMLElement>("[data-drawer-hint]")!;
  const panel = document.getElementById(toggle.getAttribute("aria-controls")!)!;
  const wide = window.matchMedia(WIDE);
  let open = false;

  const apply = (): void => {
    const shown = open || wide.matches;
    toggle.setAttribute("aria-expanded", String(open));
    root.dataset.open = String(open);
    hint.textContent = open ? "Close" : "Index";
    if (shown) panel.removeAttribute("inert");
    else panel.setAttribute("inert", "");
  };
  const setExpanded = (next: boolean): void => {
    open = next && !wide.matches;
    apply();
  };

  toggle.addEventListener("click", () => {
    setExpanded(!open);
    if (open) panel.querySelector<HTMLElement>("a,button")?.focus();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !open || isInDialog(event.target)) return;
    setExpanded(false);
    toggle.focus();
  });
  // a sheet left open while the window widens would reopen itself the next
  // time it narrowed, over a page the reader had moved on in
  wide.addEventListener("change", () => setExpanded(false));
  // every link in it leads into the page the sheet is covering
  panel.addEventListener("click", (event) => {
    if ((event.target as HTMLElement).closest("a")) setExpanded(false);
  });
  apply();

  return { root, toggle, panel, setExpanded };
}

/**
 * keeps the index in step with the answers and with the card being read
 * @param root the index's `[data-spine]` element
 * @param fields every question on the page, in reading order
 * @returns a repaint taking the same lines the reply is drawn from
 */
export function installIndex(
  root: HTMLElement,
  fields: HTMLElement[],
): (lines: AnswerLine[]) => void {
  const find = <T extends HTMLElement>(name: string): Map<string, T> =>
    new Map(
      [...document.querySelectorAll<T>(`[data-${name}]`)].map((element) => [
        attributeOf(element, `data-${name}`),
        element,
      ]),
    );
  const links = find("spine-link");
  const segments = find("segment");
  const triage = find<HTMLAnchorElement>("triage");
  const progress = [...document.querySelectorAll<HTMLElement>("[data-progress]")];
  const groups = [...root.querySelectorAll<HTMLElement>(".spine-group")];
  const cards = fields.map((field) =>
    field.closest<HTMLDetailsElement>("[data-ask]")!,
  );

  /** marks the questions whose cards are open, and folds the lists that are not in use */
  const follow = (): void => {
    const open = cards.filter((card) => card.open);
    for (const [index, card] of cards.entries()) {
      const link = links.get(attributeOf(fields[index], "data-question-id"))!;
      // with every card open nothing is singled out, so nothing is marked
      if (card.open && open.length === 1) link.setAttribute("aria-current", "true");
      else link.removeAttribute("aria-current");
    }
    if (fields.length <= MOST_LISTED) return;
    const listed = groups.some((group) =>
      group.querySelector('[aria-current="true"]'),
    );
    for (const [index, group] of groups.entries()) {
      const list = group.querySelector<HTMLElement>("[data-spine-asks]");
      if (list)
        list.hidden = listed
          ? !group.querySelector('[aria-current="true"]')
          : index > 0;
    }
  };

  for (const card of cards) card.addEventListener("toggle", follow);
  follow();

  return (lines) => {
    const states = lines.map(dispositionOf);
    const isOpen = (index: number): boolean =>
      ["suggested", "unanswered"].includes(states[index]!);

    for (const [index, line] of lines.entries()) {
      const id = attributeOf(fields[index], "data-question-id");
      segments.get(id)?.setAttribute("data-status", states[index]!);
      const link = links.get(id)!;
      link.querySelector<HTMLElement>("[data-spine-glyph]")!.innerHTML = glyphOf(line);
      link.querySelector<HTMLElement>("[data-spine-state]")!.textContent = standingOf(line);
    }

    const needed = states.filter((state) => state !== "unneeded");
    const done = needed.length - states.filter((_, index) => isOpen(index)).length;
    for (const element of progress)
      element.textContent = `${done} of ${needed.length} answered`;

    for (const [mark, link] of triage) {
      const waiting = lines.flatMap((line, index) =>
        line.mark === mark && line.response !== "follow-up" && isOpen(index)
          ? [index]
          : [],
      );
      link.querySelector<HTMLElement>("[data-triage-count]")!.textContent = String(waiting.length);
      const first = fields[waiting[0] ?? -1];
      if (first) link.setAttribute("href", `#qs-${attributeOf(first, "data-question-id")}`);
      link.dataset.settled = String(!waiting.length);
    }
  };
}
