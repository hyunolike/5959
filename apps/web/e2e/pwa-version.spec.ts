import { readFile } from "node:fs/promises";
import path from "node:path";

import { expect, test } from "@playwright/test";

test("deployment version is public, uncached, and matches the production build", async ({
  request,
}) => {
  const response = await request.get("/api/app-version");
  expect(response.status()).toBe(200);
  const expected = (
    await readFile(path.join(process.cwd(), ".next/BUILD_ID"), "utf8")
  ).trim();
  expect(await response.json()).toEqual({ version: expected });
  expect(response.headers()["cache-control"]).toContain("no-store");
  expect(response.headers()["cdn-cache-control"]).toBe("no-store");
});
