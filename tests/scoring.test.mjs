// 実行: node --test tests/
import test from 'node:test';
import assert from 'node:assert/strict';
import { sphericalTriangleArea, segmentsCross, makeProjection } from '../js/geo.js';
import {
  prepareGame,
  validateSnapshot,
  detectFieldCandidates,
  computeFields,
  scoreTurn,
  scoreGame,
  normalizeSnapshot,
  serializeSnapshot,
  diffSnapshots,
} from '../js/scoring.js';

// ローカル座標（メートル）からポータルを作る
const lat0 = 35.0;
const lng0 = 135.0;
const ky = (6371008.8 * Math.PI) / 180;
const kx = Math.cos((lat0 * Math.PI) / 180) * ky;
const P = (id, x, y, key = false) => ({ id, name: id, lat: lat0 + y / ky, lng: lng0 + x / kx, key });

// A,B,C の大三角形の内側に D、さらに内側に E（A-B を底辺とする多重CF用）。F は外側
const portals = [P('A', -300, 0), P('B', 300, 0), P('C', 0, 600), P('D', 0, 300, true), P('E', 0, 100), P('F', 800, 300)];
const config = {
  id: 't',
  title: 'test',
  start: '2026-01-01T10:00:00+09:00',
  turns: 3,
  scoring: { finalTurnMultiplier: 2 },
  portals,
};
const game = prepareGame(config);

const snap = (turn, owners, links, fields = null) => {
  const s = {
    game: 't',
    turn,
    measuredAt: null,
    portals: Object.fromEntries(portals.map((p) => [p.id, owners[p.id] || 'NEU'])),
    links,
    fields: [],
  };
  s.fields = fields ?? detectFieldCandidates(game, s);
  return s;
};

test('球面三角形の面積は平面近似とほぼ一致する', () => {
  const a = sphericalTriangleArea(portals[0], portals[1], portals[2]);
  assert.ok(Math.abs(a - (600 * 600) / 2) / 180000 < 1e-3, `area=${a}`);
});

test('リンク交差判定（端点共有は交差としない）', () => {
  const proj = makeProjection(portals);
  const [A, B, C, D, , F] = portals.map(proj);
  assert.equal(segmentsCross(A, B, A, C), false);
  assert.equal(segmentsCross(A, D, B, C), false);
  assert.equal(segmentsCross(C, B, D, F), true);
});

test('エリアは凸包（A,B,F,C）', () => {
  assert.deepEqual(new Set(game.hull.map((p) => p.id)), new Set(['A', 'B', 'F', 'C']));
});

test('多重CFの重数と得点', () => {
  const E = 'ENL';
  const s = snap(1, { A: E, B: E, C: E, D: E, E: E }, [
    ['A', 'B'], ['A', 'C'], ['B', 'C'], ['A', 'D'], ['B', 'D'], ['A', 'E'], ['B', 'E'],
  ]);
  assert.equal(validateSnapshot(game, s).ok, true);
  assert.equal(s.fields.length, 3);
  const f = computeFields(game, s);
  const byKey = Object.fromEntries(f.map((x) => [x.vertices.join(''), x]));
  assert.equal(byKey.ABC.layer, 1);
  assert.equal(byKey.ABD.layer, 2);
  assert.equal(byKey.ABE.layer, 3);
  // 得点 = (3 + 10 × 面積比) × 重数（0.1点単位）
  for (const x of f) {
    assert.equal(x.pointsTenths, (30 + Math.round(10 * x.areaRatio * 10)) * x.layer);
  }
  // 面積比: ABC=180000, ABD=90000, ABE=30000。凸包 = ABC + B-F-C
  const hull = 180000 + sphericalTriangleArea(portals[1], portals[5], portals[2]);
  assert.ok(Math.abs(byKey.ABC.areaRatio - 180000 / hull) < 2e-4);
});

test('隣り合うCF（辺を共有）は重ならない', () => {
  const R = 'RES';
  const s = snap(1, { A: R, B: R, C: R, F: R }, [['A', 'B'], ['A', 'C'], ['B', 'C'], ['B', 'F'], ['C', 'F']]);
  const f = computeFields(game, s);
  assert.equal(f.length, 2);
  assert.ok(f.every((x) => x.layer === 1));
});

