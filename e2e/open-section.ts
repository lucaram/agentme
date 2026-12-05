import type { Page } from "@playwright/test";

/** The cards inside "What your agent knows" (one open at a time). */
const KNOWS_PARTS = ["fold-own-words", "fold-documents", "fold-offerings", "fold-orders", "fold-faqs"];

/**
 * My Business sections open one at a time: open the one a step needs (if it isn't already).
 * About, Website & links, Prices & facilities, Orders and Q&A are cards inside "What your agent knows":
 * for those, that section is opened, then the card. Returns the section (or card).
 */
export async function openSection(page: Page, testId: string) {
  if (KNOWS_PARTS.includes(testId)) {
    const knows = page.getByTestId("fold-knows");
    if ((await knows.getAttribute("open")) === null) await knows.locator("summary").first().click();
    const part = page.getByTestId(testId);
    if ((await part.getAttribute("open")) === null) await part.locator("summary").first().click();
    return part;
  }
  const fold = page.getByTestId(testId);
  if ((await fold.getAttribute("open")) === null) await fold.locator("summary").first().click();
  return fold;
}

/** The Customer dashboard, with its parts open (they start closed): customer questions, orders, clicks. */
export async function openDashboard(page: Page) {
  const fold = await openSection(page, "fold-activity");
  for (const id of ["dashboard-questions", "dashboard-orders", "dashboard-clicks"]) {
    const part = page.getByTestId(id);
    if ((await part.count()) && (await part.getAttribute("open")) === null) await part.locator("summary").first().click();
  }
  return fold;
}
