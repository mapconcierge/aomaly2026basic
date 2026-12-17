// 審判入力画面
import {
  TEAMS,
  NEUTRAL,
  validateSnapshot,
  detectFieldCandidates,
  normalizeSnapshot,
  serializeSnapshot,
  emptySnapshot,
  scoreGame,
  fmtPts,
  turnEndTime,
  currentTurnAt,
  diffSnapshots,
  linkTeam,
} from './scoring.js';
import { segmentsCross } from './geo.js';
import {
  loadGameIndex,
  loadGame,
  loadSnapshots,
  guessRepo,
  ghPutFile,
  turnPath,
  fmtTime,
  escapeHtml,
} from './data.js';
import { createMap, renderState } from './map.js';

const $ = (id) => document.getElementById(id);
const LS = {
  get: (k, d = '') => {
    try { return localStorage.getItem(k) ?? d; } catch { return d; }
  },
  set: (k, v) => {
    try { localStorage.setItem(k, v); } catch { /* 無視 */ }
  },
  del: (k) => {
    try { localStorage.removeItem(k); } catch { /* 無視 */ }
  },
};
const SS = {
  get: (k) => { try { return sessionStorage.getItem(k) || ''; } catch { return ''; } },
  set: (k, v) => { try { sessionStorage.setItem(k, v); } catch { /* 無視 */ } },
};

const st = {
  game: null,
  saved: new Map(), // turn -> 保存済みスナップショット
  turn: 0,
  snap: null, // 編集中の盤面（fields は rejected を除いた候補から都度計算）
  rejected: new Set(), // CF候補のうち「CFではない」とした三角形
  mode: 'ENL',
  linkStart: null,
  history: [],
  dirty: false,
  mapCtx: null,
  source: '', // 編集の出発点の説明
};

const pad2 = (n) => String(n).padStart(2, '0');
const triKey = (f) => [...f].sort().join('-');

// ---------- 初期化 ----------

async function init() {
  const params = new URLSearchParams(location.search);
  const index = await loadGameIndex();
  const games = index.games || [];
  $('gameSelect').innerHTML = games.map((g) => `<option value="${escapeHtml(g.id)}">${escapeHtml(g.title || g.id)}</option>`).join('');
  const gameId = params.get('game') || games.find((g) => g.default)?.id || games[0]?.id;
  $('gameSelect').value = gameId;
  $('gameSelect').addEventListener('change', () => {
    if (st.dirty && !confirm('未保存の入力があります。破棄して試合を切り替えますか？')) {
      $('gameSelect').value = st.game.config.id;
      return;
    }
    st.dirty = false;
    location.href = `referee.html?game=${encodeURIComponent($('gameSelect').value)}`;
  });
  $('viewLink').href = `index.html?game=${encodeURIComponent(gameId)}`;

  initGhSettings();
  $('refereeName').value = LS.get('anomaly.referee');
  $('refereeName').addEventListener('change', () => LS.set('anomaly.referee', $('refereeName').value.trim()));

  st.game = await loadGame(gameId);
  st.mapCtx = createMap($('map'), st.game);
  await reloadSaved();

  // 既定のターン: 進行中ターン（開始前ならターン0、終了後は最終ターン）
  const cur = Math.min(currentTurnAt(st.game.config), st.game.config.turns);
  buildTurnSelect(cur);
  selectTurn(cur);

  $('turnSelect').addEventListener('change', (e) => {
    const t = Number(e.target.value);
    if (st.dirty && !confirm('未保存の入力があります。破棄してターンを切り替えますか？')) {
      e.target.value = st.turn;
      return;
    }
    selectTurn(t);
  });
  $('btnFromPrev').addEventListener('click', () => confirmDiscard() && startFromPrev());
  $('btnOpenSaved').addEventListener('click', () => confirmDiscard() && startFromSaved());
  $('btnEmpty').addEventListener('click', () => confirmDiscard() && startFrom(emptySnapshot(st.game, st.turn), '全中立'));
  $('btnReload').addEventListener('click', async () => {
    await reloadSaved();
    buildTurnSelect(st.turn);
    toast('保存済みデータを読み込み直しました');
    render();
  });
  $('modeSeg').querySelectorAll('button').forEach((b) =>
    b.addEventListener('click', () => {
      st.mode = b.dataset.mode;
      st.linkStart = null;
      render();
    }),
  );
  $('btnUndo').addEventListener('click', undo);
  $('btnNow').addEventListener('click', () => {
    st.snap.measuredAt = new Date().toISOString();
    markDirty();
    render();
  });
  $('note').addEventListener('input', () => {
    st.snap.note = $('note').value;
    markDirty(false);
  });
  $('btnDownload').addEventListener('click', download);
  $('btnCommit').addEventListener('click', commit);
  $('compareFile').addEventListener('change', compareWithFile);
  window.addEventListener('beforeunload', (e) => {
    if (st.dirty) {
      e.preventDefault();
      e.returnValue = '';
    }
  });
}

