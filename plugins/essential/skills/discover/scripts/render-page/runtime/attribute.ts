/**
 * reads an attribute the renderer writes on every element of its kind.
 *
 * the page and its runtime ship as one file, so the attribute is there and the
 * DOM's types cannot know it; this is the one place that says what stands in.
 * @param element the element, or nothing where the page draws none
 * @param name the attribute's name
 * @returns its value, empty where there is nothing to read
 */
export function attributeOf(
  element: Element | null | undefined,
  name: string,
): string {
  return element?.getAttribute(name) ?? "";
}
