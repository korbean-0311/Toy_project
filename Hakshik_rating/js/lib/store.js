// Supabase 접근은 전부 여기를 거친다.

import { db } from './supabase.js';
import { BUCKET, SIGNED_URL_TTL } from '../config.js';

/**
 * 세션이 살아 있는 클라이언트. 토큰 갱신이 네트워크 문제로 실패하면 supabase-js 는
 * 로그인 없이(anon) 요청을 보내버리는데, 그러면 RLS 가 막아서 에러 대신 빈 목록이 온다.
 * 그걸 "기록이 하나도 없다" 로 받아 화면과 기기 사본을 비우는 일이 없게 여기서 끊는다.
 */
async function authed() {
  const sb = await db();
  const { data } = await sb.auth.getSession();
  if (!data.session) throw new Error('로그인 정보를 확인하지 못했어요');
  return sb;
}

const byName = (a, b) => a.name.localeCompare(b.name, 'ko');

// 기기 사본을 지울 때마다 올린다 (forgetStored). 지우기 전에 출발한 요청이 늦게 도착해서
// 방금 지운 걸 다시 써넣지 않게, 출발할 때 값과 다르면 결과를 기기에 남기지 않는다.
let epoch = 0;

/* ── 식당 ─────────────────────────────────────────────────────
   목록을 기기에도 남겨둔다. 올리기·설정 화면이 이걸 기다리느라 비어 있지 않게. */

const CAFE_KEY = 'hakshik.cafeterias';

/** 기기에 남겨둔 식당 목록 (없으면 null). 네트워크를 타지 않는다. */
export function peekCafeterias() {
  try {
    const list = JSON.parse(localStorage.getItem(CAFE_KEY) ?? 'null');
    return Array.isArray(list) ? list : null;
  } catch {
    return null;
  }
}

function keepCafeterias(list) {
  try {
    localStorage.setItem(CAFE_KEY, JSON.stringify(list));
  } catch {
    /* 저장 못 해도 다음에 서버에서 받으면 된다 */
  }
  return list;
}

export async function listCafeterias() {
  const at = epoch;
  const sb = await authed();
  const { data, error } = await sb.from('cafeterias').select('*');
  if (error) throw error;
  const list = (data ?? []).sort(byName);
  return at === epoch ? keepCafeterias(list) : list;
}

export async function saveCafeteria(cafeteria) {
  const row = {
    name: cafeteria.name,
    building: cafeteria.building || null,
    lat: cafeteria.lat,
    lng: cafeteria.lng,
    radius_m: cafeteria.radius_m,
  };

  const sb = await authed();
  const query = cafeteria.id
    ? sb.from('cafeterias').update(row).eq('id', cafeteria.id)
    : sb.from('cafeterias').insert(row);

  const { data, error } = await query.select().single();
  if (error) throw error;

  const rest = (peekCafeterias() ?? []).filter((c) => c.id !== data.id);
  keepCafeterias([...rest, data].sort(byName));
  return data;
}

export async function deleteCafeteria(id) {
  const sb = await authed();
  const { error } = await sb.from('cafeterias').delete().eq('id', id);
  if (error) throw error;
  keepCafeterias((peekCafeterias() ?? []).filter((c) => c.id !== id));
}

/* ── 학식 기록 ────────────────────────────────────────────────── */

// 화면에서 실제로 쓰는 칸만 받는다. 좌표나 위치 출처 같은 건 목록에서 안 쓰고,
// 기록이 쌓일수록 매번 받는 양과 기기에 남기는 양이 그만큼 커진다.
const MEAL_COLUMNS =
  'id, photo_path, taken_at, meal_type, cafeteria_id, photo_w, photo_h,' +
  ' cafeteria:cafeterias(id, name, building), rating:ratings(stars, comment), comments(count)';

export async function listMeals() {
  const sb = await authed();
  const { data, error } = await sb
    .from('meals')
    .select(MEAL_COLUMNS)
    .order('taken_at', { ascending: false });
  if (error) throw error;

  return (data ?? []).map(flattenMeal);
}

// ratings 는 1:1이지만 PostgREST가 배열로 줄 때가 있어 평탄화한다.
// comments(count) 는 [{count: n}] 모양으로 온다.
function flattenMeal(m) {
  const { comments, ...rest } = m;
  return {
    ...rest,
    rating: Array.isArray(m.rating) ? (m.rating[0] ?? null) : m.rating,
    commentCount: Array.isArray(comments) ? (comments[0]?.count ?? 0) : 0,
  };
}

export async function getMeal(id) {
  const sb = await authed();
  const { data, error } = await sb.from('meals').select(MEAL_COLUMNS).eq('id', id).single();
  if (error) throw error;

  return flattenMeal(data);
}

export async function uploadPhoto(blob, type) {
  const ext = type === 'image/png' ? 'png' : 'jpg';
  const path = `${new Date().toISOString().slice(0, 10)}/${crypto.randomUUID()}.${ext}`;

  const sb = await authed();
  const { error } = await sb.storage
    .from(BUCKET)
    .upload(path, blob, { contentType: type, cacheControl: '31536000' });
  if (error) throw error;

  return path;
}

/* ── 사진 URL ─────────────────────────────────────────────────
   버킷이 비공개라 사진은 만료되는 서명 URL로만 읽는다.

   서명할 때마다 토큰이 달라지므로 URL 도 매번 바뀐다. 그대로 두면 피드에 들어올
   때마다 브라우저가 "처음 보는 주소" 로 여겨서 사진을 전부 다시 받는다. 그래서
   발급한 URL 을 만료 시각과 함께 기억해뒀다가 재사용한다 — 주소가 같아야 캐시가 산다.
   ──────────────────────────────────────────────────────────── */

