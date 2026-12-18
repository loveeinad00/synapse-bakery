// =============================================================
//  효모 빵 공방 - 화면과 애니메이션
//  예측 계산은 model.js(Colab에서 옮긴 코드)에서 하고,
//  이 파일은 그 값을 반죽 그림·그래프·설명으로 바꿔 보여 준다.
// =============================================================

// ---------- 화면 요소 ----------
const $ = (id) => document.getElementById(id);
const canvas = $('stage');
const ctx = canvas.getContext('2d');
const sugarInput = $('sugar');
const minuteInput = $('minute');

// ---------- 상태 ----------
const state = {
  sugar: 20,
  minute: 30,
  phase: 'idle',       // idle → fermenting → proofed
  simTime: 0,          // 애니메이션 속 발효 시간(분)
  rise: 0,             // 화면에 보이는 부푼 정도 (0~1)
  pops: 0,
  emitted: 0,          // 지금까지 올라온 기포 수
  sound: true,
};

const FERMENT_SECONDS_FOR_40MIN = 6;   // 40분 발효를 6초 타임랩스로
const MAX_ANIMATION_SECONDS = 10;      // 긴 발효(예: 120분)도 10초 안에 끝나게 빠르게 돌린다
const RISE_K = 4;                       // 반죽 높이 = V ÷ (V + 4): 기체가 많을수록 높아지지만 화면 밖으로 나가지 않게 점점 덜 커짐
const BUBBLE_ML = 0.05;       // 기포 1개 = 기체 0.05 mL (기포 수가 누적 발생량에 정확히 비례)
const MAX_ON_SCREEN = 24;     // 화면에 동시에 보이는 기포 수 (넘으면 오래된 것부터 저절로 터짐, 개수는 그대로 셈)

try { state.sound = localStorage.getItem('yeast-sound') !== 'off'; } catch (e) { /* 저장소를 못 쓰면 기본값 */ }

// ---------- 화면 크기 ----------
let W = 0, H = 0, DPR = 1;
function resize() {
  const rect = canvas.getBoundingClientRect();
  DPR = Math.min(window.devicePixelRatio || 1, 2);
  W = rect.width; H = rect.height;
  canvas.width = Math.round(W * DPR);
  canvas.height = Math.round(H * DPR);
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
}
window.addEventListener('resize', resize);

// ---------- 유틸 ----------
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, t) => a + (b - a) * t;
const rand = (a, b) => a + Math.random() * (b - a);
// 반올림(사사오입). 컴퓨터 계산의 아주 작은 오차가 반올림에 영향을 주지 않게 1e-9를 더한다 (Colab과 같은 방식)
const fmt1 = (v) => (Math.floor(v * 10 + 0.5 + 1e-9) / 10).toFixed(1);
const fmt2 = (v) => (Math.floor(v * 100 + 0.5 + 1e-9) / 100).toFixed(2);
// 실험값은 소수 첫째 자리, 계산·예측값은 소수 둘째 자리까지
const valueText = (p) => (p.kind === 'measured' ? `${fmt1(p.value)} mL` : `약 ${fmt2(p.value)} mL`);
function mixColor(c1, c2, t) {
  const a = c1.match(/\w\w/g).map((h) => parseInt(h, 16));
  const b = c2.match(/\w\w/g).map((h) => parseInt(h, 16));
  return `rgb(${a.map((v, i) => Math.round(lerp(v, b[i], t))).join(',')})`;
}

// =============================================================
//  소리 (Web Audio로 직접 만든 '톡' 소리 - 파일 필요 없음)
// =============================================================
let audio = null;
function ensureAudio() {
  if (!audio) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (AC) audio = new AC();
  }
  if (audio && audio.state === 'suspended') audio.resume();
}
function playPop(pitch = 1, volume = 0.25) {
  if (!state.sound || !audio) return;
  const t = audio.currentTime;
  const osc = audio.createOscillator();
  const gain = audio.createGain();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(700 * pitch, t);
  osc.frequency.exponentialRampToValueAtTime(140 * pitch, t + 0.09);
  gain.gain.setValueAtTime(volume, t);
  gain.gain.exponentialRampToValueAtTime(0.001, t + 0.12);
  osc.connect(gain).connect(audio.destination);
  osc.start(t);
  osc.stop(t + 0.13);
}
function playSquish() {
  if (!state.sound || !audio) return;
  const t = audio.currentTime;
  const osc = audio.createOscillator();
  const gain = audio.createGain();
  osc.type = 'triangle';
  osc.frequency.setValueAtTime(180, t);
  osc.frequency.exponentialRampToValueAtTime(90, t + 0.18);
  gain.gain.setValueAtTime(0.12, t);
  gain.gain.exponentialRampToValueAtTime(0.001, t + 0.2);
  osc.connect(gain).connect(audio.destination);
  osc.start(t);
  osc.stop(t + 0.21);
}
function vibrate(ms) { if (navigator.vibrate) { try { navigator.vibrate(ms); } catch (e) { /* 무시 */ } } }

// =============================================================
//  반죽 표면 스프링 (누르면 들어가고, 놓으면 출렁이며 돌아옴)
// =============================================================
const N = 64;
const springOffset = new Float32Array(N); // +면 아래로 눌림
const springVel = new Float32Array(N);
const press = { active: false, x: 0, depth: 0 };

