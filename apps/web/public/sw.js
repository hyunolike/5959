/*
 * 오구 서비스 워커. 콜드 스타트 로딩 화면과 기기 푸시 알림을 맡는다.
 *
 * 1. 페이지 이동 요청을 서버로 그대로 보낸다.
 * 2. 응답이 LOADING_DELAY_MS 안에 오면 그 응답을 그대로 쓴다.
 * 3. 늦으면 캐시해 둔 로딩 화면을 먼저 보여 주고, 서버 요청은 계속 기다리며 잠시 맡아 둔다.
 * 4. 로딩 화면이 WAIT_PATH로 준비됐는지 물은 뒤 같은 주소로 다시 이동하면, 맡아 둔 응답을
 *    내준다. 서버에는 요청이 한 번만 간다.
 *
 * 페이지 이동(navigate)만 맡는다. `/api/**`, 화면 안의 데이터 요청, 알림 스트림, 정적 파일은
 * 손대지 않고 브라우저가 평소처럼 처리한다. 캐시하는 것은 로딩 화면과 로고뿐이고, 로고 요청은
 * 서버가 꺼져 있어도 보이도록 캐시에서 내준다.
 */

const CACHE = "ogu-cold-start-v1";
const LOADING_PAGE = "/cold-start.html";
const PRECACHE = [LOADING_PAGE, "/pwa/ogu-logo-v2-192.png"];
const WAIT_PATH = "/__ogu/cold-start-wait";
const LOADING_DELAY_MS = 1000;
/** 로딩 화면이 끝내 찾으러 오지 않은 응답은 이만큼 뒤에 버린다. */
const PARKED_TTL_MS = 60000;

/** 로딩 화면을 보여 준 동안 기다리는 서버 응답. 주소 → { network, settled } */
const parked = new Map();

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(PRECACHE))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith("ogu-") && key !== CACHE)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("push", (event) => {
  let payload;
  try {
    payload = event.data?.json();
  } catch {
    // 빈 본문이나 잘못된 JSON도 공개 안내로 표시한다.
  }
  const tag =
    typeof payload?.tag === "string" &&
    /^[a-zA-Z0-9:_-]{1,100}$/.test(payload.tag)
      ? payload.tag
      : "ogu-notification";
  event.waitUntil(
    self.registration.showNotification("오구오구", {
      body: "새 알림이 도착했어요",
      icon: "/pwa/ogu-logo-v2-192.png",
      tag,
      data: { url: pushDestination(payload?.url) },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(
    openPushDestination(pushDestination(event.notification.data?.url)),
  );
});

function pushDestination(input) {
  const fallback = self.location.origin + "/notifications";
  if (typeof input !== "string" || input.length > 400) return fallback;
  // URL 정규화 전에 경로를 검사해 dot segment, 이중 slash, 인코딩 우회를 막는다.
  const relative = input.startsWith(self.location.origin + "/")
    ? input.slice(self.location.origin.length)
    : input;
  const match =
    /^(\/post\/[1-9]\d*|\/raid|\/notifications|\/report\/(\d{4}-\d{2}-\d{2}))(#[a-zA-Z0-9_-]{1,100})?$/.exec(
      relative,
    );
  if (!match) return fallback;
  if (match[2]) {
    const date = new Date(match[2] + "T00:00:00Z");
    if (
      !Number.isFinite(date.getTime()) ||
      date.toISOString().slice(0, 10) !== match[2]
    )
      return fallback;
  }
  const url = new URL(relative, self.location.origin);
  return url.origin === self.location.origin ? url.href : fallback;
}

async function openPushDestination(url) {
  const windows = await self.clients.matchAll({
    type: "window",
    includeUncontrolled: true,
  });
  for (const client of windows) {
    if (new URL(client.url).origin !== self.location.origin) continue;
    try {
      const navigated = await client.navigate(url);
      if (navigated) return await navigated.focus();
    } catch {
      // 닫히는 창이면 다음 창이나 새 창으로 이동한다.
    }
  }
  return self.clients.openWindow(url);
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (url.pathname === WAIT_PATH) {
    event.respondWith(waitFor(url.searchParams.get("u")));
    return;
  }

  // 로딩 화면이 뜰 때는 서버가 꺼져 있으니 로고도 캐시에서 내준다.
  if (url.pathname !== LOADING_PAGE && PRECACHE.includes(url.pathname)) {
    event.respondWith(
      caches.match(url.pathname).then((hit) => hit || fetch(request)),
    );
    return;
  }

  if (request.mode !== "navigate" || url.pathname.startsWith("/api/")) return;

  // 요청 주소에 # 뒷부분이 붙어 올 수 있다. 서버는 그 부분을 받지 않으니 떼고 맞춘다.
  const key = request.url.split("#")[0];
  const held = parked.get(key);
  if (held && held.settled) {
    parked.delete(key);
    event.respondWith(held.network);
    return;
  }

  const network = fetch(request);
  // 로딩 화면을 내준 뒤에도 서버 응답을 끝까지 받도록 워커를 살려 둔다.
  event.waitUntil(network.then(noop, noop));
  event.respondWith(respond(key, network));
});

async function respond(key, network) {
  const first = await Promise.race([
    network.then(
      (response) => ({ response }),
      (error) => ({ error }),
    ),
    delay(LOADING_DELAY_MS),
  ]);
  if (first) {
    if (first.error) throw first.error;
    return first.response;
  }

  const loading = await caches.match(LOADING_PAGE);
  if (!loading) return network;

  park(key, network);
  return new Response(loading.body, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

function park(key, network) {
  const held = { network, settled: false };
  parked.set(key, held);
  const settle = () => {
    held.settled = true;
    setTimeout(() => {
      if (parked.get(key) === held) parked.delete(key);
    }, PARKED_TTL_MS);
  };
  network.then(settle, () => {
    // 실패한 응답은 맡아 두지 않는다. 로딩 화면이 다시 시도하면 새 요청이 나간다.
    if (parked.get(key) === held) parked.delete(key);
  });
}

/** 로딩 화면이 묻는다: 이 주소의 서버 응답이 왔나? ready면 다시 이동, failed면 다시 시도 버튼. */
async function waitFor(key) {
  const held = key ? parked.get(key) : undefined;
  let state = "missing";
  if (held) {
    state = await held.network.then(
      () => "ready",
      () => "failed",
    );
  }
  return new Response(JSON.stringify({ state }), {
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    },
  });
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(() => resolve(null), ms));
}

function noop() {}
