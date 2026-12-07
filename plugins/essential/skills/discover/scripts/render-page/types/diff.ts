// the prose half of the `diff` block: one paragraph against its revision.

/** one paragraph as it was and as it is; an empty side is an insertion or a removal. */
export interface DiffPair {
  /** the paragraph as it was */
  before: string;
  /** the paragraph as it is */
  after: string;
  /** where the paragraph sits, drawn in the location column */
  label?: string;
}
