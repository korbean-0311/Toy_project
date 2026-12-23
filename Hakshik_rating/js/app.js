import { isConfigured, db } from './lib/supabase.js';
import { getRole, refreshRole, hasStoredSession } from './lib/auth.js';
import { newerVersion, updateApp } from './lib/update.js';
import { initTheme } from './theme.js';
import { setAppbar } from './ui.js';

const screen = document.getElementById('screen');
const tabbar = document.getElementById('tabbar');

// 지금 화면이 떠날 때 불러야 할 정리 함수 (예: 댓글 실시간 구독 해제)
let cleanup = null;
// 화면을 그릴 때마다 올린다. 모듈을 받는 사이에 다른 화면으로 넘어갔는지 가리는 데 쓴다.
let renderSeq = 0;
// 새 버전을 받아뒀는데 쓰던 게 날아갈까 봐 새로고침을 미뤄둔 상태
let updateReady = false;

const TABS = [
  { hash: '#/', label: '피드', emoji: '🍚' },
  { hash: '#/upload', label: '올리기', emoji: '📸', role: 'uploader' },
  { hash: '#/settings', label: '설정', emoji: '⚙️' },
];

// 화면은 필요할 때 불러온다. 특히 올리기 화면은 EXIF 라이브러리를 끌고 오는데(26KB),
// 평가자는 평생 안 쓰고 업로더도 앱을 켜는 그 순간에는 필요 없다.
const ROUTES = [
  { match: /^#\/login$/, load: () => import('./views/login.js'), open: true },
  { match: /^#\/?$/, load: () => import('./views/feed.js') },
  { match: /^#\/calendar$/, load: () => import('./views/calendar.js') },
  { match: /^#\/upload$/, load: () => import('./views/upload.js'), role: 'uploader' },
  {
    match: /^#\/rate\/([\w-]+)$/,
    load: () => import('./views/rate.js'),
    params: (m) => ({ id: m[1] }),
  },
  { match: /^#\/settings$/, load: () => import('./views/settings.js') },
];

initTheme();
window.addEventListener('hashchange', () => {
  // 화면을 옮기는 순간엔 잃을 게 없다. 미뤄둔 새 버전으로 여기서 갈아탄다.
  if (updateReady) location.reload();
  else render();
});
document.addEventListener('visibilitychange', () => {
  // 홈 화면 앱은 껐다 켜도 새로 뜨는 게 아니라 그대로 되살아난다. 그때도 확인한다.
  if (document.visibilityState === 'visible') checkForUpdate();
});
boot();

// 화면부터 그린다. 서버에 물어볼 것(역할 확인, 새 목록)은 전부 그 뒤에서 한다.
//
// DB 가 멀어서(뭄바이) 한 번 다녀오는 데 200ms 가까이 든다. 예전에는 역할 확인이 끝나야
// 첫 화면을 그리기 시작해서, 켤 때마다 토큰 갱신 → 역할 확인 → 목록 조회를 줄줄이 기다렸다.
// 이제는 기기에 적어둔 역할로 바로 들어가고(실제 권한은 어차피 RLS 가 막는다), 서버 확인은
// 뒤에서 한다. 다른 기기가 자리를 가져갔으면 그걸 알게 된 순간 PIN 화면으로 보낸다.
function boot() {
  if (!isConfigured) return setupNotice();

  db().catch(() => {}); // 라이브러리는 지금부터 받아두기 시작한다 (기다리지는 않는다)

  // 브라우저가 저장공간을 함부로 비우지 못하게 막아둔다. 이게 걸려 있어야
  // 세션이 오래 버틴다 (특히 iOS). 결과를 기다릴 필요는 없다.
  navigator.storage?.persist?.()?.catch(() => {});

  const hadRole = Boolean(getRole());
  render();

  if (hadRole || hasStoredSession()) {
    refreshRole()
      .then((role) => {
        if (!role && hadRole) go('#/login'); // 자리를 잃었다
        else if (role && !hadRole) go(takeNext() ?? '#/'); // 세션은 살아 있었다
      })
      .catch(() => {
        /* 오프라인이면 적어둔 역할로 계속 쓴다 */
      });
  }

  whenIdle(() => {
    preloadViews();
    registerWorker();
    checkForUpdate();
  });
}

// 서버에 새 버전이 올라와 있으면 받아서 바로 갈아탄다. 사용자가 뭘 누를 필요가 없다.
async function checkForUpdate() {
  if (updateReady || !navigator.serviceWorker?.controller) return;
  try {
    const latest = await newerVersion();
    // 한 번 갈아탔는데도 그대로면 다시 하지 않는다 (새로고침이 끝없이 도는 걸 막는다)
    if (!latest || sessionStorage.getItem('hakshik.updated') === latest) return;
    if (!(await updateApp())) return;

    sessionStorage.setItem('hakshik.updated', latest);
    updateReady = true;
    // 사진을 올리거나 글을 쓰는 화면이면 거기서 나갈 때 갈아탄다
    if (['', '#/', '#/calendar'].includes(location.hash)) location.reload();
  } catch {
    /* 오프라인이면 다음에 다시 본다 */
  }
}

async function render() {
  const seq = ++renderSeq;
  const hash = location.hash || '#/';

  if (!isConfigured) return setupNotice();

  const route = ROUTES.find((r) => r.match.test(hash));
  if (!route) return go('#/');

  const role = getRole();

  // 역할이 없으면 PIN 화면으로. 공유 링크로 들어온 경우를 위해 목적지를 기억해둔다.
  if (!route.open && !role) {
    if (hash !== '#/') sessionStorage.setItem('hakshik.next', hash);
    return go('#/login');
  }

  if (route.role && role !== route.role) return go('#/');

  let view;
  try {
    ({ default: view } = await route.load());
  } catch (err) {
    if (seq === renderSeq) showError(screen, err);
    return;
  }

  // 모듈을 받는 사이에 다른 화면으로 넘어갔으면 이건 버린다
  if (seq !== renderSeq) return;

  // 앞 화면이 붙여둔 것(실시간 구독 등)을 먼저 떼어낸다
  if (cleanup) {
    try {
      cleanup();
    } catch (err) {
      console.warn('화면 정리 중 오류:', err);
    }
    cleanup = null;
  }

  paintTabs(hash, role);

  // 화면마다 새 그릇을 준다. 앞 화면이 늦게 도착한 응답으로 뭔가를 그려도
  // 이미 떼어낸 그릇에 그려질 뿐이라 지금 화면을 덮어쓰지 못한다.
  const host = document.createElement('div');
  host.className = 'view';
  screen.replaceChildren(host);
  screen.scrollTop = 0;

  const params = route.params?.(hash.match(route.match)) ?? {};
  try {
    // 화면이 함수를 돌려주면 떠날 때 불러줄 정리 함수로 본다
    const teardown = await view(host, params);
    if (typeof teardown === 'function') {
      if (host.isConnected) cleanup = teardown;
      else teardown(); // 다 그리기도 전에 떠났다
    }
  } catch (err) {
    console.error(err);
    if (host.isConnected) showError(host, err);
  }
}

function showError(el, err) {
  el.innerHTML = `<div class="notice is-error"><b>화면을 그리지 못했어요</b><span>${err.message}</span></div>`;
}

/** 첫 화면을 그리고 난 뒤, 한가할 때 나머지 화면을 미리 받아둔다. */
function preloadViews() {
  import('./views/feed.js');
  import('./views/rate.js');
  import('./views/calendar.js');
  import('./views/settings.js');
  import('./views/login.js');
  if (getRole() === 'uploader') {
    import('./views/upload.js');
    import('./lib/recompress.js');
  }
}

// 앱 파일을 기기에 담아두고 바로 꺼내 쓰게 한다 (sw.js 참고).
function registerWorker() {
  if (!('serviceWorker' in navigator)) return; // 카톡 인앱 브라우저 등
  navigator.serviceWorker
    .register('sw.js', { updateViaCache: 'none' })
    .catch((err) => console.warn('서비스 워커를 등록하지 못했어요:', err));
}

function whenIdle(fn) {
  if (window.requestIdleCallback) requestIdleCallback(fn, { timeout: 2000 });
  else setTimeout(fn, 1200);
}

function takeNext() {
  const next = sessionStorage.getItem('hakshik.next');
  sessionStorage.removeItem('hakshik.next');
  return next;
}

function paintTabs(hash, role) {
  if (!role) {
    tabbar.hidden = true;
    return;
  }

  const visible = TABS.filter((t) => !t.role || t.role === role);
  tabbar.innerHTML = visible
    .map(
      (t) => `
      <a class="tab ${isActive(hash, t.hash) ? 'is-on' : ''}" href="${t.hash}">
        <span class="tab-emoji">${t.emoji}</span>
        <span class="tab-label">${t.label}</span>
      </a>`,
    )
    .join('');
  tabbar.hidden = false;
}

function isActive(hash, tabHash) {
  // 달력과 기록 상세는 피드에서 들어가는 곳이라 피드 탭을 켜둔 채로 둔다
  if (tabHash === '#/') {
    return ['#/', '#', '', '#/calendar'].includes(hash) || hash.startsWith('#/rate/');
  }
  return hash.startsWith(tabHash);
}

function go(hash) {
  if (location.hash === hash) render();
  else location.hash = hash;
}

function setupNotice() {
  tabbar.hidden = true;
  setAppbar(null);
  screen.innerHTML = `
    <div class="pad">
      <div class="notice is-error">
        <b>Supabase 설정이 비어 있어요</b>
        <span><code>js/config.js</code> 의 <code>SUPABASE_URL</code> 과
              <code>SUPABASE_ANON_KEY</code> 를 채워주세요.</span>
      </div>
      <p class="dim">Supabase 대시보드 → Project Settings → Data API 에서 복사할 수 있어요.</p>
    </div>`;
}
