// 테마 팩 로더: 본체와 테마를 분리하고, 누락·잘못된 항목은 조선 어전 값으로 폴백한다.
const BASE_DIR = new URL('../themes/joseon/', import.meta.url);
const STORE_KEY = 'tc.theme.v1';
const MAX_BYTES = 200 * 1024;

let base = { manifest: { colors: {} }, lines: {} };
let current = base;

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isText = (v) => typeof v === 'string' && v.trim() !== '';

// 기본 팩에 있는 키만, 같은 타입일 때만 덮어쓴다.
function mergeKnown(fallback, override) {
  if (Array.isArray(fallback)) {
    const list = Array.isArray(override) ? override : [];
    return fallback.map((item, i) => (isText(list[i]) ? list[i] : item));
  }
  if (isObject(fallback)) {
    const source = isObject(override) ? override : {};
    return Object.fromEntries(Object.keys(fallback).map((k) => [k, mergeKnown(fallback[k], source[k])]));
  }
  return isText(override) ? override : fallback;
}

function compose(pack) {
  const manifest = mergeKnown(base.manifest, pack?.manifest);
  for (const [key, value] of Object.entries(manifest.colors)) {
    if (!CSS.supports('color', value)) manifest.colors[key] = base.manifest.colors[key];
  }
  return { manifest, lines: mergeKnown(base.lines, pack?.lines) };
}

function applyColors() {
  const root = document.documentElement;
  for (const [key, value] of Object.entries(current.manifest.colors)) {
    root.style.setProperty(`--${key}`, value);
  }
  if (current.manifest.colors.bg) {
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', current.manifest.colors.bg);
  }
}

async function fetchJson(name) {
  const res = await fetch(new URL(name, BASE_DIR));
  if (!res.ok) throw new Error(`${name} ${res.status}`);
  return res.json();
}

export async function initTheme() {
  const [manifest, lines] = await Promise.all([fetchJson('manifest.json'), fetchJson('lines.json')]);
  base = { manifest, lines };
  let saved = null;
  try {
    saved = JSON.parse(localStorage.getItem(STORE_KEY));
  } catch {
    localStorage.removeItem(STORE_KEY);
  }
  current = saved ? compose(saved) : base;
  applyColors();
}

// 허용 형식: {manifest, lines} 통합 JSON 하나, 또는 manifest.json + lines.json 두 파일.
export async function importTheme(fileList) {
  const pack = {};
  for (const file of fileList) {
    if (file.size > MAX_BYTES) throw new Error('테마 파일은 200KB 이하여야 합니다.');
    let data;
    try {
      data = JSON.parse((await file.text()).replace(/^\uFEFF/, ''));
    } catch {
      throw new Error(`${file.name}: JSON 형식이 아닙니다.`);
    }
    if (!isObject(data)) throw new Error(`${file.name}: 테마 형식이 아닙니다.`);
    if (isObject(data.manifest) || isObject(data.lines)) {
      if (isObject(data.manifest)) pack.manifest = data.manifest;
      if (isObject(data.lines)) pack.lines = data.lines;
    } else if (isObject(data.colors) || isText(data.version)) {
      pack.manifest = data;
    } else if (Object.keys(data).some((k) => k in base.lines)) {
      pack.lines = data;
    } else {
      throw new Error(`${file.name}: 알 수 있는 테마 항목이 없습니다.`);
    }
  }
  if (!pack.manifest && !pack.lines) throw new Error('가져올 테마가 없습니다.');
  // manifest 없이 대사만 가져온 경우 이름을 기본 팩과 구분한다.
  pack.manifest = { name: '사용자 테마', ...pack.manifest };
  const composed = compose(pack);
  localStorage.setItem(STORE_KEY, JSON.stringify(pack));
  current = composed;
  applyColors();
  return current.manifest.name;
}

export function resetTheme() {
  localStorage.removeItem(STORE_KEY);
  current = base;
  applyColors();
}

export const theme = () => current.lines;
export const themeInfo = () => current.manifest;
