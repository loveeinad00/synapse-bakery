// =============================================================
//  효모 발효 예측 모델 (Google Colab "효모_발효_예측.ipynb"를 그대로 옮긴 것)
//  - 실험값: 퀴네 발효관 사진 판독값 (단위 mL, 1회 실험)
//  - null  : 사진에서 0.2 mL(눈금 한 칸) 미만이라 숫자로 읽지 못한 칸
// =============================================================

const TIMES = [0, 5, 10, 15, 20, 25, 30, 35, 40];

// 왼쪽은 설탕 농도(질량 %), 오른쪽은 시간별 누적 기체 부피 증가량(mL)
const READINGS = {
  0:  [0, 0, 0, 0, 0, 0, 0, 0, 0],
  10: [0, null, null, null, 0.2, 0.4, 0.5, 0.6, 0.7],
  20: [0, null, null, 0.3, 0.6, 1.1, 1.6, 2.3, 3.2],
  30: [0, null, 0.2, 0.2, 0.4, 0.8, 1.4, 1.9, 2.6],
};

const MEASURED_SUGARS = [0, 10, 20, 30];
const MAX_RECORDED = 3.2; // 실험에서 가장 크게 늘어난 값 (20%, 40분)

// Colab의 between(): 두 점 사이를 비례로 나눈 값
function between(target, x1, x2, y1, y2) {
  const progress = (target - x1) / (x2 - x1);
  return y1 + progress * (y2 - y1);
}

// Colab의 at_time(): 한 농도에서 원하는 시간의 부피 (구간별 직선)
// 계산에 쓴 앞뒤 점도 함께 돌려줘서 화면에 계산 과정을 보여 준다.
function atTimeDetail(minute, values) {
  let leftTime = 0;
  let leftVolume = values[0];
  for (let i = 0; i < TIMES.length; i++) {
    const time = TIMES[i];
    const volume = values[i];
    if (volume === null) continue; // <0.2 mL로 기록된 칸은 건너뛴다.
    if (minute === time) return { value: volume, exact: true, t1: time, t2: time, v1: volume, v2: volume };
    if (minute < time) {
      return {
        value: between(minute, leftTime, time, leftVolume, volume),
        exact: false, t1: leftTime, t2: time, v1: leftVolume, v2: volume,
      };
    }
    leftTime = time;
    leftVolume = volume;
  }
  return null; // 40분을 넘으면 계산하지 않음
}

function atTime(minute, values) {
  const d = atTimeDetail(minute, values);
  return d ? d.value : null;
}

// 입력이 예측 범위 안인지 (Colab과 같은 조건)
function inRange(sugar, minute) {
  return minute >= 0 && minute <= 40 && (sugar === 0 || (sugar >= 10 && sugar <= 30));
}

// Colab의 메인 계산: V = f(C, t)
function predict(sugar, minute) {
  if (!inRange(sugar, minute)) return null;

  if (sugar in READINGS) {
    const d = atTimeDetail(minute, READINGS[sugar]);
    const idx = TIMES.indexOf(minute);
    const raw = idx >= 0 ? READINGS[sugar][idx] : undefined;
    let kind;
    if (raw !== undefined && raw !== null) kind = 'measured';      // 사진 판독값 그대로
    else if (raw === null) kind = 'below';                           // 기록은 <0.2 mL
    else kind = 'time';                                              // 시간 사이 추정
    return { value: d.value, kind, sugar, minute, low: null, high: null, timeDetail: d };
  }

  const [low, high] = sugar < 20 ? [10, 20] : [20, 30];
  const lowD = atTimeDetail(minute, READINGS[low]);
  const highD = atTimeDetail(minute, READINGS[high]);
  const value = between(sugar, low, high, lowD.value, highD.value);
  return { value, kind: 'sugar', sugar, minute, low, high, lowD, highD };
}

// 발효 속도(mL/분): 기포가 얼마나 자주 올라올지 정하는 데만 사용 (화면 연출용)
function rateAt(sugar, minute) {
  const a = Math.max(0, minute - 1), b = Math.min(40, minute + 1);
  if (b <= a) return 0;
  const pa = predict(sugar, a), pb = predict(sugar, b);
  if (!pa || !pb) return 0;
  return Math.max(0, (pb.value - pa.value) / (b - a));
}

// 브라우저와 Node(검증용) 양쪽에서 쓰기
if (typeof module !== 'undefined') {
  module.exports = { TIMES, READINGS, MEASURED_SUGARS, MAX_RECORDED, between, atTime, atTimeDetail, predict, rateAt, inRange };
}
