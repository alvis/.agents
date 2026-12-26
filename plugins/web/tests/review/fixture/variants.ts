/** names of the site builds the server can render */
export type VariantName = "seeded" | "clean";

/** how the server answers an address that matches no page or asset */
export type NotFoundResponse = "text" | "page";

/** one build of the Cairnfile site, rendered from the shared page sources */
export interface SiteVariant {
  /** `data-*` attributes written onto every page's root element for the stylesheet and scripts */
  readonly flags: Readonly<Record<string, string>>;
  /** markup substituted for each `{{name}}` placeholder in the page sources */
  readonly slots: Readonly<Record<string, string>>;
  /** body served with the 404 status */
  readonly notFound: NotFoundResponse;
}

export const VARIANTS: Readonly<Record<VariantName, SiteVariant>> = {
  seeded: {
    flags: {
      "hero-art": "layered",
      "search-match": "title",
      "signup-errors": "summary",
      "signup-draft": "memory",
    },
    slots: {
      previewSize: "",
      signupContinue:
        '<div class="button button-primary" data-step-next>Continue</div>',
      configStepTag: '<span class="tag">Optional</span>',
      configStepNote:
        "Name the project and point Cairnfile at your checklist. Skip this if the defaults suit you.",
      searchEmptyHelp: "",
    },
    notFound: "text",
  },
  clean: {
    flags: {
      "hero-art": "stacked",
      "search-match": "text",
      "signup-errors": "inline",
      "signup-draft": "session",
    },
    slots: {
      previewSize: 'width="1200" height="720"',
      signupContinue:
        '<button class="button button-primary" type="submit" data-step-next>Continue</button>',
      configStepTag: '<span class="tag tag-required">Required</span>',
      configStepNote:
        "Name the project and point Cairnfile at your checklist. The check in step 4 reads this file and stops if it is missing.",
      searchEmptyHelp:
        '<p>Try a shorter or more general word, such as <a href="/search?q=config">config</a> or <a href="/search?q=checklist">checklist</a>, or start from one of these pages:</p><ul class="link-list"><li><a href="/docs/quickstart">Quickstart</a></li><li><a href="/docs/config">Configuration reference</a></li><li><a href="/docs">All docs</a></li></ul>',
    },
    notFound: "page",
  },
};