function initGhSettings() {
  const guess = guessRepo();
  $('ghOwner').value = LS.get('anomaly.gh.owner', guess.owner);
  $('ghRepo').value = LS.get('anomaly.gh.repo', guess.repo);
  $('ghBranch').value = LS.get('anomaly.gh.branch', 'main');
  const remembered = LS.get('anomaly.gh.token');
  $('ghToken').value = remembered || SS.get('anomaly.gh.token');
  $('ghRemember').checked = !!remembered;
  const save = () => {
    LS.set('anomaly.gh.owner', $('ghOwner').value.trim());
    LS.set('anomaly.gh.repo', $('ghRepo').value.trim());
    LS.set('anomaly.gh.branch', $('ghBranch').value.trim() || 'main');
    const tok = $('ghToken').value.trim();
    SS.set('anomaly.gh.token', tok);
    if ($('ghRemember').checked) LS.set('anomaly.gh.token', tok);
    else LS.del('anomaly.gh.token');
    render();
  };
  ['ghOwner', 'ghRepo', 'ghBranch', 'ghToken', 'ghRemember'].forEach((id) => $(id).addEventListener('change', save));
  if (!$('ghToken').value) $('ghDetails').open = true;
}

function ghConfig() {
  const gh = {
    owner: $('ghOwner').value.trim(),
    repo: $('ghRepo').value.trim(),
    branch: $('ghBranch').value.trim() || 'main',
    token: $('ghToken').value.trim(),
  };
  return gh.owner && gh.repo && gh.token ? gh : null;
}

async function reloadSaved() {
  const gh = ghConfig();
  let snaps;
  try {
    // トークンがあれば GitHub API から最新を取る（Pages の反映待ち・キャッシュを避ける）
    snaps = await loadSnapshots(st.game, gh);
  } catch (e) {
    console.warn(e);
    toast(`GitHubから読めなかったので、公開ページのデータを使います（${e.message}）`, true);
    snaps = await loadSnapshots(st.game, null);
  }
  st.saved = new Map(snaps.map((s) => [s.turn, normalizeSnapshot(s)]));
}

function buildTurnSelect(selected) {
  const { config } = st.game;
  const tz = config.timezone || 'Asia/Tokyo';
  let html = '';
  for (let t = 0; t <= config.turns; t++) {
    const mark = st.saved.has(t) ? '✓' : '　';
    const label = t === 0 ? '初期盤面' : `${fmtTime(turnEndTime(config, t), tz)} 計測`;
    html += `<option value="${t}">${mark} ターン${pad2(t)}（${label}）</option>`;
  }
  $('turnSelect').innerHTML = html;
  $('turnSelect').value = selected;
}

function confirmDiscard() {
  return !st.dirty || confirm('未保存の入力があります。破棄しますか？');
}

function selectTurn(t) {
  st.turn = t;
  $('turnSelect').value = t;
  if (st.saved.has(t)) startFromSaved();
  else startFromPrev();
}

function startFromSaved() {
  const s = st.saved.get(st.turn);
  if (!s) return toast('このターンはまだ保存されていません', true);
  startFrom(s, `保存済みのターン${st.turn}`, true);
}

