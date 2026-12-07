import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi, type Mock } from "vitest";

import { PushSettings } from "./push-settings";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
let server: {
  enabled: boolean;
  publicKey: string | null;
  subscribed: boolean;
  endpoint: string | null;
};
let subscription: PushSubscription | null;
let permission: NotificationPermission;
let permissionRequest: Mock<() => Promise<NotificationPermission>>;
let unsubscribe: Mock<() => Promise<boolean>>;
let subscribe: Mock<() => Promise<PushSubscription>>;
let requests: { method: string; body?: string }[];
let failPut: boolean;
let failDelete: boolean;
const endpoint = "https://fcm.googleapis.com/push/this-device";

beforeEach(() => {
  server = {
    enabled: true,
    publicKey: "AQID",
    subscribed: false,
    endpoint: null,
  };
  subscription = null;
  permission = "default";
  failPut = false;
  failDelete = false;
  requests = [];
  unsubscribe = vi.fn(async () => {
    subscription = null;
    return true;
  });
  subscribe = vi.fn(async () => {
    subscription = {
      endpoint,
      options: { applicationServerKey: new Uint8Array([1, 2, 3]).buffer },
      unsubscribe,
      toJSON: () => ({ endpoint, keys: { p256dh: "public", auth: "secret" } }),
    } as unknown as PushSubscription;
    return subscription;
  });
  permissionRequest = vi.fn(async () => {
    permission = "granted";
    return permission;
  });
  vi.stubGlobal("isSecureContext", true);
  vi.stubGlobal("PushManager", function () {});
  vi.stubGlobal("Notification", {
    get permission() {
      return permission;
    },
    requestPermission: permissionRequest,
  });
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.stubGlobal("navigator", {
    userAgent: "Chrome",
    platform: "Linux",
    maxTouchPoints: 0,
    serviceWorker: {
      ready: Promise.resolve({
        pushManager: { getSubscription: async () => subscription, subscribe },
      }),
    },
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      requests.push({ method, body: init?.body as string | undefined });
      if (method === "PUT" || method === "DELETE") {
        if (
          (method === "PUT" && failPut) ||
          (method === "DELETE" && failDelete)
        )
          return new Response(
            JSON.stringify({
              success: false,
              error: { code: "UNAVAILABLE", message: "failed" },
            }),
            { status: 503 },
          );
        server = {
          ...server,
          subscribed: method === "PUT",
          endpoint:
            method === "PUT" ? JSON.parse(init!.body as string).endpoint : null,
        };
        return new Response(null, { status: 204 });
      }
      return new Response(JSON.stringify({ success: true, data: server }));
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

function mount(memberId = 1) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const view = render(
    <QueryClientProvider client={client}>
      <PushSettings memberId={memberId} />
    </QueryClientProvider>,
  );
  return {
    ...view,
    client,
    changeMember: (id: number) =>
      view.rerender(
        <QueryClientProvider client={client}>
          <PushSettings memberId={id} />
        </QueryClientProvider>,
      ),
  };
}

it("does not request permission on mount; asks synchronously on a user click and persists subscription keys", async () => {
  mount();
  expect(screen.getByText(/알림 설정을 불러/)).toBeInTheDocument();
  const button = await screen.findByRole("button", { name: "기기 알림 켜기" });
  expect(permissionRequest).not.toHaveBeenCalled();
  fireEvent.click(button);
  expect(permissionRequest).toHaveBeenCalledTimes(1);
  expect(
    await screen.findByRole("button", { name: "기기 알림 끄기" }),
  ).toBeInTheDocument();
  expect(requests.find(({ method }) => method === "PUT")?.body).toBe(
    JSON.stringify({ endpoint, keys: { p256dh: "public", auth: "secret" } }),
  );
});
it("only shows enabled when the server endpoint matches this browser", async () => {
  permission = "granted";
  await subscribe();
  server = {
    ...server,
    subscribed: true,
    endpoint: endpoint + "-other-account",
  };
  mount();
  expect(
    await screen.findByRole("button", { name: "기기 알림 켜기" }),
  ).toBeInTheDocument();
  expect(requests.filter(({ method }) => method === "PUT")).toHaveLength(0);
});

it("requires explicit re-enabling when the server VAPID key changed, even with a matching endpoint", async () => {
  permission = "granted";
  await subscribe();
  subscription = {
    ...subscription!,
    options: { applicationServerKey: new Uint8Array([9]).buffer },
  } as PushSubscription;
  server = { ...server, subscribed: true, endpoint };
  mount();
  fireEvent.click(
    await screen.findByRole("button", { name: "기기 알림 켜기" }),
  );
  expect(
    await screen.findByRole("button", { name: "기기 알림 끄기" }),
  ).toBeInTheDocument();
  expect(unsubscribe).toHaveBeenCalledOnce();
  expect(subscribe).toHaveBeenCalledTimes(2);
});
it("rolls back a newly created browser subscription when registration fails and permits retry", async () => {
  failPut = true;
  mount();
  fireEvent.click(
    await screen.findByRole("button", { name: "기기 알림 켜기" }),
  );
  expect(await screen.findByRole("alert")).toHaveTextContent(/다시/);
  expect(unsubscribe).toHaveBeenCalledOnce();
  failPut = false;
  fireEvent.click(screen.getByRole("button", { name: "기기 알림 켜기" }));
  expect(
    await screen.findByRole("button", { name: "기기 알림 끄기" }),
  ).toBeInTheDocument();
});
it("preserves an existing browser subscription when explicit account binding fails", async () => {
  permission = "granted";
  await subscribe();
  failPut = true;
  mount();
  fireEvent.click(
    await screen.findByRole("button", { name: "기기 알림 켜기" }),
  );
  await screen.findByRole("alert");
  expect(unsubscribe).not.toHaveBeenCalled();
});
it("deletes the server binding before browser unsubscribe and keeps enabled if deletion fails", async () => {
  permission = "granted";
  await subscribe();
  server = { ...server, subscribed: true, endpoint };
  failDelete = true;
  mount();
  fireEvent.click(
    await screen.findByRole("button", { name: "기기 알림 끄기" }),
  );
  await screen.findByRole("alert");
  expect(unsubscribe).not.toHaveBeenCalled();
  expect(
    screen.getByRole("button", { name: "기기 알림 끄기" }),
  ).toBeInTheDocument();
  failDelete = false;
  unsubscribe.mockImplementation(async () => {
    expect(requests.at(-1)?.method).toBe("DELETE");
    subscription = null;
    return true;
  });
  fireEvent.click(screen.getByRole("button", { name: "기기 알림 끄기" }));
  expect(
    await screen.findByRole("button", { name: "기기 알림 켜기" }),
  ).toBeInTheDocument();
});
it("shows server disabled and offers cleanup if browser unsubscribe fails after DELETE", async () => {
  permission = "granted";
  await subscribe();
  server = { ...server, subscribed: true, endpoint };
  unsubscribe.mockRejectedValue(new Error("browser error"));
  mount();
  fireEvent.click(
    await screen.findByRole("button", { name: "기기 알림 끄기" }),
  );
  expect(await screen.findByRole("alert")).toHaveTextContent(/서버.*꺼/);
  expect(
    screen.queryByRole("button", { name: "기기 알림 끄기" }),
  ).not.toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "연결 정리 다시 시도" }),
  ).toBeInTheDocument();
});

