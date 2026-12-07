import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { startAutoUpdate } from "./auto-update";

let stop: (() => void) | undefined;
let visible = true;
let online = true;

beforeEach(() => {
  vi.useFakeTimers();
  visible = true;
  online = true;
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => (visible ? "visible" : "hidden"),
  });
  Object.defineProperty(navigator, "onLine", {
    configurable: true,
    get: () => online,
  });
});

afterEach(() => {
  stop?.();
  stop = undefined;
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function setup(version = "old", isBusy = () => false) {
  const fetch = vi.fn(async () => Response.json({ version }));
  vi.stubGlobal("fetch", fetch);
  const reload = vi.fn();
  stop = startAutoUpdate({ version: "old", reload, isBusy });
  return { fetch, reload };
}

describe("automatic deployment update", () => {
  it("reloads even when the first response already belongs to a newer build", async () => {
    const { fetch, reload } = setup("new");
    await vi.advanceTimersByTimeAsync(0);
    expect(fetch).toHaveBeenCalledWith(
      "/api/app-version",
      expect.objectContaining({
        cache: "no-store",
        signal: expect.any(AbortSignal),
      }),
    );
    expect(reload).toHaveBeenCalledOnce();
    window.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(120_000);
    expect(reload).toHaveBeenCalledOnce();
  });

  it("checks every minute and reloads only when the build changes", async () => {
    const { fetch, reload } = setup();
    await vi.advanceTimersByTimeAsync(0);
    expect(reload).not.toHaveBeenCalled();
    fetch.mockResolvedValue(Response.json({ version: "new" }));
    await vi.advanceTimersByTimeAsync(59_999);
    expect(fetch).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(reload).toHaveBeenCalledOnce();
  });

  it("checks on resume but skips requests while hidden or offline", async () => {
    visible = false;
    const { fetch, reload } = setup("new");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetch).not.toHaveBeenCalled();
    visible = true;
    online = false;
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(0);
    expect(fetch).not.toHaveBeenCalled();
    online = true;
    window.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(0);
    expect(reload).toHaveBeenCalledOnce();
  });

  it.each([
    "<textarea>unfinished comment</textarea>",
    '<input type="password" value="unfinished">',
    '<div contenteditable="true"><span>unfinished</span></div>',
  ])("keeps unsent input until it is cleared: %s", async (html) => {
    document.body.innerHTML = html;
    const { reload } = setup("new");
    await vi.advanceTimersByTimeAsync(0);
    expect(reload).not.toHaveBeenCalled();
    document.body.innerHTML = "";
    document.dispatchEvent(new Event("input", { bubbles: true }));
    await vi.advanceTimersByTimeAsync(0);
    expect(reload).toHaveBeenCalledOnce();
  });

  it("does not hold updates for hidden, readonly, disabled or checkbox values", async () => {
    document.body.innerHTML =
      '<input type="hidden" value="token"><input type="checkbox" checked><input readonly value="saved"><textarea disabled>saved</textarea>';
    const { reload } = setup("new");
    await vi.advanceTimersByTimeAsync(0);
    expect(reload).toHaveBeenCalledOnce();
  });

  it("defers while mutations are pending", async () => {
    let busy = true;
    const { reload } = setup("new", () => busy);
    await vi.advanceTimersByTimeAsync(0);
    expect(reload).not.toHaveBeenCalled();
    busy = false;
    window.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(0);
    expect(reload).toHaveBeenCalledOnce();
  });

  it("protects a submitted empty form before a mutation starts and until the form leaves", async () => {
    document.body.innerHTML = "<form></form>";
    const { fetch, reload } = setup();
    await vi.advanceTimersByTimeAsync(0);
    document
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    fetch.mockResolvedValue(Response.json({ version: "new" }));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(reload).not.toHaveBeenCalled();
    document.body.innerHTML = "<main>saved</main>";
    await vi.advanceTimersByTimeAsync(0);
    expect(reload).toHaveBeenCalledOnce();
  });

  it("ignores an outstanding response after the app is hidden", async () => {
    let respond!: (response: Response) => void;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            respond = resolve;
          }),
      ),
    );
    const reload = vi.fn();
    stop = startAutoUpdate({ version: "old", reload, isBusy: () => false });
    visible = false;
    document.dispatchEvent(new Event("visibilitychange"));
    respond(Response.json({ version: "new" }));
    await vi.advanceTimersByTimeAsync(0);
    expect(reload).not.toHaveBeenCalled();
  });

  it.each([
    () => Response.json({ version: "new" }, { status: 503 }),
    () => Response.json({ version: "" }),
    () => Response.json(null),
    () => new Response("not-json"),
  ])(
    "ignores invalid responses and retries on the next check",
    async (response) => {
      const { fetch, reload } = setup();
      fetch.mockResolvedValue(response());
      await vi.advanceTimersByTimeAsync(60_000);
      expect(reload).not.toHaveBeenCalled();
      fetch.mockResolvedValue(Response.json({ version: "new" }));
      await vi.advanceTimersByTimeAsync(60_000);
      expect(reload).toHaveBeenCalledOnce();
    },
  );

  it("does not reload for a late response after hiding or stopping", async () => {
    let respond!: (response: Response) => void;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            respond = resolve;
          }),
      ),
    );
    const reload = vi.fn();
    stop = startAutoUpdate({ version: "old", reload, isBusy: () => false });
    stop();
    respond(Response.json({ version: "new" }));
    await vi.advanceTimersByTimeAsync(0);
    expect(reload).not.toHaveBeenCalled();
  });

  it("aborts a timed out request and permits the next check without overlap", async () => {
    const signals: AbortSignal[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((_url, init: RequestInit) => {
        signals.push(init.signal as AbortSignal);
        return new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener("abort", () =>
            reject(new DOMException("Aborted", "AbortError")),
          );
        });
      }),
    );
    stop = startAutoUpdate({
      version: "old",
      reload: vi.fn(),
      isBusy: () => false,
    });
    window.dispatchEvent(new Event("focus"));
    expect(signals).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(signals[0].aborted).toBe(true);
    window.dispatchEvent(new Event("focus"));
    expect(signals).toHaveLength(2);
  });
});
