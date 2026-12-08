"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";

import { env } from "@/shared/config";

import { startAutoUpdate } from "./auto-update";

/** Lives inside QueryProvider so in-flight writes can postpone a deployment reload. */
export function DeploymentAutoUpdate() {
  const queryClient = useQueryClient();

  useEffect(() => {
    const version = env.NEXT_PUBLIC_APP_BUILD_ID;
    if (
      !version ||
      version === "development" ||
      window.location.protocol !== "https:"
    )
      return;
    return startAutoUpdate({
      version,
      reload: () => window.location.reload(),
      isBusy: () => queryClient.isMutating() > 0,
    });
  }, [queryClient]);

  return null;
}
