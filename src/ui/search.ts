// Domain-name search (PRD §2 "Search & jump"): accent-, case- and punctuation-insensitive substring match.

/** The fields the matcher reads; any `Domain` fits. */
export interface Searchable {
  readonly id: string;
  readonly name: string;
}

const COMBINING_MARKS = /\p{M}/gu;
const PUNCTUATION = /[^\p{L}\p{N}\s]/gu;
const WHITESPACE_RUN = /\s+/gu;

/**
 * Folds a string for matching: NFD, strip combining marks (diacritics), lowercase, drop
 * punctuation such as the apostrophe in "K'un Lun", and collapse whitespace.
 */
export function foldForSearch(text: string): string {
  return text
    .normalize("NFD")
    .replace(COMBINING_MARKS, "")
    .toLowerCase()
    .replace(PUNCTUATION, "")
    .replace(WHITESPACE_RUN, " ")
    .trim();
}

const byName = new Intl.Collator("en", { sensitivity: "base", numeric: true });

/**
 * Domains whose folded name contains the folded query anywhere, sorted by match position
 * (earlier first), then alphabetically. An empty (or punctuation-only) query returns `[]`.
 */
export function searchDomains<T extends Searchable>(query: string, domains: readonly T[]): T[] {
  const needle = foldForSearch(query);
  if (needle === "") return [];
  const hits: { domain: T; position: number }[] = [];
  for (const domain of domains) {
    const position = foldForSearch(domain.name).indexOf(needle);
    if (position !== -1) hits.push({ domain, position });
  }
  hits.sort((a, b) => a.position - b.position || byName.compare(a.domain.name, b.domain.name));
  return hits.map((hit) => hit.domain);
}
