import { vi } from "vitest";

import { StubElement } from "./dom-support.ts";
import { renderPage } from "./render-page/page.ts";
import { start } from "./render-page/runtime/start.ts";

import type { PageAssets } from "./render-page/bundle.ts";
import type { PageData } from "./render-page/types.ts";

/** the elements HTML closes for itself. */
const VOID = new Set(["br", "hr", "img", "input", "link", "meta", "wbr"]);

/** the entities the renderer escapes with. */
const ENTITIES: Record<string, string> = {
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
  "&amp;": "&",
};

/** what a handler reads from an event. */
interface Raised {
  /** the event's type */
  type: string;
  /** the element it reached first */
  target: unknown;
  /** the element whose handler is running */
  currentTarget: unknown;
  /** whether a handler took the event's own effect away */
  defaultPrevented: boolean;
  /** takes the event's own effect away */
  preventDefault: () => void;
  /** keeps the event from reaching anything further out */
  stopPropagation: () => void;
}

/** a handler as the runtime registers it. */
type Handler = (event: unknown) => void;

/** the handlers one of the page's own objects holds, by event type. */
class Listeners {
  /** every handler, by the type it listens for */
  private readonly held: Record<string, Handler[]> = {};

  /**
   * registers a handler, as the DOM does
   * @param type the event type to listen for
   * @param handler what to run when it arrives
   */
  addEventListener = (type: string, handler: Handler): void => {
    (this.held[type] ??= []).push(handler);
  };

  /**
   * runs every handler registered for an event
   * @param type the event type
   * @param event what each handler is handed
   */
  tell(type: string, event: unknown = {}): void {
    for (const handler of this.held[type] ?? []) handler(event);
  }
}

/**
 * an element of a rendered page, which raises events the way a browser does.
 *
 * the stub runs only its own handlers, and the runtime listens on the document
 * for most of what a reader does; here an event climbs to it. A press also has
 * its own effect: a radio lets go of the others, a row opens its card and shuts
 * the one of the same name.
 */
class PageElement extends StubElement {
  /** the control's kind, as the DOM presents its `type` attribute */
  readonly type: string | undefined = this.attributes.type;
  /** the element's id, as the DOM presents the attribute */
  readonly id: string = this.attributes.id ?? "";

  /**
   * builds one element of a page
   * @param tag the element's tag name
   * @param attributes its attributes
   * @param outside the document's own handlers, which an event reaches last
   */
  constructor(
    tag: string,
    attributes: Record<string, string>,
    private readonly outside: Listeners,
  ) {
    super(tag, attributes);
    this.value = attributes.value ?? "";
    this.checked = "checked" in attributes;
    this.hidden = "hidden" in attributes;
    // out of sight of anything that lists the styles the runtime wrote
    Object.defineProperty(this.style, "setProperty", {
      value: (name: string, held: string) => (this.style[name] = held),
    });
    if (tag === "details") this.actAsDisclosure();
  }

  /**
   * makes opening or shutting the element do what a browser does: shut the open
   * one that shares its name, and say that it moved, whoever moved it.
   */
  private actAsDisclosure(): void {
    let isOpen = this.open;
    Object.defineProperty(this, "open", {
      get: () => isOpen,
      set: (next: boolean) => {
        if (next === isOpen) return;
        if (next)
          for (const other of this.group("details", "name")) other.open = false;
        isOpen = next;
        this.dispatch("toggle");
      },
    });
  }

  /**
   * adds or removes an attribute that carries no value
   * @param name the attribute
   * @param force whether to add it
   */
  toggleAttribute(name: string, force: boolean): void {
    if (force) this.setAttribute(name, "");
    else this.removeAttribute(name);
  }

  /** joins split runs of text, which a tree without text nodes never holds. */
  normalize(): void {}

  /** moves the caret, which nothing here reads. */
  setSelectionRange(): void {}

