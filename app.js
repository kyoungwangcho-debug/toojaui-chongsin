import { analyze, fetchUpbit } from './modules/indicators.js';
import { initTheme, importTheme, resetTheme, theme, themeInfo } from './modules/theme_loader.js';

/* ───────── 상수 ───────── */
const STORE_KEY = 'tc.state.v1';
const BOT_KEY = 'tc.botpos.v1';
const PENDING_KEY = 'tc.pending.v1';
const BREATH_MS = 30000;
const STALE_MS = 24 * 60 * 60 * 1000;
const MACRO_STALE_MS = 3 * STALE_MS;

const playSearch = (q) => `https://play.google.com/store/search?c=apps&q=${encodeURIComponent(q)}`;
// app: 앱 URL 스킴. 업비트·영웅문 스킴은 공식 문서가 없어 실패 안내를 항상 함께 둔다.
const PLATFORMS = {
  upbit: {
    name: '업비트', open: '업비트 열기', hint: '예: KRW-BTC', url: 'https://upbit.com/exchange', app: 'upbitex://',
    ios: 'https://apps.apple.com/kr/app/id1256371195',
    android: 'https://play.google.com/store/apps/details?id=com.dunamu.exchange',
  },
  toss: {
    name: '토스미국증권', open: '토스증권 열기', hint: '예: NVDA', url: 'https://tossinvest.com/', app: 'supertoss://',
    ios: 'https://apps.apple.com/kr/app/id839333328',
    android: playSearch('토스'),
  },
  kiwoom: {
    name: '영웅문', open: '영웅문 열기', hint: '예: 005930', url: 'https://www.kiwoom.com/', app: 'heromts://',
    ios: 'https://apps.apple.com/kr/iphone/search?term=%EC%98%81%EC%9B%85%EB%AC%B8S%23',
    android: playSearch('영웅문S#'),
  },
};

// 추가 프리셋. 앱 연결 주소는 확인된 것이 없어 웹 주소만 둔다(사용자가 편집해 바꿀 수 있다).
const PRESETS = {
  bithumb: { name: '빗썸', url: 'https://www.bithumb.com/' },
  coinone: { name: '코인원', url: 'https://coinone.co.kr/' },
  binance: { name: '바이낸스', url: 'https://www.binance.com/' },
  miraeasset: { name: '미래에셋', url: 'https://securities.miraeasset.com/' },
  samsung: { name: '삼성증권', url: 'https://www.samsungpop.com/' },
  nhnamu: { name: 'NH나무', url: 'https://www.mynamuh.com/' },
  koreainvest: { name: '한국투자', url: 'https://securities.koreainvestment.com/' },
  kbsec: { name: 'KB증권', url: 'https://www.kbsec.com/' },
  kakaopaysec: { name: '카카오페이증권', url: 'https://www.kakaopaysec.com/' },
  shinhan: { name: '신한투자', url: 'https://www.shinhansec.com/' },
};

const MACRO = {
  us10y: { label: '미 10년물 금리(%)', limit: 4.5 },
  wti: { label: 'WTI 유가($)', limit: 90 },
  usdkrw: { label: '원/달러 환율', limit: 1450 },
  vix: { label: 'VIX 공포지수', limit: 25 },
};

// 어명(자동 판정 기준)에 쓸 수 있는 항목
const METRICS = {
  rsi: { label: 'RSI', dept: 'byeongjo' },
  macdCross: { label: 'MACD 교차 (1=골든, -1=데드)', dept: 'byeongjo' },
  macdHist: { label: 'MACD 히스토그램', dept: 'byeongjo' },
  gap20: { label: '20이평선 이격(%)', dept: 'byeongjo' },
  gap60: { label: '60이평선 이격(%)', dept: 'byeongjo' },
  percentB: { label: '볼린저 %B (상단=1)', dept: 'byeongjo' },
  volumeRatio: { label: '거래량 배수', dept: 'byeongjo' },
  ...Object.fromEntries(Object.entries(MACRO).map(([k, v]) => [k, { label: v.label, dept: 'gwansang' }])),
};

const OPS = { lte: '이하', gte: '이상', eq: '같음' };
const TONES = { good: '호재', watch: '중립·주의', bad: '악재' };
const TIMEFRAMES = { 15: '15분봉', 60: '1시간봉', 240: '4시간봉', days: '일봉' };

/* ───────── 저장소 ───────── */
const emptyState = () => ({
  platform: 'upbit',
  gates: Object.keys(PLATFORMS).map((id) => ({ id })),
  symbols: [],
  selected: {},
  rules: [],
  memos: [],
  macro: {},
  discipline: { todayPL: null, todayDate: '', dailyLimit: 3, streak: 0, streakLimit: 3 },
  journal: [],
});

let state = emptyState();

function loadState() {
  const raw = localStorage.getItem(STORE_KEY);
  if (!raw) return;
  try {
    const saved = JSON.parse(raw);
    state = { ...emptyState(), ...saved, discipline: { ...emptyState().discipline, ...saved.discipline } };
    if (!PLATFORMS[state.platform]) state.platform = 'upbit';
    state.gates = Array.isArray(state.gates) ? state.gates.filter((g) => typeof g?.id === 'string') : emptyState().gates;
  } catch {
    // 손상된 데이터는 덮어쓰기 전에 보관한다.
    localStorage.setItem(`${STORE_KEY}.broken`, raw);
  }
}

function writeStorage(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    toast('저장 공간을 쓸 수 없어 저장하지 못했습니다.');
    return false;
  }
}

const save = () => writeStorage(STORE_KEY, state);

/* ───────── 도우미 ───────── */
const $ = (sel) => document.querySelector(sel);
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const today = () => new Date().toLocaleDateString('sv-SE');
const when = (ts) => new Date(ts).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const toNum = (v) => {
  const s = String(v ?? '').replace(/,/g, '').trim();
  return s === '' || !Number.isFinite(Number(s)) ? null : Number(s);
};
const fmt = (v, digits = 2) => (isNum(v) ? v.toLocaleString('ko-KR', { maximumFractionDigits: digits }) : '–');

// 사용자·테마 문자열은 항상 텍스트 노드로만 넣는다.
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (key === 'class') el.className = value;
    else if (key in el && typeof value !== 'string') el[key] = value;
    else el.setAttribute(key, value);
  }
  el.append(...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

const btn = (label, onclick, cls = '') => h('button', { type: 'button', class: `btn ${cls}`, onclick }, label);

const select = (name, options, value) =>
  h('select', { name }, Object.entries(options).map(([v, label]) =>
    h('option', { value: v, selected: String(value) === v }, label)));

const field = (label, control) => h('label', { class: 'field' }, h('span', {}, label), control);

let toastTimer;
function toast(message) {
  const el = $('#toast');
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2800);
}

const symbolsHere = () => state.symbols.filter((s) => s.platform === state.platform);
const selectedSymbol = () => {
  const list = symbolsHere();
  return list.find((s) => s.id === state.selected[state.platform]) ?? list[0] ?? null;
};

/* ───────── 분석 엔진 ───────── */
function metricValues(symbol) {
  const t = symbol?.tech;
  const values = {};
  if (t && Date.now() - t.at < STALE_MS) {
    const gap = (ma) => (isNum(t.price) && isNum(ma) && ma !== 0 ? (t.price / ma - 1) * 100 : null);
    Object.assign(values, t, { gap20: gap(t.ma20), gap60: gap(t.ma60) });
  }
  for (const key of Object.keys(MACRO)) {
    const m = state.macro[key];
    if (m && Date.now() - m.at < MACRO_STALE_MS) values[key] = m.value;
  }
  return values;
}

const ruleText = (r) => (r.type === 'auto'
  ? `${METRICS[r.metric]?.label ?? r.metric} ${fmt(r.value)} ${OPS[r.op]} → ${theme().verdicts[r.effect]}${r.note ? ` (${r.note})` : ''}`
  : r.note);

