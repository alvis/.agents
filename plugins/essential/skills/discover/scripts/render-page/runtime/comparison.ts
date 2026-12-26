/**
 * changes a printed value without disturbing a note the reader made on it.
 *
 * a note marks a passage by wrapping its text, and setting the text of what
 * holds the mark would throw the mark away.
 * @param said the element the value is printed in
 * @param value the value as it reads now
 */
function printValue(said: HTMLElement, value: string): void {
  const mark = [...said.querySelectorAll("mark")].at(-1);
  // a mark round part of the number cannot hold all of it
  const holder = mark?.textContent === said.textContent ? mark : said;
  holder.textContent = value;
}

/**
 * makes every time picture's slider move the bars it governs.
 *
 * the bars are sized by the sheet from one custom property, so moving the
 * slider sets that, says which side of the limit it is on, and writes the value
 * into the sentences that carry it. Nothing is redrawn, so what the reader has
 * selected or annotated in the picture stays where it was. A highlight is
 * looked up again by its words whenever a note is saved, so one made on a
 * sentence that now reads another value shows again once the slider is back.
 */
export function installSliders(): void {
  for (const slide of document.querySelectorAll<HTMLElement>("[data-cmp-slide]")) {
    const figure = slide.closest<HTMLElement>("[data-cmp]")!;
    const input = slide.querySelector("input")!;
    slide.hidden = false;
    input.addEventListener("input", (event) => {
      // the slider sits inside a question and is not an answer to it
      event.stopPropagation();
      const value = Number(input.value);
      const { cmpMax, cmpLimit } = figure.dataset;
      figure.style.setProperty(
        "--value",
        String(Math.round((value / Number(cmpMax)) * 1000) / 10),
      );
      if (cmpLimit !== undefined)
        figure.dataset.past = String(value > Number(cmpLimit));
      for (const said of figure.querySelectorAll<HTMLElement>("[data-cmp-value]"))
        printValue(said, input.value);
    });
    // a range raises `change` as well once it is let go
    input.addEventListener("change", (event) => event.stopPropagation());
  }
}
