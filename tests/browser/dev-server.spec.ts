import { expect, test } from "@playwright/test";

test("development server blocks local Supabase credentials", async ({ request }) => {
  const response = await request.get("/work/local-status.json");
  expect(response.status()).toBe(403);
});