function matchedRules(dept, values) {
  return state.rules.filter((r) => {
    if (r.type !== 'auto' || METRICS[r.metric]?.dept !== dept) return false;
    const v = values[r.metric];
    if (!isNum(v)) return false;
    if (r.op === 'lte') return v <= r.value;
    if (r.op === 'gte') return v >= r.value;
    return v === r.value;
  });
}

// 내 어명이 발동하면 기본 점수보다 우선한다 (흉지 > 관망 > 호기).
function decide(score, hasData, rules) {
  for (const effect of ['bad', 'watch', 'good']) {
    if (rules.some((r) => r.effect === effect)) return effect;
  }
  if (!hasData) return 'nodata';
  if (score >= 2) return 'good';
  if (score <= -2) return 'bad';
  return 'watch';
}

function reportMacro(values) {
  const lines = [];
  let score = 0;
  let count = 0;
  for (const [key, meta] of Object.entries(MACRO)) {
    const stored = state.macro[key];
    if (!stored) continue;
    if (!isNum(values[key])) {
      lines.push(`${meta.label} ${fmt(stored.value)}: ${when(stored.at)} 입력분이라 오래되어 판단에서 제외`);
      continue;
    }
    count++;
    const high = values[key] >= meta.limit;
    if (high) score -= key === 'vix' && values[key] >= 30 ? 2 : 1;
    lines.push(`${meta.label} ${fmt(values[key])} ${high ? `⚠ 경계선 ${fmt(meta.limit)} 이상` : '안정 범위'}`);
  }
  if (count >= 3 && score === 0) score = 2;
  const rules = matchedRules('gwansang', values);
  const memos = state.memos.filter((m) => m.dept === 'gwansang');
  memos.forEach((m) => { score += m.tone === 'bad' ? -1 : m.tone === 'good' ? 1 : 0; });
  return { verdict: decide(score, count > 0 || memos.length > 0, rules), lines, rules, memos };
}

function reportTech(symbol, values) {
  const lines = [];
  let score = 0;
  const t = symbol?.tech;
  if (t && !isNum(values.rsi) && !isNum(values.price) && !isNum(values.macdCross)) {
    lines.push(`${when(t.at)} 지표는 24시간이 지나 판단에서 제외하였사옵니다.`);
  } else if (t) {
    lines.push(`${t.source} · ${when(t.at)} 기준`);
  }
  let count = 0;
  const add = (text, points = 0) => { lines.push(text); score += points; count++; };
  const { rsi, macdCross, macdHist, gap20, gap60, percentB, volumeRatio } = values;
  if (isNum(rsi)) {
    if (rsi >= 70) add(`RSI ${fmt(rsi, 1)}: 과열 구간`, -2);
    else if (rsi <= 30) add(`RSI ${fmt(rsi, 1)}: 과매도 구간 (투매 주의)`, 1);
    else add(`RSI ${fmt(rsi, 1)}: 중립`);
  }
  if (macdCross === 1) add('MACD 골든크로스', 2);
  else if (macdCross === -1) add('MACD 데드크로스', -2);
  else if (isNum(macdHist)) add(`MACD 히스토그램 ${macdHist >= 0 ? '양(+)' : '음(−)'}`, macdHist >= 0 ? 1 : -1);
  else if (macdCross === 0) add('MACD 교차 없음');
  if (isNum(gap20)) add(`20이평선 대비 ${fmt(gap20, 1)}%`, gap20 >= 0 ? 1 : -1);
  if (isNum(gap60)) add(`60이평선 대비 ${fmt(gap60, 1)}%`, gap60 >= 0 ? 1 : -1);
  if (isNum(percentB)) add(`볼린저 %B ${fmt(percentB)}${percentB > 1 ? ': 상단 이탈' : percentB < 0 ? ': 하단 이탈' : ''}`, percentB > 1 ? -1 : 0);
  if (isNum(volumeRatio)) add(`거래량 평소의 ${fmt(volumeRatio, 1)}배`);
  return { verdict: decide(score, count > 0, matchedRules('byeongjo', values)), lines, rules: matchedRules('byeongjo', values), memos: [] };
}

function reportMemos(dept, symbol) {
  const memos = state.memos.filter((m) => m.dept === dept && m.symbolId === symbol?.id);
  const lines = [];
  let score = 0;
  for (const m of memos) score += m.tone === 'bad' ? -2 : m.tone === 'good' ? 2 : 0;
  let verdict = decide(score, memos.length > 0, []);
  if (dept === 'saheon' && symbol?.earnings) {
    const days = Math.round((new Date(symbol.earnings) - new Date(today())) / 86400000);
    if (days >= 0) {
      lines.push(`실적 발표 ${symbol.earnings} (D-${days})${days <= 7 ? ' ⚠ 변동성 주의' : ''}`);
      if (days <= 7 && verdict !== 'bad') verdict = 'watch';
    }
  }
  return { verdict, lines, rules: [], memos };
}

function reportFinal(reports) {
  const d = state.discipline;
  const count = { good: 0, watch: 0, bad: 0 };
  let missing = 0;
  for (const r of Object.values(reports)) {
    if (r.verdict === 'nodata') missing++;
    else count[r.verdict]++;
  }
  const v = theme().verdicts;
  const lines = [`${v.good} ${count.good} / ${v.watch} ${count.watch} / ${v.bad} ${count.bad}${missing ? ` / 첩보 없음 ${missing}` : ''}`];

  // 흉지가 호기 이상이면 흉지, 호기는 2곳 이상이고 흉지가 없을 때만.
  let verdict = 'watch';
  if (count.bad > 0 && count.bad >= count.good) verdict = 'bad';
  else if (count.good >= 2 && count.bad === 0) verdict = 'good';

  if (d.todayDate === today() && isNum(d.todayPL) && d.dailyLimit > 0 && d.todayPL <= -d.dailyLimit) {
    verdict = 'bad';
    lines.push(`⛔ 일일 손실 한도 -${fmt(d.dailyLimit)}% 도달 (오늘 ${fmt(d.todayPL)}%)`);
  }
  if (d.streakLimit > 0 && d.streak >= d.streakLimit) {
    verdict = 'bad';
    lines.push(`⛔ ${d.streak}연패 중: 쿨다운이 필요하옵니다`);
  }
  const forced = state.journal.filter((j) => j.result === 'proceeded' && j.kind !== 'gate').length;
  if (forced) lines.push(`지난 강행 기록 ${forced}건을 돌아보시옵소서.`);
  return { verdict, lines, rules: state.rules.filter((r) => r.type === 'text'), memos: state.memos.filter((m) => m.dept === 'seungjeong') };
}

function council(symbol = selectedSymbol()) {
  const values = metricValues(symbol);
  const reports = {
    gwansang: reportMacro(values),
    byeongjo: reportTech(symbol, values),
    saheon: reportMemos('saheon', symbol),
    uijeong: reportMemos('uijeong', symbol),
  };
  return { ...reports, seungjeong: reportFinal(reports) };
}

const verdictLabel = (v) => theme().verdicts[v] ?? '첩보 없음';
const verdictBadge = (v) => h('span', { class: `badge ${v}` }, verdictLabel(v));

