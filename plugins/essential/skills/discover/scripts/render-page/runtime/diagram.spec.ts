import { describe, expect, it, vi } from "vitest";

import { presentAs, StubElement } from "../../dom-support.ts";
import { installMermaid } from "./diagram.ts";

/**
 * builds one Mermaid figure, with the canvas and source `draw` reaches for
 * @param source the diagram text the board carries
 * @returns the figure, with its canvas as the first child
 */
function figure(source: string): StubElement {
  const canvas = new StubElement("div", { "data-mermaid-canvas": "" });
  const text = new StubElement("pre", { "data-mermaid-text": "" });
  text.textContent = source;

  return new StubElement("figure", { "data-mermaid": "" }, [canvas, text]);
}

/**
 * puts a document, a stylesheet reader and a Mermaid that always fails in place
 * @param graph the figure the page holds
 * @param message what Mermaid reports when asked to render
 */
function page(graph: StubElement, message: string): void {
  vi.stubGlobal("document", {
    documentElement: graph,
    querySelectorAll: () => [graph],
    // the theme is resolved by painting each token onto a canvas, so the
    // failure path cannot be reached without one that answers
    createElement: (tag: string) =>
      tag === "canvas"
        ? {
            width: 0,
            height: 0,
            getContext: () => ({
              fillStyle: "",
              fillRect: () => undefined,
              getImageData: () => ({ data: [0, 0, 0, 255] }),
            }),
          }
        : new StubElement(tag),
  });
  vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: () => "#000000" }));
  vi.stubGlobal(
    "MutationObserver",
    class {
      observe(): void {
        return undefined;
      }
    },
  );
  vi.stubGlobal("mermaid", {
    initialize: () => undefined,
    render: () => Promise.reject(new Error(message)),
  });
}

describe("fn:installMermaid", () => {
  // Mermaid quotes the offending line of the diagram back in its message, so
  // the message carries whatever the board's author wrote. Writing it as
  // markup would turn a broken diagram into a script the reader never asked for
  it("should show a failure as text rather than as markup, and mark the figure failed", async () => {
    const graph = figure("flowchart TD\n  A --> B");
    page(graph, '<img src=x onerror="alert(1)">');

    await installMermaid(presentAs(graph));

    const [canvas] = graph.children;
    const [notice] = canvas!.children;
    expect(canvas!.children).toHaveLength(1);
    expect(notice!.tag).toEqual("p");
    expect(notice!.textContent).toEqual(
      'This diagram could not be drawn: <img src=x onerror="alert(1)">',
    );
    expect(graph.dataset.mermaidState).toEqual("failed");
  });
});
