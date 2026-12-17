// 古橋研 Anomaly 得点計算エンジン（ブラウザ / Node 共通、依存なし）
//
// 得点はすべて「試合設定 game.json」と「ターンごとのスナップショット turn-XX.json」だけから
// 決定的に計算される。誰がどの環境で計算しても同じ結果になるよう、
// 内部の得点はすべて 0.1 点単位の整数（tenths）で扱う。

import {
  sphericalTriangleArea,
  makeProjection,
  convexHull,
  convexPolygonArea,
  segmentsCross,
  pointInTriangle,
} from './geo.js';

export const TEAMS = ['ENL', 'RES'];
export const NEUTRAL = 'NEU';
export const OWNERS = [NEUTRAL, ...TEAMS];
export const MAX_TURNS = 24;

export const DEFAULT_SCORING = Object.freeze({
  portal: 2, //            通常ポータル 1個あたり
  keyPortal: 5, //         拠点ポータル 1個あたり
  flipBonus: 3, //         前ターン敵陣営 → 今ターン自陣営 のポータル 1個あたり
  link: 1, //              リンク 1本あたり
  fieldBase: 3, //         CF 1枚の基本点（× 重数）
  fieldAreaCoef: 10, //    CF 面積ボーナス係数（× 面積比 × 重数）
  finalTurnMultiplier: 1, // 最終ターンの倍率（1 または 2）
  measureWindowMin: 10, // 正時から何分以内に計測するか（審判画面の警告用）
});

// ---------- 小物 ----------

const sortedPair = (a, b) => (a < b ? [a, b] : [b, a]);
const pairKey = (a, b) => sortedPair(a, b).join('|');
const tripleKey = (t) => [...t].sort().join('|');

/** 0.1点単位の整数 → 表示用文字列 */
export function fmtPts(tenths) {
  const v = tenths / 10;
  return Number.isInteger(v) ? String(v) : v.toFixed(1);
}

/** ターン t の終了時刻（＝計測時刻）。ターン0は試合開始時刻 */
export function turnEndTime(config, t) {
  return new Date(new Date(config.start).getTime() + t * 3600 * 1000);
}

/** 現在時刻から、いま何ターン目が進行中かを返す（開始前は 0、終了後は turns+1） */
export function currentTurnAt(config, now = new Date()) {
  const start = new Date(config.start).getTime();
  const elapsedH = (now.getTime() - start) / 3600000;
  if (elapsedH < 0) return 0;
  return Math.min(config.turns + 1, Math.floor(elapsedH) + 1);
}

// ---------- 試合設定 ----------

/** 試合設定を検証し、計算用に前処理する */
export function prepareGame(config) {
  const errors = [];
  if (!config || typeof config !== 'object') throw new Error('試合設定が読み込めません');
  if (!Number.isInteger(config.turns) || config.turns < 1 || config.turns > MAX_TURNS) {
    errors.push(`turns は 1〜${MAX_TURNS} の整数にしてください（現在: ${config.turns}）`);
  }
  if (Number.isNaN(new Date(config.start).getTime())) errors.push('start（開始時刻）が不正です');
  const portalsIn = Array.isArray(config.portals) ? config.portals : [];
  if (portalsIn.length < 3) errors.push('ポータルは3個以上必要です');

  const portals = new Map();
  for (const p of portalsIn) {
    if (!p.id || portals.has(p.id)) errors.push(`ポータルIDが空か重複しています: ${p.id}`);
    if (typeof p.lat !== 'number' || typeof p.lng !== 'number') errors.push(`緯度経度が不正です: ${p.id}`);
    portals.set(p.id, { ...p, key: !!p.key });
  }
  if (errors.length) throw new Error(errors.join('\n'));

  const project = makeProjection(portalsIn);
  for (const p of portals.values()) Object.assign(p, project(p));

  const hull = convexHull([...portals.values()]);
  const hullArea = convexPolygonArea(hull);
  if (!(hullArea > 0)) throw new Error('ポータルが一直線上に並んでいて、エリアの面積が0です');

  return {
    config,
    scoring: { ...DEFAULT_SCORING, ...(config.scoring || {}) },
    portals,
    portalIds: [...portals.keys()],
    hull,
    hullArea,
  };
}

// ---------- スナップショット ----------

/** スナップショットを正規化（リンク・CFを整列し重複を除く）。保存前に必ず通す */
export function normalizeSnapshot(snap) {
  const links = new Map();
  for (const [a, b] of snap.links || []) links.set(pairKey(a, b), sortedPair(a, b));
  const fields = new Map();
  for (const f of snap.fields || []) fields.set(tripleKey(f), [...f].sort());
  const portals = {};
  for (const id of Object.keys(snap.portals || {}).sort()) portals[id] = snap.portals[id];
  return {
    game: snap.game,
    turn: snap.turn,
    measuredAt: snap.measuredAt || null,
    referee: snap.referee || '',
    note: snap.note || '',
    portals,
    links: [...links.values()].sort((x, y) => pairKey(...x).localeCompare(pairKey(...y))),
    fields: [...fields.values()].sort((x, y) => tripleKey(x).localeCompare(tripleKey(y))),
  };
}

