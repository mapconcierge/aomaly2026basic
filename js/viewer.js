// 観戦画面
import { TEAMS, scoreGame, fmtPts, turnEndTime, currentTurnAt } from './scoring.js';
import { loadGameIndex, loadGame, loadSnapshots, fmtTime, escapeHtml } from './data.js';
import { createMap, renderState, TEAM_COLORS } from './map.js';

const $ = (id) => document.getElementById(id);
const REFRESH_MS = 60_000;

const state = {
  game: null,
  snaps: [],
  result: null,
  mapCtx: null,
  viewTurn: null, // null = 最新に追従
  highlight: null,
  signature: '',
};

async function init() {
  const params = new URLSearchParams(location.search);
  let index;
  try {
    index = await loadGameIndex();
  } catch (e) {
    $('status').textContent = '試合一覧を読み込めませんでした';
    console.error(e);
    return;
  }
  const games = index.games || [];
  const sel = $('gameSelect');
  sel.innerHTML = games.map((g) => `<option value="${escapeHtml(g.id)}">${escapeHtml(g.title || g.id)}</option>`).join('');
  const initial = params.get('game') || games.find((g) => g.default)?.id || games[0]?.id;
  sel.value = initial;
  sel.addEventListener('change', () => {
    const u = new URL(location.href);
    u.searchParams.set('game', sel.value);
    location.href = u.toString();
  });
  $('refLink').href = `referee.html?game=${encodeURIComponent(initial)}`;

  state.game = await loadGame(initial);
  document.title = `${state.game.config.title} — 青学 AOmaly Basic`;
  state.mapCtx = createMap($('map'), state.game, { view3d: true });

  $('turnSlider').addEventListener('input', (e) => {
    const v = Number(e.target.value);
    state.viewTurn = v === state.result.lastTurn ? null : v;
    state.highlight = null;
    renderTurn();
  });
  $('prevTurn').addEventListener('click', () => stepTurn(-1));
  $('nextTurn').addEventListener('click', () => stepTurn(1));

  await refresh();
  setInterval(refresh, REFRESH_MS);
  setInterval(renderClock, 1000);
}

function stepTurn(d) {
  const s = $('turnSlider');
  const v = Math.max(Number(s.min), Math.min(Number(s.max), Number(s.value) + d));
  s.value = v;
  s.dispatchEvent(new Event('input'));
}

async function refresh() {
  try {
    const snaps = await loadSnapshots(state.game);
    const sig = JSON.stringify(snaps);
    if (sig === state.signature) return renderClock();
    state.signature = sig;
    state.snaps = snaps;
    state.result = scoreGame(state.game, snaps);
    renderAll();
  } catch (e) {
    console.error(e);
    $('statusSub').textContent = `更新に失敗しました（${e.message}）`;
  }
}

function renderAll() {
  const r = state.result;
  const slider = $('turnSlider');
  slider.max = Math.max(0, r.lastTurn);
  slider.disabled = r.lastTurn < 1;
  slider.value = state.viewTurn ?? r.lastTurn;
  renderScoreboard();
  renderClock();
  renderTurn();
  renderChart();
  renderTurnsTable();
  $('warnings').innerHTML = r.warnings.map((w) => `<div class="warn">⚠ ${escapeHtml(w)}</div>`).join('');
}

function renderScoreboard() {
  const r = state.result;
  const last = r.turns[r.turns.length - 1];
  for (const t of TEAMS) {
    $(`score${t}`).textContent = r.lastTurn >= 0 ? fmtPts(r.totals[t]) : '—';
    if (last) {
      const s = last.teams[t];
      $(`sub${t}`).textContent = `ポータル ${s.portals + s.keyPortals} ・ リンク ${s.links} ・ CF ${s.fields}（最大${s.maxLayer}重）`;
    }
  }
}