/* ───────── 캐릭터 ───────── */
// state: calm | good | warn | plead
function botSvg(mood) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 80 80');
  svg.setAttribute('class', `face ${mood}`);
  svg.setAttribute('aria-hidden', 'true');
  const add = (tag, attrs) => {
    const el = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    svg.append(el);
  };
  add('ellipse', { cx: 40, cy: 72, rx: 24, ry: 5, class: 'shadow' });
  add('path', { d: 'M18 72 Q20 50 40 50 Q60 50 62 72 Z', class: 'robe' });
  add('circle', { cx: 40, cy: 36, r: 20, class: 'skin' });
  add('path', { d: 'M22 27 Q24 8 40 8 Q56 8 58 27 Q40 21 22 27 Z', class: 'hat' });
  add('ellipse', { cx: 13, cy: 24, rx: 10, ry: 4, class: 'hat' });
  add('ellipse', { cx: 67, cy: 24, rx: 10, ry: 4, class: 'hat' });
  const line = (d) => add('path', { d, class: 'line' });
  if (mood === 'calm') {
    line('M29 36 q4 -4 8 0 M43 36 q4 -4 8 0 M34 46 q6 4 12 0');
  } else if (mood === 'good') {
    add('circle', { cx: 33, cy: 35, r: 3, class: 'eye' });
    add('circle', { cx: 47, cy: 35, r: 3, class: 'eye' });
    line('M32 44 q8 9 16 0');
    add('rect', { x: 55, y: 44, width: 16, height: 24, rx: 2, class: 'scroll' });
    line('M59 50 h8 M59 56 h8 M59 62 h8');
  } else if (mood === 'warn') {
    add('circle', { cx: 33, cy: 36, r: 3.5, class: 'eye' });
    add('circle', { cx: 47, cy: 36, r: 3.5, class: 'eye' });
    line('M28 29 l9 2 M52 29 l-9 2 M35 48 q5 -4 10 0');
    add('path', { d: 'M62 30 q6 9 0 12 q-6 -3 0 -12 Z', class: 'drop' });
  } else {
    line('M29 34 l8 4 M51 34 l-8 4 M35 49 q5 -5 10 0');
    add('path', { d: 'M31 40 q-4 8 0 10 q4 -2 0 -10 Z', class: 'drop' });
    add('path', { d: 'M49 40 q-4 8 0 10 q4 -2 0 -10 Z', class: 'drop' });
    line('M20 68 q10 -8 17 0 M60 68 q-10 -8 -17 0');
  }
  return svg;
}

const bot = $('#bot');
let botPos = null;

function botMood() {
  const verdict = council().seungjeong.verdict;
  return verdict === 'bad' ? 'warn' : verdict === 'good' ? 'good' : 'calm';
}

function renderBot() {
  const mood = botMood();
  const speech = theme().bot?.[mood] ?? '';
  bot.dataset.mood = mood;
  bot.setAttribute('aria-label', `${speech} ${theme().councilTitle} 열기`);
  bot.replaceChildren(botSvg(mood), h('span', { class: 'speech' }, speech));
  bot.hidden = layers.length > 0;
  placeBot();
}

function placeBot() {
  const size = 76;
  const maxX = Math.max(0, window.innerWidth - size);
  const maxY = Math.max(0, window.innerHeight - size);
  const pos = botPos ?? { x: maxX - 10, y: maxY - 90 };
  const x = Math.min(Math.max(0, pos.x), maxX);
  const y = Math.min(Math.max(0, pos.y), maxY);
  bot.style.transform = `translate(${x}px, ${y}px)`;
  bot.classList.toggle('left-side', x < maxX / 2);
}

function initBot() {
  try {
    const p = JSON.parse(localStorage.getItem(BOT_KEY));
    if (isNum(p?.x) && isNum(p?.y)) botPos = p;
  } catch { /* 기본 위치 사용 */ }

  let drag = null;
  let dragged = false;
  bot.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    const rect = bot.getBoundingClientRect();
    drag = { id: e.pointerId, sx: e.clientX, sy: e.clientY, dx: e.clientX - rect.left, dy: e.clientY - rect.top };
    dragged = false;
    bot.setPointerCapture(e.pointerId);
  });
  bot.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    if (!dragged && Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) < 8) return;
    dragged = true;
    bot.classList.add('dragging');
    botPos = { x: e.clientX - drag.dx, y: e.clientY - drag.dy };
    placeBot();
  });
  const end = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    drag = null;
    bot.classList.remove('dragging');
    if (dragged) {
      const rect = bot.getBoundingClientRect();
      botPos = { x: Math.round(rect.left), y: Math.round(rect.top) };
      writeStorage(BOT_KEY, botPos);
    }
  };
  bot.addEventListener('pointerup', end);
  bot.addEventListener('pointercancel', end);
  // 드래그 직후의 click은 무시한다. 키보드 Enter도 click으로 들어온다.
  bot.addEventListener('click', () => {
    if (dragged) { dragged = false; return; }
    openCouncil();
  });
  window.addEventListener('resize', placeBot);
}

/* ───────── 레이어(전체 화면 창) 관리 ───────── */
const layers = [];
let historyArmed = false;

function armHistory() {
  if (historyArmed) return;
  history.pushState({ layer: true }, '');
  historyArmed = true;
}

function openLayer(className, label, onClose) {
  const el = h('section', { class: `layer ${className}`, role: 'dialog', 'aria-modal': 'true', 'aria-label': label });
  const layer = { el, onClose };
  layer.close = () => {
    const i = layers.indexOf(layer);
    if (i < 0) return;
    layers.splice(i, 1);
    el.remove();
    layer.onClose?.();
    bot.hidden = layers.length > 0;
    document.body.classList.toggle('locked', layers.length > 0);
  };
  layers.push(layer);
  $('#layers').append(el);
  bot.hidden = true;
  document.body.classList.add('locked');
  armHistory();
  return layer;
}

// 휴대폰 뒤로가기 = 맨 위 창 닫기
window.addEventListener('popstate', () => {
  historyArmed = false;
  layers[layers.length - 1]?.close();
  if (layers.length) armHistory();
});
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') layers[layers.length - 1]?.close();
});

const layerHead = (title, layer) =>
  h('div', { class: 'layer-head' }, h('h2', {}, title), h('button', { type: 'button', class: 'x', 'aria-label': '닫기', onclick: () => layer.close() }, '✕'));

// 입력 폼 시트. onSubmit이 false를 돌려주면 닫지 않는다.
function formSheet(title, fields, onSubmit) {
  const layer = openLayer('sheet', title);
  const form = h('form', {
    class: 'panel',
    onsubmit: (e) => {
      e.preventDefault();
      const data = Object.fromEntries(new FormData(form));
      if (onSubmit(data) === false) return;
      save();
      layer.close();
      refresh();
    },
  }, layerHead(title, layer), fields, h('button', { type: 'submit', class: 'btn primary' }, '저장'));
  layer.el.append(form);
}

function refresh() {
  render();
  layers.forEach((l) => l.redraw?.());
}

/* ───────── 편집 폼 ───────── */
function editSymbol(symbol) {
  const platform = symbol?.platform ?? state.platform;
  formSheet(symbol ? '종목 수정' : '종목 추가', [
    field(`종목 코드 (${PLATFORMS[platform].hint})`, h('input', { name: 'code', required: true, maxlength: '20', value: symbol?.code ?? '' })),
    field('종목 이름', h('input', { name: 'name', maxlength: '30', value: symbol?.name ?? '' })),
    field('실적 발표 예정일 (선택)', h('input', { name: 'earnings', type: 'date', value: symbol?.earnings ?? '' })),
  ], (data) => {
    const code = data.code.trim().toUpperCase();
    if (!code) return false;
    if (state.symbols.some((s) => s.platform === platform && s.code === code && s.id !== symbol?.id)) {
      toast('이미 보관함에 있는 종목입니다.');
      return false;
    }
    const next = { code, name: data.name.trim() || code, earnings: data.earnings };
    if (symbol) {
      if (symbol.code !== code) delete symbol.tech;
      Object.assign(symbol, next);
    } else {
      const created = { id: uid(), platform, ...next };
      state.symbols.push(created);
      state.selected[platform] = created.id;
    }
  });
}

function removeSymbol(symbol) {
  if (!confirm(`${symbol.name} 종목과 관련 첩보를 삭제할까요?`)) return;
  state.symbols = state.symbols.filter((s) => s !== symbol);
  state.memos = state.memos.filter((m) => m.symbolId !== symbol.id);
  save();
  refresh();
}

