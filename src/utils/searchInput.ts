import { mediaKindLabel } from "../components/App/shell/roomInfo";

/** Characters a title search needs before it runs */
export const SEARCH_MIN = 2;

export type SearchInput =
  | { kind: "empty" }
  /** A pasted link: Home offers "Watch this link" */
  | { kind: "link"; url: string; label: string }
  | { kind: "query"; q: string };

/** What the top bar's search field holds: nothing yet, a link to open in a room, or a title search */
export function parseSearchInput(raw: string): SearchInput {
  const text = raw.trim();
  if (/^https?:\/\/\S+$/i.test(text)) {
    return { kind: "link", url: text, label: mediaKindLabel(text) };
  }
  if (text.length < SEARCH_MIN) {
    return { kind: "empty" };
  }
  return { kind: "query", q: text.slice(0, 100) };
}