const URL_CACHE_KEY = 'hakshik.photoUrls';
const EXPIRY_SKEW = 90_000; // 만료 직전 것은 새로 받는다

const urlCache = loadUrlCache();

function loadUrlCache() {
  try {
    const raw = JSON.parse(localStorage.getItem(URL_CACHE_KEY) ?? '{}');
    const now = Date.now();
    return new Map(Object.entries(raw).filter(([, v]) => v?.expiresAt > now + EXPIRY_SKEW));
  } catch {
    return new Map();
  }
}

function saveUrlCache() {
  try {
    localStorage.setItem(URL_CACHE_KEY, JSON.stringify(Object.fromEntries(urlCache)));
  } catch {
    /* 저장 공간이 없으면 이번 세션 동안만 쓴다 */
  }
}

/** 기억해둔 URL 중 아직 쓸 수 있는 것 (없으면 ''). 네트워크를 타지 않는다. */
export function cachedUrl(path) {
  const hit = urlCache.get(path);
  return hit && hit.expiresAt > Date.now() + EXPIRY_SKEW ? hit.url : '';
}

/** 사진을 갈아끼웠을 때 호출한다. 안 그러면 옛 사진이 캐시에서 계속 나온다. */
export function forgetPhotoUrl(path) {
  urlCache.delete(path);
  saveUrlCache();
}

/**
 * @returns {Promise<Map<string, string>>} photo_path → url
 */
export async function signedUrls(paths) {
  const unique = [...new Set(paths)].filter(Boolean);
  if (!unique.length) return new Map();

  const now = Date.now();
  const out = new Map();
  const missing = [];

  for (const path of unique) {
    const url = cachedUrl(path);
    if (url) out.set(path, url);
    else missing.push(path);
  }

  if (missing.length) {
    const at = epoch;
    const sb = await authed();
    const { data, error } = await sb.storage
      .from(BUCKET)
      .createSignedUrls(missing, SIGNED_URL_TTL);
    if (error) throw error;

    const expiresAt = now + SIGNED_URL_TTL * 1000;
    const keep = at === epoch;
    for (const row of data ?? []) {
      if (!row.signedUrl) continue;
      if (keep) urlCache.set(row.path, { url: row.signedUrl, expiresAt });
      out.set(row.path, row.signedUrl);
    }
    if (keep) saveUrlCache();
  }

  return out;
}

export async function signedUrl(path) {
  return (await signedUrls([path])).get(path) ?? '';
}

/** 이미 있는 경로에 파일을 올린다 (사진 교체용). */
export async function uploadPhotoAt(path, blob, type) {
  const sb = await authed();
  const { error } = await sb.storage
    .from(BUCKET)
    .upload(path, blob, { contentType: type, cacheControl: '31536000' });
  if (error) throw error;
}

export async function deletePhoto(path) {
  const sb = await authed();
  const { error } = await sb.storage.from(BUCKET).remove([path]);
  if (error) throw error;
}

export async function createMeal(meal) {
  const sb = await authed();
  const { data, error } = await sb.from('meals').insert(meal).select().single();
  if (error) throw error;
  return data;
}

export async function deleteMeal(meal) {
  const sb = await authed();
  const { error } = await sb.from('meals').delete().eq('id', meal.id);
  if (error) throw error;

  forgetPhotoUrl(meal.photo_path);

  // 사진이 안 지워져도 기록 삭제를 되돌리진 않는다. 다만 조용히 넘기면
  // 버킷에 고아 파일이 쌓이는 걸 알 길이 없으므로 콘솔에는 남긴다.
  // (storage 는 reject 대신 {error} 를 돌려주므로 catch 로는 못 잡는다)
  const { error: storageError } = await sb.storage
    .from(BUCKET)
    .remove([meal.photo_path]);
  if (storageError) {
    console.warn('사진을 지우지 못했습니다:', meal.photo_path, storageError.message);
  }
}

/** 이 기기에 남겨둔 서버 데이터(사진 주소, 식당 목록)를 지운다. 역할을 잃거나 놓을 때. */
export function forgetStored() {
  epoch += 1;
  urlCache.clear();
  try {
    localStorage.removeItem(URL_CACHE_KEY);
    localStorage.removeItem(CAFE_KEY);
  } catch {
    /* 못 지워도 다음 로그인 때 덮어쓴다 */
  }
}

/* ── 평가 ─────────────────────────────────────────────────────── */

export async function saveRating({ mealId, stars, comment }) {
  const sb = await authed();
  const { data, error } = await sb
    .from('ratings')
    .upsert({ meal_id: mealId, stars, comment: comment || null }, { onConflict: 'meal_id' })
    .select()
    .single();
  if (error) throw error;
  return data;
}

/* ── 댓글 ─────────────────────────────────────────────────────
   평가의 한줄평이 스레드의 뿌리다. parent_id 가 null 인 댓글은 그 한줄평에
   직접 단 답글이고, 값이 있으면 그 답글에 다시 단 답글이다. */

export async function listComments(mealId) {
  const sb = await authed();
  const { data, error } = await sb
    .from('comments')
    .select('*')
    .eq('meal_id', mealId)
    .order('created_at');
  if (error) throw error;
  return data ?? [];
}

export async function addComment({ mealId, parentId = null, body }) {
  // author 는 서버가 my_role() 로 채운다 — 남의 이름으로 못 쓴다
  const sb = await authed();
  const { data, error } = await sb
    .from('comments')
    .insert({ meal_id: mealId, parent_id: parentId, body })
    .select()
    .single();
  if (error) throw error;
  return data;
}

export async function deleteComment(id) {
  const sb = await authed();
  const { error } = await sb.from('comments').delete().eq('id', id);
  if (error) throw error;
}
