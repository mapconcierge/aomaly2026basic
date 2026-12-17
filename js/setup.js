// 試合作成画面: ポータル一覧と設定から game.json を作る
import { prepareGame, emptySnapshot, MAX_TURNS } from './scoring.js';
import { createMap, renderState, setGame } from './map.js';
import { createAreaTool } from './areaTool.js';
import {
  parseLine, parsePortalSource, parseAreaSource, bboxToRing, ringsBounds, filterPortals, portalsToText,
} from './area.js';
import { ghGetFile, ghPutFile, gamePath, DATA_ROOT, escapeHtml } from './data.js';

const $ = (id) => document.getElementById(id);
const LSget = (k) => {
  try { return localStorage.getItem(k) || ''; } catch { return ''; }
};
const SSget = (k) => {
  try { return sessionStorage.getItem(k) || ''; } catch { return ''; }
};

let mapCtx = null;
let areaTool = null;
let lastConfig = null;
let lastPortalKey = ''; // ポータル一覧が変わったときだけ地図を移動するため
let sourcePortals = []; // 元データから読み込んだ候補ポータル
const WARN_PORTALS = 50; // 引継書の想定は10〜20個。これを超えたらエリアが広すぎる可能性を警告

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
  // 地図は常駐させ、盤面だけ差し替える（エリア指定の途中で作り直さない）
  const portalKey = game ? cfg.portals.map((p) => `${p.lat},${p.lng}`).join('|') : '';
  if (game) {
    setGame(mapCtx, game, { fit: portalKey !== lastPortalKey });
    renderState(mapCtx, emptySnapshot(game, 0), {});
  } else {
    setGame(mapCtx, null);
  }
  lastPortalKey = portalKey;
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

// ---- エリア指定でのポータル抽出 ----

const msg = (cls, text) => `<div class="${cls}">${escapeHtml(text)}</div>`;
const FORMATS = { 'iitc-bookmarks': 'IITC Bookmarks', geojson: 'GeoJSON', json: 'JSON', csv: 'CSV/TSV', text: 'テキスト', 'iitc-drawtools': 'IITC Draw Tools' };

function loadSource(text) {
  const r = parsePortalSource(text);
  sourcePortals = r.portals;
  const lines = [];
  if (r.format !== 'empty') {
    lines.push(msg(r.portals.length ? 'ok' : 'err', `${FORMATS[r.format] || r.format} として読み込み: ポータル ${r.portals.length}件`));
  }
  for (const w of r.warnings.slice(0, 5)) lines.push(msg('warn', `⚠ ${w}`));
  if (r.warnings.length > 5) lines.push(msg('warn', `⚠ ほか ${r.warnings.length - 5}件の警告`));
  $('srcMsgs').innerHTML = lines.join('');
  areaTool.setCandidates(sourcePortals, { fit: true });
  refreshArea();
}

function setBBoxInputs(rings) {
  if (!rings.length) {
    for (const id of ['bboxW', 'bboxS', 'bboxE', 'bboxN']) $(id).value = '';
    return;
  }
  const [w, s, e, n] = ringsBounds(rings);
  [$('bboxW').value, $('bboxS').value, $('bboxE').value, $('bboxN').value] = [w, s, e, n].map((v) => Math.round(v * 1e6) / 1e6);
}

/** エリアの変更後に、ボタンの状態と「範囲内 N 件」を更新する */
function refreshArea() {
  const rings = areaTool.rings;
  const mode = areaTool.mode;
  $('btnPolyDone').disabled = mode !== 'polygon';
  $('btnPolyUndo').disabled = mode === 'none';
  $('btnBBox').classList.toggle('primary', mode === 'bbox');
  $('btnPoly').classList.toggle('primary', mode === 'polygon');
  const lines = [];
  if (rings.length) {
    const f = filterPortals(sourcePortals, rings);
    lines.push(msg('ok', `エリア指定済み（${rings.length}個のポリゴン）。範囲内 ${f.portals.length}件 ／ 範囲外 ${f.outside}件` + (f.duplicates ? ` ／ 同一座標の重複 ${f.duplicates}件` : '')));
  } else if (mode === 'none') {
    lines.push(msg('hint', 'エリアはまだ指定されていません'));
  }
  $('areaMsgs').innerHTML = lines.join('');
  $('btnExtract').disabled = !(rings.length && sourcePortals.length);
}

