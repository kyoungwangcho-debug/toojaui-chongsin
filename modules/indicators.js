// 기술적 지표 계산. 입력 배열은 항상 과거 → 최신 순서.
const last = (a) => a[a.length - 1];

export function sma(values, period) {
  if (values.length < period) return null;
  return values.slice(-period).reduce((s, v) => s + v, 0) / period;
}

export function emaSeries(values, period) {
  if (values.length < period) return [];
  const k = 2 / (period + 1);
  let prev = values.slice(0, period).reduce((s, v) => s + v, 0) / period;
  const out = [prev];
  for (let i = period; i < values.length; i++) {
    prev = values[i] * k + prev * (1 - k);
    out.push(prev);
  }
  return out;
}

// Wilder 방식 RSI
export function rsi(values, period = 14) {
  if (values.length <= period) return null;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i < values.length; i++) {
    const d = values[i] - values[i - 1];
    const up = Math.max(d, 0);
    const down = Math.max(-d, 0);
    if (i <= period) {
      gain += up / period;
      loss += down / period;
    } else {
      gain = (gain * (period - 1) + up) / period;
      loss = (loss * (period - 1) + down) / period;
    }
  }
  if (loss === 0) return gain === 0 ? 50 : 100;
  return 100 - 100 / (1 + gain / loss);
}

// cross: 1 = 직전 봉 대비 골든크로스, -1 = 데드크로스, 0 = 교차 없음
export function macd(values, fast = 12, slow = 26, signalPeriod = 9) {
  if (values.length < slow + signalPeriod) return null;
  const f = emaSeries(values, fast).slice(slow - fast);
  const s = emaSeries(values, slow);
  const line = s.map((v, i) => f[i] - v);
  const signal = emaSeries(line, signalPeriod);
  const hist = signal.map((v, i) => line[i + signalPeriod - 1] - v);
  const now = last(hist);
  const before = hist[hist.length - 2];
  let cross = 0;
  if (before !== undefined && before <= 0 && now > 0) cross = 1;
  if (before !== undefined && before >= 0 && now < 0) cross = -1;
  return { macd: last(line), signal: last(signal), hist: now, cross };
}

export function bollinger(values, period = 20, width = 2) {
  const mid = sma(values, period);
  if (mid === null) return null;
  const slice = values.slice(-period);
  const sd = Math.sqrt(slice.reduce((s, v) => s + (v - mid) ** 2, 0) / period);
  const upper = mid + width * sd;
  const lower = mid - width * sd;
  const percentB = sd === 0 ? 0.5 : (last(values) - lower) / (upper - lower);
  return { upper, mid, lower, percentB };
}

export function analyze(closes, volumes = []) {
  const m = macd(closes);
  const bb = bollinger(closes);
  // 마지막 봉은 진행 중이므로 거래량은 마지막 완성 봉을 그 앞 20개 평균과 비교한다.
  let volumeRatio = null;
  if (volumes.length >= 22) {
    const avg = sma(volumes.slice(0, -2), 20);
    if (avg > 0) volumeRatio = volumes[volumes.length - 2] / avg;
  }
  return {
    price: closes.length ? last(closes) : null,
    rsi: rsi(closes),
    macdCross: m ? m.cross : null,
    macdHist: m ? m.hist : null,
    ma20: sma(closes, 20),
    ma60: sma(closes, 60),
    percentB: bb ? bb.percentB : null,
    volumeRatio,
  };
}

// 업비트 공개 시세 (API 키 불필요). unit: 'days' 또는 분 단위 숫자 문자열.
export async function fetchUpbit(market, unit = 'days') {
  const path = unit === 'days' ? 'days' : `minutes/${unit}`;
  const res = await fetch(
    `https://api.upbit.com/v1/candles/${path}?market=${encodeURIComponent(market)}&count=200`,
    { signal: AbortSignal.timeout?.(8000) },
  );
  if (res.status === 429) throw new Error('업비트 요청 제한입니다. 10초 뒤 다시 시도하세요.');
  if (!res.ok) throw new Error(`업비트 시세를 가져오지 못했습니다 (${res.status}). 코드를 확인하세요. 예: KRW-BTC`);
  const rows = (await res.json()).reverse();
  if (!rows.length) throw new Error('시세 데이터가 없습니다.');
  return analyze(rows.map((r) => r.trade_price), rows.map((r) => r.candle_acc_trade_volume));
}
