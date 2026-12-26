import type { DiagnosticEvent } from "./diagnostics";

/** the placeholder that stands in for every redacted value */
export const REDACTED = "[redacted]";
/** what replaces text that may echo a redacted value */
export const WITHHELD = "[withheld after redacted input]";

/**
 * replaces everything after an agent-browser command's name with the
 * placeholder. flags go too: a secret can start with a dash, so no token can
 * be told apart from one
 * @param command agent-browser command name followed by its arguments
 * @returns the command as it may be written to the log
 */
export function redactCommand(command: readonly string[]): string[] {
  return command.map((token, index) => (index === 0 ? token : REDACTED));
}

/**
 * keeps only the scheme and host of a URL: invite and reset links carry their
 * token in the path, others in the query, the fragment, or the credentials
 * @param url address as given or as the browser reported it
 * @returns the address with everything but its scheme and host hidden
 */
export function redactUrl(url: string): string {
  if (!URL.canParse(url)) return REDACTED;
  const { protocol, host } = new URL(url);

  return `${protocol}//${host}/${REDACTED}`;
}

/**
 * removes what a page could use to echo a redacted value back into the log:
 * a URL past its host, and the text of a console or page error. the
 * value itself is never stored, so these are dropped whole rather than matched
 * @param event diagnostic event collected after a redacted value was typed
 * @returns the event with its page-controlled text withheld
 */
export function redactEvent(event: DiagnosticEvent): DiagnosticEvent {
  const { url, text } = event.fields;

  return {
    ...event,
    fields: {
      ...event.fields,
      ...(typeof url === "string" ? { url: redactUrl(url) } : {}),
      ...(typeof text === "string" ? { text: WITHHELD } : {}),
    },
  };
}
