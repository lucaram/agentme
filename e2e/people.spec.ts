import { expect, test, type Browser, type Page } from "@playwright/test";

// Runs after agentme.spec.ts (same seeded database, one worker).
// Starting point: luca–marco, luca–paul, marco–paul, eve–paul are contacts; eve knows nobody else.

const PASSWORD = "password123";

async function as(browser: Browser, handle: string) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto("/login");
  await page.getByLabel("Email").fill(`${handle}@agentme.test`);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page).toHaveURL(/\/chats/);
  return { page, close: () => context.close() };
}

async function send(page: Page, text: string) {
  await page.getByLabel("Message", { exact: true }).fill(text);
  await page.getByRole("button", { name: "Send" }).click();
}

test("scanning a live QR code connects instantly and opens the chat", async ({ browser }) => {
  const luca = await as(browser, "luca");
  await luca.page.goto("/contacts");
  await luca.page.getByTestId("fold-add-people").locator("summary").first().click();
  await expect(luca.page.getByTestId("personal-link")).toHaveText(/\/u\/luca$/);
  await luca.page.getByText("📷 Show my QR code").click();
  const qr = luca.page.getByTestId("qr-code");
  await expect(qr.locator("svg")).toBeVisible();
  const url = await qr.getAttribute("data-url");

  const eve = await as(browser, "eve");
  await eve.page.goto(url!);
  await eve.page.getByRole("button", { name: "Connect now" }).click();
  await expect(eve.page).toHaveURL(/\/chats\/[0-9a-f-]+$/);
  await expect(eve.page.getByText("You connected in person. Say hi!")).toBeVisible();

  // The plain link (no live code) is only a request.
  const paul = await as(browser, "paul");
  await paul.page.goto("/u/eve");
  await expect(paul.page.getByText("You're already connected")).toBeVisible(); // eve–paul from the earlier test
  await luca.close();
  await eve.close();
  await paul.close();
});

test("an introduction connects two friends only when both say yes", async ({ browser }) => {
  const luca = await as(browser, "luca");
  await luca.page.goto("/chats");
  await luca.page.getByRole("link", { name: /My Agent/ }).click();
  await send(luca.page, "introduce @eve to @marco - you both love climbing");
  await expect(luca.page.getByText(/will each be asked by their own agent/)).toBeVisible();

  const eve = await as(browser, "eve");
  // It waits in Contacts, and the Contacts tab shows a badge.
  await expect(eve.page.getByTestId("contacts-badge")).toHaveText("1");
  await eve.page.getByRole("navigation").first().getByRole("link", { name: /^Contacts/ }).click();
  const card = eve.page.getByTestId("inbox-item").filter({ hasText: "wants to introduce you to" });
  await expect(card).toContainText("you both love climbing");
  await card.getByRole("button", { name: "Connect with Marco" }).click();
  await expect(eve.page.getByTestId("intro-waiting")).toContainText("Waiting for them to say yes too");
  await expect(eve.page.getByTestId("contacts-badge")).toHaveCount(0);

  const marco = await as(browser, "marco");
  await marco.page.goto("/contacts");
  await marco.page.getByTestId("inbox-item").filter({ hasText: "wants to introduce you to" }).getByRole("button", { name: "Connect with Eve" }).click();
  await expect(marco.page).toHaveURL(/\/chats\/[0-9a-f-]+$/);
  await expect(marco.page.getByText("Luca introduced you. Say hi!")).toBeVisible();
  await expect(luca.page.getByText("accepted your introduction")).toBeVisible({ timeout: 15_000 });
  await luca.close();
  await eve.close();
  await marco.close();
});