  /**
   * raises an event here and lets it climb to the document
   * @param type the event type
   * @param given what the event carries besides
   * @returns whether the event may still have its own effect
   */
  override dispatch(type: string, given: object = {}): boolean {
    let isStopped = false;
    const event: Raised = {
      type,
      target: this,
      currentTarget: this,
      defaultPrevented: false,
      preventDefault: () => (event.defaultPrevented = true),
      stopPropagation: () => (isStopped = true),
      ...given,
    };
    for (let node: StubElement | null = this; node && !isStopped; node = node.parent) {
      event.currentTarget = node;
      super.dispatch.call(node, type, event);
    }
    if (!isStopped) this.outside.tell(type, event);

    return !event.defaultPrevented;
  }

  /** presses the element, with the effect a browser gives the press. */
  override click(): void {
    if (this.tag === "input") {
      if (this.type === "radio")
        for (const other of this.group("input", "name")) other.checked = false;
      this.checked = this.type === "checkbox" ? !this.checked : true;
      for (const type of ["click", "input", "change"]) this.dispatch(type);

      return;
    }

    const isLet = this.dispatch("click", { detail: 1 });
    if (isLet && this.tag === "summary" && this.parent) this.parent.open = !this.parent.open;
  }

  /**
   * lists the elements that share this one's name, itself included
   * @param tag the tag they carry
   * @param attribute the attribute that names the group
   * @returns the group, empty where this element carries no name
   */
  private group(tag: string, attribute: string): PageElement[] {
    const name = this.attributes[attribute];
    let root: StubElement = this;
    while (root.parent) root = root.parent;

    return name === undefined
      ? []
      : root
          .querySelectorAll(tag)
          .filter((node): node is PageElement => node.attributes[attribute] === name);
  }
}

/**
 * undoes the renderer's escaping
 * @param text the text as it stands in the markup
 * @returns the text a reader sees
 */