it("keeps the disabling status while browser cleanup is pending after server deletion", async () => {
  permission = "granted";
  await subscribe();
  server = { ...server, subscribed: true, endpoint };
  const pending = deferred<boolean>();
  unsubscribe.mockReturnValueOnce(pending.promise);
  mount();
  fireEvent.click(
    await screen.findByRole("button", { name: "기기 알림 끄기" }),
  );
  await waitFor(() => expect(server.subscribed).toBe(false));
  expect(screen.getByRole("button", { name: "알림 끄는 중…" })).toBeDisabled();
  await act(async () => pending.resolve(true));
});
it("does not bind a subscription to a new account when the prior account permission finishes late", async () => {
  const pending = deferred<NotificationPermission>();
  permissionRequest.mockReturnValue(pending.promise);
  const view = mount();
  fireEvent.click(
    await screen.findByRole("button", { name: "기기 알림 켜기" }),
  );
  view.changeMember(2);
  await screen.findByRole("button", { name: "기기 알림 켜기" });
  await act(async () => pending.resolve("granted"));
  expect(requests.filter(({ method }) => method === "PUT")).toHaveLength(0);
  expect(subscribe).not.toHaveBeenCalled();
});
it("does not show the previous account's enabled state after an account switch", async () => {
  permission = "granted";
  await subscribe();
  server = { ...server, subscribed: true, endpoint };
  const view = mount();
  await screen.findByRole("button", { name: "기기 알림 끄기" });
  server = { ...server, subscribed: false, endpoint: null };
  view.changeMember(2);
  expect(
    screen.queryByRole("button", { name: "기기 알림 끄기" }),
  ).not.toBeInTheDocument();
  await screen.findByRole("button", { name: "기기 알림 켜기" });
  expect(requests.filter(({ method }) => method === "PUT")).toHaveLength(0);
});
it("denied permission explains browser settings without requesting again", async () => {
  permission = "denied";
  mount();
  expect(await screen.findByText(/브라우저 설정/)).toBeInTheDocument();
  expect(permissionRequest).not.toHaveBeenCalled();
  expect(
    screen.queryByRole("button", { name: "기기 알림 켜기" }),
  ).not.toBeInTheDocument();
});

it("a denial from the permission prompt never creates or saves a subscription", async () => {
  permissionRequest.mockResolvedValue("denied");
  mount();
  fireEvent.click(
    await screen.findByRole("button", { name: "기기 알림 켜기" }),
  );
  expect(await screen.findByText(/브라우저 설정/)).toBeInTheDocument();
  expect(subscribe).not.toHaveBeenCalled();
  expect(requests.filter(({ method }) => method === "PUT")).toHaveLength(0);
});