function startFromPrev() {
  // 直前の保存済みターンを探す
  for (let t = st.turn - 1; t >= 0; t--) {
    if (st.saved.has(t)) {
      const base = st.saved.get(t);
      return startFrom({ ...base, turn: st.turn, measuredAt: null, note: '' }, `ターン${t}から引き継ぎ`);
    }
  }
  startFrom(emptySnapshot(st.game, st.turn), '全中立（引き継げる盤面なし）');
}

function startFrom(base, sourceLabel, keepMeta = false) {
  const snap = normalizeSnapshot(JSON.parse(JSON.stringify(base)));
  snap.turn = st.turn;
  snap.game = st.game.config.id;
  // 盤面に無いポータルは中立で補う
  for (const id of st.game.portalIds) if (!snap.portals[id]) snap.portals[id] = NEUTRAL;
  // 元の盤面で確定されていなかった候補は「CFではない」として引き継ぐ
  const candidates = detectFieldCandidates(st.game, snap);
  const confirmed = new Set((base.fields || []).map(triKey));
  st.rejected = new Set(candidates.map(triKey).filter((k) => base.fields && !confirmed.has(k)));
  if (!keepMeta) {
    snap.measuredAt = null;
    snap.note = '';
  }
  st.snap = snap;
  st.history = [];
  st.linkStart = null;
  st.source = sourceLabel;
  st.dirty = false;
  $('note').value = snap.note || '';
  render();
}

// ---------- 編集操作 ----------

function pushHistory() {
  st.history.push(JSON.stringify({ snap: st.snap, rejected: [...st.rejected] }));
  if (st.history.length > 100) st.history.shift();
}

function undo() {
  const h = st.history.pop();
  if (!h) return toast('取り消せる操作がありません');
  const { snap, rejected } = JSON.parse(h);
  st.snap = snap;
  st.rejected = new Set(rejected);
  st.linkStart = null;
  markDirty(false);
  render();
}

function markDirty(stampTime = true) {
  st.dirty = true;
  if (stampTime && !st.snap.measuredAt) st.snap.measuredAt = new Date().toISOString();
}

function setOwner(id, owner) {
  const before = st.snap.portals[id];
  if (before === owner) return;
  pushHistory();
  st.snap.portals[id] = owner;
  const removed = st.snap.links.filter((l) => l.includes(id));
  st.snap.links = st.snap.links.filter((l) => !l.includes(id));
  markDirty();
  if (removed.length) toast(`${id} が ${before} → ${owner} になったので、${id} のリンク${removed.length}本を削除しました`);
  render();
}

function toggleLink(a, b) {
  const P = st.game.portals;
  const idx = st.snap.links.findIndex((l) => l.includes(a) && l.includes(b));
  if (idx >= 0) {
    pushHistory();
    st.snap.links.splice(idx, 1);
    markDirty();
    toast(`リンク ${a}-${b} を削除しました`);
    return render();
  }
  const oa = st.snap.portals[a];
  const ob = st.snap.portals[b];
  if (oa !== ob || !TEAMS.includes(oa)) {
    return toast(`${a}（${oa}）と ${b}（${ob}）は同じ陣営ではないので、リンクを張れません。先に所有陣営を入力してください`, true);
  }
  const crossing = st.snap.links.filter(([c, d]) => segmentsCross(P.get(a), P.get(b), P.get(c), P.get(d)));
  if (crossing.length) {
    return toast(`${a}-${b} は既存のリンク ${crossing.map((l) => l.join('-')).join(', ')} と交差します。ゲーム上は先にそちらが消えているはずなので、確認して削除してから張ってください`, true);
  }
  pushHistory();
  st.snap.links.push([a, b].sort());
  markDirty();
  render();
}

function onPortalClick(id) {
  if (st.mode === 'link') {
    if (!st.linkStart) {
      st.linkStart = id;
    } else if (st.linkStart === id) {
      st.linkStart = null;
    } else {
      const a = st.linkStart;
      st.linkStart = null;
      toggleLink(a, id);
      render(); // 失敗時（トーストのみ）も選択状態の表示を更新する
      return;
    }
    render();
  } else {
    setOwner(id, st.mode);
  }
}

