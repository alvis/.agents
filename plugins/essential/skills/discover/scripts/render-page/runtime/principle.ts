import { attributeOf } from "./attribute.ts";
import { dispositionOf } from "./disposition.ts";
import { noted } from "./reply.ts";
import { shortAnswer } from "./standing.ts";

import type { PrincipleLine } from "./disposition.ts";
import type { AnswerLine } from "./reply.ts";
import type { SavedStance } from "./store.ts";

/** most questions the Agree button names before it counts them instead. */
const MOST_NAMED = 3;

/** what taking a side on a principle needs from the page around it. */
export interface StanceHost {
  /** every question on the page, in reading order */
  fields: HTMLElement[];
  /** the reader's side on each principle, by section id, changed in place */
  stances: Record<string, SavedStance>;
  /** gives a question the board's own answer, as the reader's */
  accept: (field: HTMLElement) => void;
  /** opens a question again, whatever it holds */
  clear: (field: HTMLElement) => void;
  /** redraws and saves the page once a side has been taken */
  refresh: () => void;
}

/** the paint and the reading a principle's controls hand back. */
export interface Stances {
  /**
   * redraws every principle's controls from where its questions stand
   * @param lines every question's line, positionally matching the fields
   */
  paint: (lines: AnswerLine[]) => void;
  /**
   * reads every principle for the reply
   * @returns each principle, then the sections that ask outside one
   */
  read: () => PrincipleLine[];
  /**
   * hands a question over to the reader, once they answer or clear it themselves
   * @param field the question
   */
  release: (field: HTMLElement) => void;
}

/**
 * says whether a question is waiting for the reader
 * @param line the question as it stands
 * @returns true while it is needed and has no answer
 */
function isOpen(line: AnswerLine): boolean {
  return ["suggested", "unanswered"].includes(dispositionOf(line));
}

/**
 * names a few questions, or counts them once a list would run on
 * @param lines the questions
 * @returns their citation codes, or how many there are
 */
function named(lines: AnswerLine[]): string {
  return lines.length > MOST_NAMED
    ? `${lines.length} answers`
    : lines.map(({ ref }) => ref).join(" and ");
}

/**
 * makes every principle's Agree and Disagree take effect.
 *
 * agreeing fills in only what follows from the principle and is still open. It
 * never touches an answer the reader gave, and what it filled in is remembered,
 * so taking the agreement back clears exactly that and nothing the reader has
 * changed since.
 * @param host what the controls read and act through
 * @returns the paint and the reading, for the page's own refresh
 */
