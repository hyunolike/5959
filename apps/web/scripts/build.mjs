import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";

const require = createRequire(import.meta.url);
// One fresh identity per invocation, inherited by every Next compiler worker.
const result = spawnSync(
  process.execPath,
  [require.resolve("next/dist/bin/next"), "build", ...process.argv.slice(2)],
  {
    stdio: "inherit",
    env: { ...process.env, NEXT_PUBLIC_APP_BUILD_ID: randomUUID() },
  },
);
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