test("an invite link lets someone without AGENTME join a plan as a guest", async ({ browser }) => {
  const luca = await as(browser, "luca");
  await luca.page.goto("/chats");
  await luca.page.getByRole("link", { name: /My Agent/ }).click();
  await send(luca.page, "Ask @marco to vote: pizza or sushi");
  const task = luca.page.getByRole("region", { name: "Agent task" }).last();
  await task.getByRole("button", { name: "Approve" }).click();
  await expect(task.getByTestId("task-status")).toHaveText("Waiting for @marco to answer");
  await luca.page.goto("/chats");
  // The newest poll group (groups start with 👥; My Agent's preview can also mention 📊).
  await luca.page.getByRole("link", { name: /^👥 📊/ }).first().click();
  await luca.page.getByRole("button", { name: "🔗 Invite by link" }).click();
  const url = await luca.page.getByTestId("invite-url").textContent();
  expect(url).toMatch(/\/join\/[\w-]{20,}$/);

  // A brand-new person, not logged in, opens the link from WhatsApp.
  const context = await browser.newContext();
  const guest = await context.newPage();
  await guest.goto(url!);
  await expect(guest.getByRole("heading", { name: /Which option do you prefer/ })).toBeVisible();
  await guest.getByLabel("Your name").fill("Gina");
  await guest.getByLabel("Your address").fill(`gina${Date.now().toString().slice(-6)}`);
  await guest.getByRole("button", { name: "Join as a guest" }).click();
  await expect(guest).toHaveURL(/\/chats\/[0-9a-f-]+$/);
  await expect(guest.getByTestId("guest-banner")).toBeVisible();
  const poll = guest.getByTestId("poll").last();
  await poll.getByRole("button", { name: "pizza" }).click();
  await expect(poll.getByTestId("poll-count-pizza")).toContainText("1 vote");

  await expect(luca.page.getByText("Gina joined with the invite link.")).toBeVisible({ timeout: 15_000 });
  await context.close();
  await luca.close();
});

test("connecting contacts shows a list to tick: add who you want, invite the rest", async ({ browser }) => {
  // Development simulates the email provider: the demo accounts plus two people not on AGENTME.
  const marco = await as(browser, "marco");
  await marco.page.goto("/discover");
  await marco.page.getByTestId("fold-find-known").locator("summary").first().click();
  await marco.page.getByRole("link", { name: "Connect", exact: true }).click();
  await expect(marco.page).toHaveURL(/\/discover\?list=1/);
  await marco.page.getByTestId("fold-find-known").locator("summary").first().click();
  const list = marco.page.getByTestId("contact-list");
  await expect(list).toContainText("on AGENTME");

  // Existing contacts are marked; you only tick the ones you want.
  await expect(list.getByRole("listitem").filter({ hasText: "Luca (luca@agentme.test)" })).toContainText("✓ Contact");
  await list.getByLabel("Trattoria Sole (trattoria@agentme.test)").check();
  await list.getByRole("button", { name: "Add 1 selected" }).click();
  await expect(list.getByRole("status")).toContainText("Sent 1 contact request");
  await expect(list.getByRole("listitem").filter({ hasText: "Trattoria Sole" })).toContainText("Requested");

  // People not on AGENTME: an invite from your own email app.
  const invite = list.getByRole("listitem").filter({ hasText: "Anna Bianchi (anna.bianchi@example.com)" }).getByRole("link", { name: "Invite" });
  await expect(invite).toHaveAttribute("href", /^mailto:anna\.bianchi%40example\.com\?subject=Join%20me%20on%20AGENTME/);
  await expect(list).not.toContainText("marco@agentme.test"); // never yourself

  await list.getByRole("button", { name: "Done" }).click();
  await expect(marco.page.getByTestId("contact-list")).toHaveCount(0);
  await expect(marco.page.getByText("Last checked")).toBeVisible();
  await marco.close();
});

test("search in Chats finds your groups and contacts and opens them", async ({ browser }) => {
  const luca = await as(browser, "luca");
  const search = luca.page.getByRole("combobox", { name: "Search chats, people, groups and communities" });

  await search.fill("which option");
  await luca.page.getByRole("option").filter({ hasText: "Which option do you prefer?" }).first().click();
  await expect(luca.page.getByRole("heading", { level: 1, name: /Which option do you prefer/ })).toBeVisible();

  await search.fill("pau");
  await luca.page.getByRole("option").filter({ hasText: "@paul" }).first().click();
  await expect(luca.page).toHaveURL(/\/chats\/[0-9a-f-]+$/);
  await expect(luca.page.getByRole("heading", { name: "Paul", exact: true })).toBeVisible();

  // Keyboard: type, Enter opens the first match.
  await search.fill("my agent");
  await expect(luca.page.getByRole("option").first()).toContainText("My Agent");
  await search.press("Enter");
  await expect(luca.page.getByRole("heading", { name: "My Agent" })).toBeVisible();
  await luca.close();
});

test("the tab bar is simple: requests live in My Agent, Find people in Contacts, Activity in Settings", async ({ browser }) => {
  const luca = await as(browser, "luca");
  const nav = luca.page.getByRole("navigation").first();
  await expect(nav.getByRole("link")).toHaveText([/^Chats/, /^Contacts/, /^Groups/, /^Communities/, "Settings"]);
  // Old Inbox links open My Agent.
  await luca.page.goto("/inbox");
  await expect(luca.page.getByRole("heading", { name: "My Agent" })).toBeVisible();
  await nav.getByRole("link", { name: /^Contacts/ }).click();
  await luca.page.getByRole("link", { name: "Find people" }).click();
  await expect(luca.page).toHaveURL(/\/discover/);
  await nav.getByRole("link", { name: "Settings" }).click();
  await expect(luca.page).toHaveURL(/\/settings$/);
  await luca.close();
});

