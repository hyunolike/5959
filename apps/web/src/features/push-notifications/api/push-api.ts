import { requestApi, type components } from "@/shared/api";

export type PushConfiguration = components["schemas"]["PushState"];

export function getPushConfiguration(signal: AbortSignal) {
  return requestApi<PushConfiguration>("/api/notifications/push", {
    signal,
    cache: "no-store",
  });
}

export function savePushSubscription(
  subscription: PushSubscription,
  signal: AbortSignal,
) {
  const { endpoint, keys } = subscription.toJSON();
  if (!endpoint || !keys?.p256dh || !keys.auth)
    throw new Error("알림 연결 정보를 확인하지 못했어요.");
  return requestApi<void>("/api/notifications/push", {
    method: "PUT",
    signal,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      endpoint,
      keys: { p256dh: keys.p256dh, auth: keys.auth },
    }),
  });
}

export function deletePushSubscription(signal: AbortSignal) {
  return requestApi<void>("/api/notifications/push", {
    method: "DELETE",
    signal,
  });
}
