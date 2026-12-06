import { describe, expect, it } from "vitest";
import { mayBeFinding, searchTerms } from "@/lib/discovery/find";
import { mockFindRequest } from "@/lib/discovery/mock";
import { placeNamed, placeOfLabel } from "@/lib/geo";
import { kmBetween } from "@/lib/geo/nearest";

describe("finding businesses near you", () => {
  it("only messages that imply a place are read as a search at all", () => {
    expect(mayBeFinding("Cheapest Margherita near me")).toBe(true);
    expect(mayBeFinding("a hairdresser in Leith open on Saturday")).toBe(true);
    expect(mayBeFinding("any café nearby with wifi?")).toBe(true);
    expect(mayBeFinding("what's the capital of France?")).toBe(false);
    expect(mayBeFinding("remind me to call mum")).toBe(false);
  });

  it("search words: letters only, 3+ letters, no repeats (safe inside a database filter)", () => {
    expect(searchTerms(["Margherita", "pizza", "pizza", "a", "café", "ab%,cd)", "x,y"])).toEqual(["margherita", "pizza", "cafe", "abcd"]);
  });

  it("the mock reads the common shapes deterministically", () => {
    expect(mockFindRequest("Cheapest margherita pizza near me")).toMatchObject({ find: true, terms: ["margherita", "pizza"], place: "" });
    expect(mockFindRequest("Find a hairdresser in Leith")).toMatchObject({ find: true, terms: ["hairdresser"], place: "Leith" });
    expect(mockFindRequest("What's the weather near me?")).toMatchObject({ find: false });
  });

  it("the rest of the sentence: plan with people, order, or just compare", () => {
    expect(mockFindRequest("Cheapest margherita near me, Friday at 8 with @mark and @sara")).toMatchObject({ action: "plan", followUp: "Friday at 8 with @mark and @sara", ask: "Cheapest margherita near me" });
    expect(mockFindRequest("Order two margheritas from the cheapest pizzeria near me for 8pm")).toMatchObject({ action: "order", ask: "Cheapest pizzeria" });
    expect(mockFindRequest("Any café nearby with wifi?")).toMatchObject({ action: "compare" });
  });

  it("where towns are, and how far apart (the right Glasgow for someone in Scotland)", () => {
    const edinburgh = placeNamed("Edinburgh")!;
    expect(Math.round(kmBetween(edinburgh, placeNamed("Musselburgh")!))).toBe(9);
    expect(placeNamed("Glasgow", "GB")).toMatchObject({ country: "GB" });
    expect(placeNamed("Glasgow", "United Kingdom")).toMatchObject({ country: "GB" });
    expect(placeOfLabel("Falkirk, United Kingdom")).toMatchObject({ name: "Falkirk", country: "GB" });
    expect(placeNamed("Nowhereville")).toBeNull();
  });
});
