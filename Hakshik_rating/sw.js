// 서비스 워커 — 앱 파일(HTML·CSS·JS·아이콘)을 기기에 들고 있다가 바로 내어준다.
//
// 이게 없으면 앱을 켤 때마다 파일마다 GitHub Pages 에 "바뀌었어?" 하고 묻는다 (Pages 의
// 캐시 유효시간이 10분이라 거의 매번 묻는다). 게다가 모듈이 다른 모듈을 불러오는 구조라
// 이 질문이 한 단계씩 차례로 일어난다. 여기서는 그걸 전부 기기에서 바로 꺼내 준다.
// 덤으로, 전파가 안 잡히는 곳에서도 앱은 뜬다 (마지막으로 본 목록까지 보인다).
//
// 새 버전은 이렇게 들어온다.
//   · 앱을 켜고 몇 초 뒤(그 화면이 쓸 코드를 다 불러간 뒤) 서버의 파일들을 한꺼번에 확인한다.
//   · 전부 받아본 뒤 하나라도 실패하면 아무것도 안 바꾼다. 다 받았을 때만 통째로 바꾼다.
//     파일마다 따로 갈아끼우면 새 app.js 와 옛 feed.js 가 섞여서 앱이 깨질 수 있다.
//   · 그래서 배포하면 그다음 번에 켤 때 새 버전이 뜬다. 바로 보려면 설정의 '새 버전 받기'.
//
// Supabase(데이터·사진)는 건드리지 않는다. 그쪽은 늘 네트워크로 간다.
// 이 파일을 고치면 브라우저가 알아서 새 워커로 갈아끼운다 (따로 버전을 올릴 필요 없다).

const SHELL_CACHE = 'hakshik-shell';
// 버전이 주소에 박힌 외부 라이브러리 (supabase-js, exifr). 내용이 영원히 같아서 한 번 받으면 끝.
// 라이브러리 버전을 올리면 옛것이 여기 남는데, 이 이름을 바꾸면 activate 가 통째로 치운다.
const LIB_CACHE = 'hakshik-lib';

// 처음 설치할 때 담아둘 것. 여기 없는 파일도 한 번 쓰이면 저절로 담기고,
// 그 뒤로는 새 버전 확인 때 같이 갱신된다.
const SHELL = [
  './',
  'manifest.webmanifest',
  'css/style.css',
  'icon-32.png',
  'icon-192.png',
  'js/app.js',
  'js/config.js',
  'js/theme.js',
  'js/ui.js',
  'js/lib/auth.js',
  'js/lib/exif.js',
  'js/lib/format.js',
  'js/lib/geo.js',
  'js/lib/mealcache.js',
  'js/lib/photo.js',
  'js/lib/realtime.js',
  'js/lib/recompress.js',
  'js/lib/share.js',
  'js/lib/store.js',
  'js/lib/supabase.js',
  'js/views/calendar.js',
  'js/views/feed.js',
  'js/views/login.js',
  'js/views/mealcard.js',
  'js/views/rate.js',
  'js/views/settings.js',
  'js/views/upload.js',
];

// 켠 뒤 이만큼 지나서 새 버전을 확인한다. app.js 가 한가할 때(늦어도 2초) 나머지 화면을
// 미리 불러가므로, 그게 끝난 뒤에 바꿔야 이번에 켠 화면에서 옛것과 새것이 섞이지 않는다.
const CHECK_DELAY = 8000;

const SCOPE = self.registration.scope;
const abs = (path) => new URL(path, SCOPE).href;
const ENTRY = abs('./');
const PINNED = /^https:\/\/cdn\.jsdelivr\.net\/npm\/(@[^/]+\/)?[^/@]+@\d+\.\d+\.\d+\//;

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL_CACHE);
      // 빠진 게 있을 때만 (처음 설치할 때) 채운다. 다 들고 있으면(워커 코드만 바뀐 경우)
      // 그대로 둔다 — 지금 열린 화면이 쓰는 파일을 도중에 바꾸지 않으려는 것.
      // 새 버전으로 갈아끼우는 건 refresh 가 한다.
      const have = new Set((await cache.keys()).map((r) => r.url));
      if (SHELL.some((path) => !have.has(abs(path)))) await refresh();
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) {
        if (key !== SHELL_CACHE && key !== LIB_CACHE) await caches.delete(key);
      }
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  // 앱 주소로 들어오는 화면 요청(홈 화면 아이콘, 공유 링크)은 전부 같은 index.html 이다
  if (req.mode === 'navigate' && isEntry(req.url)) {
    event.respondWith(entry());
    event.waitUntil(
      wait(CHECK_DELAY)
        .then(refresh)
        .catch(() => {}), // 오프라인이면 다음에 켤 때 다시 본다
    );
    return;
  }

  if (req.url.startsWith(SCOPE)) event.respondWith(cacheFirst(SHELL_CACHE, req));
  else if (PINNED.test(req.url)) event.respondWith(cacheFirst(LIB_CACHE, req));
  // 나머지(Supabase 데이터·사진 등)는 손대지 않는다
});

