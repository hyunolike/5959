// @vitest-environment node
import { PHASE_PRODUCTION_BUILD } from "next/constants";
import { afterEach, expect, it, vi } from "vitest";

import config from "./next.config";

afterEach(() => vi.unstubAllEnvs());

it("keeps the invocation identity when server and browser compiler workers reload config", async () => {
  vi.stubEnv("NEXT_PUBLIC_APP_BUILD_ID", "one-build-invocation");
  const server = config(PHASE_PRODUCTION_BUILD);
  const browser = config(PHASE_PRODUCTION_BUILD);
  expect(server.env?.NEXT_PUBLIC_APP_BUILD_ID).toBe("one-build-invocation");
  expect(browser.env?.NEXT_PUBLIC_APP_BUILD_ID).toBe("one-build-invocation");
  expect(await server.generateBuildId?.()).toBe("one-build-invocation");
});