function updateSprings(dt) {
  const k = 55, damping = 3.2 + (1 - state.rise) * 3, couple = 240;
  const steps = 2, h = dt / steps;
  const g = geom();
  for (let s = 0; s < steps; s++) {
    for (let i = 0; i < N; i++) {
      const left = i > 0 ? springOffset[i - 1] : 0;
      const right = i < N - 1 ? springOffset[i + 1] : 0;
      let a = -k * springOffset[i] - damping * springVel[i] + couple * (left + right - 2 * springOffset[i]);
      if (press.active) {
        const x = g.cx + g.doughHW * ((i / (N - 1)) * 2 - 1);
        const w = Math.exp(-((x - press.x) ** 2) / (2 * 30 * 30));
        if (w > 0.02) a += 900 * (press.depth * w - springOffset[i]) * w;
      }
      springVel[i] += a * h;
    }
    for (let i = 0; i < N; i++) {
      springOffset[i] += springVel[i] * h;
      // 양 끝(그릇 가장자리)은 고정
      if (i === 0 || i === N - 1) { springOffset[i] = 0; springVel[i] = 0; }
    }
  }
}
function kickSprings(x, strength) {
  const g = geom();
  for (let i = 0; i < N; i++) {
    const px = g.cx + g.doughHW * ((i / (N - 1)) * 2 - 1);
    const w = Math.exp(-((px - x) ** 2) / (2 * 22 * 22));
    springVel[i] += strength * w;
  }
}

// =============================================================
//  장면 크기 계산
// =============================================================
function geom() {
  const cx = W / 2;
  const rimY = H * 0.66;
  const bw = Math.min(W * 0.36, 210);          // 그릇 입구 반폭
  const bd = H * 0.17;                          // 그릇 깊이
  const ry = bw * 0.17;                         // 입구 타원 세로 반지름
  const doughHW = bw * (0.9 + 0.12 * state.rise);
  const domeH = Math.max(H * 0.06, ry * 1.5) + state.rise * H * 0.29; // 반죽이 그릇 위로 솟은 높이
  return { cx, rimY, bw, bd, ry, doughHW, domeH, tableY: rimY + bd };
}

function profile(u) { // u: -1~1, 반죽 윗면 모양
  const base = Math.pow(Math.max(0, 1 - u * u), 0.55);
  return base * (1 + 0.035 * Math.sin(u * 3.1 + 0.7) * state.rise);
}

// 반죽 윗면 점들 (화면 좌표)
function contourPoints(g) {
  const pts = [];
  for (let i = 0; i < N; i++) {
    const u = (i / (N - 1)) * 2 - 1;
    const x = g.cx + g.doughHW * u;
    const y = g.rimY - g.domeH * profile(u) + springOffset[i];
    pts.push([x, y]);
  }
  return pts;
}
function contourYAt(x, pts) {
  if (x <= pts[0][0]) return pts[0][1];
  if (x >= pts[N - 1][0]) return pts[N - 1][1];
  const step = pts[1][0] - pts[0][0];
  const i = Math.floor((x - pts[0][0]) / step);
  const t = (x - pts[i][0]) / step;
  return lerp(pts[i][1], pts[Math.min(N - 1, i + 1)][1], t);
}

// =============================================================
//  기포, 파편, 글자 효과
// =============================================================
let bubbles = [];     // 표면으로 올라온 기포
let particles = [];   // 터질 때 튀는 조각
let floaters = [];    // '톡!' 같은 글자

// 반죽 속 작은 기공 (부풀수록 많이, 크게 보임)
const pores = Array.from({ length: 46 }, () => ({
  u: rand(-0.82, 0.82), v: rand(0.12, 0.95), r: rand(1.2, 4.2), drift: rand(0.01, 0.04),
}));

function spawnBubble() {
  // 기포 하나는 같은 양(0.05 mL)의 기체를 뜻하므로 크기도 모두 같게 그린다.
  const size = 9 * Math.min(1.15, W / 380 + 0.2);
  bubbles.push({ u: rand(-0.78, 0.78), r: 0, max: size, age: 0, wobble: rand(0, Math.PI * 2) });
}

function popBubble(b, byUser, g, pts) {
  const x = g.cx + g.doughHW * b.u;
  const y = contourYAt(x, pts) - b.r * 0.45;
  const count = byUser ? 12 : 6;
  for (let i = 0; i < count; i++) {
    const ang = rand(0, Math.PI * 2);
    const sp = rand(40, byUser ? 150 : 80);
    particles.push({ x, y, vx: Math.cos(ang) * sp, vy: Math.sin(ang) * sp - 40, life: rand(0.35, 0.6), age: 0, r: rand(1.2, 2.8) });
  }
  if (byUser) {
    floaters.push({ x, y: y - 10, text: ['톡!', '뽁!', '퐁!'][Math.floor(Math.random() * 3)], age: 0 });
    playPop(rand(0.85, 1.25) * (1.2 - b.max / 40), 0.28);
    vibrate(8);
    kickSprings(x, 90);
    state.pops++;
    const el = $('popCount');
    el.hidden = false;
    el.textContent = `터뜨린 기포 ${state.pops}개`;
  } else {
    playPop(1.5, 0.05);
    kickSprings(x, 30);
  }
  bubbles = bubbles.filter((o) => o !== b);
}

// =============================================================
//  입력 (반죽 누르기 / 기포 터뜨리기)
// =============================================================
function localPoint(e) {
  const r = canvas.getBoundingClientRect();
  return [e.clientX - r.left, e.clientY - r.top];
}

canvas.addEventListener('pointerdown', (e) => {
  ensureAudio();
  const [x, y] = localPoint(e);
  const g = geom();


  const pts = contourPoints(g);
  // 1) 기포를 눌렀나? (손가락 크기를 생각해 판정 범위를 넉넉히)
  let hit = null, best = Infinity;
  for (const b of bubbles) {
    const bx = g.cx + g.doughHW * b.u;
    const by = contourYAt(bx, pts) - b.r * 0.45;
    const d = Math.hypot(bx - x, by - y);
    if (d < b.r + 14 && d < best) { best = d; hit = b; }
  }
  if (hit) { popBubble(hit, true, g, pts); return; }

  // 2) 반죽을 눌렀나?
  if (Math.abs(x - g.cx) < g.doughHW && y > contourYAt(x, pts) - 18 && y < g.tableY) {
    press.active = true;
    press.x = x;
    press.depth = 20 + state.rise * 22;
    canvas.setPointerCapture(e.pointerId);
    playSquish();
    vibrate(5);
    setHint('꾹! 손을 떼면 반죽이 출렁이며 돌아와요');
  }
});
canvas.addEventListener('pointermove', (e) => {
  if (!press.active) return;
  const [x] = localPoint(e);
  press.x = x;
});
const release = () => {
  if (!press.active) return;
  press.active = false;
  updateHint();
};
canvas.addEventListener('pointerup', release);
canvas.addEventListener('pointercancel', release);

