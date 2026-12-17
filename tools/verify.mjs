#!/usr/bin/env node
// 得点の独立検証ツール
// 使い方: node tools/verify.mjs data/games/<試合ID> [--json]
// GitHub 上の JSON だけから、観戦画面と同じエンジンで得点を再計算して表示する。

import fs from 'node:fs';
import path from 'node:path';
import { prepareGame, scoreGame, validateSnapshot, fmtPts, TEAMS } from '../js/scoring.js';

const dir = process.argv[2];
const asJson = process.argv.includes('--json');
if (!dir) {
  console.error('使い方: node tools/verify.mjs data/games/<試合ID> [--json]');
  process.exit(2);
}

const config = JSON.parse(fs.readFileSync(path.join(dir, 'game.json'), 'utf8'));
const game = prepareGame(config);
const snaps = fs
  .readdirSync(dir)
  .filter((f) => /^turn-\d+\.json$/.test(f))
  .sort()
  .map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')));

let invalid = 0;
for (const s of snaps) {
  const v = validateSnapshot(game, s);
  for (const e of v.errors) { console.error(`ターン${s.turn} エラー: ${e}`); invalid++; }
  for (const w of v.warnings) console.error(`ターン${s.turn} 警告: ${w}`);
}

const r = scoreGame(game, snaps);

if (asJson) {
  console.log(JSON.stringify({
    game: config.id,
    lastTurn: r.lastTurn,
    complete: r.complete,
    winner: r.winner,
    decidedBy: r.decidedBy,
    totals: Object.fromEntries(TEAMS.map((t) => [t, r.totals[t] / 10])),
    turns: r.turns.map((t) => ({
      turn: t.turn,
      ...Object.fromEntries(TEAMS.map((tm) => [tm, { ...t.teams[tm], total: t.teams[tm].total / 10 }])),
    })),
  }, null, 2));
} else {
  console.log(`試合: ${config.title} (${config.id})  エリア面積 ${Math.round(game.hullArea).toLocaleString()} m²`);
  console.log('ターン | ENL: ポータル 奪取 リンク CF = 計 | RES: ポータル 奪取 リンク CF = 計 | 累計 ENL-RES');
  for (const t of r.turns) {
    const part = (tm) => {
      const s = t.teams[tm];
      return `${fmtPts(s.portalPts)} ${fmtPts(s.flipPts)} ${fmtPts(s.linkPts)} ${fmtPts(s.fieldPts)} = ${t.scored ? fmtPts(s.total) : '-'}`;
    };
    console.log(`${String(t.turn).padStart(4)}   | ${part('ENL')} | ${part('RES')} | ${fmtPts(t.cumulative.ENL)}-${fmtPts(t.cumulative.RES)}`);
  }
  console.log(`累計: ENL ${fmtPts(r.totals.ENL)} / RES ${fmtPts(r.totals.RES)}`);
  console.log(r.complete ? `結果: ${r.winner ? r.winner + ' の勝利' : '引き分け'}（${r.decidedBy}）` : `進行中（集計済みターン ${r.lastTurn} / ${config.turns}）`);
  for (const w of r.warnings) console.log(`注意: ${w}`);
}
process.exit(invalid ? 1 : 0);