test("the header search is the same on every tab; the tab's own results come first", async ({ browser }) => {
  const luca = await as(browser, "luca");
  await luca.page.goto("/contacts");
  const contacts = luca.page.getByRole("combobox", { name: "Search chats, people, groups and communities" });
  await contacts.fill("@pau");
  await expect(luca.page.getByRole("option").first()).toContainText("@paul");
  await luca.page.goto("/groups");
  const groups = luca.page.getByRole("combobox", { name: "Search chats, people, groups and communities" });
  // Groups first, but contacts are found here too; the last row looks further in Discover.
  await groups.fill("pau");
  await expect(luca.page.getByRole("option").filter({ hasText: "@paul" }).first()).toBeVisible();
  await expect(luca.page.getByRole("option").last()).toHaveText(/Find “pau” on AGENTME/);
  await groups.fill("which option");
  await luca.page.getByRole("option").first().click();
  await expect(luca.page.getByRole("heading", { level: 1, name: /Which option do you prefer/ })).toBeVisible();
  await luca.page.goto("/settings");
  await expect(luca.page.getByRole("combobox", { name: /^Search/ })).toHaveCount(0); // no search on Settings
  await luca.close();
});

test("ask around: a saved tip answers by itself, a friend answers personally, then a summary", async ({ browser }) => {
  // Paul saves a tip: his agent may share it by itself when someone asks about plumbers.
  const paul = await as(browser, "paul");
  await paul.page.goto("/settings/tips");
  await paul.page.getByLabel("Tip topic").fill("plumber");
  await paul.page.getByLabel("Tip", { exact: true }).fill("Joe's Plumbing, 020 7946 0000");
  await paul.page.getByText("My contacts' agents", { exact: true }).click();
  await paul.page.getByRole("button", { name: "Add tip" }).click();
  await expect(paul.page.getByTestId("saved-tips")).toContainText("Joe's Plumbing");

  const luca = await as(browser, "luca");
  await luca.page.getByRole("link", { name: /My Agent/ }).click();
  await send(luca.page, "ask around: does anyone know a good plumber in Camden?");
  const task = luca.page.getByRole("region", { name: "Agent task" }).last();
  await expect(task).toContainText("🔎 Ask around");
  await task.getByRole("button", { name: "Approve" }).click();
  await expect(luca.page.getByText("💡 @paul's saved tip: “Joe's Plumbing, 020 7946 0000”")).toBeVisible({ timeout: 20_000 });

  // Marco has no saved tip: he's asked personally, under Needs your answer.
  const marco = await as(browser, "marco");
  await marco.page.getByRole("link", { name: /My Agent/ }).click();
  const item = marco.page.getByTestId("inbox-item").filter({ hasText: "Asking around" });
  await item.getByLabel("Your tip").fill("Mario at Camden Plumbing, very reliable");
  await item.getByRole("button", { name: "Share tip" }).click();
  await expect(luca.page.getByText("💡 @marco: “Mario at Camden Plumbing, very reliable”")).toBeVisible({ timeout: 20_000 });
  await expect(task.getByTestId("ask-around-progress")).toContainText("2 tips so far");

  // Luca doesn't wait for everyone: a short summary of who recommends what.
  await task.getByRole("button", { name: "✨ Summarise now" }).click();
  await expect(luca.page.getByText("What your friends said")).toBeVisible({ timeout: 20_000 });
  await luca.close();
  await marco.close();
  await paul.close();
});

test("the header search finds businesses too: tap one to open its page", async ({ browser }) => {
  const eve = await as(browser, "eve");
  const search = eve.page.getByRole("combobox", { name: "Search chats, people, groups and communities" });
  await search.fill("tratt");
  const business = eve.page.getByRole("option", { name: /Trattoria Sole/ });
  await expect(business).toContainText("Page ›");
  await business.click();
  await expect(eve.page).toHaveURL(/\/u\/trattoria$/);
  await expect(eve.page.getByRole("heading", { name: "Trattoria Sole" })).toBeVisible();
  // People who aren't your contacts never show up here.
  await eve.page.goto("/chats");
  await search.fill("marc");
  await expect(eve.page.getByRole("option", { name: /Marco/ })).toHaveCount(0);
  await eve.close();
});