function editTech(symbol) {
  const t = symbol.tech ?? {};
  const num = (name, label) => field(label, h('input', { name, inputmode: 'decimal', value: isNum(t[name]) ? String(+t[name].toFixed(4)) : '' }));
  formSheet(`${symbol.name} 지표 입력`, [
    h('p', { class: 'hint' }, `${PLATFORMS[symbol.platform].name} 차트에서 본 값을 옮겨 적으세요. 아는 것만 채워도 됩니다.`),
    num('price', '현재가'),
    num('rsi', 'RSI (0~100)'),
    field('MACD', select('macdCross', { '': '모름', 1: '골든크로스', '-1': '데드크로스', 0: '교차 없음' }, t.macdCross ?? '')),
    num('ma20', '20이평선'),
    num('ma60', '60이평선'),
    field('또는: 종가 붙여넣기 (과거 → 최신, 공백·줄바꿈 구분, 35개 이상)', h('textarea', { name: 'closes', rows: '4' })),
  ], (data) => {
    if (data.closes.trim()) {
      const parts = data.closes.trim().split(/\s+/);
      const closes = parts.map(toNum);
      if (closes.length < 35 || closes.some((v) => v === null || v <= 0)) {
        toast('종가는 0보다 큰 숫자 35개 이상이어야 합니다.');
        return false;
      }
      symbol.tech = { ...analyze(closes), at: Date.now(), source: `종가 ${closes.length}개 계산` };
      return true;
    }
    const tech = Object.fromEntries(['price', 'rsi', 'macdCross', 'ma20', 'ma60'].map((k) => [k, toNum(data[k])]));
    if (tech.rsi !== null && (tech.rsi < 0 || tech.rsi > 100)) {
      toast('RSI는 0에서 100 사이입니다.');
      return false;
    }
    if (Object.values(tech).every((v) => v === null)) delete symbol.tech;
    else symbol.tech = { ...tech, at: Date.now(), source: '직접 입력' };
    return true;
  });
}

let lastUpbitFetch = 0;
async function loadUpbit(symbol, unit, button) {
  if (Date.now() - lastUpbitFetch < 10000) {
    toast('업비트 요청 제한이 있어 10초 간격으로 불러옵니다.');
    return;
  }
  lastUpbitFetch = Date.now();
  button.disabled = true;
  try {
    const result = await fetchUpbit(symbol.code, unit);
    symbol.tech = { ...result, at: Date.now(), source: `업비트 ${TIMEFRAMES[unit]}` };
    save();
    toast(`${symbol.name} 시세를 불러왔습니다.`);
    refresh();
  } catch (err) {
    toast(err.message.startsWith('업비트') || err.message.startsWith('시세') ? err.message : '네트워크 연결을 확인하세요.');
    button.disabled = false;
  }
}

function editMacro() {
  formSheet('거시경제 수치', [
    h('p', { class: 'hint' }, '직접 확인한 값을 적으세요. 3일이 지난 값은 판단에서 제외됩니다. 비우면 삭제됩니다.'),
    Object.entries(MACRO).map(([key, meta]) => field(meta.label, h('input', { name: key, inputmode: 'decimal', value: state.macro[key]?.value?.toString() ?? '' }))),
  ], (data) => {
    for (const key of Object.keys(MACRO)) {
      const value = toNum(data[key]);
      if (value === null) delete state.macro[key];
      else state.macro[key] = { value, at: Date.now() };
    }
  });
}

function editMemo(dept, symbol, memo) {
  const perSymbol = dept === 'saheon' || dept === 'uijeong';
  if (perSymbol && !symbol) { toast('먼저 종목을 추가하세요.'); return; }
  const placeholder = {
    gwansang: '예: 이번 주 FOMC 예정',
    saheon: '예: 유상증자 공시, 부채비율 급등',
    uijeong: '예: 관세 이슈, 업황 둔화',
    seungjeong: '예: 지난 3월 급등주 추격하다 -20%',
  }[dept];
  formSheet(`${theme().departments[dept].name} 첩보 ${memo ? '수정' : '추가'}`, [
    field('내용', h('textarea', { name: 'text', rows: '4', required: true, maxlength: '500', placeholder }, memo?.text ?? '')),
    dept !== 'seungjeong' && field('판단', select('tone', TONES, memo?.tone ?? 'watch')),
  ], (data) => {
    const text = data.text.trim();
    if (!text) return false;
    const next = { text, tone: data.tone ?? 'watch', at: Date.now() };
    if (memo) Object.assign(memo, next);
    else state.memos.push({ id: uid(), dept, symbolId: perSymbol ? symbol.id : null, ...next });
  });
}

function editRule(rule, type = rule?.type ?? 'auto') {
  const fields = type === 'auto'
    ? [
      field('항목', select('metric', Object.fromEntries(Object.entries(METRICS).map(([k, v]) => [k, v.label])), rule?.metric ?? 'rsi')),
      field('기준값', h('input', { name: 'value', inputmode: 'decimal', required: true, value: rule?.value?.toString() ?? '' })),
      field('조건', select('op', OPS, rule?.op ?? 'lte')),
      field('충족 시 판정', select('effect', theme().verdicts, rule?.effect ?? 'bad')),
      field('메모 (선택)', h('input', { name: 'note', maxlength: '100', value: rule?.note ?? '' })),
    ]
    : [field('나의 원칙', h('textarea', { name: 'note', rows: '3', required: true, maxlength: '200', placeholder: '예: 금리 4.5% 이상이면 추격매수 금지' }, rule?.note ?? ''))];
  formSheet(type === 'auto' ? '자동 판정 어명' : '원칙 어명', fields, (data) => {
    const next = { type, note: data.note.trim() };
    if (type === 'auto') {
      const value = toNum(data.value);
      if (value === null) { toast('기준값은 숫자여야 합니다.'); return false; }
      Object.assign(next, { metric: data.metric, op: data.op, effect: data.effect, value });
    } else if (!next.note) return false;
    if (rule) Object.assign(rule, next);
    else state.rules.push({ id: uid(), ...next });
  });
}

function editDiscipline() {
  const d = state.discipline;
  const num = (name, label, value) => field(label, h('input', { name, inputmode: 'decimal', value: value ?? '' }));
  formSheet('손실 한도·연패 관리', [
    num('todayPL', '오늘 손익률(%) · 손실은 -', d.todayDate === today() ? d.todayPL?.toString() : ''),
    num('dailyLimit', '일일 손실 한도(%) · 0이면 끔', String(d.dailyLimit)),
    num('streak', '현재 연속 손실 횟수', String(d.streak)),
    num('streakLimit', '쿨다운 연패 기준 · 0이면 끔', String(d.streakLimit)),
  ], (data) => {
    state.discipline = {
      todayPL: toNum(data.todayPL),
      todayDate: today(),
      dailyLimit: Math.abs(toNum(data.dailyLimit) ?? 0),
      streak: Math.max(0, Math.floor(toNum(data.streak) ?? 0)),
      streakLimit: Math.max(0, Math.floor(toNum(data.streakLimit) ?? 0)),
    };
  });
}

function removeFrom(listName, item) {
  if (!confirm('삭제할까요?')) return;
  state[listName] = state[listName].filter((x) => x !== item);
  save();
  refresh();
}

const itemActions = (onEdit, onDelete) =>
  h('span', { class: 'actions' }, btn('수정', onEdit, 'small'), btn('삭제', onDelete, 'small'));

