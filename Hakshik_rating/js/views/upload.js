import { shrink } from '../lib/photo.js';
import { readExif } from '../lib/exif.js';
import { currentPosition, matchCafeteria } from '../lib/geo.js';
import { peekCafeterias, listCafeterias, uploadPhoto, createMeal, signedUrl } from '../lib/store.js';
import {
  mealTypeOf, MEAL_LABEL, MEAL_EMOJI, formatDate, formatTime, formatBytes, esc,
} from '../lib/format.js';
import { setAppbar, toast, go } from '../ui.js';
import { shareMeal } from '../lib/share.js';
import { addMeal } from '../lib/mealcache.js';

const SOURCE_LABEL = {
  exif: '사진에 찍힌 위치',
  device: '지금 내 위치',
  manual: '직접 고름',
  none: '위치 없음',
};

export default function upload(root) {
  setAppbar('<div class="appbar-row"><span class="brand">📸 올리기</span></div>');

  // 식당 목록은 사진을 고른 뒤에야 쓰인다. 그걸 받느라 화면을 비워둘 이유가 없으므로
  // 기기에 남겨둔 목록으로 바로 시작하고, 새 목록은 뒤에서 받아 바꿔둔다.
  let cafeterias = peekCafeterias(); // null = 아직 모름
  const cafesReady = listCafeterias()
    .then((list) => {
      cafeterias = list;
      paintNotice();
    })
    .catch((err) => {
      if (!cafeterias) toast(err.message, { error: true });
    });

  // 선택한 사진에 대해 추려낸 정보
  let draft = null;
  // 사진에 GPS 가 없을 때 쓸 단말 위치 (미리 잡기 시작한 것)
  let position = null;

  root.innerHTML = `
    <div class="pad">
      <div id="cafeNotice" hidden></div>

      <div class="pick">
        <button class="pick-btn" id="camBtn">
          <span class="pick-emoji">📷</span>
          <span class="pick-label">사진 찍기</span>
        </button>
        <button class="pick-btn" id="albumBtn">
          <span class="pick-emoji">🖼️</span>
          <span class="pick-label">앨범에서 선택</span>
        </button>
      </div>

      <input type="file" id="camInput" accept="image/*" capture="environment" hidden />
      <input type="file" id="albumInput" accept="image/*" hidden />

      <div id="stage"></div>
    </div>`;

  const camInput = root.querySelector('#camInput');
  const albumInput = root.querySelector('#albumInput');
  const stage = root.querySelector('#stage');

  paintNotice();

  // 파일 창은 누른 그 순간에 열어야 한다 (iOS 는 한 박자라도 늦으면 안 연다)
  root.querySelector('#camBtn').addEventListener('click', () => {
    warmPosition();
    camInput.click();
  });
  root.querySelector('#albumBtn').addEventListener('click', () => {
    warmPosition();
    albumInput.click();
  });
  camInput.addEventListener('change', () => pick(camInput.files?.[0]));
  albumInput.addEventListener('change', () => pick(albumInput.files?.[0]));

  function paintNotice() {
    const host = root.querySelector('#cafeNotice');
    if (!host) return;
    // 목록을 아직 모를 때는 "없다" 고 말하지 않는다
    const none = Array.isArray(cafeterias) && !cafeterias.length;
    host.hidden = !none;
    host.innerHTML = none
      ? `<div class="notice">
           <b>등록된 식당이 없어요</b>
           <span>설정에서 식당 위치를 먼저 등록하면 사진의 GPS로 자동 매칭돼요.</span>
           <button class="btn btn-ghost btn-sm" id="toSettings">설정으로</button>
         </div>`
      : '';
    host.querySelector('#toSettings')?.addEventListener('click', () => go('#/settings'));
  }

  /**
   * 단말 위치를 카메라가 열리는 순간부터 잡기 시작한다. GPS 는 자리를 잡는 데 몇 초씩
   * 걸리는데, 사진을 찍는 동안 미리 해두면 고른 뒤에 그만큼 기다리지 않는다.
   * 권한을 이미 받은 경우에만 한다 — 아직이면 카메라 위에 권한 창이 겹쳐 떠서 헷갈린다.
   */
  async function warmPosition() {
    try {
      const status = await navigator.permissions?.query({ name: 'geolocation' });
      if (status?.state === 'granted') position = currentPosition();
    } catch {
      /* 권한을 조회할 수 없으면 필요해질 때 묻는다 */
    }
  }

  async function pick(file) {
    if (!file) return;

    stage.innerHTML = `<div class="loading"><span class="spin"></span>사진 읽는 중</div>`;

    // EXIF 읽기와 사진 줄이기는 서로 기다릴 이유가 없다 — 같이 돌린다
    const [{ coords: exifCoords, takenAt }, { blob, type, width, height }] = await Promise.all([
      readExif(file),
      shrink(file),
    ]);

    let coords = exifCoords;
    let source = exifCoords ? 'exif' : 'none';

    // EXIF에 GPS가 없으면 (브라우저 카메라 촬영분은 대부분 없다) 단말 위치로 대신한다
    if (!coords) {
      const device = await (position ?? currentPosition());
      if (device) {
        coords = device;
        source = 'device';
      }
    }
    position = null; // 다음 사진은 그때 위치로 다시 잡는다

    if (!cafeterias) await cafesReady; // 처음 쓰는 기기라 남겨둔 목록이 없을 때만 기다린다
    const matched = matchCafeteria(coords, cafeterias ?? []);

    draft = {
      blob,
      type,
      previewUrl: URL.createObjectURL(blob),
      takenAt: takenAt ?? new Date(),
      coords,
      source,
      cafeteriaId: matched?.cafeteria.id ?? '',
      autoCafeteriaId: matched?.cafeteria.id ?? '',
      distance: matched?.distance ?? null,
      mealType: mealTypeOf(takenAt ?? new Date()),
      originalSize: file.size,
      size: blob.size,
      width,
      height,
    };

    renderStage();
  }

  function renderStage() {
    const d = draft;

    stage.innerHTML = `
      <figure class="preview"${d.width && d.height ? ` style="--ar:${(d.width / d.height).toFixed(4)}"` : ''}>
        <img src="${d.previewUrl}" alt="선택한 학식 사진" />
      </figure>

      <dl class="facts">
        <div class="fact">
          <dt>시간</dt>
          <dd>${esc(formatDate(d.takenAt))} ${esc(formatTime(d.takenAt))}</dd>
        </div>
        <div class="fact">
          <dt>끼니</dt>
          <dd>
            <div class="seg seg-inline" id="mealSeg">
              <button type="button" data-meal="lunch" class="${d.mealType === 'lunch' ? 'is-on' : ''}">
                ${MEAL_EMOJI.lunch} 점심
              </button>
              <button type="button" data-meal="dinner" class="${d.mealType === 'dinner' ? 'is-on' : ''}">
                ${MEAL_EMOJI.dinner} 저녁
              </button>
            </div>
          </dd>
        </div>
        <div class="fact">
          <dt>용량</dt>
          <dd class="dim">
            ${esc(formatBytes(d.originalSize))} → ${esc(formatBytes(d.size))}
            ${d.size < d.originalSize ? `<b>(${Math.round((1 - d.size / d.originalSize) * 100)}% 줄임)</b>` : ''}
          </dd>
        </div>
        <div class="fact">
          <dt>위치</dt>
          <dd class="dim">
            ${esc(SOURCE_LABEL[d.source])}${
              d.distance != null ? ` · 등록 지점에서 ${Math.round(d.distance)}m` : ''
            }
          </dd>
        </div>
        <div class="fact">
          <dt>식당</dt>
          <dd>
            <select id="cafeteriaSel">
              <option value="">— 고르지 않음 —</option>
              ${(cafeterias ?? [])
                .map(
                  (c) =>
                    `<option value="${c.id}" ${c.id === d.cafeteriaId ? 'selected' : ''}>
                       ${esc(c.name)}${c.building ? ` (${esc(c.building)})` : ''}
                     </option>`,
                )
                .join('')}
            </select>
          </dd>
        </div>
      </dl>

      <button class="btn btn-primary btn-block" id="submitBtn">올리기</button>`;

    stage.querySelector('#mealSeg').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-meal]');
      if (!btn) return;
      draft.mealType = btn.dataset.meal;
      stage.querySelectorAll('#mealSeg button').forEach((b) => {
        b.classList.toggle('is-on', b.dataset.meal === draft.mealType);
      });
    });

    stage.querySelector('#cafeteriaSel').addEventListener('change', (e) => {
      draft.cafeteriaId = e.target.value;
      if (draft.cafeteriaId !== draft.autoCafeteriaId) draft.source = 'manual';
    });

    stage.querySelector('#submitBtn').addEventListener('click', submit);
  }

  async function submit() {
    const btn = stage.querySelector('#submitBtn');
    btn.disabled = true;
    btn.textContent = '올리는 중…';

    try {
      const path = await uploadPhoto(draft.blob, draft.type);
      // 기록 저장과 사진 주소 발급은 서로를 기다릴 이유가 없다 — 한 번 왕복에 같이 끝낸다
      const [meal, url] = await Promise.all([
        createMeal({
          photo_path: path,
          taken_at: draft.takenAt.toISOString(),
          meal_type: draft.mealType,
          lat: draft.coords?.lat ?? null,
          lng: draft.coords?.lng ?? null,
          gps_source: draft.coords ? draft.source : 'none',
          cafeteria_id: draft.cafeteriaId || null,
          photo_w: draft.width,
          photo_h: draft.height,
        }),
        signedUrl(path).catch(() => ''), // 못 받아도 피드가 다음에 받는다
      ]);

      const cafe = (cafeterias ?? []).find((c) => c.id === meal.cafeteria_id);
      const full = {
        ...meal,
        cafeteria: cafe ? { id: cafe.id, name: cafe.name, building: cafe.building } : null,
        rating: null,
        commentCount: 0,
        url,
      };

      // 피드를 열면 서버를 기다리지 않고 맨 위에 바로 뜨게 끼워두고,
      // 그때 크게 펼쳐질 사진도 지금 받아둔다.
      addMeal(full);
      if (url) new Image().src = url;

      done(full);
    } catch (err) {
      toast(err.message, { error: true });
      btn.disabled = false;
      btn.textContent = '올리기';
    }
  }

  function done(meal) {
    URL.revokeObjectURL(draft.previewUrl);
    draft = null;
    camInput.value = '';
    albumInput.value = '';

    stage.innerHTML = `
      <div class="notice is-ok">
        <b>올렸어요</b>
        <span>아래 버튼으로 공유하면 상대가 바로 평가 화면으로 들어와요.</span>
      </div>
      <button class="btn btn-primary btn-block" id="shareBtn">공유하기</button>
      <button class="btn btn-ghost btn-block" id="feedBtn">피드 보기</button>`;

    stage.querySelector('#shareBtn').addEventListener('click', () => shareMeal(meal));
    stage.querySelector('#feedBtn').addEventListener('click', () => go('#/'));
  }
}