// =============================================================
//  그리기: 배경
// =============================================================
function drawRoom(g) {
  const wall = ctx.createLinearGradient(0, 0, 0, g.tableY);
  wall.addColorStop(0, '#fdf3e6');
  wall.addColorStop(1, '#f7e3cb');
  ctx.fillStyle = wall;
  ctx.fillRect(0, 0, W, g.tableY);

  // 타일 무늬
  ctx.strokeStyle = 'rgba(200, 160, 120, 0.12)';
  ctx.lineWidth = 1;
  const s = 34;
  for (let x = (W / 2) % s; x < W; x += s) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, g.tableY); ctx.stroke(); }
  for (let y = s; y < g.tableY; y += s) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke(); }

  // 나무 테이블
  const wood = ctx.createLinearGradient(0, g.tableY, 0, H);
  wood.addColorStop(0, '#c98b55');
  wood.addColorStop(1, '#a8693a');
  ctx.fillStyle = wood;
  ctx.fillRect(0, g.tableY, W, H - g.tableY);
  ctx.fillStyle = 'rgba(255,255,255,0.18)';
  ctx.fillRect(0, g.tableY, W, 3);
  ctx.strokeStyle = 'rgba(90, 50, 20, 0.18)';
  for (let i = 1; i < 4; i++) {
    const y = g.tableY + (H - g.tableY) * (i / 4);
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
  }
}

// =============================================================
//  그리기: 그릇과 반죽
// =============================================================
function doughPath(g, pts) {
  const p = new Path2D();
  p.moveTo(pts[0][0], g.rimY + 2);
  // 부드러운 곡선으로 윗면 연결
  for (let i = 0; i < N - 1; i++) {
    const mx = (pts[i][0] + pts[i + 1][0]) / 2;
    const my = (pts[i][1] + pts[i + 1][1]) / 2;
    p.quadraticCurveTo(pts[i][0], pts[i][1], mx, my);
  }
  p.lineTo(pts[N - 1][0], g.rimY + 2);
  p.lineTo(g.cx + g.bw * 0.8, g.rimY + g.ry);
  p.lineTo(g.cx + g.bw * 0.5, g.rimY + g.bd * 0.7);
  p.lineTo(g.cx - g.bw * 0.5, g.rimY + g.bd * 0.7);
  p.lineTo(g.cx - g.bw * 0.8, g.rimY + g.ry);
  p.closePath();
  return p;
}

function drawBowlBack(g) {
  // 그림자
  ctx.fillStyle = 'rgba(70, 35, 10, 0.22)';
  ctx.beginPath();
  ctx.ellipse(g.cx, g.tableY + 2, g.bw * 0.78, g.ry * 0.7, 0, 0, Math.PI * 2);
  ctx.fill();
  // 그릇 안쪽
  const inner = ctx.createLinearGradient(0, g.rimY - g.ry, 0, g.rimY + g.ry);
  inner.addColorStop(0, '#5f8799');
  inner.addColorStop(1, '#7fa6b8');
  ctx.fillStyle = inner;
  ctx.beginPath();
  ctx.ellipse(g.cx, g.rimY, g.bw, g.ry, 0, 0, Math.PI * 2);
  ctx.fill();
}

function drawBowlFront(g) {
  const p = new Path2D();
  p.moveTo(g.cx - g.bw, g.rimY);
  p.bezierCurveTo(g.cx - g.bw * 0.98, g.rimY + g.bd * 0.85, g.cx - g.bw * 0.75, g.tableY, g.cx - g.bw * 0.58, g.tableY);
  p.lineTo(g.cx + g.bw * 0.58, g.tableY);
  p.bezierCurveTo(g.cx + g.bw * 0.75, g.tableY, g.cx + g.bw * 0.98, g.rimY + g.bd * 0.85, g.cx + g.bw, g.rimY);
  p.ellipse(g.cx, g.rimY, g.bw, g.ry, 0, 0, Math.PI, false);
  p.closePath();
  const body = ctx.createLinearGradient(g.cx - g.bw, 0, g.cx + g.bw, 0);
  body.addColorStop(0, '#7ea3b5');
  body.addColorStop(0.35, '#a9c8d6');
  body.addColorStop(1, '#6a90a3');
  ctx.fillStyle = body;
  ctx.fill(p);
  // 입구 테두리
  ctx.strokeStyle = '#d8eaf1';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.ellipse(g.cx, g.rimY, g.bw - 1, g.ry - 1, 0, 0.05, Math.PI - 0.05, false);
  ctx.stroke();
  // 무늬 띠
  ctx.strokeStyle = 'rgba(255,255,255,0.35)';
  ctx.lineWidth = 2;
  ctx.setLineDash([3, 7]);
  ctx.beginPath();
  ctx.ellipse(g.cx, g.rimY + g.bd * 0.42, g.bw * 0.9, g.ry * 0.9, 0, 0.15, Math.PI - 0.15, false);
  ctx.stroke();
  ctx.setLineDash([]);
}