function unescape(text: string): string {
  return text.replaceAll(/&(?:lt|gt|quot|#39|amp);/g, (entity) => ENTITIES[entity]!);
}

/**
 * reads rendered markup into a tree the runtime can work on.
 *
 * the renderer closes every element it opens, so this holds a stack rather than
 * a browser's rules for repairing markup that does not.
 * @param html the page, scripts and stylesheets included
 * @param outside the document's own handlers
 * @returns the `html` element
 */
function readMarkup(html: string, outside: Listeners): PageElement {
  const markup = html.replaceAll(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/g, "");
  const top = new PageElement("root", {}, outside);
  const open: PageElement[] = [top];
  for (const [, shut, tag, given, closed, text] of markup.matchAll(
    /<(\/?)([a-zA-Z][\w-]*)((?:\s+[\w:-]+(?:="[^"]*")?)*)\s*(\/?)>|([^<]+)/g,
  )) {
    const holder = open.at(-1)!;
    if (text !== undefined) {
      for (const node of open) node.textContent += unescape(text);
      continue;
    }
    if (shut) {
      open.pop();
      continue;
    }
    const attributes = Object.fromEntries(
      [...given!.matchAll(/([\w:-]+)(?:="([^"]*)")?/g)].map(([, name, value = ""]) => [
        name!,
        unescape(value),
      ]),
    );
    const node = new PageElement(tag!, attributes, outside);
    holder.append(node);
    if (!closed && !VOID.has(tag!)) open.push(node);
  }

  return top.querySelector("html") as PageElement;
}

/** what the page is opened in. */
export interface Setting {
  /** whether the window is wide enough for the index to stand beside the page */
  wide?: boolean;
  /** what the browser kept from an earlier visit, by storage key */
  kept?: Record<string, string>;
}

/** a rendered board with its runtime running, and the handles a reader has on it. */
export interface Board {
  /**
   * finds one element, refusing a selector that finds none
   * @param selector what to look for
   * @returns the first match
   */
  find: (selector: string) => PageElement;
  /**
   * finds every match, in reading order
   * @param selector what to look for
   * @returns the matches
   */
  all: (selector: string) => PageElement[];
  /**
   * presses a key while an element holds focus
   * @param key the key
   * @param target the element, or the page itself
   */
  key: (key: string, target?: PageElement) => void;
  /** the reply as it stands */
  reply: () => string;
  /** what the browser would keep for the next visit, by storage key */
  kept: Record<string, string>;
  /** prints the page, and lists what stands open on the paper */
  print: () => PageElement[];
  /** moves the window across the width the index changes at */
  resize: (wide: boolean) => void;
  /**
   * drags across words in a row, leaving them selected
   * @param element what holds the words
   */
  select: (element: PageElement) => void;
  /** how far the page has scrolled itself, in px, jumps to an element aside */
  scrolled: () => number;
  /** runs what the page put off for a moment */
  settle: () => void;
  /**
   * scrolls a section to where the page takes it as the one being read
   * @param id the section
   */
  reach: (id: string) => void;
}

/**
 * renders a board, opens it as a browser would, and runs its runtime
 * @param data the board
 * @param assets what the page is built with
 * @param setting what the page is opened in
 * @returns the board, ready for a reader
 */
export function openBoard(
  data: PageData,
  assets: PageAssets,
  { wide = true, kept = {} }: Setting = {},
): Board {
  const inDocument = new Listeners();
  const inWindow = new Listeners();
  const width = Object.assign(new Listeners(), { matches: wide });
  const deferred: (() => void)[] = [];
  let selected: PageElement | null = null;
  let scrolled = 0;
  const root = readMarkup(renderPage(data, assets), inDocument);
  const body = root.querySelector("body")!;

  vi.stubGlobal("document", {
    body,
    documentElement: root,
    addEventListener: inDocument.addEventListener,
    createElement: (tag: string) => new PageElement(tag, {}, inDocument),
    createRange: () => ({ selectNodeContents: () => undefined }),
    getElementById: (id: string) => root.querySelector(`#${id}`),
    querySelector: (selector: string) => root.querySelector(selector),
    querySelectorAll: (selector: string) => root.querySelectorAll(selector),
  });
  vi.stubGlobal("window", {
    addEventListener: inWindow.addEventListener,
    getSelection: () => selected && { anchorNode: selected, isCollapsed: false },
    innerHeight: 900,
    matchMedia: () => width,
    scrollBy: ({ top }: { top: number }) => (scrolled += top),
  });
  vi.stubGlobal("location", { hash: "" });
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => kept[key] ?? null,
    removeItem: (key: string) => delete kept[key],
    setItem: (key: string, value: string) => (kept[key] = value),
  });
  const watching: ((entries: unknown[]) => void)[] = [];
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(notify: (entries: unknown[]) => void) {
        watching.push(notify);
      }
      observe(): void {}
    },
  );
  vi.stubGlobal("setTimeout", (run: () => void) => deferred.push(run));
  start();

  const all = (selector: string): PageElement[] =>
    root.querySelectorAll(selector) as PageElement[];

  return {
    all,
    find: (selector) => {
      const [found] = all(selector);
      if (!found) throw new Error(`the page holds no ${selector}`);

      return found;
    },
    key: (key, target = body as PageElement) => target.dispatch("keydown", { key }),
    kept,
    print: () => {
      inWindow.tell("beforeprint");
      const printed = all("details").filter(({ open }) => open);
      inWindow.tell("afterprint");

      return printed;
    },
    reach: (id) => {
      for (const notify of watching)
        notify([{ isIntersecting: true, target: root.querySelector(`#s-${id}`) }]);
    },
    reply: () => root.querySelector("[data-reply]")!.textContent,
    resize: (next) => {
      width.matches = next;
      width.tell("change");
    },
    scrolled: () => scrolled,
    select: (element) => {
      selected = element;
      element.closest("summary")!.click();
    },
    settle: () => {
      for (const run of deferred.splice(0)) run();
    },
  };
}
