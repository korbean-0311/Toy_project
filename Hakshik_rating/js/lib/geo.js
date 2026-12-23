// 좌표 ↔ 식당 매핑

const EARTH_R = 6_371_000; // m

export function distanceMeters(a, b) {
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);

  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;

  return 2 * EARTH_R * Math.asin(Math.sqrt(h));
}

/**
 * 좌표에 해당하는 식당을 찾는다.
 * 반경 안에 여러 곳이 걸리면 가장 가까운 곳을 고른다.
 * @returns {{cafeteria: object, distance: number} | null}
 */
export function matchCafeteria(coords, cafeterias) {
  if (!coords || !Number.isFinite(coords.lat) || !Number.isFinite(coords.lng)) return null;

  let best = null;
  for (const c of cafeterias) {
    const distance = distanceMeters(coords, c);
    if (distance > c.radius_m) continue;
    if (!best || distance < best.distance) best = { cafeteria: c, distance };
  }
  return best;
}

/** 단말 위치권한으로 현재 좌표를 얻는다. 거부/실패하면 null. */
export async function currentPosition() {
  return (await locate({ timeout: 8000, maximumAge: 30_000 })).coords;
}

// 설정의 '내 위치 검색' 으로 잡아둔 위치. 올릴 때 위치가 안 잡히면 이걸로 대신한다.
// 오래되면 다른 곳에 있을 수 있으므로 잠깐만 쓴다.
const PIN_FOR = 30 * 60_000;
let pinned = null;

/**
 * 기억해둔 위치를 쓰지 않고 처음부터 다시 잡는다. 잡히면 기억해둔다.
 * @returns {Promise<{coords: {lat, lng} | null, accuracy?: number, denied?: boolean}>}
 */
export async function searchPosition() {
  const found = await locate({ timeout: 15_000, maximumAge: 0 });
  if (found.coords) pinned = { coords: found.coords, at: Date.now() };
  return found;
}

/** '내 위치 검색' 으로 잡아둔 위치 (없거나 오래됐으면 null). */
export function pinnedPosition() {
  return pinned && Date.now() - pinned.at < PIN_FOR ? pinned.coords : null;
}

function locate({ timeout, maximumAge }) {
  if (!navigator.geolocation) return Promise.resolve({ coords: null });

  return new Promise((resolve) => {
    navigator.geolocation.getCurrentPosition(
      ({ coords }) =>
        resolve({
          coords: { lat: coords.latitude, lng: coords.longitude },
          accuracy: coords.accuracy,
        }),
      (err) => resolve({ coords: null, denied: err.code === err.PERMISSION_DENIED }),
      { enableHighAccuracy: true, timeout, maximumAge },
    );
  });
}