/* ───────── 어전회의 ───────── */
function openCouncil() {
  const L = theme();
  const layer = openLayer('council', L.councilTitle, () => renderBot());
  let active = 'seungjeong';

  layer.redraw = () => {
    const symbol = selectedSymbol();
    const reports = council(symbol);
    const scroll = layer.el.firstChild?.scrollTop ?? 0;
    const seat = (id) => {
      const d = theme().departments[id];
      return h('button', {
        type: 'button',
        class: `seat seat-${id} ${reports[id].verdict}${active === id ? ' active' : ''}`,
        'aria-pressed': String(active === id),
        onclick: () => { active = id; layer.redraw(); },
      }, h('span', { class: 'icon' }, d.icon), h('b', {}, d.name), h('small', {}, d.role), verdictBadge(reports[id].verdict));
    };
    const symbols = symbolsHere();
    const picker = symbols.length
      ? h('select', {
        class: 'picker',
        'aria-label': '안건 종목',
        onchange: (e) => { state.selected[state.platform] = e.target.value; save(); refresh(); },
      }, symbols.map((s) => h('option', { value: s.id, selected: s === symbol }, `${s.name} (${s.code})`)))
      : h('p', { class: 'hint' }, '보관함에 종목을 담으면 종목별 상소를 올리옵니다.');

    const body = h('div', { class: 'council-body' },
      layerHead(theme().councilTitle, layer),
      h('div', { class: 'throne' },
        h('span', { class: 'crown' }, theme().thrownIcon),
        h('b', {}, theme().honorific),
        h('p', {}, `“${theme().councilGreeting}”`)),
      picker,
      h('div', { class: 'court' }, ['gwansang', 'byeongjo', 'saheon', 'uijeong'].map(seat), seat('seungjeong')),
      reportPanel(active, reports[active], symbol),
      defenseButtons(symbol));
    layer.el.replaceChildren(body);
    body.scrollTop = scroll;
  };
  layer.redraw();
}

function reportPanel(id, report, symbol) {
  const L = theme();
  const d = L.departments[id];
  const perSymbol = id === 'saheon' || id === 'uijeong';
  return h('article', { class: 'report' },
    h('h3', {}, `${d.icon} ${d.name}의 상소 `, verdictBadge(report.verdict)),
    id === 'seungjeong' && h('div', { class: 'lamps' }, ['good', 'watch', 'bad'].map((v) =>
      h('span', { class: `lamp ${v}${report.verdict === v ? ' on' : ''}` }, L.verdicts[v]))),
    report.lines.length || report.memos.length || report.rules.length
      ? null
      : h('p', { class: 'hint' }, `${L.honorific}, 아직 올라온 첩보가 없사옵니다. 아래에서 더해 주시옵소서.`),
    h('ul', {}, report.lines.map((t) => h('li', {}, t))),
    report.rules.map((r) => h('p', { class: 'edict' }, `📯 ${L.honorific}의 어명: ${ruleText(r)}`)),
    report.memos.map((m) => h('div', { class: 'memo' },
      h('p', {}, id === 'seungjeong' ? null : h('span', { class: `badge ${m.tone}` }, TONES[m.tone]), ` ${m.text}`),
      h('small', {}, when(m.at)),
      itemActions(() => editMemo(id, symbol, m), () => removeFrom('memos', m)))),
    h('div', { class: 'row' },
      id === 'gwansang' && btn('거시 수치 입력', editMacro),
      id === 'byeongjo' && symbol && techControls(symbol),
      id === 'byeongjo' && !symbol && btn('종목 추가', () => editSymbol()),
      id !== 'byeongjo' && btn('첩보 메모 추가', () => editMemo(id, symbol)),
      perSymbol && symbol && btn('실적일 수정', () => editSymbol(symbol)),
      id === 'seungjeong' && btn('손실 한도·연패', editDiscipline)));
}

function techControls(symbol) {
  const controls = [btn('지표 직접 입력', () => editTech(symbol))];
  if (symbol.platform === 'upbit') {
    const unit = select('unit', TIMEFRAMES, 'days');
    unit.setAttribute('aria-label', '봉 단위');
    // 객체 키 순서상 숫자가 앞서므로 일봉을 기본 선택한다.
    unit.value = 'days';
    const load = btn('업비트 시세 불러오기', () => loadUpbit(symbol, unit.value, load), 'primary');
    controls.unshift(unit, load);
  }
  return controls;
}

function defenseButtons(symbol) {
  return h('div', { class: 'defense-row' },
    btn(`🔥 ${theme().buttons.buy}`, () => startDefense('buy', symbol), 'chase'),
    btn(`😱 ${theme().buttons.sell}`, () => startDefense('sell', symbol), 'panic'));
}

/* ───────── 감정 방어 4단계 ───────── */
const normalize = (s) => s.normalize('NFC').trim().replace(/\s+/g, ' ');

function addJournal(entry, result) {
  state.journal.unshift({ id: uid(), at: Date.now(), kind: entry.kind, symbol: entry.symbol, platform: entry.platform, step: entry.step, result });
  state.journal = state.journal.slice(0, 500);
  save();
}

// 방어 도중 앱이 강제 종료된 경우도 '충언 수용'으로 남긴다.
function recoverPending() {
  try {
    const pending = JSON.parse(localStorage.getItem(PENDING_KEY));
    if (pending) addJournal(pending, 'defended');
  } catch { /* 손상된 기록은 버린다 */ }
  localStorage.removeItem(PENDING_KEY);
}

// 30초 모래시계. 화면을 보고 있는 시간만 센다.
function createHourglass(onDone) {
  const L = theme();
  let elapsed = 0;
  let previous = performance.now();
  const count = h('strong', { class: 'count', role: 'timer' }, String(BREATH_MS / 1000));
  const breath = h('p', { class: 'breath' }, L.breathIn);
  const glass = h('div', { class: 'hourglass', 'aria-hidden': 'true' },
    h('div', { class: 'bulb upper' }, h('div', { class: 'sand' })),
    h('div', { class: 'stream' }),
    h('div', { class: 'bulb lower' }, h('div', { class: 'sand' })));
  const timer = setInterval(() => {
    const now = performance.now();
    // 화면이 꺼졌다 돌아오면 그 간격은 인정하지 않는다.
    if (!document.hidden) elapsed += Math.min(now - previous, 500);
    previous = now;
    const ratio = Math.min(1, elapsed / BREATH_MS);
    glass.style.setProperty('--p', ratio.toFixed(3));
    count.textContent = String(Math.max(0, Math.ceil((BREATH_MS - elapsed) / 1000)));
    breath.textContent = Math.floor(elapsed / 5000) % 2 ? L.breathOut : L.breathIn;
    if (ratio >= 1) {
      clearInterval(timer);
      glass.classList.add('done');
      onDone();
    }
  }, 100);
  return { nodes: [glass, count, breath], stop: () => clearInterval(timer) };
}