// ---------- 現在の盤面（CF確定込み） ----------

function currentSnapshot() {
  const candidates = detectFieldCandidates(st.game, st.snap);
  const fields = candidates.filter((f) => !st.rejected.has(triKey(f)));
  return { ...st.snap, fields, referee: $('refereeName').value.trim() };
}

// ---------- 描画 ----------

function render() {
  const snap = currentSnapshot();
  const candidates = detectFieldCandidates(st.game, st.snap);
  const v = validateSnapshot(st.game, snap);

  // 試合全体を、編集中の盤面で置き換えて再計算
  const all = new Map(st.saved);
  all.set(st.turn, snap);
  const result = scoreGame(st.game, [...all.values()]);
  const tr = result.turns.find((t) => t.turn === st.turn);

  renderState(st.mapCtx, snap, {
    fields: tr ? tr.fields : [],
    pendingFields: candidates.filter((f) => st.rejected.has(triKey(f))),
    selected: st.linkStart,
    onPortalClick,
  });

  // モード表示
  $('modeSeg').querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.mode === st.mode));
  $('modeHint').textContent =
    st.mode === 'link'
      ? st.linkStart
        ? `始点 ${st.linkStart} を選択中。終点のポータルをクリック（既存リンクなら削除、同じポータルで解除）`
        : 'リンクの始点のポータルをクリック'
      : `クリックしたポータルを ${st.mode === 'NEU' ? '中立' : st.mode} にします`;

  // ターン情報
  const { config } = st.game;
  const tz = config.timezone || 'Asia/Tokyo';
  $('turnInfo').textContent = `編集の出発点: ${st.source}${st.dirty ? '（未保存の変更あり）' : ''}`;

  // ポータル一覧
  const counts = { ENL: 0, RES: 0, NEU: 0 };
  for (const id of st.game.portalIds) counts[snap.portals[id]]++;
  $('portalCount').innerHTML = `<span class="enl">ENL ${counts.ENL}</span> / <span class="res">RES ${counts.RES}</span> / <span class="neu">中立 ${counts.NEU}</span>`;
  $('portalList').innerHTML = st.game.portalIds
    .map((id) => {
      const p = st.game.portals.get(id);
      const o = snap.portals[id];
      const btn = (val, label) =>
        `<button class="${val.toLowerCase()} ${o === val ? 'on' : ''}" data-id="${id}" data-owner="${val}">${label}</button>`;
      return `<div class="row ${st.linkStart === id ? 'sel' : ''}">
        <b class="num">${escapeHtml(id)}</b>
        <span class="name">${p.key ? '★ ' : ''}${escapeHtml(p.name || '')}</span>
        <span class="seg owner">${btn('ENL', 'ENL')}${btn('RES', 'RES')}${btn('NEU', '中立')}</span>
      </div>`;
    })
    .join('');
  $('portalList').querySelectorAll('button[data-owner]').forEach((b) =>
    b.addEventListener('click', () => setOwner(b.dataset.id, b.dataset.owner)),
  );

  // リンク一覧
  $('linkCount').textContent = `${snap.links.length}本`;
  $('linkList').innerHTML =
    snap.links
      .map((l) => {
        const t = linkTeam(snap, l) || '不整合';
        return `<div class="row"><span class="grow"><span class="${t.toLowerCase()}">●</span> ${l.join(' – ')}</span>
          <button class="small" data-a="${l[0]}" data-b="${l[1]}">削除</button></div>`;
      })
      .join('') || '<div class="hint">リンクはありません。「リンク」モードで2つのポータルを順にクリックします。</div>';
  $('linkList').querySelectorAll('button[data-a]').forEach((b) => b.addEventListener('click', () => toggleLink(b.dataset.a, b.dataset.b)));

  // CF候補
  const fieldInfo = new Map((tr ? tr.fields : []).map((f) => [f.vertices.join('-'), f]));
  const confirmedCount = candidates.filter((f) => !st.rejected.has(triKey(f))).length;
  $('fieldCount').textContent = `${confirmedCount}枚確定 / 候補${candidates.length}`;
  $('fieldList').innerHTML =
    candidates
      .map((f) => {
        const k = triKey(f);
        const info = fieldInfo.get(k);
        const team = snap.portals[f[0]];
        return `<div class="row"><label class="grow"><input type="checkbox" data-k="${k}" ${st.rejected.has(k) ? '' : 'checked'}>
          <span class="${team.toLowerCase()}">●</span> ${k}</label>
          <span class="muted num">${info ? `${info.layer}重 ・ ${fmtPts(info.pointsTenths)}点` : 'CFではない'}</span></div>`;
      })
      .join('') || '<div class="hint">リンクで閉じた三角形はありません。</div>';
  $('fieldList').querySelectorAll('input[data-k]').forEach((cb) =>
    cb.addEventListener('change', () => {
      pushHistory();
      if (cb.checked) st.rejected.delete(cb.dataset.k);
      else st.rejected.add(cb.dataset.k);
      markDirty(false);
      render();
    }),
  );

  // 入力チェック
  const msgs = [
    ...v.errors.map((e) => `<div class="err">✗ ${escapeHtml(e)}</div>`),
    ...v.warnings.map((w) => `<div class="warn">⚠ ${escapeHtml(w)}</div>`),
  ];
  if (!snap.measuredAt) msgs.push('<div class="warn">⚠ 計測時刻が未設定です（保存時に現在時刻が入ります）</div>');
  const prevMissing = st.turn > 0 && ![...Array(st.turn).keys()].every((t) => st.saved.has(t));
  if (prevMissing) msgs.push('<div class="warn">⚠ これより前に未保存のターンがあります。得点はそこまでしか集計されません</div>');
  if (!msgs.length) msgs.push('<div class="ok">✓ 問題ありません</div>');
  $('msgs').innerHTML = msgs.join('');

  // 得点プレビュー
  if (tr) {
    const cell = (t, k) => `<td class="num">${fmtPts(tr.teams[t][k])}</td>`;
    $('preview').innerHTML = `
      <tr><th>ターン${st.turn}</th><th class="enl">ENL</th><th class="res">RES</th></tr>
      <tr><td>ポータル</td>${TEAMS.map((t) => cell(t, 'portalPts')).join('')}</tr>
      <tr><td>奪取</td>${TEAMS.map((t) => cell(t, 'flipPts')).join('')}</tr>
      <tr><td>リンク</td>${TEAMS.map((t) => cell(t, 'linkPts')).join('')}</tr>
      <tr><td>CF</td>${TEAMS.map((t) => cell(t, 'fieldPts')).join('')}</tr>
      <tr><td><b>ターン得点</b>${tr.teams.ENL.multiplier > 1 ? `（×${tr.teams.ENL.multiplier}）` : ''}</td>${TEAMS.map((t) => `<td class="num"><b>${tr.scored ? fmtPts(tr.teams[t].total) : '—'}</b></td>`).join('')}</tr>
      <tr><td>累計</td>${TEAMS.map((t) => `<td class="num">${fmtPts(tr.cumulative[t])}</td>`).join('')}</tr>`;
  } else {
    $('preview').innerHTML = `<tr><td class="muted">入力に不整合があるか、前のターンが未保存のため計算できません</td></tr>`;
  }

  // 保存欄
  $('measuredAt').value = snap.measuredAt ? fmtTime(snap.measuredAt, tz) + `（${snap.measuredAt}）` : '';
  const gh = ghConfig();
  $('btnCommit').disabled = !v.ok || !gh;
  $('saveHint').textContent = !v.ok
    ? '入力チェックのエラーを直すと保存できます。'
    : !gh
      ? 'GitHubにコミットするには、下の「GitHub接続設定」を入力してください。JSONをダウンロードして手動でコミットすることもできます。'
      : `保存先: ${gh.owner}/${gh.repo} の ${turnPath(config.id, st.turn)}（${gh.branch}）`;
}