test('不整合の検出: 陣営違いのリンク・交差・辺のないCF', () => {
  const s1 = snap(1, { A: 'ENL', B: 'RES' }, [['A', 'B']], []);
  assert.match(validateSnapshot(game, s1).errors.join(), /同じ陣営ではありません/);
  const s2 = snap(1, { B: 'ENL', C: 'ENL', D: 'RES', F: 'RES' }, [['B', 'C'], ['D', 'F']], []);
  assert.match(validateSnapshot(game, s2).errors.join(), /交差/);
  const s3 = snap(1, { A: 'ENL', B: 'ENL', C: 'ENL' }, [['A', 'B']], [['A', 'B', 'C']]);
  assert.match(validateSnapshot(game, s3).errors.join(), /リンクがありません/);
});

test('ポータル点・拠点・奪取ボーナス・リンク点', () => {
  const prev = snap(0, { A: 'RES', B: 'RES', D: 'ENL', E: 'RES' }, [['A', 'B']]);
  const cur = snap(1, { A: 'ENL', B: 'ENL', D: 'ENL', E: 'NEU' }, [['A', 'B'], ['A', 'D']]);
  const r = scoreTurn(game, cur, prev);
  assert.equal(r.teams.ENL.portals, 2);
  assert.equal(r.teams.ENL.keyPortals, 1);
  assert.equal(r.teams.ENL.portalPts, (2 * 2 + 5) * 10);
  assert.equal(r.teams.ENL.flips, 2); // A, B（D は元々自陣、E は中立化しただけ）
  assert.equal(r.teams.ENL.linkPts, 20);
  assert.equal(r.teams.RES.flips, 0);
});

test('試合全体: ターン0は得点外、最終ターン倍率、勝敗', () => {
  const s0 = snap(0, {}, []);
  const s1 = snap(1, { A: 'ENL' }, []);
  const s2 = snap(2, { A: 'ENL', F: 'RES' }, []);
  const s3 = snap(3, { A: 'ENL', F: 'RES', B: 'RES' }, []);
  const r = scoreGame(game, [s3, s1, s0, s2]); // 順不同でもよい
  assert.equal(r.complete, true);
  // ENL: 2 + 2 + 2×2 = 8、RES: 0 + 2 + 4×2 = 10
  assert.equal(r.totals.ENL, 80);
  assert.equal(r.totals.RES, 100);
  assert.equal(r.winner, 'RES');
  assert.equal(r.decidedBy, '累計得点');
});

test('途中ターンが欠けていたらそこで集計を止める', () => {
  const r = scoreGame(game, [snap(0, {}, []), snap(2, { A: 'ENL' }, [])]);
  assert.equal(r.lastTurn, 0);
  assert.equal(r.complete, false);
  assert.equal(r.warnings.length, 1);
});

test('正規化と保存形式は往復で変わらない', () => {
  const s = snap(1, { A: 'ENL', B: 'ENL', C: 'ENL' }, [['C', 'B'], ['B', 'A'], ['A', 'C'], ['A', 'B']]);
  const n = normalizeSnapshot(s);
  assert.deepEqual(n.links, [['A', 'B'], ['A', 'C'], ['B', 'C']]);
  const again = normalizeSnapshot(JSON.parse(serializeSnapshot(n)));
  assert.deepEqual(again, n);
});

test('審判2人制の照合', () => {
  const a = snap(1, { A: 'ENL', B: 'ENL' }, [['A', 'B']]);
  const b = snap(1, { A: 'ENL', B: 'ENL', C: 'RES' }, []);
  const d = diffSnapshots(a, b);
  assert.equal(d.same, false);
  assert.deepEqual(d.owners, [{ id: 'C', a: 'NEU', b: 'RES' }]);
  assert.deepEqual(d.linksOnlyA, [['A', 'B']]);
  assert.equal(diffSnapshots(a, a).same, true);
});
