/**
 * recognizes review-verdict language, which only coding:pr's revision-bound
 * review publisher may post; kept free of runtime-specific imports so the
 * publisher, its guard, and the gh-pr-comment drop-in share one definition.
 */

/** explicit review outcomes, safe to distinguish from ordinary issue triage about approvals */
export const REVIEW_VERDICT_PATTERN =
  /\b(?:review|verdict)\**(?:\s*[·:—–-]\s*|\s+)\**(?:pass(?:ed)?|fail(?:ed)?|approved?|request[ _]changes|changes[ _]requested)\b|^#{1,6}\s+🧾\s+Verdict\b/imu;

/** wording that states or implies a review verdict */
const REVIEW_PHRASES =
  /(?:^|\b)(?:approve(?:d|s)?|request(?:ed|s)? changes|review verdict|substantive verdict|must change|not reviewed|goal and requirements|overall review)(?:\b|:)/i;

export const REVIEW_LANGUAGE_PATTERN = new RegExp(
  `${REVIEW_VERDICT_PATTERN.source}|${REVIEW_PHRASES.source}`,
  "imu",
);
