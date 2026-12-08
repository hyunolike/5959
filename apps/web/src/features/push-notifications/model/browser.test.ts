import { afterEach, describe, expect, it, vi } from "vitest";

import {
  getPushSupport,
  preparePushRegistration,
  subscribeWithKey,
} from "./browser";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function browser({
  ios = false,
  standalone = false,
  ready = Promise.resolve({}),
} = {}) {
  vi.stubGlobal("isSecureContext", true);
  vi.stubGlobal("Notification", { permission: "default" });
  vi.stubGlobal("PushManager", function () {});
  vi.stubGlobal("matchMedia", () => ({ matches: standalone }));
  vi.stubGlobal("navigator", {
    userAgent: ios ? "iPhone OS 17_0" : "Chrome",
    platform: ios ? "iPhone" : "Linux",
    maxTouchPoints: 1,
    serviceWorker: { ready },
  });
}

describe("push browser boundary", () => {
  it("does not unsubscribe another account's subscription when a prior account lookup finishes late", async () => {
    const pending = deferred<PushSubscription | null>();
    const controller = new AbortController();
    const unsubscribe = vi.fn(async () => true);
    const subscribe = vi.fn(async () => ({ endpoint: "replacement" }));
    const registration = {
      pushManager: { getSubscription: () => pending.promise, subscribe },
    } as unknown as ServiceWorkerRegistration;
    const result = subscribeWithKey(
      registration,
      "AQID",
      controller.signal,
    ).then(
      () => "completed",
      (error: Error) => error.name,
    );
    controller.abort();
    // Account B now owns the returned browser subscription and uses its VAPID key.
    pending.resolve({
      options: { applicationServerKey: new Uint8Array([9]).buffer },
      unsubscribe,
    } as unknown as PushSubscription);
    expect(await result).toBe("AbortError");
    expect(unsubscribe).not.toHaveBeenCalled();
    expect(subscribe).not.toHaveBeenCalled();
  });
  it("does not subscribe for a departed account after VAPID rotation unsubscribe finishes late", async () => {
    const pending = deferred<boolean>();
    const started = deferred<void>();
    const controller = new AbortController();
    const unsubscribe = vi.fn(() => {
      started.resolve();
      return pending.promise;
    });
    const subscribe = vi.fn(async () => ({ endpoint: "replacement" }));
    const registration = {
      pushManager: {
        getSubscription: async () => ({
          options: { applicationServerKey: new Uint8Array([9]).buffer },
          unsubscribe,
        }),
        subscribe,
      },
    } as unknown as ServiceWorkerRegistration;
    const result = subscribeWithKey(
      registration,
      "AQID",
      controller.signal,
    ).then(
      () => "completed",
      (error: Error) => error.name,
    );
    await started.promise;
    controller.abort();
    pending.resolve(true);
    expect(await result).toBe("AbortError");
    expect(subscribe).not.toHaveBeenCalled();
  });
  it("iOS outside the home screen shows install guidance even when PushManager is absent", () => {
    browser({ ios: true });
    vi.stubGlobal("PushManager", undefined);
    expect(getPushSupport()).toBe("ios-install");
  });
  it("requires secure browser Push and Notification APIs", () => {
    browser();
    expect(getPushSupport()).toBe("supported");
    vi.stubGlobal("isSecureContext", false);
    expect(getPushSupport()).toBe("unsupported");
  });
  it("does not wait forever for a service worker", async () => {
    vi.useFakeTimers();
    browser({ ready: new Promise(() => {}) });
    const result = preparePushRegistration(new AbortController().signal).catch(
      (error: Error) => error.message,
    );
    await vi.advanceTimersByTimeAsync(8000);
    expect(await result).toMatch(/준비/);
  });
  it("cancels service worker waiting when its account leaves", async () => {
    browser({ ready: new Promise(() => {}) });
    const controller = new AbortController();
    const result = preparePushRegistration(controller.signal).catch(
      (error: Error) => error.name,
    );
    controller.abort();
    expect(await result).toBe("AbortError");
  });
  it("unsubscribes a different VAPID key before subscribing again", async () => {
    const order: string[] = [];
    const previous = {
      options: { applicationServerKey: new Uint8Array([9]).buffer },
      unsubscribe: async () => {
        order.push("unsubscribe");
        return true;
      },
    };
    const created = { endpoint: "new" };
    const subscribe = vi.fn(async (options) => {
      order.push("subscribe");
      expect(Array.from(options.applicationServerKey)).toEqual([1, 2, 3]);
      return created;
    });
    const registration = {
      pushManager: { getSubscription: async () => previous, subscribe },
    } as unknown as ServiceWorkerRegistration;
    expect(
      await subscribeWithKey(
        registration,
        "AQID",
        new AbortController().signal,
      ),
    ).toEqual({
      subscription: created,
      created: true,
    });
    expect(order).toEqual(["unsubscribe", "subscribe"]);
  });
  it("does not create another subscription when the VAPID key matches", async () => {
    const previous = {
      options: { applicationServerKey: new Uint8Array([1, 2, 3]).buffer },
    };
    const subscribe = vi.fn();
    const registration = {
      pushManager: { getSubscription: async () => previous, subscribe },
    } as unknown as ServiceWorkerRegistration;
    expect(
      await subscribeWithKey(
        registration,
        "AQID",
        new AbortController().signal,
      ),
    ).toEqual({
      subscription: previous,
      created: false,
    });
    expect(subscribe).not.toHaveBeenCalled();
  });
});
