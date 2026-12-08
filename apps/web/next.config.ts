import type { NextConfig } from "next";
import { PHASE_DEVELOPMENT_SERVER } from "next/constants";
import path from "node:path";

export default function nextConfig(phase: string): NextConfig {
  // Compiler workers reload this file independently. The build entrypoint creates
  // the ID before starting Next so every worker inherits the same value.
  const buildId = process.env.NEXT_PUBLIC_APP_BUILD_ID || "development";
  if (phase === "phase-production-build" && buildId === "development") {
    throw new Error(
      "Run pnpm build so all compiler workers share one build identity.",
    );
  }

  return {
    output: "standalone",
    outputFileTracingRoot: path.join(__dirname, "../.."),
    generateBuildId: () => buildId,
    env: {
      NEXT_PUBLIC_APP_BUILD_ID:
        phase === PHASE_DEVELOPMENT_SERVER ? "development" : buildId,
    },
  };
}
