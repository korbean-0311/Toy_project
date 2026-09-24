// Supabase 클라이언트.
//
// 라이브러리가 크다 (jsDelivr 에서 모듈 9개, 합쳐서 267KB). 앱을 켤 때 이걸 다 받아서 읽을
// 때까지 화면을 붙잡아두지 않도록 필요한 순간에 불러온다. 첫 화면은 기기에 남겨둔 목록으로
// 먼저 그리고, 서버와 주고받는 건 그 뒤에 따라붙는다.
//
// 버전은 못박아둔다. `@2` 처럼 범위로 두면 jsDelivr 가 캐시를 7일짜리로 짧게 주지만,
// 정확한 버전은 1년짜리 immutable 이라 한 번 받은 뒤로는 네트워크를 타지 않는다.

import { SUPABASE_URL, SUPABASE_ANON_KEY } from '../config.js';

const LIB = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.117.1/+esm';

/** 익명 세션이 저장되는 localStorage 키. */
export const AUTH_KEY = 'hakshik.auth';

export const isConfigured = Boolean(SUPABASE_URL && SUPABASE_ANON_KEY);

let client = null;

/**
 * 클라이언트를 돌려준다. 처음 부를 때 라이브러리를 받아오고, 그 뒤로는 같은 것을 준다.
 * @returns {Promise<object>} supabase-js 의 SupabaseClient
 */
export function db() {
  client ??= import(LIB).then(
    ({ createClient }) =>
      createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
        auth: {
          // 익명 세션을 기기에 남겨둬야 다음에 PIN 없이 들어온다
          persistSession: true,
          autoRefreshToken: true,
          storageKey: AUTH_KEY,
        },
      }),
    (err) => {
      client = null; // 오프라인이라 못 받았으면 다음에 부를 때 다시 받는다
      throw err;
    },
  );
  return client;
}
