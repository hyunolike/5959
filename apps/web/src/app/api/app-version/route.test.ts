// @vitest-environment node
import { expect, it, vi } from "vitest";

vi.mock("@/shared/config", () => ({
  env: { NEXT_PUBLIC_APP_BUILD_ID: "build-123" },
}));

import { GET } from "./route";

it("returns this build's identity without browser or CDN caching", async () => {
  const response = GET();
  expect(await response.json()).toEqual({ version: "build-123" });
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  expect(response.headers.get("CDN-Cache-Control")).toBe("no-store");
  expect(response.headers.get("Vercel-CDN-Cache-Control")).toBe("no-store");
});