export function installStances(host: StanceHost): Stances {
  const { fields, stances } = host;
  const sections = [
    ...document.querySelectorAll<HTMLElement>("[data-principle]"),
  ];
  let latest: AnswerLine[] = [];

  const idOf = (section: HTMLElement): string =>
    attributeOf(section, "data-section-id");
  const fieldOf = (id: string): HTMLElement | undefined =>
    fields.find((field) => field.dataset.questionId === id);
  const lineOf = (id: string): AnswerLine | undefined =>
    latest[fields.findIndex((field) => field.dataset.questionId === id)];

  /**
   * sorts a principle's open questions by what agreeing would do with them
   * @param section the principle's section
   * @returns the ones it fills in, the ones waiting on another answer, and the
   *   ones it leaves to the reader
   */
  const openIn = (
    section: HTMLElement,
  ): Record<"fill" | "wait" | "call", number[]> => {
    const held = latest.flatMap((line, index) =>
      line.section === idOf(section) && isOpen(line) ? [index] : [],
    );
    const follows = held.filter((index) => latest[index]?.mark === "follows");
    const waits = (index: number): boolean => {
      const first = lineOf(attributeOf(fields[index], "data-after"));

      return first !== undefined && isOpen(first);
    };

    return {
      fill: follows.filter((index) => !waits(index)),
      wait: follows.filter(waits),
      call: held.filter((index) => latest[index]?.mark === "call"),
    };
  };

  /**
   * takes back what agreeing filled in.
   *
   * whatever the reader has answered since is no longer on the list, so all of
   * it goes, including an answer to a question that another one has made
   * unnecessary: left behind, it would come back as the reader's own once that
   * other answer changed.
   * @param section the principle's section
   */
  const takeBack = (section: HTMLElement): void => {
    for (const id of stances[idOf(section)]?.filled ?? []) {
      const field = fieldOf(id);
      if (field) host.clear(field);
    }
  };

  /**
   * takes a side, or steps back from it when it was already taken
   * @param section the principle's section
   * @param stance the side pressed
   */
  const take = (section: HTMLElement, stance: SavedStance["stance"]): void => {
    const id = idOf(section);
    const held = stances[id];
    takeBack(section);
    // the reason survives a change of mind, so pressing Disagree again brings
    // back what the reader had written
    const reason = held?.reason ?? "";
    if (held?.stance === stance) {
      delete stances[id];
      if (reason) stances[id] = { stance: "", reason, filled: [] };
      host.refresh();

      return;
    }

    stances[id] = { stance, reason, filled: [] };
    host.refresh();
    if (stance !== "agree") return;

    const fill = openIn(section).fill.map((index) => fields[index]!);
    for (const field of fill) host.accept(field);
    stances[id].filled = fill.map((field) => attributeOf(field, "data-question-id"));
    host.refresh();
  };

  for (const section of sections) {
    const act = section.querySelector<HTMLElement>("[data-stance]")!;
    const reason = section.querySelector<HTMLTextAreaElement>("[data-stance-reason]")!;
    act.hidden = false;
    reason.value = stances[idOf(section)]?.reason ?? "";
    act
      .querySelector<HTMLElement>("[data-agree]")!
      .addEventListener("click", () => take(section, "agree"));
    act
      .querySelector<HTMLElement>("[data-disagree]")!
      .addEventListener("click", () => {
        take(section, "disagree");
        if (!reason.hidden) reason.focus();
      });
    reason.addEventListener("input", () => {
      const held = stances[idOf(section)];
      if (held) held.reason = reason.value;
      host.refresh();
    });
  }

  const linesOf = (places: number[]): AnswerLine[] =>
    places.map((index) => latest[index]!);

  /**
   * finds an answer that contradicts a principle the reader agreed with
   * @param section the principle's section
   * @returns the question and its answer, or nothing where the two agree
   */
  const conflictIn = (section: HTMLElement): string => {
    if (stances[idOf(section)]?.stance !== "agree") return "";
    const act = section.querySelector("[data-stance]");
    const against = attributeOf(act, "data-against");
    const line = lineOf(against);
    const isDecision = fieldOf(against)?.dataset.questionKind === "decision";
    const opposed = (JSON.parse(attributeOf(act, "data-against-answers")) as string[]).some(
      (answer) =>
        line?.value === answer ||
        (isDecision && line?.value.startsWith(noted(answer))),
    );

    return line && opposed && dispositionOf(line) !== "unneeded"
      ? `${line.ref} is “${shortAnswer(line.value)}”`
      : "";
  };

  /**
   * says which questions a side taken leaves to the reader
   * @param places the questions
   * @returns the sentence, or nothing where every one is settled
   */
  const stillOpen = (places: number[]): string =>
    places.length
      ? `${named(linesOf(places)).replace("answers", "questions")} ${places.length === 1 ? "stays" : "stay"} open.`
      : "";

  /**
   * says what agreeing would do, or once done, what it left
   * @param agreed whether the reader has agreed
   * @param open the principle's open questions, sorted by what agreeing does
   * @returns the sentences, in the order the reader needs them
   */
  const whatAgreeingDoes = (
    agreed: boolean,
    { fill, wait, call }: Record<"fill" | "wait" | "call", number[]>,
  ): string =>
    [
      // written out before it is made, answer by answer while the list is
      // short enough to read
      ...(!agreed && fill.length && fill.length <= MOST_NAMED
        ? [
            `Agreeing sets ${linesOf(fill)
              .map(({ ref, recommended }) => `${ref} to “${shortAnswer(recommended.join(", "))}”`)
              .join(" and ")}.`,
          ]
        : []),
      // one that was waiting when the reader agreed is theirs to answer now:
      // filling it in later would settle a question they were not looking at
      ...(agreed && fill.length
        ? [`${named(linesOf(fill))} can be answered now.`]
        : []),
      ...wait.map(
        (index) =>
          `${latest[index]!.ref} waits for ${lineOf(attributeOf(fields[index], "data-after"))!.ref}.`,
      ),
      ...(call.length ? [stillOpen(call).replace(".", ": your call.")] : []),
    ].join(" ");

  /**
   * writes what a principle's Agree button did, or would do
   * @param section the principle's section
   */
  const paintOne = (section: HTMLElement): void => {
    const held = stances[idOf(section)];
    const { fill, wait, call } = openIn(section);
    const filled = (held?.filled ?? []).flatMap((id) => {
      const line = lineOf(id);

      return line && dispositionOf(line) === "confirmed" ? [line] : [];
    });
    const agreed = held?.stance === "agree";
    const agree = section.querySelector<HTMLElement>("[data-agree]")!;
    const disagree = section.querySelector<HTMLElement>("[data-disagree]")!;
    const note = section.querySelector<HTMLElement>("[data-stance-note]")!;
    const reason = section.querySelector<HTMLElement>("[data-stance-reason]")!;
    agree.setAttribute("aria-pressed", String(agreed));
    disagree.setAttribute("aria-pressed", String(held?.stance === "disagree"));
    reason.hidden = held?.stance !== "disagree";
    const [said, reach] = agreed
      ? ["Agreed", filled.length ? `, and accepted ${named(filled)}` : ""]
      : ["Agree", fill.length ? `, and accept ${named(linesOf(fill))}` : ""];
    agree.textContent = `${said}${reach}`;
    const conflict = conflictIn(section);
    note.dataset.conflict = String(conflict !== "");
    note.textContent = conflict
      ? `You agreed, but ${conflict}, which this principle argues against.`
      : held?.stance === "disagree"
        ? stillOpen([...fill, ...wait, ...call].toSorted((a, b) => a - b))
        : whatAgreeingDoes(agreed, { fill, wait, call });
  };

  return {
    release(field) {
      const id = attributeOf(field, "data-question-id");
      for (const held of Object.values(stances))
        held.filled = held.filled.filter((filled) => filled !== id);
    },
    paint(lines) {
      latest = lines;
      for (const section of sections) paintOne(section);
    },
    read() {
      if (!sections.length) return [];
      const stated = new Set(sections.map(idOf));
      const outside = [
        ...document.querySelectorAll<HTMLElement>("[data-section]"),
      ].filter((section) => !stated.has(idOf(section)));

      return [...sections, ...outside].map((section, index) => {
        const held = stances[idOf(section)];
        const title = attributeOf(section, "data-section-title");
        const covered = index < sections.length;

        return {
          section: idOf(section),
          title: covered ? title : `Not covered by a principle: ${title}`,
          number: covered ? index + 1 : undefined,
          stance: held?.stance ?? "",
          reason: held?.reason ?? "",
          conflict: covered ? conflictIn(section) : "",
        };
      });
    },
  };
}
