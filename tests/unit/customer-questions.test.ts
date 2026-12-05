import { describe, expect, it } from "vitest";
import { withoutOwnHandle } from "@/app/(app)/business/CustomerQuestions";

describe("customer questions in the dashboard", () => {
  const clean = (q: string) => withoutOwnHandle(q, "trattoria", "Trattoria Sole");
  it("drop your own @handle at the start, and name you inside a sentence", () => {
    expect(clean("@trattoria Are you open on Mondays?")).toBe("Are you open on Mondays?");
    expect(clean("@Trattoria, what is your phone number?")).toBe("what is your phone number?");
    expect(clean("\"Does @trattoria sell Tandoori Chicken?")).toBe("Does Trattoria Sole sell Tandoori Chicken?");
    expect(clean("what @trattoria business offers")).toBe("what Trattoria Sole business offers");
  });
  it("leave other mentions, and never leave nothing", () => {
    expect(clean("Is @trattoria_two your sister restaurant?")).toBe("Is @trattoria_two your sister restaurant?");
    expect(clean("@trattoria")).toBe("@trattoria");
  });
});
