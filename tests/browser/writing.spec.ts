import { test, expect } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { readFileSync } from "node:fs";
const config = JSON.parse(readFileSync("work/local-status.json", "utf8"));
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(config.API_URL))
  throw new Error("Browser tests require an isolated local backend");
const admin = createClient(config.API_URL, config.SERVICE_ROLE_KEY);
const email = `browser-${Date.now()}@example.test`;
const password = "BrowserTest!2026";
let userId: string;
test.beforeAll(async () => {
  const { data, error } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  if (error) throw error;
  userId = data.user.id;
});
test.afterAll(async () => {
  if (userId) await admin.auth.admin.deleteUser(userId);
});
test.beforeEach(async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/\/desk$/);
  await page.getByRole("link", { name: "Notes", exact: true }).first().click();
  await page.getByRole("button", { name: "New from template" }).click();
  await page.getByRole("menuitem", { name: "Meeting notes" }).click();
  await expect(page.getByLabel("Note title", { exact: true })).toBeVisible();
});
test("navigation blocks unsaved writing and Save continues", async ({
  page,
}) => {
  await page
    .getByLabel("Note title", { exact: true })
    .fill("Unsaved navigation test");
  await page
    .getByRole("link", { name: "Settings", exact: true })
    .first()
    .click();
  await expect(page.getByText("You have unsaved changes.")).toBeVisible();
  await page.getByRole("button", { name: "Save", exact: true }).last().click();
  await expect(page).toHaveURL(/\/settings$/);
  const { data } = await admin
    .from("notes")
    .select("title")
    .eq("user_id", userId)
    .eq("title", "Unsaved navigation test");
  expect(data).toHaveLength(1);
});
test("a rejected save preserves the editor and prevents navigation", async ({
  page,
}) => {
  await page.route("**/rest/v1/notes?*", async (route) => {
    if (route.request().method() === "PATCH")
      await route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ message: "Test network failure" }),
      });
    else await route.continue();
  });
  await page
    .getByLabel("Note content in Markdown")
    .fill("Writing that must survive a failed request");
  await page
    .getByRole("link", { name: "Settings", exact: true })
    .first()
    .click();
  await page.getByRole("button", { name: "Save", exact: true }).last().click();
  await expect(page.getByRole("alert")).toContainText("Test network failure");
  await expect(page.getByLabel("Note content in Markdown")).toHaveValue(
    "Writing that must survive a failed request",
  );
  await expect(page).toHaveURL(/\/edit$/);
});
test("a stale client cannot overwrite another device", async ({ page }) => {
  const id = page.url().split("/").at(-2)!;
  const { error } = await admin
    .from("notes")
    .update({ content: "Newer device content" })
    .eq("id", id);
  if (error) throw error;
  await page.getByLabel("Note content in Markdown").fill("Older device edit");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText(
    "changed on another device",
  );
  const { data } = await admin
    .from("notes")
    .select("content")
    .eq("id", id)
    .single();
  expect(data?.content).toBe("Newer device content");
});

test("undo during a pending save keeps the editor open and saves the undo", async ({ page }) => {
  const title = page.getByLabel("Note title", { exact: true });
  const original = await title.inputValue();
  let release!: () => void;
  const hold = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/rest/v1/notes?*", async (route) => {
    if (route.request().method() === "PATCH") await hold;
    await route.continue();
  });
  const pending = page.waitForRequest((req) =>
    req.method() === "PATCH" && req.url().includes("/rest/v1/notes?"),
  );
  await title.fill("Temporary edit");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await pending;
  await title.fill(original);
  release();
  await expect(page.getByRole("button", { name: "Done", exact: true })).toBeEnabled();
  await expect(title).toHaveValue(original);
  await page.reload();
  await expect(title).toHaveValue(original);
});

test("compact note details and keyboard save work on a narrow screen", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const details = page.locator("summary").filter({ hasText: "Note details" });
  const tag = page.getByLabel("Add tag", { exact: true });
  await expect(tag).toBeHidden();
  await details.click();
  await tag.fill("Planning");
  await tag.press("Enter");
  await details.click();
  await expect(details).toContainText("1 tag");
  const title = page.getByLabel("Note title", { exact: true });
  await title.fill("Saved from keyboard");
  await title.press("Control+s");
  await expect(page.getByRole("button", { name: "Done", exact: true })).toBeEnabled();
  await expect(title).toBeVisible();
  await page.reload();
  await expect(title).toHaveValue("Saved from keyboard");
  await details.click();
  await expect(page.getByLabel("Remove planning")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
});

test("Desk supports quick capture, direct editing and keyboard search", async ({ page }) => {
  await page.getByRole("link", { name: "Desk", exact: true }).first().click();
  // The notes sidebar has its own "Jot a note" bar, which opens the editor.
  // Leaving the editor waits for its save, so type only once the Desk is open.
  await expect(page).toHaveURL(/\/desk$/);
  await expect(page.getByRole("heading", { name: "Recent notes" })).toBeVisible();
  const capture = page.getByLabel("Jot a note", { exact: true });
  await capture.fill("Weekend sketchbook");
  await capture.press("Enter");
  const edit = page.getByRole("link", { name: "Edit Weekend sketchbook" });
  await expect(edit).toBeVisible();
  await page.getByRole("heading", { name: "Recent notes" }).click();
  await page.screenshot({ path: "work/desk-wide.png" });
  await page.getByRole("button", { name: "Cobalt", exact: true }).click();
  await page.getByRole("option", { name: /Ember/ }).getByRole("button").click();
  await expect(page.getByRole("button", { name: /Search & commands/ })).toBeVisible();
  await page.screenshot({ path: "work/desk-ember.png" });
  await page.getByRole("button", { name: "Ember", exact: true }).click();
  await page.getByRole("option", { name: /Cobalt/ }).getByRole("button").click();
  await page.setViewportSize({ width: 375, height: 812 });
  await page.screenshot({ path: "work/desk-small.png" });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  await edit.click();
  await expect(page.getByLabel("Note title", { exact: true })).toHaveValue("Weekend sketchbook");
  await page.getByText("Writing tips", { exact: true }).click();
  await expect(page.getByText(/save and keep writing/)).toBeVisible();
  await page.getByText("Writing tips", { exact: true }).click();
  await page.screenshot({ path: "work/editor-small.png", animations: "disabled" });
  await page.getByRole("button", { name: "Enter focus mode" }).click();
  await expect(page.getByRole("navigation", { name: "Primary" })).toBeHidden();
  await page.getByRole("button", { name: "Exit focus mode" }).click();
  await page.getByRole("button", { name: "Search", exact: true }).click();
  const search = page.getByLabel("Find notes or commands");
  await search.fill("Weekend sketchbook");
  await search.press("ArrowDown");
  await expect(page.getByRole("button", { name: /Weekend sketchbook/ })).toBeFocused();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+k");
  await expect(search).toHaveValue("");
  await search.fill("Rhythm");
  await search.press("Enter");
  await expect(page).toHaveURL(/\/rhythm$/);
});
