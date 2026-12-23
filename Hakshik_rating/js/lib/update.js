// 새 버전 받기. 앱 파일은 서비스 워커(sw.js)가 기기에 들고 있어서, 서버에 새로 올려도
// 누군가 갈아끼워 주지 않으면 옛 버전이 계속 뜬다. 여기서 확인하고 갈아끼운다.

import { APP_VERSION } from '../config.js';

/** 서버에 지금 버전과 다른 버전이 올라와 있으면 그 이름, 아니면 null. */
export async function newerVersion() {
  // 주소에 물음표를 붙여야 서비스 워커도 GitHub 의 10분 캐시도 거치지 않는다
  const res = await fetch(`js/config.js?t=${Date.now()}`, { cache: 'no-store' });
  const latest = (await res.text()).match(/APP_VERSION = '([^']+)'/)?.[1];
  return latest && latest !== APP_VERSION ? latest : null;
}

/**
 * 앱 파일을 서버의 최신본으로 갈아끼운다. 성공하면 true — 그다음 새로고침하면 새 버전이 뜬다.
 * 서비스 워커가 없는 환경(첫 방문, 카톡 인앱 브라우저 등)이면 이 페이지가 불러온 파일을
 * 브라우저 캐시를 무시하고 다시 받아둔다.
 */
export async function updateApp() {
  const worker = navigator.serviceWorker?.controller;
  if (worker) {
    // 서비스 워커 코드 자체가 바뀌었으면 그것도 같이 받아둔다 (결과는 안 기다린다)
    navigator.serviceWorker.getRegistration().then((reg) => reg?.update()).catch(() => {});
    return Boolean((await ask(worker, { type: 'refresh' }))?.ok);
  }

  const urls = new Set([
    location.href.split('#')[0],
    new URL('manifest.webmanifest', location.href).href,
  ]);
  for (const entry of performance.getEntriesByType('resource')) {
    if (entry.name.startsWith(location.origin)) urls.add(entry.name);
  }
  await Promise.all([...urls].map((u) => fetch(u, { cache: 'reload' }).catch(() => {})));
  return true;
}

function ask(worker, message, timeout = 20_000) {
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    const timer = setTimeout(() => resolve(null), timeout);
    port1.onmessage = (e) => {
      clearTimeout(timer);
      resolve(e.data);
    };
    worker.postMessage(message, [port2]);
  });
}
