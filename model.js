// =============================================================
//  효모 발효 예측 모델
//  Google Colab "효모_발효_최종_예측프로그램_v2.ipynb"와 같은 방법:
//   1) 5분 구간마다 기울기 = (뒤 값 − 앞 값) ÷ 5  (mL/분)
//   2) 이웃한 두 구간의 기울기 차이(기울기 증가량)의 평균을 구한다
//      (가정: 기울기는 줄지 않는다 → 평균이 음수면 0으로 본다)
//   3) 40분 이후: 다음 기울기 = 앞 기울기 + 평균 증가량,
//      다음 값 = 앞 값 + 다음 기울기 × 5  → 45, 50, 55, 60분
//   4) 실험하지 않은 농도는 같은 시간에서 양옆 농도 값을 비율로 섞는다
//  - 실험값: 퀴네 발효관 사진 판독값 (단위 mL, 1회 실험)
//  - null  : 사진에서 0.2 mL(눈금 한 칸) 미만이라 숫자로 읽지 못한 칸
// =============================================================

const TIMES = [0, 5, 10, 15, 20, 25, 30, 35, 40];   // 실험한 시간
const LAST_MEASURED = 40;
const MAX_MINUTE = 60;                               // 예측하는 가장 늦은 시간
const STEP_TIMES = [];                               // 0, 5, ..., 60 (입력할 수 있는 시간)
for (let t = 0; t <= MAX_MINUTE; t += 5) STEP_TIMES.push(t);

// 왼쪽은 설탕 농도(질량 %), 오른쪽은 시간별 누적 기체 부피 증가량(mL)
const READINGS = {
  0:  [0, 0, 0, 0, 0, 0, 0, 0, 0],
  10: [0, null, null, null, 0.2, 0.4, 0.5, 0.6, 0.7],
  20: [0, null, null, 0.3, 0.6, 1.1, 1.6, 2.3, 3.2],
  30: [0, null, 0.2, 0.2, 0.4, 0.8, 1.4, 1.9, 2.6],
};
const MEASURED_SUGARS = [0, 10, 20, 30];

// 두 점 사이를 비율로 나눈 값
function between(target, x1, x2, y1, y2) {
  const progress = (target - x1) / (x2 - x1);
  return y1 + progress * (y2 - y1);
}

// 1)·2) 5분 구간 기울기와 기울기 증가량의 평균
function slopeInfo(values, lastMinute = LAST_MEASURED) {
  const segments = [];
  for (let i = 1; i < TIMES.length; i++) {
    if (TIMES[i] > lastMinute) break;
    const before = values[i - 1], after = values[i];
    if (before === null || after === null) continue;   // 숫자가 없는 칸이 끼면 건너뜀
    segments.push({ t1: TIMES[i - 1], t2: TIMES[i], slope: (after - before) / 5 });
  }
  const changes = [];
  for (let k = 0; k < segments.length - 1; k++) {
    if (segments[k].t2 === segments[k + 1].t1) changes.push(segments[k + 1].slope - segments[k].slope);
  }
  const average = changes.length ? changes.reduce((a, b) => a + b, 0) / changes.length : 0;
  const used = average < 0 ? 0 : average;               // 가정: 기울기는 줄지 않는다
  return { segments, changes, average, used };
}

// 3) 0~60분, 5분 단위 표 (lastMinute까지는 실험값, 그 뒤는 예측값)
function makeTable(values, lastMinute = LAST_MEASURED) {
  const info = slopeInfo(values, lastMinute);
  const table = {};
  TIMES.forEach((t, i) => { if (t <= lastMinute) table[t] = values[i]; });
  let volume = values[TIMES.indexOf(lastMinute)];
  let slope = info.segments[info.segments.length - 1].slope;
  const steps = [];
  for (let t = lastMinute + 5; t <= MAX_MINUTE; t += 5) {
    slope = slope + info.used;
    const before = volume;
    volume = volume + slope * 5;
    table[t] = volume;
    steps.push({ t1: t - 5, t2: t, slope, before, after: volume });
  }
  return { table, info, steps };
}

const MODELS = {};
MEASURED_SUGARS.forEach((c) => { MODELS[c] = makeTable(READINGS[c]); });

// 꺾은선 그래프 위의 값 (숫자로 읽힌 5분 점들을 직선으로 이음, 숫자 없는 칸은 건너뜀)
// 애니메이션처럼 5분 사이 시간이 필요할 때 쓴다.
function lineValue(c, t) {
  const tbl = MODELS[c].table;
  let leftT = 0, leftV = tbl[0];
  for (const st of STEP_TIMES) {
    const v = tbl[st];
    if (v === null) continue;
    if (t === st) return v;
    if (t < st) return between(t, leftT, st, leftV, v);
    leftT = st; leftV = v;
  }
  return leftV;
}

function graphValue(sugar, t) {
  t = Math.min(Math.max(t, 0), MAX_MINUTE);
  if (sugar in MODELS) return lineValue(sugar, t);
  const [low, high] = sugar < 20 ? [10, 20] : [20, 30];
  return between(sugar, low, high, lineValue(low, t), lineValue(high, t));
}

// 입력이 예측 범위 안인지 (농도 0% 또는 10~30%, 시간 0~60분 5분 단위)
function inRange(sugar, minute) {
  return minute >= 0 && minute <= MAX_MINUTE && minute % 5 === 0 &&
    (sugar === 0 || (sugar >= 10 && sugar <= 30));
}

// 한 농도(0·10·20·30%)의 값과 그 값이 어떤 종류인지
function oneSugar(c, minute) {
  const raw = MODELS[c].table[minute];
  let kind;
  if (minute > LAST_MEASURED) kind = 'future';        // 실험하지 않은 시간 (예측)
  else if (raw === null) kind = 'below';              // 기록은 0.2 mL 미만 (그래프 선으로 추정)
  else kind = 'measured';                             // 사진 판독값 그대로
  return { c, minute, value: lineValue(c, minute), kind, raw };
}

// 메인 계산: V = f(C, t)
function predict(sugar, minute) {
  if (!inRange(sugar, minute)) return null;
  if (sugar in MODELS) {
    const d = oneSugar(sugar, minute);
    return { value: d.value, kind: d.kind, sugar, minute, detail: d };
  }
  const [low, high] = sugar < 20 ? [10, 20] : [20, 30];
  const lowD = oneSugar(low, minute), highD = oneSugar(high, minute);
  const value = between(sugar, low, high, lowD.value, highD.value);
  return { value, kind: minute > LAST_MEASURED ? 'sugar-future' : 'sugar', sugar, minute, low, high, lowD, highD };
}

// 화면 크기 기준: 이 프로그램에서 가장 크게 늘어나는 값 (20%, 60분 예측)
const MAX_SCALE = Math.max(...MEASURED_SUGARS.map((c) => MODELS[c].table[MAX_MINUTE]));

// 브라우저와 Node(검증용) 양쪽에서 쓰기
if (typeof module !== 'undefined') {
  module.exports = { TIMES, STEP_TIMES, READINGS, MEASURED_SUGARS, LAST_MEASURED, MAX_MINUTE, MAX_SCALE, MODELS,
    between, slopeInfo, makeTable, lineValue, graphValue, predict, inRange };
}