/** 保存用の JSON 文字列（キー順固定、差分が読みやすい整形） */
export function serializeSnapshot(snap) {
  const s = normalizeSnapshot(snap);
  const lines = [
    '{',
    `  "game": ${JSON.stringify(s.game)},`,
    `  "turn": ${s.turn},`,
    `  "measuredAt": ${JSON.stringify(s.measuredAt)},`,
    `  "referee": ${JSON.stringify(s.referee)},`,
    `  "note": ${JSON.stringify(s.note)},`,
    '  "portals": {',
    Object.entries(s.portals).map(([k, v]) => `    ${JSON.stringify(k)}: ${JSON.stringify(v)}`).join(',\n'),
    '  },',
    '  "links": [',
    s.links.map((l) => `    ${JSON.stringify(l)}`).join(',\n'),
    '  ],',
    '  "fields": [',
    s.fields.map((f) => `    ${JSON.stringify(f)}`).join(',\n'),
    '  ]',
    '}',
    '',
  ];
  return lines.filter((l) => l !== '').join('\n') + '\n';
}

/** 空の盤面（全ポータル中立） */
export function emptySnapshot(game, turn) {
  const portals = {};
  for (const id of game.portalIds) portals[id] = NEUTRAL;
  return { game: game.config.id, turn, measuredAt: null, referee: '', note: '', portals, links: [], fields: [] };
}

/** リンクの所属陣営（両端の所有陣営が一致しない場合は null） */
export function linkTeam(snap, [a, b]) {
  const oa = snap.portals[a];
  const ob = snap.portals[b];
  return oa === ob && TEAMS.includes(oa) ? oa : null;
}

/**
 * スナップショットの整合性チェック。
 * errors があるスナップショットは得点計算に使えない（審判画面で保存を止める）。
 */
export function validateSnapshot(game, snap) {
  const errors = [];
  const warnings = [];
  const { turns } = game.config;

  if (!Number.isInteger(snap.turn) || snap.turn < 0 || snap.turn > turns) {
    errors.push(`ターン番号が範囲外です（0〜${turns}）: ${snap.turn}`);
  }
  if (snap.game && snap.game !== game.config.id) {
    errors.push(`別の試合のデータです（${snap.game}）`);
  }

  for (const id of game.portalIds) {
    const o = snap.portals?.[id];
    if (o === undefined) errors.push(`ポータル ${id} の所有陣営が未入力です`);
    else if (!OWNERS.includes(o)) errors.push(`ポータル ${id} の所有陣営が不正です: ${o}`);
  }
  for (const id of Object.keys(snap.portals || {})) {
    if (!game.portals.has(id)) errors.push(`試合に登録されていないポータルです: ${id}`);
  }

  const linkSet = new Set();
  const validLinks = [];
  for (const l of snap.links || []) {
    const [a, b] = l;
    if (!game.portals.has(a) || !game.portals.has(b)) {
      errors.push(`未登録ポータルを含むリンク: ${a}-${b}`);
      continue;
    }
    if (a === b) {
      errors.push(`同じポータル同士のリンク: ${a}`);
      continue;
    }
    const k = pairKey(a, b);
    if (linkSet.has(k)) warnings.push(`リンクが重複しています: ${a}-${b}`);
    linkSet.add(k);
    if (!linkTeam(snap, l)) {
      errors.push(`リンク ${a}-${b} の両端が同じ陣営ではありません（${snap.portals[a]} / ${snap.portals[b]}）`);
    }
    validLinks.push(l);
  }

  // Ingress ではリンク同士は陣営を問わず交差できない
  for (let i = 0; i < validLinks.length; i++) {
    for (let j = i + 1; j < validLinks.length; j++) {
      const [a, b] = validLinks[i];
      const [c, d] = validLinks[j];
      const P = game.portals;
      if (segmentsCross(P.get(a), P.get(b), P.get(c), P.get(d))) {
        errors.push(`リンク ${a}-${b} と ${c}-${d} が交差しています（ゲーム上ありえない状態）`);
      }
    }
  }

  const fieldSet = new Set();
  for (const f of snap.fields || []) {
    if (!Array.isArray(f) || f.length !== 3 || new Set(f).size !== 3) {
      errors.push(`CF の頂点指定が不正です: ${JSON.stringify(f)}`);
      continue;
    }
    const k = tripleKey(f);
    if (fieldSet.has(k)) warnings.push(`CF が重複しています: ${f.join('-')}`);
    fieldSet.add(k);
    const [a, b, c] = f;
    for (const [x, y] of [[a, b], [b, c], [c, a]]) {
      if (!linkSet.has(pairKey(x, y))) errors.push(`CF ${f.join('-')} の辺 ${x}-${y} にリンクがありません`);
    }
    const owners = new Set(f.map((id) => snap.portals[id]));
    if (owners.size !== 1 || owners.has(NEUTRAL)) errors.push(`CF ${f.join('-')} の頂点が同じ陣営ではありません`);
  }

  if (snap.measuredAt && snap.turn > 0) {
    const end = turnEndTime(game.config, snap.turn).getTime();
    const t = new Date(snap.measuredAt).getTime();
    const win = game.scoring.measureWindowMin * 60000;
    if (t < end - 60000 || t > end + win) {
      warnings.push(`計測時刻 ${new Date(t).toLocaleString('ja-JP')} がターン${snap.turn}の計測時間帯（正時から${game.scoring.measureWindowMin}分）から外れています`);
    }
  }

  return { errors, warnings, ok: errors.length === 0 };
}