function applyBBoxInputs() {
  const v = ['bboxW', 'bboxS', 'bboxE', 'bboxN'].map((id) => Number($(id).value));
  const [w, s, e, n] = v;
  if ($('bboxW').value === '' || v.some((x) => !Number.isFinite(x))) return;
  if (!(w < e && s < n) || Math.abs(s) > 90 || Math.abs(n) > 90 || Math.abs(w) > 180 || Math.abs(e) > 180) {
    $('areaMsgs').innerHTML = msg('err', '✗ BBOX は 西<東、南<北（緯度は±90、経度は±180以内）にしてください');
    return;
  }
  areaTool.setRings([bboxToRing([w, s, e, n])], { fit: true });
}

function loadAreaText(text) {
  const r = parseAreaSource(text);
  if (r.rings.length) areaTool.setRings(r.rings, { fit: true });
  const lines = r.rings.length ? [msg('ok', `${FORMATS[r.format] || r.format} から ${r.rings.length}個のポリゴンを読み込みました`)] : [];
  for (const w of r.warnings) lines.push(msg('warn', `⚠ ${w}`));
  if (r.format !== 'empty') $('areaMsgs').insertAdjacentHTML('beforeend', lines.join(''));
}

function extract() {
  const f = filterPortals(sourcePortals, areaTool.rings);
  const lines = [];
  if (!f.portals.length) {
    $('extractMsgs').innerHTML = msg('err', '✗ 範囲内にポータルがありません');
    return;
  }
  if ($('portalText').value.trim() && !confirm('「ポータル一覧」の内容を、抽出結果で置き換えます。よろしいですか？')) return;
  $('portalText').value = portalsToText(f.portals);
  $('portalText').dispatchEvent(new Event('input', { bubbles: true }));
  lines.push(msg('ok', `${f.portals.length}件を一覧に入れました（範囲外 ${f.outside}件、重複 ${f.duplicates}件を除外）。拠点にするポータルは行頭に ★ を付けてください`));
  if (f.portals.length > WARN_PORTALS) lines.push(msg('warn', `⚠ ${f.portals.length}件あります。想定は10〜20件です。エリアが広すぎないか確認してください`));
  else if (f.portals.length < 3) lines.push(msg('warn', '⚠ 3件未満では試合を作れません'));
  $('extractMsgs').innerHTML = lines.join('');
}

mapCtx = createMap($('map'), null, { view3d: false });
areaTool = createAreaTool(mapCtx, {
  onChange: (st) => {
    if (st.mode === 'none') setBBoxInputs(st.rings);
    $('drawHint').textContent =
      st.mode === 'bbox' ? '地図上で対角の2点をクリックしてください（Esc で中止）'
      : st.mode === 'polygon' ? `頂点をクリックして追加（現在 ${st.vertices}点）。ダブルクリックか「確定」で閉じます（Esc で中止）`
      : 'BBOX は2点クリック、ポリゴンは頂点をクリックして、ダブルクリックか「確定」で閉じます（Esc で中止）。';
    refreshArea();
  },
});

$('btnBBox').addEventListener('click', () => areaTool.startBBox());
$('btnPoly').addEventListener('click', () => areaTool.startPolygon());
$('btnPolyDone').addEventListener('click', () => {
  if (!areaTool.finishPolygon()) $('areaMsgs').innerHTML = msg('err', '✗ ポリゴンは3点以上必要です');
});
$('btnPolyUndo').addEventListener('click', () => areaTool.undoVertex());
$('btnAreaClear').addEventListener('click', () => areaTool.clear());
$('btnBBoxView').addEventListener('click', () => areaTool.setRings([bboxToRing(areaTool.viewBounds())]));
for (const id of ['bboxW', 'bboxS', 'bboxE', 'bboxN']) $(id).addEventListener('change', applyBBoxInputs);
$('btnExtract').addEventListener('click', extract);
$('srcFile').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  $('srcText').value = '';
  loadSource(await file.text());
});
$('srcText').addEventListener('input', debounce(() => loadSource($('srcText').value), 300));
$('areaFile').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (file) loadAreaText(await file.text());
});
$('areaText').addEventListener('input', debounce(() => loadAreaText($('areaText').value), 300));

for (const el of document.querySelectorAll('#portalText, .form-grid input, .form-grid select')) el.addEventListener('input', debounce(update, 300));
$('btnDownload').addEventListener('click', download);
$('btnCommit').addEventListener('click', commit);
update();
refreshArea();

function debounce(fn, ms) {
  let t;
  return () => {
    clearTimeout(t);
    t = setTimeout(fn, ms);
  };
}