function startDefense(kind, symbol) {
  if (!symbol) { toast('먼저 보관함에 종목을 담아 주세요.'); return; }
  const L = theme();
  const copy = L[kind];
  const record = { kind, symbol: symbol.name, platform: symbol.platform, step: 1 };
  let finished = false;
  let hourglass = null;
  let launcher = null;

  const layer = openLayer('defense', copy.title, () => {
    hourglass?.stop();
    launcher?.dispose();
    localStorage.removeItem(PENDING_KEY);
    if (!finished) {
      addJournal(record, 'defended');
      toast(L.defended);
    }
    refresh();
  });

  const show = (step, ...content) => {
    record.step = step;
    writeStorage(PENDING_KEY, record);
    layer.el.replaceChildren(h('div', { class: 'panel' },
      h('p', { class: 'steps' }, `${step} / 4 · ${copy.title} · ${symbol.name}`),
      h('div', { class: 'guard' }, botSvg('plead')),
      content,
      btn('멈추겠다 (충언 수용)', () => layer.close(), 'calm-exit')));
    layer.el.scrollTop = 0;
  };

  // 1단계
  const hourglassStep = () => {
    const next = h('button', { type: 'button', class: 'btn primary', disabled: true, onclick: briefingStep }, '30초 뒤에 열립니다');
    hourglass = createHourglass(() => {
      next.disabled = false;
      next.textContent = '다음: 간언 듣기';
    });
    show(1, h('p', { class: 'speech-big' }, L.hourglass), hourglass.nodes, next);
  };

  // 2단계
  const briefingStep = () => {
    const reports = council(symbol);
    const concerns = ['gwansang', 'byeongjo', 'saheon', 'uijeong', 'seungjeong'].map((id) => {
      const r = reports[id];
      const d = theme().departments[id];
      const detail = [...r.lines, ...r.memos.map((m) => m.text)];
      return h('div', { class: 'brief' },
        h('b', {}, `${d.icon} ${d.name} `), verdictBadge(r.verdict),
        h('ul', {}, detail.map((t) => h('li', {}, t))));
    });
    const edicts = state.rules.filter((r) => r.type === 'text' || Object.values(reports).some((x) => x.rules.includes(r)));
    show(2,
      h('p', { class: 'speech-big' }, copy.brief),
      edicts.map((r) => h('p', { class: 'edict' }, `📯 ${L.honorific}의 어명: ${ruleText(r)}`)),
      concerns,
      btn('다음: 원칙 대조', checklistStep, 'primary'));
  };

  // 3단계
  const checklistStep = () => {
    const items = [...copy.checklist, ...state.rules.filter((r) => r.type === 'text').map((r) => `나의 원칙을 어기지 않는다: ${r.note}`)];
    const next = h('button', { type: 'button', class: 'btn primary', disabled: true, onclick: pledgeStep }, '다음: 서약');
    const boxes = items.map(() => h('input', {
      type: 'checkbox',
      onchange: () => { next.disabled = !boxes.every((b) => b.checked); },
    }));
    show(3,
      h('p', { class: 'speech-big' }, '하나씩 살피고 표시하시옵소서.'),
      items.map((text, i) => h('label', { class: 'check' }, boxes[i], h('span', {}, text))),
      next);
  };

  // 4단계
  const pledgeStep = () => {
    const phrase = copy.pledge;
    const block = (e) => { e.preventDefault(); toast('서약은 직접 타이핑하셔야 하옵니다.'); };
    const pass = h('button', { type: 'button', class: 'btn danger', disabled: true }, '서약하고 진행');
    const input = h('textarea', {
      rows: '2', autocomplete: 'off', autocorrect: 'off', spellcheck: 'false', 'aria-label': '서약 문구 입력',
      onpaste: block,
      ondrop: block,
      oninput: () => { pass.disabled = normalize(input.value) !== normalize(phrase); },
      onbeforeinput: (e) => { if (e.inputType === 'insertFromPaste' || e.inputType === 'insertFromDrop') block(e); },
    });
    pass.addEventListener('click', () => {
      if (normalize(input.value) !== normalize(phrase)) return;
      finished = true;
      addJournal(record, 'proceeded');
      localStorage.removeItem(PENDING_KEY);
      grantedStep();
    });
    show(4,
      h('p', { class: 'speech-big' }, '아래 서약을 오타 없이 적어 주시옵소서.'),
      h('p', { class: 'pledge' }, phrase),
      input,
      pass);
  };

  const grantedStep = () => {
    const platform = PLATFORMS[symbol.platform];
    // 웹으로 열 때는 업비트만 해당 종목 화면으로 보낸다.
    const webUrl = symbol.platform === 'upbit' ? `${platform.url}?code=CRIX.UPBIT.${encodeURIComponent(symbol.code)}` : platform.url;
    launcher = appLauncher(platform, webUrl);
    layer.el.replaceChildren(h('div', { class: 'panel' },
      h('div', { class: 'guard' }, botSvg('calm')),
      h('p', { class: 'speech-big' }, L.proceeded),
      h('p', { class: 'hint' }, '이 앱은 주문을 대신 내지 않습니다. 플랫폼에서 직접 결정하세요.'),
      launcher.nodes,
      btn('닫기', () => layer.close())));
  };
  hourglassStep();
}

/* ───────── 출정 윤허 (문지기) ───────── */
const mobileOS = () => {
  if (/Android/i.test(navigator.userAgent)) return 'android';
  const iPad = /Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1;
  return /iPhone|iPad|iPod/.test(navigator.userAgent) || iPad ? 'ios' : null;
};

function marketLine(symbol) {
  const reports = council(symbol);
  const values = metricValues(symbol);
  const entered = Object.keys(MACRO).filter((k) => isNum(values[k]));
  const high = entered.filter((k) => values[k] >= MACRO[k].limit).map((k) => `${MACRO[k].label} ${fmt(values[k])}`);
  let macro = '거시 수치 미입력';
  if (high.length) macro = `⚠ ${high.join(', ')}`;
  else if (entered.length) macro = `거시 ${entered.length}개 항목 안정`;
  else if (Object.keys(state.macro).length) macro = '거시 수치 만료';
  const L = theme();
  return {
    verdict: reports.seungjeong.verdict,
    text: `${macro} · ${L.departments.seungjeong.name} ${symbol ? `${symbol.name} ` : ''}${verdictLabel(reports.seungjeong.verdict)}`,
  };
}

// 앱 열기 버튼 + 2초 뒤 설치·웹 대체 안내. 창이 닫힐 때 dispose()를 부른다.
function appLauncher(platform, webUrl = platform.url, { label, onGo, onReturn } = {}) {
  const os = mobileOS();
  let timer = null;
  let armed = false;
  let left = false;
  // 버튼을 누른 뒤 화면을 벗어났다가 돌아오면 onReturn을 부른다.
  const onVisibility = () => {
    if (!armed) return;
    if (document.hidden) left = true;
    else if (left) onReturn?.();
  };
  document.addEventListener('visibilitychange', onVisibility);

  const external = (text, href) =>
    h('a', { class: 'btn', href, target: '_blank', rel: 'noopener noreferrer' }, text);

  // 휴대폰이고 앱 주소가 있을 때만 앱을 부르고, 아니면 웹으로 연다.
  const useApp = Boolean(platform.app && (os || !webUrl));

  const fallback = h('div', { class: 'stack', hidden: true, role: 'status' },
    h('p', {}, `${platform.name} 앱이 열리지 않았다면 설치되어 있지 않거나 연결 주소가 바뀐 것이옵니다.`),
    os && external('앱 설치하기', platform[os]),
    webUrl && external('웹으로 열기', webUrl));

  // 사용자의 터치로 바로 이동해야 브라우저가 앱 호출을 막지 않는다.
  const go = h('a', {
    class: 'btn primary go',
    href: useApp ? platform.app : webUrl,
    target: useApp ? null : '_blank',
    rel: 'noopener noreferrer',
    onclick: () => {
      armed = true;
      left = false;
      onGo?.();
      clearTimeout(timer);
      if (useApp) timer = setTimeout(() => { if (!left) fallback.hidden = false; }, 2000);
    },
  }, label ?? `${platform.name} ${useApp ? '앱' : '웹'} 열기`);

  return {
    nodes: [go, fallback],
    dispose: () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    },
  };
}

const isWebLink = (link) => /^https?:/i.test(link);

// 저장 항목 {id, name?, link?}을 화면과 이동에 쓰는 정보로 바꾼다. 비워 둔 값은 기본값.
function resolveGate(entry) {
  const builtin = Object.hasOwn(PLATFORMS, entry.id) ? PLATFORMS[entry.id] : null;
  const preset = Object.hasOwn(PRESETS, entry.id) ? PRESETS[entry.id] : null;
  const base = builtin ?? preset ?? {};
  const name = entry.name || base.name || '투자 앱';
  const store = `https://apps.apple.com/kr/iphone/search?term=${encodeURIComponent(name)}`;
  const gate = {
    id: entry.id,
    name,
    builtin: Boolean(builtin),
    open: !entry.name && builtin ? builtin.open : `${name} 열기`,
    app: base.app,
    url: base.url,
    ios: base.ios ?? store,
    android: base.android ?? playSearch(name),
  };
  const link = entry.link ? safeLink(entry.link) : null;
  if (link && isWebLink(link)) Object.assign(gate, { app: undefined, url: link });
  else if (link) gate.app = link;
  return gate;
}

