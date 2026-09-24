// 피드·달력·기록 화면이 나눠 쓰는 기록 목록.
//
// DB 가 뭄바이(ap-south-1)에 있어서 한 번 다녀오는 데 200ms 가까이 든다. 앱을 켤 때
// 토큰 갱신 → 목록 조회 → 사진 서명을 차례로 기다렸다 그리면 켤 때마다 1초 넘게 빈 화면이다.
// 그래서 마지막으로 받은 목록을 기기(localStorage)에 남겨두고, 켜자마자 그걸로 먼저 그린 뒤
// 뒤에서 새로 받아 바뀐 게 있을 때만 다시 그린다.
//
// 사진 주소(서명 URL)는 여기 저장하지 않는다. 만료가 있어서 store.js 가 따로 들고 있고,
// 꺼낼 때마다 거기서 아직 쓸 수 있는 것만 붙인다.

import { listMeals, signedUrls, cachedUrl, forgetStored } from './store.js';

const KEY = 'hakshik.meals';
// 기기에 남기는 건 최근 것까지만. 화면은 어차피 서버에서 전부 받아 갈아끼운다.
const KEEP = 300;

let cached; // undefined = 아직 기기에서 안 읽음, null = 받아둔 게 없음
let written = ''; // 마지막으로 기기에 쓴 내용. 같으면 다시 쓰지 않는다.
let inflight = null;
// 기기 사본을 지울 때마다 올린다. 지우기 전에 출발한 조회가 늦게 도착해서
// 방금 지운 걸 다시 써넣지 않게, 출발할 때 값과 다르면 결과를 담지 않는다.
let epoch = 0;

/** 받아둔 게 있으면 준다 (없으면 null). 네트워크를 타지 않는다. */
export function peekMeals() {
  if (cached === undefined) {
    cached = readStored()?.map((m) => ({ ...m, url: cachedUrl(m.photo_path) })) ?? null;
  }
  return cached;
}

export function setMeals(next) {
  cached = next;
  writeStored(next);
  return cached;
}

/** 서버에서 새로 받는다. 여러 화면이 한꺼번에 불러도 한 번만 다녀온다. */
export function loadMeals() {
  inflight ??= (async () => {
    const at = epoch;
    try {
      const rows = await listMeals();
      if (at !== epoch) return rows; // 그새 지웠다 — 사진 주소도 새로 받지 않는다
      const urls = await signedUrls(rows.map((m) => m.photo_path));
      const list = rows.map((m) => ({ ...m, url: urls.get(m.photo_path) ?? '' }));
      return at === epoch ? setMeals(list) : list;
    } finally {
      if (at === epoch) inflight = null;
    }
  })();
  return inflight;
}

/** 기록 하나만 고친다 (평가·댓글을 남긴 직후). 다시 받기를 기다리지 않고 피드에 바로 보인다. */
export function patchMeal(id, fields) {
  const list = peekMeals();
  if (list) setMeals(list.map((m) => (m.id === id ? { ...m, ...fields } : m)));
}

/** 방금 올린 기록을 맨 앞에 끼운다. */
export function addMeal(meal) {
  setMeals([meal, ...(peekMeals() ?? []).filter((m) => m.id !== meal.id)]);
}

export function removeMeal(id) {
  return setMeals((peekMeals() ?? []).filter((m) => m.id !== id));
}

/** 이 기기에 남겨둔 것을 전부 지운다 (역할을 잃거나 놓았을 때). */
export function clearLocalData() {
  epoch += 1;
  inflight = null;
  cached = null;
  writeStored(null);
  forgetStored();
}

/** 내용이 실제로 달라졌는지 보는 지문. 같으면 다시 그리지 않는다. */
export function stampMeals(list) {
  return (list ?? [])
    .map(
      (m) =>
        `${m.id}:${m.rating?.stars ?? ''}:${m.rating?.comment ?? ''}:${m.commentCount ?? 0}:${m.url}`,
    )
    .join('|');
}

/** taken_at 을 그 기기의 날짜(YYYY-MM-DD)로. 달력이 이 값으로 묶는다. */
export function dayKey(value) {
  const d = value instanceof Date ? value : new Date(value);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function readStored() {
  try {
    const raw = localStorage.getItem(KEY);
    written = raw ?? '';
    const list = JSON.parse(raw ?? 'null');
    return Array.isArray(list) ? list : null;
  } catch {
    return null;
  }
}

function writeStored(list) {
  try {
    if (!list) {
      localStorage.removeItem(KEY);
      written = '';
      return;
    }
    const raw = JSON.stringify(list.slice(0, KEEP).map(({ url, ...rest }) => rest));
    if (raw === written) return;
    localStorage.setItem(KEY, raw);
    written = raw;
  } catch {
    /* 저장 공간이 모자라면 이번 세션 동안만 메모리로 쓴다 */
  }
}
