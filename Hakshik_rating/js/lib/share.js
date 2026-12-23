import { toast } from '../ui.js';

// 카톡에 링크와 같이 나가는 말. 점심/저녁은 찍은 시각으로 자동 분류된 값을 따른다.
const MESSAGE = { lunch: '자기야 맛점해❤️', dinner: '자기야 맛저~❤️❤️' };

/** 이 기록의 평가 화면으로 바로 가는 링크. */
export function rateLink(mealId) {
  const { origin, pathname } = location;
  return `${origin}${pathname}#/rate/${mealId}`;
}

/**
 * OS 공유 시트를 띄운다. 목록에서 카톡을 고르면 링크가 그대로 넘어간다.
 * 공유 시트를 못 쓰는 환경이면 링크를 클립보드에 복사한다.
 */
export async function shareMeal(meal) {
  const url = rateLink(meal.id);
  const text = MESSAGE[meal.meal_type];

  if (navigator.share) {
    try {
      await navigator.share({ text, url });
      return;
    } catch (err) {
      if (err.name === 'AbortError') return; // 사용자가 취소
    }
  }

  try {
    await navigator.clipboard.writeText(`${text}\n${url}`);
    toast('링크를 복사했어요. 카톡에 붙여넣기 하세요');
  } catch {
    prompt('이 링크를 카톡에 붙여넣으세요', url);
  }
}