// 웹 주소나 앱 딥링크만 허용한다. 주소 형식이 아니면 null.
function safeLink(input) {
  let link = String(input ?? '').trim();
  if (!link || /\s/.test(link)) return null;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(link)) {
    if (!/^[^/]+\.[^/]+/.test(link)) return null;
    link = `https://${link}`;
  }
  if (/^(javascript|data|vbscript|file|blob|about):/i.test(link)) return null;
  if (isWebLink(link)) {
    try { return new URL(link).href; } catch { return null; }
  }
  return link;
}

// 충언 → 바로 이동하거나 30초 쉬기. 이동하지 않고 닫으면 '충언 수용'.
function openGate(id) {
  const L = theme();
  const platform = resolveGate(state.gates.find((g) => g.id === id) ?? { id });
  if (platform.builtin) {
    state.platform = id;
    save();
  }
  const line = marketLine(platform.builtin ? selectedSymbol() : null);
  const record = { kind: 'gate', symbol: platform.name, platform: id, step: 1 };
  const title = `${L.gate.title} · ${platform.name}`;
  let passed = false;
  let hourglass = null;
  let layer = null;

  const launcher = appLauncher(platform, platform.url, {
    label: L.gate.go,
    onGo: () => {
      if (passed) return;
      passed = true;
      addJournal(record, 'proceeded');
      localStorage.removeItem(PENDING_KEY);
    },
    // 앱에 다녀오면 창을 닫아, 다음 출정 때 다시 아뢴다.
    onReturn: () => layer.close(),
  });

  layer = openLayer('sheet gate', title, () => {
    hourglass?.stop();
    launcher.dispose();
    localStorage.removeItem(PENDING_KEY);
    if (!passed) {
      addJournal(record, 'defended');
      toast(L.defended);
    }
    refresh();
  });
  writeStorage(PENDING_KEY, record);

  // 쉬는 동안에도 '바로 이동'은 잠그지 않는다.
  const restArea = h('div', { class: 'stack' },
    btn(L.gate.rest, () => {
      const status = h('p', { class: 'speech-big', role: 'status' }, L.hourglass);
      hourglass = createHourglass(() => { status.textContent = L.gate.restDone; });
      restArea.replaceChildren(status, ...hourglass.nodes, btn(L.gate.leave, () => layer.close(), 'calm-exit'));
      restArea.scrollIntoView({ block: 'nearest' });
    }, 'rest'));

  layer.el.append(h('div', { class: 'panel' },
    layerHead(title, layer),
    h('div', { class: 'guard' }, botSvg('calm')),
    h('p', { class: 'speech-big' }, L.gate.brief),
    h('p', { class: 'market' }, verdictBadge(line.verdict), ` ${line.text}`),
    state.rules.filter((r) => r.type === 'text').map((r) => h('p', { class: 'edict' }, `📯 ${L.honorific}의 어명: ${r.note}`)),
    launcher.nodes,
    restArea));
}

function addGate(entry) {
  state.gates.push(entry);
  save();
}

function openAddGate() {
  const layer = openLayer('sheet add-gate', '투자 앱 추가');
  const added = new Set(state.gates.map((g) => g.id));
  const choices = [...Object.entries(PLATFORMS), ...Object.entries(PRESETS)]
    // 기본 3곳은 지웠을 때만 다시 보여 준다.
    .filter(([id]) => !(Object.hasOwn(PLATFORMS, id) && added.has(id)));
  const done = (entry) => {
    addGate(entry);
    layer.close();
    render();
    toast(`${resolveGate(entry).name} 버튼을 추가했습니다.`);
  };
  const name = h('input', { name: 'name', required: true, maxlength: '20', placeholder: '예: 키움 글로벌' });
  const link = h('input', { name: 'link', required: true, maxlength: '300', autocapitalize: 'off', placeholder: 'https://… 또는 앱이름://' });
  const form = h('form', {
    class: 'stack',
    onsubmit: (e) => {
      e.preventDefault();
      const safe = safeLink(link.value);
      if (!name.value.trim()) return;
      if (!safe) { toast('웹 주소(https://…)나 앱 딥링크를 입력하세요.'); return; }
      done({ id: `c_${uid()}`, name: name.value.trim(), link: safe });
    },
  }, field('앱 이름', name), field('웹 주소 / 딥링크', link), h('button', { type: 'submit', class: 'btn primary' }, '직접 추가'));

  layer.el.append(h('div', { class: 'panel' },
    layerHead('투자 앱 추가', layer),
    h('div', { class: 'presets' }, choices.map(([id, p]) =>
      h('button', { type: 'button', class: 'btn', disabled: added.has(id), onclick: () => done({ id }) },
        added.has(id) ? `✓ ${p.name}` : p.name))),
    h('p', { class: 'hint' }, '추가 앱은 웹사이트로 연결됩니다. 앱이 바로 열리게 하려면 편집에서 딥링크를 넣으세요.'),
    h('h3', {}, '목록에 없는 앱'),
    form));
}

function editGate(entry) {
  const gate = resolveGate(entry);
  const custom = entry.id.startsWith('c_');
  formSheet(`${gate.name} 버튼 편집`, [
    field('앱 이름', h('input', { name: 'name', maxlength: '20', required: custom, value: entry.name ?? gate.name })),
    field(custom ? '웹 주소 / 딥링크' : '웹 주소 / 딥링크 (비우면 기본값)',
      h('input', { name: 'link', maxlength: '300', required: custom, autocapitalize: 'off', value: entry.link ?? '' })),
  ], (data) => {
    const name = data.name.trim();
    const link = data.link.trim() ? safeLink(data.link) : '';
    if (link === null) { toast('웹 주소(https://…)나 앱 딥링크를 입력하세요.'); return false; }
    if (custom && (!name || !link)) return false;
    const original = resolveGate({ id: entry.id }).name;
    if (name && (custom || name !== original)) entry.name = name;
    else delete entry.name;
    if (link) entry.link = link;
    else delete entry.link;
    return true;
  });
}

let editingGates = false;

function gateList() {
  const rows = state.gates.map((entry) => {
    const gate = resolveGate(entry);
    const open = h('button', { type: 'button', class: `gate-btn gate-${gate.id}`, onclick: () => openGate(gate.id) }, gate.open);
    if (!editingGates) return open;
    return h('div', { class: 'gate-row' }, open,
      itemActions(() => editGate(entry), () => {
        if (!confirm(`${gate.name} 버튼을 삭제할까요?`)) return;
        state.gates = state.gates.filter((g) => g !== entry);
        save();
        refresh();
      }));
  });
  return [
    ...rows,
    h('button', { type: 'button', class: 'gate-add', onclick: openAddGate }, '+ 투자 앱 추가'),
    state.gates.length
      ? h('button', { type: 'button', class: 'gate-edit', 'aria-pressed': String(editingGates), onclick: () => { editingGates = !editingGates; render(); } },
        editingGates ? '편집 완료' : '✎ 버튼 편집')
      : null,
  ].filter(Boolean);
}

// 단축어 등에서 ?gate=upbit 로 들어오면 해당 플랫폼의 윤허 화면을 바로 연다.
function openGateFromUrl() {
  const key = new URLSearchParams(location.search).get('gate');
  const known = key && (Object.hasOwn(PLATFORMS, key) || Object.hasOwn(PRESETS, key) || state.gates.some((g) => g.id === key));
  if (!known) return;
  history.replaceState(null, '', location.pathname);
  if (Object.hasOwn(PLATFORMS, key)) state.platform = key;
  save();
  render();
  openGate(key);
}

/* ───────── 화면 ───────── */
let menu = 'home';
let fileMessage = '';