it("a subscription that finishes after unmount is retained for a later explicit account binding", async () => {
  const pending = deferred<PushSubscription>();
  subscribe.mockReturnValueOnce(pending.promise);
  const view = mount();
  fireEvent.click(
    await screen.findByRole("button", { name: "기기 알림 켜기" }),
  );
  await waitFor(() => expect(subscribe).toHaveBeenCalledOnce());
  expect(screen.getByRole("button", { name: "알림 연결 중…" })).toBeDisabled();
  view.unmount();
  await act(async () =>
    pending.resolve({ endpoint, unsubscribe } as unknown as PushSubscription),
  );
  expect(unsubscribe).not.toHaveBeenCalled();
  expect(requests.filter(({ method }) => method === "PUT")).toHaveLength(0);
});

it("never unsubscribes a new account's explicit binding when a prior account subscribe finishes late", async () => {
  permission = "granted";
  const pending = deferred<PushSubscription>();
  subscribe.mockReturnValueOnce(pending.promise);
  const view = mount();
  fireEvent.click(
    await screen.findByRole("button", { name: "기기 알림 켜기" }),
  );
  await waitFor(() => expect(subscribe).toHaveBeenCalledOnce());
  // The browser has created it, while A's subscribe() promise is still pending.
  const shared = await subscribe();
  view.changeMember(2);
  fireEvent.click(
    await screen.findByRole("button", { name: "기기 알림 켜기" }),
  );
  await screen.findByRole("button", { name: "기기 알림 끄기" });
  await act(async () => pending.resolve(shared));
  expect(unsubscribe).not.toHaveBeenCalled();
  expect(subscription?.endpoint).toBe(endpoint);
  expect(requests.filter(({ method }) => method === "PUT")).toHaveLength(1);
});

it("does not roll back another account's browser subscription when an old PUT fails late", async () => {
  permission = "granted";
  const pending = deferred<Response>();
  const fetch = vi.mocked(globalThis.fetch);
  const normal = fetch.getMockImplementation()!;
  let firstPut = true;
  fetch.mockImplementation(async (url, init) => {
    if (init?.method === "PUT" && firstPut) {
      firstPut = false;
      return pending.promise;
    }
    return normal(url, init);
  });
  const view = mount();
  fireEvent.click(
    await screen.findByRole("button", { name: "기기 알림 켜기" }),
  );
  await waitFor(() => expect(firstPut).toBe(false));
  view.changeMember(2);
  fireEvent.click(
    await screen.findByRole("button", { name: "기기 알림 켜기" }),
  );
  await screen.findByRole("button", { name: "기기 알림 끄기" });
  await act(async () =>
    pending.resolve(
      new Response(
        JSON.stringify({
          success: false,
          error: { code: "UNAVAILABLE", message: "old request failed" },
        }),
        { status: 503 },
      ),
    ),
  );
  expect(unsubscribe).not.toHaveBeenCalled();
  expect(subscription?.endpoint).toBe(endpoint);
});

it("retries browser cleanup while keeping the server binding disabled", async () => {
  permission = "granted";
  await subscribe();
  server = { ...server, subscribed: true, endpoint };
  unsubscribe.mockResolvedValueOnce(false);
  mount();
  fireEvent.click(
    await screen.findByRole("button", { name: "기기 알림 끄기" }),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "연결 정리 다시 시도" }),
  );
  await waitFor(() =>
    expect(
      screen.queryByRole("button", { name: "연결 정리 다시 시도" }),
    ).not.toBeInTheDocument(),
  );
  expect(screen.getByRole("button", { name: "기기 알림 켜기" })).toBeEnabled();
  expect(server.subscribed).toBe(false);
});
it("server-disabled setup is unavailable", async () => {
  server.enabled = false;
  server.publicKey = null;
  mount();
  expect(await screen.findByText(/아직.*준비/)).toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "기기 알림 켜기" }),
  ).not.toBeInTheDocument();
});
it("unsupported browsers explain the limitation", async () => {
  vi.stubGlobal("PushManager", undefined);
  mount();
  expect(await screen.findByText(/지원하지 않는/)).toBeInTheDocument();
});
it("iOS explains home-screen installation and minimum version without asking permission", async () => {
  vi.stubGlobal("navigator", {
    userAgent: "iPhone",
    platform: "iPhone",
    maxTouchPoints: 1,
  });
  mount();
  expect(await screen.findByText(/공유.*홈 화면에 추가/)).toHaveTextContent(
    /16.4/,
  );
  expect(permissionRequest).not.toHaveBeenCalled();
});
it("retries a failed initial configuration lookup", async () => {
  const fetch = vi.mocked(globalThis.fetch);
  const normal = fetch.getMockImplementation()!;
  fetch.mockImplementationOnce(async () => {
    throw new TypeError("offline");
  });
  mount();
  await screen.findByRole("alert");
  fetch.mockImplementation(normal);
  fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "기기 알림 켜기" }),
    ).toBeEnabled(),
  );
});