function renderClock() {
  const { config } = state.game;
  const r = state.result;
  if (!r) return;
  const tz = config.timezone || 'Asia/Tokyo';
  const now = new Date();
  const cur = currentTurnAt(config, now);
  const start = new Date(config.start);
  let status;
  let countdownTo = null;
  if (r.complete) {
    status = r.winner
      ? `<span class="${r.winner.toLowerCase()}">${r.winner} の勝利</span>`
      : '引き分け';
    $('statusSub').innerHTML = `決着: ${escapeHtml(r.decidedBy)} ・ 全${config.turns}ターン`;
  } else if (now < start) {
    status = '開始前';
    countdownTo = start;
    $('statusSub').textContent = `開始 ${fmtTime(start, tz)} ・ 全${config.turns}ターン`;
  } else if (cur > config.turns) {
    status = '最終計測の入力待ち';
    $('statusSub').textContent = `集計済み: ターン${r.lastTurn} / ${config.turns}`;
  } else {
    status = `ターン ${cur} / ${config.turns} 進行中`;
    countdownTo = turnEndTime(config, cur);
    $('statusSub').textContent = `次の計測 ${fmtTime(countdownTo, tz, false)} ・ 集計済み: ターン${Math.max(0, r.lastTurn)}`;
  }
  $('status').innerHTML = status;
  if (countdownTo) {
    const ms = Math.max(0, countdownTo - now);
    const h = Math.floor(ms / 3600000);
    const m = Math.floor((ms % 3600000) / 60000);
    const s = Math.floor((ms % 60000) / 1000);
    $('countdown').textContent = `${h > 0 ? h + ':' : ''}${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  } else {
    $('countdown').textContent = '';
  }
}

function renderTurn() {
  const r = state.result;
  const turnNo = state.viewTurn ?? r.lastTurn;
  const tr = r.turns.find((t) => t.turn === turnNo);
  const snap = state.snaps.find((s) => s.turn === turnNo);
  const tz = state.game.config.timezone || 'Asia/Tokyo';
  if (!tr || !snap) {
    $('turnLabel').textContent = 'まだ盤面がありません';
    $('breakdown').innerHTML = '';
    $('fieldsTable').innerHTML = '';
    return;
  }
  $('turnLabel').textContent = `ターン${turnNo}${turnNo === 0 ? '（初期盤面）' : ''} ・ 計測 ${fmtTime(tr.measuredAt, tz)}`;
  renderState(state.mapCtx, snap, { fields: tr.fields, highlightField: state.highlight });

  const s = state.game.scoring;
  const row = (label, key, unit) =>
    `<tr><td>${label}</td>${TEAMS.map((t) => `<td class="num">${unit(tr.teams[t])} <span class="muted">→</span> <b>${fmtPts(tr.teams[t][key])}</b></td>`).join('')}</tr>`;
  $('breakdownTitle').textContent = `ターン${turnNo}の内訳`;
  $('breakdown').innerHTML = `
    <tr><th></th><th class="enl">ENL</th><th class="res">RES</th></tr>
    ${row(`ポータル（${s.portal}点・拠点${s.keyPortal}点）`, 'portalPts', (x) => `${x.portals}+★${x.keyPortals}`)}
    ${row(`奪取ボーナス（${s.flipBonus}点）`, 'flipPts', (x) => `${x.flips}個`)}
    ${row(`リンク（${s.link}点）`, 'linkPts', (x) => `${x.links}本`)}
    ${row('CF（重数×面積）', 'fieldPts', (x) => `${x.fields}枚`)}
    <tr><td>倍率</td>${TEAMS.map((t) => `<td class="num">×${tr.teams[t].multiplier}</td>`).join('')}</tr>
    <tr><td><b>ターン得点</b></td>${TEAMS.map((t) => `<td class="num"><b>${tr.scored ? fmtPts(tr.teams[t].total) : '—'}</b></td>`).join('')}</tr>
    <tr><td>累計</td>${TEAMS.map((t) => `<td class="num">${fmtPts(tr.cumulative[t])}</td>`).join('')}</tr>`;
  $('breakdownHint').textContent = tr.scored
    ? `奪取: ${TEAMS.map((t) => `${t} ${tr.teams[t].flipped.join(', ') || 'なし'}`).join(' / ')}`
    : 'ターン0は試合開始時の初期盤面で、得点には含めません。';

  const ft = $('fieldsTable');
  if (!tr.fields.length) {
    ft.innerHTML = '<tr><td class="muted">CFはありません</td></tr>';
    return;
  }
  ft.innerHTML =
    `<tr><th>陣営</th><th>頂点</th><th>面積比</th><th>重数</th><th>得点</th></tr>` +
    tr.fields
      .map((f) => {
        const key = f.vertices.join('-');
        const sel = state.highlight && [...state.highlight].sort().join('-') === key;
        return `<tr class="clickable ${sel ? 'sel' : ''}" data-key="${key}">
          <td class="${f.team.toLowerCase()}">${f.team}</td><td>${key}</td>
          <td class="num">${(f.areaRatio * 100).toFixed(2)}%</td><td class="num">${f.layer}</td>
          <td class="num">${fmtPts(f.pointsTenths)}</td></tr>`;
      })
      .join('');
  ft.querySelectorAll('tr.clickable').forEach((tr2) =>
    tr2.addEventListener('click', () => {
      const v = tr2.dataset.key.split('-');
      state.highlight = state.highlight && state.highlight.join('-') === v.join('-') ? null : v;
      renderTurn();
    }),
  );
}

function renderTurnsTable() {
  const r = state.result;
  const tz = state.game.config.timezone || 'Asia/Tokyo';
  $('turnsTable').innerHTML =
    `<tr><th>ターン</th><th>計測</th><th class="enl">ENL</th><th class="res">RES</th><th>累計</th></tr>` +
    r.turns
      .map(
        (t) => `<tr class="clickable" data-turn="${t.turn}">
        <td>${t.turn}${t.isFinal && state.game.scoring.finalTurnMultiplier > 1 ? ' <span class="badge">×' + state.game.scoring.finalTurnMultiplier + '</span>' : ''}</td>
        <td>${fmtTime(t.measuredAt, tz, false)}</td>
        <td class="num">${t.scored ? fmtPts(t.teams.ENL.total) : '—'}</td>
        <td class="num">${t.scored ? fmtPts(t.teams.RES.total) : '—'}</td>
        <td class="num"><span class="enl">${fmtPts(t.cumulative.ENL)}</span> - <span class="res">${fmtPts(t.cumulative.RES)}</span></td></tr>`,
      )
      .join('');
  $('turnsTable').querySelectorAll('tr.clickable').forEach((row) =>
    row.addEventListener('click', () => {
      $('turnSlider').value = row.dataset.turn;
      $('turnSlider').dispatchEvent(new Event('input'));
    }),
  );
}

function renderChart() {
  const r = state.result;
  const N = state.game.config.turns;
  const W = 640;
  const H = 220;
  const pad = { l: 40, r: 44, t: 12, b: 26 };
  const maxY = Math.max(10, ...r.turns.flatMap((t) => TEAMS.map((tm) => t.cumulative[tm] / 10)));
  const niceMax = Math.ceil(maxY / 10) * 10;
  const x = (t) => pad.l + (t / N) * (W - pad.l - pad.r);
  const y = (v) => H - pad.b - (v / niceMax) * (H - pad.t - pad.b);
  let svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="累計得点の推移">`;
  for (let i = 0; i <= 4; i++) {
    const v = (niceMax / 4) * i;
    svg += `<line class="axis" x1="${pad.l}" x2="${W - pad.r}" y1="${y(v)}" y2="${y(v)}"/>`;
    svg += `<text x="${pad.l - 6}" y="${y(v) + 4}" text-anchor="end">${Math.round(v)}</text>`;
  }
  const step = N > 12 ? 2 : 1;
  for (let t = 0; t <= N; t += step) svg += `<text x="${x(t)}" y="${H - 8}" text-anchor="middle">${t}</text>`;
  for (const tm of TEAMS) {
    const pts = r.turns.map((t) => [x(t.turn), y(t.cumulative[tm] / 10)]);
    if (!pts.length) continue;
    svg += `<polyline fill="none" stroke="${TEAM_COLORS[tm]}" stroke-width="2.5" points="${pts.map((p) => p.join(',')).join(' ')}"/>`;
    for (const [px, py] of pts) svg += `<circle cx="${px}" cy="${py}" r="3" fill="${TEAM_COLORS[tm]}"/>`;
    const [lx, ly] = pts[pts.length - 1];
    svg += `<text x="${lx + 6}" y="${ly + 4}" style="fill:${TEAM_COLORS[tm]};font-weight:700">${tm}</text>`;
  }
  svg += '</svg>';
  $('chart').innerHTML = svg;
}

init();