function drawDough(g, pts, time) {
  const path = doughPath(g, pts);
  const top = g.rimY - g.domeH;
  const fill = ctx.createRadialGradient(g.cx - g.doughHW * 0.25, top + g.domeH * 0.25, 4, g.cx, g.rimY, g.doughHW * 1.2);
  fill.addColorStop(0, '#fff6e2');
  fill.addColorStop(0.55, '#f6dfb6');
  fill.addColorStop(1, '#e5c18e');
  ctx.fillStyle = fill;
  ctx.fill(path);

  // 반죽 속 기공
  ctx.save();
  ctx.clip(path);
  const shown = Math.round(pores.length * clamp(state.rise * 1.2, 0, 1));
  for (let i = 0; i < shown; i++) {
    const p = pores[i];
    const x = g.cx + g.doughHW * p.u;
    const surf = contourYAt(x, pts);
    const v = (p.v - time * p.drift) % 1;
    const vv = v < 0 ? v + 1 : v;
    const y = surf + 6 + vv * (g.rimY + g.ry - surf);
    const r = p.r * (0.5 + state.rise);
    ctx.fillStyle = 'rgba(255, 250, 238, 0.75)';
    ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = 'rgba(190, 140, 80, 0.35)';
    ctx.lineWidth = 1;
    ctx.stroke();
  }
  ctx.restore();

  // 윤곽과 광택
  ctx.strokeStyle = 'rgba(180, 125, 65, 0.45)';
  ctx.lineWidth = 2;
  ctx.stroke(path);
  ctx.fillStyle = 'rgba(255,255,255,0.45)';
  ctx.beginPath();
  ctx.ellipse(g.cx - g.doughHW * 0.32, top + g.domeH * 0.28 + 4, g.doughHW * 0.16, Math.max(3, g.domeH * 0.08), -0.35, 0, Math.PI * 2);
  ctx.fill();
}

