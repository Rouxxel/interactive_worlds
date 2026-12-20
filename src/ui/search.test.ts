import { describe, expect, it } from "vitest";
import domainsRaw from "../../public/data/battleworld/domains.json?raw";
import { foldForSearch, searchDomains, type Searchable } from "./search.ts";

/** The real Battleworld names, so the acceptance cases run against the shipped pack. */
const DOMAINS = (JSON.parse(domainsRaw) as { domains: Searchable[] }).domains;

const names = (query: string, domains: readonly Searchable[] = DOMAINS) =>
  searchDomains(query, domains).map((domain) => domain.name);

describe("foldForSearch", () => {
  it("strips diacritics, case, punctuation and extra whitespace", () => {
    expect(foldForSearch("  Lätvérïa's   Ñorth ")).toBe("latverias north");
    expect(foldForSearch("K'un Lun")).toBe("kun lun");
  });
});

describe("searchDomains", () => {
  it('returns Doomgard, Doomstadt, Valley of Doom for "doom", in that order', () => {
    expect(names("doom")).toEqual(["Doomgard", "Doomstadt", "Valley of Doom"]);
  });

  it('matches K\'un Lun for "KUN" (case and apostrophe ignored)', () => {
    expect(names("KUN")).toEqual(["K'un Lun"]);
    expect(names("k'un l")).toEqual(["K'un Lun"]);
    expect(names("kun lun")).toEqual(["K'un Lun"]);
  });

  it("ignores diacritics in both the query and the names", () => {
    const domains: Searchable[] = [
      { id: "latveria", name: "Latvéria" },
      { id: "wakanda", name: "Wakanda" },
    ];
    expect(names("latveria", domains)).toEqual(["Latvéria"]);
    expect(names("LÁTVÊRÏA", domains)).toEqual(["Latvéria"]);
    expect(names("Ŵakanda", domains)).toEqual(["Wakanda"]);
    // Precomposed (NFC) and decomposed (NFD) input fold the same way.
    expect(names("latve\u0301ria", domains)).toEqual(["Latvéria"]);
  });

  it("matches substrings anywhere, sorted by match position then alphabetically", () => {
    expect(names("valley")).toEqual(["Valley of Doom", "Valley of Flame"]);
    // "of" sits mid-name ("Domain of Apocalypse" at 7, "The Monarchy of M" at 13, ...).
    const ofNames = names("of");
    expect(ofNames[0]).toBe("Domain of Apocalypse");
    const positions = ofNames.map((name) => foldForSearch(name).indexOf("of"));
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
    expect(names("an")).toContain("Manhattan");
  });

  it("breaks position ties alphabetically", () => {
    const domains: Searchable[] = [
      { id: "b", name: "Zone Beta" },
      { id: "x", name: "Ozone" },
      { id: "a", name: "Zone Alpha" },
    ];
    expect(names("zone", domains)).toEqual(["Zone Alpha", "Zone Beta", "Ozone"]);
  });

  it("returns [] for an empty, blank or punctuation-only query", () => {
    expect(searchDomains("", DOMAINS)).toEqual([]);
    expect(searchDomains("   ", DOMAINS)).toEqual([]);
    expect(searchDomains("'", DOMAINS)).toEqual([]);
  });

  it("returns [] when nothing matches", () => {
    expect(searchDomains("latveria", DOMAINS)).toEqual([]);
  });
});
