// 試合作成画面: ポータル一覧と設定から game.json を作る
import { prepareGame, emptySnapshot, MAX_TURNS } from './scoring.js';
import { createMap, renderState } from './map.js';
import { ghGetFile, ghPutFile, gamePath, DATA_ROOT, escapeHtml } from './data.js';

const $ = (id) => document.getElementById(id);
const LSget = (k) => {
  try { return localStorage.getItem(k) || ''; } catch { return ''; }
};
const SSget = (k) => {
  try { return sessionStorage.getItem(k) || ''; } catch { return ''; }
};

let mapCtx = null;
let lastConfig = null;

/** 1行をパース: [★]名前 + (Intel URL | 緯度,経度) */
function parseLine(line) {
  let s = line.trim();
  if (!s) return null;
  let key = false;
  if (/^[★*]/.test(s)) {
    key = true;
    s = s.replace(/^[★*]\s*/, '');
  }
  let m = s.match(/[?&]pll=(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/);
  let coordText;
  if (m) {
    coordText = s.match(/https?:\/\/\S+/)?.[0] || m[0];
  } else {
    m = s.match(/(-?\d{1,3}\.\d+)\s*,\s*(-?\d{1,3}\.\d+)/);
    coordText = m?.[0];
  }
  if (!m) return { error: `座標が見つかりません: ${line}` };
  const lat = Number(m[1]);
  const lng = Number(m[2]);
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return { error: `座標が範囲外です: ${line}` };
  const name = s.replace(coordText, '').replace(/[\t,、]+/g, ' ').trim() || '(名前なし)';
  return { name, lat: Math.round(lat * 1e6) / 1e6, lng: Math.round(lng * 1e6) / 1e6, key };
}

function buildConfig() {
  const msgs = [];
  const lines = $('portalText').value.split(/\r?\n/);
  const portals = [];
  for (const line of lines) {
    const r = parseLine(line);
    if (!r) continue;
    if (r.error) {
      msgs.push(`<div class="err">✗ ${escapeHtml(r.error)}</div>`);
      continue;
    }
    portals.push({ id: `P${String(portals.length + 1).padStart(2, '0')}`, ...r });
  }
  // 同一座標の重複チェック
  const seen = new Map();
  for (const p of portals) {
    const k = `${p.lat},${p.lng}`;
    if (seen.has(k)) msgs.push(`<div class="warn">⚠ ${p.id} と ${seen.get(k)} が同じ座標です</div>`);
    seen.set(k, p.id);
  }
  for (const p of portals) if (!p.key) delete p.key;
  const keyCount = portals.filter((p) => p.key).length;
  msgs.push(`<div class="${portals.length >= 3 ? 'ok' : 'warn'}">ポータル ${portals.length}個（拠点 ${keyCount}個）</div>`);
  $('parseMsgs').innerHTML = msgs.join('');

  const startLocal = $('start').value; // YYYY-MM-DDTHH:MM（日本時間として扱う）
  return {
    id: $('gid').value.trim(),
    title: $('title').value.trim() || $('gid').value.trim(),
    timezone: 'Asia/Tokyo',
    start: startLocal ? `${startLocal.slice(0, 16)}:00+09:00` : '',
    turns: Number($('turns').value),
    scoring: {
      portal: Number($('sPortal').value),
      keyPortal: Number($('sKey').value),
      flipBonus: Number($('sFlip').value),
      link: Number($('sLink').value),
      fieldBase: Number($('sBase').value),
      fieldAreaCoef: Number($('sArea').value),
      finalTurnMultiplier: Number($('sFinal').value),
      measureWindowMin: 10,
    },
    rules: { preGameKeyFarming: $('keyFarm').checked, note: $('note').value.trim() },
    portals,
  };
}

function update() {
  const cfg = buildConfig();
  const errs = [];
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(cfg.id)) errs.push('試合IDは英数字・ハイフン・アンダースコアで入力してください');
  if (!cfg.start) errs.push('開始日時を入力してください');
  if (!(cfg.turns >= 1 && cfg.turns <= MAX_TURNS)) errs.push(`ターン数は1〜${MAX_TURNS}にしてください`);
  if (cfg.start && !cfg.start.slice(14, 16).startsWith('00')) errs.push('開始時刻は正時（00分）にしてください');
  let game = null;
  try {
    game = prepareGame(cfg);
  } catch (e) {
    if (cfg.portals.length) errs.push(e.message);
  }
  if (game) {
    if (mapCtx) {
      mapCtx.map.remove();
    }
    mapCtx = createMap($('map'), game);
    renderState(mapCtx, emptySnapshot(game, 0), {});
  }
  const info = game ? [`<div class="ok">エリア面積 約${Math.round(game.hullArea).toLocaleString()} m²</div>`] : [];
  $('cfgMsgs').innerHTML = [...errs.map((e) => `<div class="err">✗ ${escapeHtml(e)}</div>`), ...info].join('');
  const ok = !errs.length && game;
  lastConfig = ok ? cfg : null;
  $('preview').textContent = JSON.stringify(cfg, null, 2);
  $('btnDownload').disabled = !ok;
  $('btnCommit').disabled = !ok || !gh();
  if (!gh()) $('commitHint').textContent = 'GitHubにコミットするには、先に審判画面の「GitHub接続設定」でトークンを設定してください（同じブラウザで共有されます）。';
}

function gh() {
  const g = {
    owner: LSget('anomaly.gh.owner'),
    repo: LSget('anomaly.gh.repo'),
    branch: LSget('anomaly.gh.branch') || 'main',
    token: LSget('anomaly.gh.token') || SSget('anomaly.gh.token'),
  };
  return g.owner && g.repo && g.token ? g : null;
}

function download() {
  if (!lastConfig) return;
  const blob = new Blob([JSON.stringify(lastConfig, null, 2) + '\n'], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'game.json';
  a.click();
  URL.revokeObjectURL(a.href);
}

async function commit() {
  const g = gh();
  if (!lastConfig || !g) return;
  const cfg = lastConfig;
  const existing = await ghGetFile(g, gamePath(cfg.id));
  if (existing && !confirm(`試合 ${cfg.id} はすでにあります。設定を上書きしますか？`)) return;
  $('btnCommit').disabled = true;
  try {
    await ghPutFile(g, gamePath(cfg.id), JSON.stringify(cfg, null, 2) + '\n', `[${cfg.id}] 試合設定を${existing ? '更新' : '作成'}`);
    const idxPath = `${DATA_ROOT}/index.json`;
    const idxFile = await ghGetFile(g, idxPath);
    const idx = idxFile ? JSON.parse(idxFile.text) : { games: [] };
    idx.games = idx.games.filter((x) => x.id !== cfg.id).map((x) => ({ ...x, default: false }));
    idx.games.unshift({ id: cfg.id, title: cfg.title, default: true });
    await ghPutFile(g, idxPath, JSON.stringify(idx, null, 2) + '\n', `[${cfg.id}] 試合一覧に追加`);
    alert('コミットしました。GitHub Pages の更新後（通常1〜2分）に観戦・審判画面で選べるようになります。');
  } catch (e) {
    alert(`コミットに失敗しました: ${e.message}`);
  } finally {
    update();
  }
}

for (const el of document.querySelectorAll('input, textarea, select')) el.addEventListener('input', debounce(update, 300));
$('btnDownload').addEventListener('click', download);
$('btnCommit').addEventListener('click', commit);
update();

function debounce(fn, ms) {
  let t;
  return () => {
    clearTimeout(t);
    t = setTimeout(fn, ms);
  };
}