const VIEWS = {
  home() {
    const symbol = selectedSymbol();
    const list = symbolsHere();
    const final = council(symbol).seungjeong;
    return [
      h('div', { class: 'card summary' },
        h('span', {}, `${theme().departments.seungjeong.name} 결론`),
        verdictBadge(final.verdict),
        btn(`${theme().councilTitle} 열기`, openCouncil, 'primary')),
      h('div', { class: 'section-head' }, h('h2', {}, '즐겨찾기 보관함'), btn('＋ 종목', () => editSymbol())),
      list.length
        ? h('ul', { class: 'symbols' }, list.map((s) => h('li', { class: `card${s === symbol ? ' selected' : ''}` },
          h('button', {
            type: 'button', class: 'pick', 'aria-pressed': String(s === symbol),
            onclick: () => { state.selected[state.platform] = s.id; save(); refresh(); },
          }, h('b', {}, s.name), h('small', {}, s.code)),
          verdictBadge(council(s).byeongjo.verdict),
          itemActions(() => editSymbol(s), () => removeSymbol(s)))))
        : h('p', { class: 'empty' }, `${PLATFORMS[state.platform].name} 관심 종목을 담아 주시옵소서.`),
      defenseButtons(symbol),
      h('p', { class: 'hint' }, '실제 주문 전에 위 버튼을 눌러 한 번 걸러 보세요. 투자 조언이 아니며, 판단과 책임은 본인에게 있습니다.'),
    ];
  },

  rules() {
    return [
      h('div', { class: 'section-head' }, h('h2', {}, `${theme().rulesTitle} (나의 기준)`)),
      h('div', { class: 'row' }, btn('＋ 자동 판정 기준', () => editRule(null, 'auto'), 'primary'), btn('＋ 원칙 문장', () => editRule(null, 'text'))),
      state.rules.length
        ? h('ul', { class: 'symbols' }, state.rules.map((r) => h('li', { class: 'card' },
          h('span', { class: 'grow' }, `${r.type === 'auto' ? '⚙' : '📯'} ${ruleText(r)}`),
          itemActions(() => editRule(r), () => removeFrom('rules', r)))))
        : h('p', { class: 'empty' }, '예: RSI 32 이하 → 호기 · 금리 4.5 이상 → 흉지'),
      h('div', { class: 'section-head' }, h('h2', {}, '거시경제 수치'), btn('입력', editMacro)),
      h('ul', { class: 'card plain' }, Object.entries(MACRO).map(([k, m]) =>
        h('li', {}, `${m.label}: ${state.macro[k] ? `${fmt(state.macro[k].value)} (${when(state.macro[k].at)})` : '미입력'}`))),
      h('div', { class: 'section-head' }, h('h2', {}, '손실 한도·연패'), btn('설정', editDiscipline)),
      h('p', { class: 'card' }, `일일 한도 -${fmt(state.discipline.dailyLimit)}% · 현재 ${state.discipline.streak}연패 (기준 ${state.discipline.streakLimit})`),
    ];
  },

  journal() {
    const defended = state.journal.filter((j) => j.result === 'defended').length;
    const departed = state.journal.filter((j) => j.result === 'proceeded' && j.kind === 'gate').length;
    return [
      h('div', { class: 'section-head' }, h('h2', {}, theme().journalTitle)),
      h('p', { class: 'card' }, `🛡 방어 성공 ${defended}회 · 🚩 출정 ${departed}회 · ⚠ 강행 ${state.journal.length - defended - departed}회`),
      state.journal.length
        ? h('ul', { class: 'symbols' }, state.journal.map((j) => h('li', { class: 'card' },
          h('span', { class: 'grow' },
            h('b', {}, j.result === 'defended' ? '충언 수용(방어 성공)' : j.kind === 'gate' ? '윤허 후 출정' : '서약 후 강행'),
            h('small', {}, ` ${when(j.at)} · ${j.symbol} · ${theme().buttons[j.kind]}${j.kind === 'gate' ? '' : ` · ${j.step}단계`}`)),
          btn('삭제', () => removeFrom('journal', j), 'small'))))
        : h('p', { class: 'empty' }, '아직 기록이 없사옵니다.'),
    ];
  },

  settings() {
    const info = themeInfo();
    const picker = h('input', {
      type: 'file', accept: '.json,application/json', multiple: true, hidden: true,
      onchange: async (e) => {
        try {
          const name = await importTheme([...e.target.files]);
          fileMessage = `'${name}' 테마를 적용했습니다.`;
        } catch (err) {
          fileMessage = err.message;
        }
        e.target.value = '';
        refresh();
        toast(fileMessage);
      },
    });
    return [
      h('div', { class: 'section-head' }, h('h2', {}, '테마 팩')),
      h('div', { class: 'card stack' },
        h('p', {}, `현재 테마: ${info.name} · v${info.version} · ${info.author}`),
        btn('테마 JSON 가져오기', () => picker.click(), 'primary'),
        btn('조선 어전으로 되돌리기', () => { resetTheme(); refresh(); toast('기본 테마를 적용했습니다.'); }),
        picker,
        h('p', { class: 'hint' }, 'manifest.json과 lines.json을 함께 고르거나, 둘을 합친 JSON 하나를 고르세요. 빠진 항목은 조선 어전 값을 씁니다.')),
      h('div', { class: 'section-head' }, h('h2', {}, '캐릭터')),
      h('div', { class: 'card stack' }, btn('미니 봇 위치 초기화', () => { botPos = null; localStorage.removeItem(BOT_KEY); placeBot(); })),
      h('p', { class: 'hint' }, '모든 기록은 이 기기의 브라우저에만 저장됩니다. 브라우저 데이터를 지우면 함께 사라집니다.'),
    ];
  },
};

function render() {
  const L = theme();
  document.title = L.appTitle;
  $('#app-title').textContent = L.appTitle;
  $('#tagline').textContent = L.tagline;
  const gates = $('#gates');
  gates.classList.toggle('many', state.gates.length > 3);
  gates.replaceChildren(...gateList());
  $('#platforms').replaceChildren(...Object.entries(PLATFORMS).map(([key, p]) => h('button', {
    type: 'button', class: state.platform === key ? 'on' : '', 'aria-pressed': String(state.platform === key),
    onclick: () => { state.platform = key; save(); refresh(); },
  }, p.name)));
  const menus = { home: '🏯 보관함', rules: `📯 ${L.rulesTitle}`, journal: `📖 ${L.journalTitle}`, settings: '🎨 설정' };
  $('#menu').replaceChildren(...Object.entries(menus).map(([key, label]) => h('button', {
    type: 'button', class: menu === key ? 'on' : '', 'aria-current': menu === key ? 'page' : null,
    onclick: () => { menu = key; render(); window.scrollTo(0, 0); },
  }, label)));
  $('#view').replaceChildren(...VIEWS[menu]());
  renderBot();
}

/* ───────── 새 버전 반영 ───────── */
// 새 서비스 워커가 자리 잡으면, 열린 창이 없을 때 화면을 새로 읽는다.
function watchUpdates() {
  if (!('serviceWorker' in navigator)) return;
  const hadController = Boolean(navigator.serviceWorker.controller);
  let ready = false;
  const apply = () => { if (ready && !layers.length) location.reload(); };
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController) return;
    ready = true;
    apply();
  });
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then((registration) => {
    // 홈 화면 앱은 새로 열지 않고 되살아나므로 돌아올 때마다 확인한다.
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) return;
      registration.update().catch(() => {});
      apply();
    });
  }).catch(() => {});
}

/* ───────── 시작 ───────── */
async function start() {
  watchUpdates();
  try {
    await initTheme();
  } catch {
    $('#gates').replaceChildren(h('p', { class: 'empty' }, '테마를 불러오지 못했습니다. 웹 서버(또는 GitHub Pages)로 열었는지 확인하고 새로고침하세요.'));
    return;
  }
  loadState();
  recoverPending();
  initBot();
  render();
  openGateFromUrl();
  navigator.storage?.persist?.().catch(() => {});
}

start();
