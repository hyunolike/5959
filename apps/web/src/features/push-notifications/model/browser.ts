export type PushSupport = "supported" | "unsupported" | "ios-install";

export function getPushSupport(): PushSupport {
  const ios =
    /iPhone|iPad|iPod/i.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const standalone =
    window.matchMedia?.("(display-mode: standalone)").matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone;
  if (ios && !standalone) return "ios-install";
  return window.isSecureContext &&
    navigator.serviceWorker &&
    typeof Notification !== "undefined" &&
    typeof PushManager !== "undefined"
    ? "supported"
    : "unsupported";
}

/** 등록 실패와 미지원 환경에서 ready가 영원히 대기하지 않도록 한정한다. */
export function preparePushRegistration(
  signal: AbortSignal,
): Promise<ServiceWorkerRegistration> {
  return new Promise((resolve, reject) => {
    const finish = (
      error?: unknown,
      registration?: ServiceWorkerRegistration,
    ) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      if (error) reject(error);
      else resolve(registration!);
    };
    const abort = () => finish(new DOMException("Aborted", "AbortError"));
    const timer = setTimeout(
      () => finish(new Error("알림을 준비하지 못했어요. 다시 시도해주세요.")),
      8000,
    );
    if (signal.aborted) {
      abort();
      return;
    }
    signal.addEventListener("abort", abort, { once: true });
    navigator.serviceWorker.ready.then(
      (registration) => finish(undefined, registration),
      finish,
    );
  });
}

function decodeKey(key: string): Uint8Array<ArrayBuffer> {
  const value = atob(key.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(value, (character) => character.charCodeAt(0));
}

export function subscriptionUsesKey(
  subscription: PushSubscription,
  publicKey: string,
) {
  try {
    const key = decodeKey(publicKey);
    const previous = subscription.options.applicationServerKey;
    const bytes = previous ? new Uint8Array(previous) : null;
    return (
      bytes?.length === key.length &&
      bytes.every((byte, index) => byte === key[index])
    );
  } catch {
    return false;
  }
}

export async function subscribeWithKey(
  registration: ServiceWorkerRegistration,
  publicKey: string,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const key = decodeKey(publicKey);
  const existing = await registration.pushManager.getSubscription();
  signal.throwIfAborted();
  if (existing) {
    if (subscriptionUsesKey(existing, publicKey)) {
      return { subscription: existing, created: false };
    }
    const unsubscribed = await existing.unsubscribe();
    signal.throwIfAborted();
    if (!unsubscribed)
      throw new Error("이전 알림 연결을 해제하지 못했어요. 다시 시도해주세요.");
  }
  signal.throwIfAborted();
  const subscription = await registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: key,
  });
  return { subscription, created: true };
}