function drawFinger(g, pts) {
  const y = contourYAt(press.x, pts);
  ctx.fillStyle = 'rgba(120, 70, 30, 0.16)';
  ctx.beginPath(); ctx.ellipse(press.x, y + 4, 16, 6, 0, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = 'rgba(255, 210, 180, 0.55)';
  ctx.strokeStyle = 'rgba(160, 90, 50, 0.5)';
  ctx.lineWidth = 2;
  ctx.beginPath(); ctx.arc(press.x, y - 13, 13, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
}

function drawBubbles(g, pts) {
  for (const b of bubbles) {
    const x = g.cx + g.doughHW * b.u;
    const y = contourYAt(x, pts) - b.r * 0.45;
    const r = b.r * (1 + 0.05 * Math.sin(b.wobble));
    if (r < 0.5) continue;
    const grad = ctx.createRadialGradient(x - r * 0.35, y - r * 0.4, r * 0.1, x, y, r);
    grad.addColorStop(0, 'rgba(255,255,255,0.95)');
    grad.addColorStop(0.6, 'rgba(255,246,228,0.55)');
    grad.addColorStop(1, 'rgba(230,195,145,0.65)');
    ctx.fillStyle = grad;
    ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = 'rgba(170, 115, 60, 0.55)';
    ctx.lineWidth = 1.3;
    ctx.stroke();
    ctx.fillStyle = 'rgba(255,255,255,0.95)';
    ctx.beginPath(); ctx.arc(x - r * 0.38, y - r * 0.38, Math.max(1, r * 0.18), 0, Math.PI * 2); ctx.fill();
  }
}

function drawEffects(dt) {
  for (const p of particles) {
    p.age += dt; p.x += p.vx * dt; p.y += p.vy * dt; p.vy += 420 * dt;
    const a = 1 - p.age / p.life;
    ctx.fillStyle = `rgba(255, 248, 232, ${a})`;
    ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2); ctx.fill();
  }
  particles = particles.filter((p) => p.age < p.life);

  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  for (const f of floaters) {
    f.age += dt;
    const a = 1 - f.age / 0.8;
    ctx.font = `400 ${18 + f.age * 10}px Jua, sans-serif`;
    ctx.fillStyle = `rgba(200, 90, 30, ${a})`;
    ctx.fillText(f.text, f.x, f.y - f.age * 40);
  }
  floaters = floaters.filter((f) => f.age < 0.8);
}

// =============================================================
//  애니메이션 반복
// =============================================================
let last = performance.now();
function frame(now) {
  const dt = Math.min(0.033, (now - last) / 1000);
  last = now;
  const time = now / 1000;
  if (W === 0) resize();

  // --- 발효 진행 ---
  if (state.phase === 'fermenting') {
    state.simTime += dt * Math.max(40 / FERMENT_SECONDS_FOR_40MIN, state.minute / MAX_ANIMATION_SECONDS);
    if (state.simTime >= state.minute) {
      state.simTime = state.minute;
      setPhase('proofed');
    }
    updateHud();
  }

  // --- 부푼 정도: 예측값을 향해 부드럽게 ---
  {
    const gas = graphValue(state.sugar, state.simTime);
    const target = gas / (gas + RISE_K);
    state.rise += (target - state.rise) * Math.min(1, dt * 6);
  }

  const g = geom();
  updateSprings(dt);
  const pts = contourPoints(g);

  // --- 기포 생성: 누적 기체량이 0.05 mL 늘 때마다 기포 1개 ---
  //     기포 수 = floor(예측 누적 기체량 ÷ 0.05) 이므로 발생량에 비례한다.
  //     발효가 끝나면(proofed) 기체가 더 늘지 않으므로 새 기포도 생기지 않는다.
  if (state.phase === 'fermenting' || state.phase === 'proofed') {
    const v = graphValue(state.sugar, state.simTime);
    const target = Math.floor(v / BUBBLE_ML + 1e-6);
    let added = false;
    while (state.emitted < target) { state.emitted++; spawnBubble(); added = true; }
    if (added) updateHud();
  }
  for (const b of bubbles) {
    b.age += dt;
    b.wobble += dt * 4;
    b.r = b.max * clamp(b.age / 0.6, 0, 1);
  }
  // 화면이 기포로 꽉 차면 가장 오래된 기포부터 저절로 터진다 (올라온 개수 집계에는 영향 없음)
  while (bubbles.length > MAX_ON_SCREEN) popBubble(bubbles[0], false, g, pts);

  // --- 그리기 ---
  ctx.clearRect(0, 0, W, H);
  drawRoom(g);
  drawBowlBack(g);
  drawDough(g, pts, time);
  drawBowlFront(g);
  drawBubbles(g, pts);
  if (press.active) drawFinger(g, pts);
  drawEffects(dt);

  requestAnimationFrame(frame);
}

// =============================================================
//  단계 전환과 버튼
// =============================================================
function setPhase(phase) {
  state.phase = phase;
  const btnF = $('btnFerment');
  const steps = document.querySelectorAll('#steps li');
  const stepNo = { idle: 1, fermenting: 2, proofed: 3 }[phase];
  steps.forEach((li) => {
    const n = Number(li.dataset.step);
    li.classList.toggle('on', n === stepNo);
    li.classList.toggle('done', n < stepNo || (phase === 'proofed' && n === 3));
  });

  btnF.disabled = phase === 'fermenting';
  btnF.textContent = { idle: '발효 시작', fermenting: '발효 중…', proofed: '다시 발효' }[phase];

  $('popCount').hidden = state.pops === 0;
  if (phase === 'proofed') { playPop(1.6, 0.12); showResult(); }
  if (phase === 'idle') { $('resultCard').hidden = true; }
  updateHint();
  updateHud();
}

function resetDough() {
  state.simTime = 0;
  state.emitted = 0;
  bubbles = []; particles = []; floaters = [];
  springOffset.fill(0); springVel.fill(0);
  setPhase('idle');
}

$('btnFerment').addEventListener('click', () => {
  ensureAudio();
  resetDough();
  setPhase('fermenting');
  if (state.minute === 0) setPhase('proofed');
});
$('btnReset').addEventListener('click', () => {
  state.pops = 0;
  $('popCount').hidden = true;
  resetDough();
});
$('sound').addEventListener('click', () => {
  state.sound = !state.sound;
  ensureAudio();
  try { localStorage.setItem('yeast-sound', state.sound ? 'on' : 'off'); } catch (e) { /* 무시 */ }
  renderSoundButton();
});
function renderSoundButton() {
  $('sound').textContent = state.sound ? '🔊' : '🔇';
  $('sound').setAttribute('aria-label', state.sound ? '소리 끄기' : '소리 켜기');
}

let hintOverride = 0;
function setHint(text) {
  $('hint').textContent = text;
  hintOverride = performance.now() + 1500;
}
function updateHint() {
  if (performance.now() < hintOverride && press.active) return;
  const msg = {
    idle: '반죽을 눌러 보고, ‘발효 시작’을 눌러 부풀려 보세요',
    fermenting: state.sugar === 0 ? '설탕이 없는 대조군… 기체가 거의 생기지 않아요' : '기체 0.05 mL마다 기포 1개! 톡 눌러서 터뜨려 보세요',
    proofed: state.sugar === 0 ? '대조군 실험에서는 40분 동안 눈에 띄는 변화가 없었어요' : '발효 완료! 반죽을 누르고 기포를 터뜨려 보세요',
  }[state.phase];
  $('hint').textContent = msg;
}

function updateHud() {
  const t = state.simTime;
  $('clock').textContent = `발효 ${Math.floor(t)}분`;
  $('gas').textContent = `기체 +${fmt1(graphValue(state.sugar, t))} mL`;
  $('bubbleCount').textContent = `기포 ${state.emitted}개 × 0.05 mL = ${fmt2(state.emitted * BUBBLE_ML)} mL`;
  $('bubbleCount').hidden = state.phase === 'idle';
}

// =============================================================
//  설정 슬라이더와 설명
// =============================================================
function snapSugar(v) {
  if (v > 0 && v < 10) return v < 5 ? 0 : 10;
  return v;
}

function onSettingsChange() {
  state.sugar = snapSugar(Number(sugarInput.value));
  sugarInput.value = state.sugar;
  state.minute = Number(minuteInput.value);
  $('sugarOut').textContent = `${state.sugar}%`;
  $('minuteOut').textContent = `${state.minute}분`;
  sugarInput.style.setProperty('--fill', `${(state.sugar / 30) * 100}%`);
  minuteInput.style.setProperty('--fill', `${(state.minute / MAX_MINUTE) * 100}%`);
  document.querySelectorAll('.quick').forEach((q) => {
    const cur = q.dataset.target === 'sugar' ? state.sugar : state.minute;
    q.querySelectorAll('button').forEach((b) => b.classList.toggle('on', Number(b.dataset.v) === cur));
  });
  if (state.phase !== 'idle') { state.pops = 0; $('popCount').hidden = true; resetDough(); }
  renderReadout();
  renderChart();
  renderCalc();
}

sugarInput.addEventListener('input', onSettingsChange);
minuteInput.addEventListener('input', onSettingsChange);
document.querySelectorAll('.quick button').forEach((b) => {
  b.addEventListener('click', () => {
    const target = b.parentElement.dataset.target === 'sugar' ? sugarInput : minuteInput;
    target.value = b.dataset.v;
    onSettingsChange();
  });
});

// 기울기·증가량 표시용
const signed2 = (v) => { const r = Math.round(v * 100) / 100 + 0; return (r >= 0 ? '+' : '−') + Math.abs(r).toFixed(2); };
const avgText = (v) => { const r = (Math.round(v * 10000) / 10000 + 0).toString(); return r.startsWith('-') ? '−' + r.slice(1) : r; };

// 0.2 mL 미만 칸: 숫자로 읽힌 앞뒤 5분 점
function belowNeighbors(c, minute) {
  const tbl = MODELS[c].table;
  let t1 = 0;
  for (const st of STEP_TIMES) {
    if (tbl[st] === null) continue;
    if (st < minute) t1 = st;
    else if (st > minute) return { t1, v1: tbl[t1], t2: st, v2: tbl[st] };
  }
  return null;
}

function anyBelow(p) {
  return p.kind === 'below' || (p.lowD && (p.lowD.kind === 'below' || p.highD.kind === 'below'));
}

function renderReadout() {
  const p = predict(state.sugar, state.minute);
  const badge = $('badge');
  $('bigValue').textContent = valueText(p);
  badge.className = 'badge';
  let text = '';
  const setBadge = (label, cls) => { badge.textContent = label; if (cls) badge.classList.add(cls); };
  if (p.kind === 'measured') {
    setBadge('실험값');
    text = state.sugar === 0 ? '대조군(설탕 없음)은 40분까지 눈에 띄는 기체 증가가 없었어요.' : '발효관 사진에서 직접 읽은 값이에요.';
  } else if (p.kind === 'below') {
    setBadge('추정값', 'estimate');
    const d = belowNeighbors(state.sugar, state.minute);
    text = `이 시각의 기록은 0.2 mL 미만(눈금 한 칸보다 작음)이라, 숫자로 읽힌 ${d.t1}분과 ${d.t2}분 점을 이은 그래프 선 위의 값으로 보여 줘요.`;
  } else if (p.kind === 'future') {
    setBadge('예측값(가정)', 'predict');
    const info = MODELS[state.sugar].info;
    if (state.sugar === 0) text = '대조군은 40분까지 기울기가 0이라, 이후에도 0 mL로 예측해요.';
    else if (info.average < 0) text = `실험하지 않은 시간이에요. ${state.sugar}%는 40분까지 기울기가 커지지 않아서(증가량 평균 ${avgText(info.average)}), '기울기는 줄지 않는다'는 가정에 따라 마지막 기울기 ${fmt2(info.segments[info.segments.length - 1].slope)} mL/분을 그대로 유지했어요.`;
    else text = `실험하지 않은 시간이에요. 40분까지 기울기가 5분마다 평균 ${avgText(info.used)} mL/분씩 커졌고, 이 추세가 계속된다고 가정해 예측했어요.`;
    if (state.minute > 60 && state.sugar !== 0) text += ' 60분을 넘으면 실험한 시간에서 많이 멀어져 실제와 크게 다를 수 있어요.';
  } else if (p.kind === 'sugar') {
    setBadge(anyBelow(p) ? '추정값' : '예측값', anyBelow(p) ? 'estimate' : 'predict');
    text = `직접 실험하지 않은 농도라 ${p.low}%와 ${p.high}%의 ${state.minute}분 값 사이를 비율로 계산했어요. 농도 사이 예측은 오차가 더 클 수 있어요.`;
    if (anyBelow(p)) text += ' 이 시각에는 0.2 mL 미만 기록이 섞여 있어, 그래프 선 위의 값으로 계산했어요.';
  } else {
    setBadge('예측값(가정)', 'predict');
    text = `실험하지 않은 농도와 시간이에요. ${p.low}%와 ${p.high}%의 ${state.minute}분 예측값 사이를 비율로 계산했어요.`;
    if (state.minute > 60) text += ' 60분을 넘으면 실험한 시간에서 많이 멀어져 실제와 크게 다를 수 있어요.';
  }
  $('explain').textContent = text;
}

// ---------- 계산 과정 ----------
function oneSugarHTML(d) {
  const c = d.c, m = d.minute;
  if (d.kind === 'measured') {
    return `<div class="step"><b class="tag">기록</b>${c}% 실험의 ${m}분 기록 → <b>${fmt1(d.value)} mL</b> (사진 판독값 그대로)</div>`;
  }
  if (d.kind === 'below') {
    const n = belowNeighbors(c, m);
    return `<div class="step"><b class="tag">추정</b>${c}%의 ${m}분 기록은 0.2 mL 미만이라, 숫자로 읽힌 ${n.t1}분(${fmt1(n.v1)} mL)과 ${n.t2}분(${fmt1(n.v2)} mL)을 이은 선 위의 값을 써요.
      <span class="formula">V = ${fmt1(n.v1)} + (${m} − ${n.t1}) ÷ (${n.t2} − ${n.t1}) × (${fmt1(n.v2)} − ${fmt1(n.v1)}) = ${fmt2(d.value)} mL</span></div>`;
  }
  // future: 기울기 → 증가량 평균 → 5분씩 앞으로
  const model = MODELS[c], info = model.info;
  if (c === 0) {
    return `<div class="step"><b class="tag">예측</b>대조군 0%는 40분까지 모든 구간의 기울기가 0이라, ${m}분도 <b>0 mL</b>로 예측해요.</div>`;
  }
  const segs = info.segments.map((g) => `${g.t1}~${g.t2}분 ${fmt2(g.slope)}`).join(', ');
  const sum = info.changes.reduce((a, b) => a + b, 0);
  let html = `<div class="step"><b class="tag">①</b>${c}%의 5분 구간 기울기(mL/분): ${segs}</div>`;
  html += `<div class="step"><b class="tag">②</b>기울기 증가량: ${info.changes.map(signed2).join(', ')}
    <span class="formula">평균 = ${signed2(sum).replace('+', '')} ÷ ${info.changes.length} = ${avgText(info.average)} mL/분</span>`;
  if (info.average < 0) html += `<small>평균이 음수라 '기울기는 줄지 않는다'는 가정에 따라 0으로 보고, 마지막 기울기를 그대로 유지해요.</small>`;
  html += `</div>`;
  const lastSlope = info.segments[info.segments.length - 1].slope;
  let rows = `<div class="step"><b class="tag">③</b>40분(${fmt1(READINGS[c][8])} mL)부터 5분씩: 다음 기울기 = 앞 기울기 + ${avgText(info.used)}`;
  let prev = lastSlope;
  for (const st of model.steps) {
    if (st.t2 > m) break;
    rows += `<span class="formula">${st.t1}~${st.t2}분: 기울기 ${fmt2(prev)} + ${avgText(info.used)} = ${fmt2(st.slope)} → ${fmt2(st.before)} + ${fmt2(st.slope)} × 5 = ${fmt2(st.after)} mL</span>`;
    prev = st.slope;
  }
  return html + rows + `</div>`;
}

function renderCalc() {
  const p = predict(state.sugar, state.minute);
  let html = '';
  if (p.detail) {
    html = oneSugarHTML(p.detail);
  } else {
    html += `<p style="margin:0;font-size:14px;color:var(--ink-soft)">${state.sugar}%는 측정하지 않은 농도라, 양옆 농도의 값을 먼저 구한 뒤 <b>비율로 섞어요</b>.</p>`;
    html += `<div class="step" style="background:none;padding:0;font-weight:700">이웃한 두 농도(${p.low}%, ${p.high}%)의 ${state.minute}분 값</div>`;
    html += oneSugarHTML(p.lowD);
    html += oneSugarHTML(p.highD);
    html += `<div class="step"><b class="tag">농도</b>${p.low}%와 ${p.high}% 사이에서 ${state.sugar}%의 위치로 비율 계산
      <span class="formula">V = ${fmt2(p.lowD.value)} + (${state.sugar} − ${p.low}) ÷ (${p.high} − ${p.low}) × (${fmt2(p.highD.value)} − ${fmt2(p.lowD.value)}) = ${fmt2(p.value)} mL</span></div>`;
  }
  html += `<div class="step final">화면 표시: ${valueText(p)} <small>(${p.kind === 'measured' ? '실험값은 소수 첫째 자리' : '계산값은 소수 셋째 자리에서 반올림'})</small></div>`;
  $('calcSteps').innerHTML = html;
}

// ---------- 그래프 (SVG 직접 그리기) ----------
const COLORS = { 0: '#a89a90', 10: '#e8b04a', 20: '#d2691e', 30: '#8e2f2f' };
function renderChart() {
  const svg = $('chart');
  // 고른 시간에 맞춰 그래프 범위를 바꾼다 (60분 이하면 0~60분, 넘으면 0~90분 또는 0~120분)
  const XMAX = state.minute <= 60 ? 60 : state.minute <= 90 ? 90 : MAX_MINUTE;
  let top = 0;
  [10, 20, 30, state.sugar].forEach((c) => { top = Math.max(top, graphValue(c, XMAX)); });
  const YSTEP = top <= 9 ? 1 : top <= 24 ? 4 : 5;
  const YMAX = Math.ceil(top / YSTEP) * YSTEP;
  const XSTEP = XMAX <= 60 ? 10 : 20;
  const VIEW = STEP_TIMES.filter((t) => t <= XMAX);
  const L = 40, R = 344, T = 14, B = 210;
  const xs = (t) => L + (t / XMAX) * (R - L);
  const ys = (v) => B - (v / YMAX) * (B - T);
  let s = '';
  // 예측 구간 배경
  s += `<rect x="${xs(LAST_MEASURED)}" y="${T}" width="${xs(XMAX) - xs(LAST_MEASURED)}" height="${B - T}" fill="#eef2f7"/>`;
  s += `<text x="${(xs(LAST_MEASURED) + xs(XMAX)) / 2}" y="${T + 13}" font-size="10" font-weight="700" fill="#3f6f9e" text-anchor="middle">예측 (가정)</text>`;
  // 격자
  for (let v = 0; v <= YMAX; v += YSTEP) {
    s += `<line x1="${L}" x2="${R}" y1="${ys(v)}" y2="${ys(v)}" stroke="#efe3d3" stroke-width="1"/>`;
    s += `<text x="${L - 6}" y="${ys(v) + 4}" font-size="10" fill="#9a8373" text-anchor="end">${v}</text>`;
  }
  for (let t = 0; t <= XMAX; t += XSTEP) s += `<text x="${xs(t)}" y="${B + 15}" font-size="10" fill="#9a8373" text-anchor="middle">${t}</text>`;
  s += `<text x="${(L + R) / 2}" y="${B + 32}" font-size="11" fill="#7a6152" text-anchor="middle">발효 시간 (분)</text>`;
  s += `<text x="12" y="${(T + B) / 2}" font-size="11" fill="#7a6152" text-anchor="middle" transform="rotate(-90 12 ${(T + B) / 2})">기체 부피 증가량 (mL)</text>`;

  // 내 선택: 세로 안내선
  s += `<line x1="${xs(state.minute)}" x2="${xs(state.minute)}" y1="${T}" y2="${B}" stroke="#e07b39" stroke-dasharray="3 4" stroke-width="1.5"/>`;

  // 실험값(실선)과 예측값(점선)
  MEASURED_SUGARS.forEach((c) => {
    const tbl = MODELS[c].table;
    const active = c === state.sugar;
    const op = active || !MEASURED_SUGARS.includes(state.sugar) ? 1 : 0.45;
    const meas = VIEW.filter((t) => t <= LAST_MEASURED && tbl[t] !== null).map((t) => [t, tbl[t]]);
    const fut = VIEW.filter((t) => t >= LAST_MEASURED).map((t) => [t, tbl[t]]);
    s += `<polyline fill="none" stroke="${COLORS[c]}" stroke-width="${active ? 3.5 : 2}" stroke-opacity="${op}" points="${meas.map(([t, v]) => `${xs(t)},${ys(v)}`).join(' ')}"/>`;
    s += `<polyline fill="none" stroke="${COLORS[c]}" stroke-width="${active ? 3.5 : 2}" stroke-opacity="${op}" stroke-dasharray="5 4" points="${fut.map(([t, v]) => `${xs(t)},${ys(v)}`).join(' ')}"/>`;
    meas.forEach(([t, v]) => { s += `<circle cx="${xs(t)}" cy="${ys(v)}" r="${active ? 3.4 : 2.5}" fill="${COLORS[c]}" fill-opacity="${op}"/>`; });
    const pr = XMAX > 60 ? 0.75 : 1;   // 점이 많아지면 조금 작게
    fut.slice(1).forEach(([t, v]) => { s += `<circle cx="${xs(t)}" cy="${ys(v)}" r="${(active ? 3.4 : 2.5) * pr}" fill="#fff" stroke="${COLORS[c]}" stroke-opacity="${op}" stroke-width="1.5"/>`; });
    TIMES.forEach((t, i) => {
      if (READINGS[c][i] === null) {
        const off = { 10: -4, 20: 0, 30: 4 }[c];
        const x = xs(t) + off, y = B - 4;
        s += `<path d="M${x - 3},${y - 2.5} L${x + 3},${y - 2.5} L${x},${y + 2.5} Z" fill="none" stroke="${COLORS[c]}" stroke-width="1.2"/>`;
      }
    });
  });

  // 측정하지 않은 농도: 예측 선
  if (!MEASURED_SUGARS.includes(state.sugar)) {
    const line = VIEW.map((t) => `${xs(t)},${ys(graphValue(state.sugar, t))}`);
    s += `<polyline fill="none" stroke="#3f6f9e" stroke-width="2.5" stroke-dasharray="6 4" points="${line.join(' ')}"/>`;
  }

  // 내 선택 점
  const p = predict(state.sugar, state.minute);
  const px = xs(state.minute), py = ys(p.value);
  const measured = p.kind === 'measured';
  s += `<circle cx="${px}" cy="${py}" r="8" fill="${measured ? '#3f8f5a' : '#fff'}" stroke="${measured ? '#fff' : '#3f6f9e'}" stroke-width="3"/>`;
  const labelX = clamp(px, L + 48, R - 48);
  const labelY = py < T + 30 ? py + 24 : py - 14;
  s += `<text x="${labelX}" y="${labelY}" font-size="12" font-weight="800" fill="#3d2a1e" text-anchor="middle" stroke="#fffdf8" stroke-width="4" paint-order="stroke">내 반죽 ${valueText(p)}</text>`;

  svg.innerHTML = s;

  // 범례
  let lg = MEASURED_SUGARS.map((c) => `<span><i style="background:${COLORS[c]}"></i>${c === 0 ? '대조군 0%' : c + '%'}</span>`).join('');
  if (!MEASURED_SUGARS.includes(state.sugar)) lg += `<span><i style="background:repeating-linear-gradient(90deg,#3f6f9e 0 5px,transparent 5px 8px)"></i>${state.sugar}% 예측</span>`;
  lg += `<span><i style="background:repeating-linear-gradient(90deg,#7a6152 0 5px,transparent 5px 8px)"></i>점선 = 45분 이후 예측</span>`;
  $('legend').innerHTML = lg;
}

// ---------- 완성 결과 ----------
function kindLabel(p) {
  if (p.kind === 'measured') return '실험값';
  if (p.kind === 'future' || p.kind === 'sugar-future') return '예측값 · 가정';
  if (anyBelow(p)) return '추정값';
  return '예측값';
}

function showResult() {
  const p = predict(state.sugar, state.minute);
  const score = Math.round((p.value / EXPERIMENT_MAX) * 100);   // 100을 넘을 수 있음
  let name;
  if (p.value < 0.05) name = '거의 안 부푼 반죽';
  else if (score < 25) name = '살짝 부푼 반죽';
  else if (score < 50) name = '적당히 부푼 반죽';
  else if (score < 80) name = '잘 부푼 반죽';
  else name = '빵빵하게 부푼 반죽';

  // 같은 시간이라면 몇 %가 가장 많이 부풀었을까? (10~30%, 1% 단위)
  let bestSugar = 10, bestV = -1;
  for (let c = 10; c <= 30; c++) {
    const v = predict(c, state.minute).value;
    if (v > bestV + 1e-9) { bestV = v; bestSugar = c; }
  }

  $('breadName').textContent = name;
  $('rRecipe').textContent = `설탕 ${state.sugar}% · 발효 ${state.minute}분`;
  $('rGas').textContent = `${valueText(p)} (${kindLabel(p)})`;
  $('rScore').textContent = score > 100 ? `${score}% (약 ${fmt1(p.value / EXPERIMENT_MAX)}배)` : `${score}%`;
  $('rBubbles').textContent = `${Math.floor(p.value / BUBBLE_ML + 1e-6)}개 (1개 = 0.05 mL)`;
  $('rMeter').style.width = '0%';
  requestAnimationFrame(() => requestAnimationFrame(() => { $('rMeter').style.width = `${Math.min(score, 100)}%`; }));

  let note = `'실험 최대 대비'는 실험에서 가장 크게 늘어난 값(20% · 40분, 3.2 mL)을 100%로 놓고 비교한 거예요. 100%를 넘으면 실험 최대보다 기체가 더 많이 생긴다고 예측한 거예요. `;
  if (state.minute === 0) note += '발효를 하지 않아 기체가 생기지 않았어요.';
  else if (bestV <= 0.0001) note += `${state.minute}분에는 아직 어떤 농도에서도 기체가 거의 늘지 않았어요.`;
  else note += `같은 ${state.minute}분이라면 이 모델에서는 설탕 ${bestSugar}%일 때 가장 많이 부풀어요(약 ${fmt2(bestV)} mL).`;
  if (state.minute > LAST_MEASURED) note += ` 45분 이후 값은 기울기가 계속 커진다고 가정한 예측이라, ${state.minute}분까지 직접 측정해야 맞는지 확인할 수 있어요.`;
  if (state.minute > 60) note += ' 60분을 넘는 값은 실험한 시간에서 많이 멀어서 실제와 크게 다를 수 있어요.';
  note += ' 화면 속 반죽 크기는 발효 단계의 기체량만 반영했고, 굽기는 다루지 않아요.';
  $('rNote').textContent = note;

  const card = $('resultCard');
  card.hidden = false;
  if (window.innerWidth < 960) setTimeout(() => card.scrollIntoView({ behavior: 'smooth', block: 'nearest' }), 400);
}

// ---------- 시작 ----------
renderSoundButton();
onSettingsChange();
setPhase('idle');
resize();
requestAnimationFrame(frame);