// '새 버전 받기' — 몇 초 기다리지 않고 지금 바로 확인해서 바뀐 게 있으면 갈아끼운다
self.addEventListener('message', (event) => {
  if (event.data?.type !== 'refresh') return;
  const port = event.ports?.[0];
  event.waitUntil(
    refresh().then(
      (changed) => port?.postMessage({ ok: true, changed }),
      (err) => port?.postMessage({ ok: false, error: String(err?.message ?? err) }),
    ),
  );
});

function isEntry(url) {
  const u = new URL(url);
  u.search = '';
  u.hash = '';
  return u.href === ENTRY || u.href === `${ENTRY}index.html`;
}

async function entry() {
  const cache = await caches.open(SHELL_CACHE);
  const hit = await cache.match(ENTRY, { ignoreVary: true });
  if (hit) return hit;

  const res = await fetch(ENTRY);
  if (res.ok) cache.put(ENTRY, await plain(res.clone())).catch(() => {});
  return res;
}

async function cacheFirst(name, req) {
  const cache = await caches.open(name);
  const hit = await cache.match(req, { ignoreVary: true });
  if (hit) return hit;

  const res = await fetch(req);
  if (res.ok) cache.put(req, res.clone()).catch(() => {});
  return res;
}

/**
 * 담아둔 파일을 서버의 것으로 맞춘다. 전부 받아본 뒤 하나라도 실패하면 아무것도 안 바꾸고,
 * 다 받았을 때만 한꺼번에 바꾼다. 바뀐 파일 수를 돌려준다.
 *
 * 매번 서버에 직접 묻는다 (no-cache). 브라우저의 10분 캐시를 거치면 파일마다 캐시에 들어간
 * 시각이 달라서 일부는 옛것, 일부는 새것을 받아올 수 있다. 안 바뀐 파일은 304 로 짧게 끝난다.
 */
async function refresh() {
  const cache = await caches.open(SHELL_CACHE);
  const urls = [...new Set([...SHELL.map(abs), ...(await cache.keys()).map((r) => r.url)])];

  // 1) 전부 받아본다. 네트워크가 끊기면 여기서 멈추고 아무것도 안 바꾼다.
  const got = await Promise.all(urls.map(async (u) => [u, await fetch(u, { cache: 'no-cache' })]));

  // 2) 하나라도 이상하면 아무것도 안 바꾼다. 404 는 새 버전에서 없어진 파일이라 치우면 된다.
  for (const [u, res] of got) {
    if (!res.ok && !(res.status === 404 && u !== ENTRY)) throw new Error(`${res.status} ${u}`);
  }

  // 3) 다 받았을 때만 한꺼번에 바꾼다.
  let changed = 0;
  for (const [u, res] of got) {
    if (res.status === 404) {
      if (await cache.delete(u)) changed += 1;
      continue;
    }
    const old = await cache.match(u, { ignoreVary: true });
    if (old && sameFile(old, res)) continue;
    await cache.put(u, await plain(res));
    changed += 1;
  }
  return changed;
}

// 서버가 붙여주는 꼬리표(ETag, 없으면 수정 시각 + 크기)로 같은 파일인지 본다
function sameFile(a, b) {
  const tag = (r) =>
    r.headers.get('etag') || `${r.headers.get('last-modified')}|${r.headers.get('content-length')}`;
  const ta = tag(a);
  return ta === tag(b) && ta !== 'null|null';
}

// 리다이렉트를 거친 응답은 Safari 가 화면 요청의 답으로 안 받아준다. 깨끗한 응답으로 옮겨 담는다.
async function plain(res) {
  if (!res.redirected) return res;
  return new Response(await res.blob(), {
    status: res.status,
    statusText: res.statusText,
    headers: res.headers,
  });
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