/**
 * 同じ陣営のリンク3本で閉じた三角形を CF 候補として列挙する。
 * 実際のゲームでは作成順によって CF にならない三角形もあるため、審判が確認して確定する。
 */
export function detectFieldCandidates(game, snap) {
  const adj = new Map();
  for (const l of snap.links || []) {
    const team = linkTeam(snap, l);
    if (!team) continue;
    const [a, b] = l;
    if (!adj.has(a)) adj.set(a, new Set());
    if (!adj.has(b)) adj.set(b, new Set());
    adj.get(a).add(b);
    adj.get(b).add(a);
  }
  const out = [];
  const ids = [...adj.keys()].sort();
  for (const a of ids) {
    for (const b of adj.get(a)) {
      if (b <= a) continue;
      for (const c of adj.get(b)) {
        if (c <= b || !adj.get(a).has(c)) continue;
        const P = game.portals;
        if (sphericalTriangleArea(P.get(a), P.get(b), P.get(c)) <= 0.01) continue; // 一直線（面積ほぼ0）は除外
        out.push([a, b, c]);
      }
    }
  }
  return out;
}

// ---------- CF の重数と得点 ----------

/** 三角形 outer が三角形 inner を（境界込みで）含むか */
function triangleContains(game, outer, inner) {
  const [a, b, c] = outer.map((id) => game.portals.get(id));
  return inner.every((id) => pointInTriangle(game.portals.get(id), a, b, c));
}

/**
 * 確定済み CF それぞれについて、陣営・面積・面積比・重数・得点を計算する。
 * 重数 = その CF を内側に含む自陣 CF の枚数（自分自身を含む）。
 * 得点 = (基本点 + 面積係数 × 面積比) × 重数   ※0.1点単位で四捨五入
 */
export function computeFields(game, snap) {
  const s = game.scoring;
  const fields = (snap.fields || []).map((f) => {
    const sorted = [...f].sort();
    const [a, b, c] = sorted.map((id) => game.portals.get(id));
    const area = sphericalTriangleArea(a, b, c);
    // 面積比は小数第4位に丸めてから使う（環境差による端数の揺れを避ける）
    const areaRatio = Math.round((area / game.hullArea) * 10000) / 10000;
    return { vertices: sorted, team: snap.portals[sorted[0]], area, areaRatio };
  });
  for (const f of fields) {
    f.layer = fields.filter((g) => g.team === f.team && triangleContains(game, g.vertices, f.vertices)).length;
    const perLayerTenths = s.fieldBase * 10 + Math.round(s.fieldAreaCoef * f.areaRatio * 10);
    f.pointsTenths = perLayerTenths * f.layer;
  }
  fields.sort((x, y) => (x.team.localeCompare(y.team)) || (x.layer - y.layer) || (y.area - x.area));
  return fields;
}

// ---------- ターン・試合の得点 ----------

/**
 * 1ターン分の得点。prevSnap は直前ターンの盤面（奪取ボーナス判定用、なければ null）。
 * 返り値の *Pts はすべて 0.1点単位の整数。
 */