// ---------- 保存 ----------

function finalSnapshot() {
  const snap = currentSnapshot();
  if (!snap.measuredAt) snap.measuredAt = new Date().toISOString();
  snap.note = $('note').value.trim();
  return normalizeSnapshot(snap);
}

function download() {
  const snap = finalSnapshot();
  const blob = new Blob([serializeSnapshot(snap)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `turn-${pad2(st.turn)}.json`;
  a.click();
  URL.revokeObjectURL(a.href);
}

async function commit() {
  const gh = ghConfig();
  const snap = finalSnapshot();
  const v = validateSnapshot(st.game, snap);
  if (!v.ok) return toast('入力チェックのエラーを直してください', true);
  if (!snap.referee) {
    const name = prompt('審判名を入力してください');
    if (!name) return;
    $('refereeName').value = name.trim();
    LS.set('anomaly.referee', name.trim());
    snap.referee = name.trim();
  }
  const all = new Map(st.saved);
  all.set(st.turn, snap);
  const tr = scoreGame(st.game, [...all.values()]).turns.find((t) => t.turn === st.turn);
  const scoreText = tr ? ` ENL ${fmtPts(tr.teams.ENL.total)} / RES ${fmtPts(tr.teams.RES.total)}` : '';
  const verb = st.saved.has(st.turn) ? '修正' : '計測';
  const message = `[${st.game.config.id}] turn ${pad2(st.turn)} ${verb}:${scoreText} (審判: ${snap.referee})`;
  if (st.saved.has(st.turn) && !confirm(`ターン${st.turn}はすでに保存されています。上書きしますか？（履歴はGitに残ります）`)) return;

  $('btnCommit').disabled = true;
  $('btnCommit').textContent = 'コミット中…';
  try {
    const res = await ghPutFile(gh, turnPath(st.game.config.id, st.turn), serializeSnapshot(snap), message);
    st.saved.set(st.turn, snap);
    st.snap = { ...snap };
    st.dirty = false;
    st.source = `保存済みのターン${st.turn}`;
    buildTurnSelect(st.turn);
    toast(`コミットしました。観戦画面への反映は GitHub Pages の更新後（通常1〜2分）です`);
    if (res.commitUrl) console.info('commit:', res.commitUrl);
  } catch (e) {
    console.error(e);
    toast(`コミットに失敗しました: ${e.message}`, true);
  } finally {
    $('btnCommit').textContent = 'GitHubにコミット';
    render();
  }
}

// ---------- 照合 ----------

async function compareWithFile(e) {
  const file = e.target.files[0];
  if (!file) return;
  let other;
  try {
    other = JSON.parse(await file.text());
  } catch {
    $('compareResult').innerHTML = '<div class="err">JSONとして読めませんでした</div>';
    return;
  }
  const mine = currentSnapshot();
  const notes = [];
  if (other.turn !== mine.turn) notes.push(`<div class="warn">⚠ ターン番号が違います（相手: ${other.turn} / 自分: ${mine.turn}）</div>`);
  const d = diffSnapshots(mine, other);
  if (d.same) notes.push('<div class="ok">✓ 2人の入力は一致しています</div>');
  for (const o of d.owners) notes.push(`<div class="err">所有陣営: ${o.id} 自分=${o.a} / 相手=${o.b}</div>`);
  for (const l of d.linksOnlyA) notes.push(`<div class="err">リンク ${l.join('-')}: 自分だけが入力</div>`);
  for (const l of d.linksOnlyB) notes.push(`<div class="err">リンク ${l.join('-')}: 相手だけが入力</div>`);
  for (const f of d.fieldsOnlyA) notes.push(`<div class="warn">CF ${f.join('-')}: 自分だけが確定</div>`);
  for (const f of d.fieldsOnlyB) notes.push(`<div class="warn">CF ${f.join('-')}: 相手だけが確定</div>`);
  $('compareResult').innerHTML = notes.join('');
  e.target.value = '';
}

// ---------- トースト ----------

let toastTimer = null;
function toast(msg, isErr = false) {
  let el = document.querySelector('.toast');
  if (!el) {
    el = document.createElement('div');
    el.className = 'toast';
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.classList.toggle('err', isErr);
  el.style.display = 'block';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.style.display = 'none'), isErr ? 6000 : 3500);
}

init().catch((e) => {
  console.error(e);
  toast(`初期化に失敗しました: ${e.message}`, true);
});
