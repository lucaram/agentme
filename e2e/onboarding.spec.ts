import { expect, test, type Page } from "@playwright/test";
import { config } from "dotenv";
import { onboardingFixture } from "../tests/fixtures/onboarding";
config({ path: ".env.local", quiet: true });

async function logIn(page: Page, email: string, password: string) {
  await page.goto("/login"); await page.getByLabel("Email", { exact: true }).fill(email); await page.getByLabel("Password", { exact: true }).fill(password); await page.getByRole("button", { name: "Log in", exact: true }).click();
  await expect(page).toHaveURL(/\/onboarding/);
}
async function create(page: Page, button = "Create my agent") {
  await expect(page.getByRole("button", { name: button, exact: true })).toBeEnabled();
  await page.getByRole("button", { name: button, exact: true }).click();
  await expect(page).toHaveURL(/\/chats\//);
}

test("minimal personal signup preserves an invitation destination and dismissal persists", async ({ page }) => {
  const f = await onboardingFixture();
  try {
    const user = await f.user(); await logIn(page, user.email, f.password);
    await page.goto("/onboarding?next=%2Fcontacts%3Ffrom%3Dinvite");
    await expect(page.getByTestId("optional-details")).toHaveCount(0);
    await expect(page.getByTestId("avatar-choice")).not.toHaveAttribute("open");
    await page.getByLabel("Your name").fill(`Simple ${f.tag}`);
    await expect(page.getByRole("button", { name: "Create my agent", exact: true })).toBeEnabled();
    await page.getByRole("button", { name: "Create my agent", exact: true }).click();
    await expect(page).toHaveURL(/\/contacts\?from=invite$/);
    const invitation = page.getByTestId("setup-invitation"); await expect(invitation).toContainText("Personalise your agent");
    const agent = await f.db.from("agents").select("id").eq("owner_id", user.id).single();
    expect((await f.db.from("agent_facts").select("id").eq("agent_id", agent.data!.id)).data).toEqual([]);
    await invitation.getByRole("button", { name: "Not now", exact: true }).click(); await expect(invitation).toHaveCount(0);
    await page.reload(); await expect(invitation).toHaveCount(0);
    expect((await f.db.from("onboarding_state").select("dismissed_at").eq("user_id", user.id).single()).data?.dismissed_at).toBeTruthy();
  } finally { await f.cleanup(); }
});

test("personal sign-up asks only for a name and @address; details come later, in Settings", async ({ page }) => {
  const f = await onboardingFixture();
  try {
    const user = await f.user(); await logIn(page, user.email, f.password);
    await expect(page.getByText("When you're free")).toHaveCount(0);
    await expect(page.getByTestId("website-field")).toHaveCount(0);
    await page.getByLabel("Your name").fill(`Person ${f.tag}`);
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: "test-results/onboarding-personal-mobile.png", fullPage: true });
    await create(page);
    // My Agent invites the first details in conversation ("Shall I remember…?" follows when they're mentioned).
    await expect(page.getByText("Tell me when you're usually free")).toBeVisible();
    const agent = await f.db.from("agents").select("id").eq("owner_id", user.id).single();
    expect((await f.db.from("agent_facts").select("id").eq("agent_id", agent.data!.id)).data).toEqual([]);
    await page.getByTestId("setup-invitation").getByRole("button", { name: "Add details", exact: true }).click(); await expect(page).toHaveURL(/\/settings\/about$/);
    await expect(page.getByTestId("topic-availability")).toBeVisible();
    await page.goto("/chats"); await expect(page.getByTestId("setup-invitation")).toHaveCount(0);
  } finally { await f.cleanup(); }
});

test("business website signup finishes before review; findings stay unpublished and the website is reused", async ({ page, baseURL }) => {
  const f = await onboardingFixture();
  try {
    const user = await f.user(); await logIn(page, user.email, f.password); await page.getByRole("radio", { name: /Business/ }).click();
    // The one detail asked: the website, first, filling in the form (About, hours and Q&A are added in My Business).
    await expect(page.getByTestId("website-field")).toBeVisible();
    await expect(page.getByLabel("About your business", { exact: true })).toHaveCount(0);
    await page.getByLabel(/Have a website/).fill(`${baseURL}/demo/site/index.html`); await page.getByRole("button", { name: "Fill in from it", exact: true }).click();
    await expect(page.getByLabel("Business name")).toHaveValue("Caffè Aurora");
    await page.getByLabel("Agent address").fill(`cafe_${f.tag}`);
    await create(page);
    const agent = await f.db.from("agents").select("id,business_info").eq("owner_id", user.id).single();
    expect(agent.data?.business_info).toMatchObject({ about: "", faqs: [], website: `${baseURL}/demo/site/index.html` });
    expect((await f.db.from("business_sites").select("live_at").eq("agent_id", agent.data!.id).single()).data?.live_at).toBeNull();
    await expect(page.getByTestId("setup-invitation")).toContainText("Your website is saved");
    await page.getByRole("button", { name: "Later in My Business", exact: true }).click(); await page.reload(); await expect(page.getByTestId("setup-invitation")).toHaveCount(0);
    await page.goto("/business#website-documents"); await expect(page.getByTestId("fold-documents")).toBeVisible();
    await expect(page.getByTestId("website-card")).toContainText("localhost");
    await page.getByTestId("website-card").getByRole("link", { name: /Review/ }).click();
    await expect(page).toHaveURL(/\/business\/setup$/); await expect(page.getByRole("link", { name: "Later in My Business", exact: true })).toBeVisible();
    await expect(page.getByTestId("learned")).toBeVisible({ timeout: 60_000 });
    await page.getByRole("link", { name: "Later in My Business", exact: true }).click(); await expect(page).toHaveURL(/\/business$/);
  } finally { await f.cleanup(); }
});

test("adding a managed business asks the same (name, @address, website) and keeps the personal identity separate", async ({ page }) => {
  const f = await onboardingFixture();
  try {
    const user = await f.user(); await logIn(page, user.email, f.password); await page.getByLabel("Your name").fill(`Owner ${f.tag}`); await create(page);
    await page.goto("/business"); const form = page.getByRole("form", { name: "Add a business", exact: true });
    await expect(form.getByTestId("website-field")).toBeVisible();
    await expect(form.getByLabel("About your business", { exact: true })).toHaveCount(0);
    await form.getByLabel("Business name").fill(`Studio ${f.tag}`);
    await create(page, "Create business");
    const managed = await f.db.from("business_managers").select("business_agent_id").eq("user_id", user.id).single(); expect(managed.data).toBeTruthy();
    const business = await f.db.from("agents").select("owner_id,business_info").eq("id", managed.data!.business_agent_id).single();
    expect(business.data?.owner_id).not.toBe(user.id); expect(business.data?.business_info).toMatchObject({ about: "", faqs: [] });
    // Without a website, the invitation leads with it.
    await expect(page.getByTestId("setup-invitation")).toContainText("Introduce your business");
    await expect(page.getByTestId("setup-invitation")).toContainText("Have a website?");
    const personal = await f.db.from("agents").select("type,business_info").eq("owner_id", user.id).single(); expect(personal.data).toMatchObject({ type: "personal", business_info: {} });
  } finally { await f.cleanup(); }
});