export function scoreTurn(game, snap, prevSnap) {
  const s = game.scoring;
  const isFinal = snap.turn === game.config.turns;
  const multiplier = isFinal ? s.finalTurnMultiplier : 1;
  const fields = computeFields(game, snap);
  const teams = {};
  for (const team of TEAMS) {
    let portals = 0;
    let keyPortals = 0;
    let flips = 0;
    const flipped = [];
    for (const id of game.portalIds) {
      if (snap.portals[id] !== team) continue;
      if (game.portals.get(id).key) keyPortals++;
      else portals++;
      const prev = prevSnap?.portals?.[id];
      if (prev && prev !== NEUTRAL && prev !== team) {
        flips++;
        flipped.push(id);
      }
    }
    const links = (snap.links || []).filter((l) => linkTeam(snap, l) === team).length;
    const myFields = fields.filter((f) => f.team === team);
    const portalPts = (portals * s.portal + keyPortals * s.keyPortal) * 10;
    const flipPts = flips * s.flipBonus * 10;
    const linkPts = links * s.link * 10;
    const fieldPts = myFields.reduce((sum, f) => sum + f.pointsTenths, 0);
    const subtotal = portalPts + flipPts + linkPts + fieldPts;
    teams[team] = {
      portals,
      keyPortals,
      flips,
      flipped,
      links,
      fields: myFields.length,
      maxLayer: myFields.reduce((m, f) => Math.max(m, f.layer), 0),
      portalPts,
      flipPts,
      linkPts,
      fieldPts,
      subtotal,
      multiplier,
      total: subtotal * multiplier,
    };
  }
  return { turn: snap.turn, measuredAt: snap.measuredAt, referee: snap.referee, isFinal, scored: snap.turn > 0, teams, fields };
}

/**
 * 試合全体の得点。snapshots はターン番号 → スナップショット の Map または配列。
 * ターン0（開始時の初期盤面）は得点に含めない。途中のターンが欠けている場合は、そこまでで集計を止める。
 */
export function scoreGame(game, snapshots) {
  const byTurn = new Map();
  const list = snapshots instanceof Map ? [...snapshots.values()] : snapshots;
  for (const s of list) byTurn.set(s.turn, s);

  const warnings = [];
  const turns = [];
  const cumulative = Object.fromEntries(TEAMS.map((t) => [t, 0]));
  let prev = null;
  let lastTurn = -1;
  for (let t = 0; t <= game.config.turns; t++) {
    const snap = byTurn.get(t);
    if (!snap) {
      const later = [...byTurn.keys()].some((k) => k > t);
      if (later) warnings.push(`ターン${t}の盤面が未入力のため、ターン${t}以降は集計していません`);
      break;
    }
    const v = validateSnapshot(game, snap);
    if (!v.ok) {
      warnings.push(`ターン${t}の盤面に不整合があるため、ターン${t}以降は集計していません: ${v.errors[0]}`);
      break;
    }
    const r = scoreTurn(game, snap, prev);
    if (r.scored) for (const team of TEAMS) cumulative[team] += r.teams[team].total;
    r.cumulative = { ...cumulative };
    r.validation = v;
    turns.push(r);
    prev = snap;
    lastTurn = t;
  }

  const complete = lastTurn === game.config.turns;
  let winner = null;
  let decidedBy = null;
  if (complete) {
    const [A, B] = TEAMS;
    const final = turns[turns.length - 1].teams;
    const keys = [
      ['累計得点', (t) => cumulative[t]],
      ['最終ターンのCF点', (t) => final[t].fieldPts],
      ['最終ターンのポータル数', (t) => final[t].portals + final[t].keyPortals],
    ];
    for (const [label, f] of keys) {
      if (f(A) !== f(B)) {
        winner = f(A) > f(B) ? A : B;
        decidedBy = label;
        break;
      }
    }
    if (!winner) decidedBy = '完全な同点（引き分け）';
  }
  return { turns, totals: cumulative, lastTurn, complete, winner, decidedBy, warnings };
}

// ---------- 審判2人制の照合 ----------

/** 2つのスナップショットの差分（審判2人が別々に入力したものの照合用） */
export function diffSnapshots(a, b) {
  const A = normalizeSnapshot(a);
  const B = normalizeSnapshot(b);
  const owners = [];
  const ids = new Set([...Object.keys(A.portals), ...Object.keys(B.portals)]);
  for (const id of [...ids].sort()) {
    if (A.portals[id] !== B.portals[id]) owners.push({ id, a: A.portals[id], b: B.portals[id] });
  }
  const setDiff = (x, y, key) => {
    const ys = new Set(y.map(key));
    return x.filter((v) => !ys.has(key(v)));
  };
  const lk = (l) => pairKey(...l);
  return {
    owners,
    linksOnlyA: setDiff(A.links, B.links, lk),
    linksOnlyB: setDiff(B.links, A.links, lk),
    fieldsOnlyA: setDiff(A.fields, B.fields, tripleKey),
    fieldsOnlyB: setDiff(B.fields, A.fields, tripleKey),
    same:
      owners.length === 0 &&
      setDiff(A.links, B.links, lk).length === 0 &&
      setDiff(B.links, A.links, lk).length === 0 &&
      setDiff(A.fields, B.fields, tripleKey).length === 0 &&
      setDiff(B.fields, A.fields, tripleKey).length === 0,
  };
}
