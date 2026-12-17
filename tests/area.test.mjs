// 実行: node --test tests/
// フィクスチャ（tests/fixtures）の IITC 形式は想定形式。実際の IITC の書き出しでの確認は未実施。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  parseLine, parsePortalSource, parseAreaSource, bboxToRing, circleToRing,
  pointInRing, filterPortals, portalsToText, ringsBounds,
} from '../js/area.js';

const fx = (n) => readFileSync(new URL(`./fixtures/${n}`, import.meta.url), 'utf8');
// フィクスチャのポータル: A,B,C,D,E が正方形 [139.700,139.710]x[35.660,35.670] の内側、F,G,H が外側、A2 は A と同座標
const square = bboxToRing([139.7, 35.66, 139.71, 35.67]);

test('parseLine: 名前+Intel URL / 緯度,経度 / ★拠点 / 不正', () => {
  assert.deepEqual(parseLine('★像\thttps://intel.ingress.com/?pll=35.681234,139.767123'), { name: '像', lat: 35.681234, lng: 139.767123, key: true });
  assert.deepEqual(parseLine('時計\t35.6820,139.7660'), { name: '時計', lat: 35.682, lng: 139.766, key: false });
  assert.match(parseLine('名前だけ').error, /座標/);
  assert.match(parseLine('x 95.0,139.0').error, /範囲外/);
  assert.equal(parseLine('   '), null);
});

test('IITC Bookmarks を読む', () => {
  const r = parsePortalSource(fx('iitc-bookmarks.json'));
  assert.equal(r.format, 'iitc-bookmarks');
  assert.equal(r.portals.length, 9);
  assert.deepEqual(r.portals[0], { name: 'Portal A', lat: 35.662, lng: 139.702 });
});

test('CSV（ヘッダあり・引用符）を読む', () => {
  const r = parsePortalSource(fx('portals.csv'));
  assert.equal(r.format, 'csv');
  assert.equal(r.portals.length, 9);
  assert.equal(r.portals[1].name, 'Portal B');
  const tsv = parsePortalSource('名前\t緯度\t経度\n駅\t35.1\t139.2');
  assert.deepEqual(tsv.portals, [{ name: '駅', lat: 35.1, lng: 139.2 }]);
});

test('GeoJSON Point / 汎用 JSON / テキストを読む', () => {
  const g = parsePortalSource(JSON.stringify({ type: 'FeatureCollection', features: [
    { type: 'Feature', properties: { name: 'X' }, geometry: { type: 'Point', coordinates: [139.7, 35.66] } },
    { type: 'Feature', properties: {}, geometry: { type: 'MultiPoint', coordinates: [[139.71, 35.67], [139.72, 35.68]] } },
  ] }));
  assert.equal(g.format, 'geojson');
  assert.equal(g.portals.length, 3);
  assert.deepEqual(g.portals[0], { name: 'X', lat: 35.66, lng: 139.7 });
  const j = parsePortalSource('[{"title":"T","latitude":35.1,"longitude":139.2}]');
  assert.deepEqual(j.portals, [{ name: 'T', lat: 35.1, lng: 139.2 }]);
  const t = parsePortalSource('★中央\thttps://intel.ingress.com/?pll=35.6,139.7\nゴミ行');
  assert.equal(t.format, 'text');
  assert.equal(t.portals.length, 1);
  assert.equal(t.portals[0].key, true);
  assert.equal(t.warnings.length, 1);
});

test('不正入力: 空 / 壊れた JSON / 緯度経度の取り違え', () => {
  assert.equal(parsePortalSource('').format, 'empty');
  assert.match(parsePortalSource('{oops').warnings[0], /JSON/);
  const swapped = parsePortalSource('[{"name":"a","lat":139.7,"lng":35.6}]');
  assert.equal(swapped.portals.length, 0);
  assert.match(swapped.warnings[0], /逆/);
});

test('GeoJSON ポリゴン / MultiPolygon / Draw Tools を読む', () => {
  const a = parseAreaSource(fx('area-square.geojson'));
  assert.equal(a.format, 'geojson');
  assert.equal(a.rings.length, 1);
  assert.deepEqual(ringsBounds(a.rings), [139.7, 35.66, 139.71, 35.67]);
  const m = parseAreaSource(JSON.stringify({ type: 'MultiPolygon', coordinates: [[[[0, 0], [1, 0], [1, 1], [0, 0]]], [[[5, 5], [6, 5], [6, 6]]]] }));
  assert.equal(m.rings.length, 2);
  assert.deepEqual(m.rings[1][3], [5, 5]); // 閉じていないリングは閉じられる
  const d = parseAreaSource(fx('iitc-drawtools.json'));
  assert.equal(d.format, 'iitc-drawtools');
  assert.equal(d.rings.length, 1); // marker は無視
  assert.equal(d.rings[0].length, 4);
  assert.equal(parseAreaSource('{"type":"Point","coordinates":[0,0]}').rings.length, 0);
});

test('pointInRing: 内側・外側・境界・凹多角形', () => {
  assert.equal(pointInRing(139.705, 35.665, square), true);
  assert.equal(pointInRing(139.715, 35.665, square), false);
  assert.equal(pointInRing(139.7, 35.665, square), true); // 辺の上
  assert.equal(pointInRing(139.71, 35.67, square), true); // 頂点
  // L 字（凹）: 右上の切り欠きは外側
  const L = [[0, 0], [2, 0], [2, 1], [1, 1], [1, 2], [0, 2], [0, 0]];
  assert.equal(pointInRing(0.5, 1.5, L), true);
  assert.equal(pointInRing(1.5, 1.5, L), false);
});

test('circleToRing: 半径が合う', () => {
  const ring = circleToRing(35.66, 139.7, 500);
  assert.equal(ring.length, 65);
  assert.equal(pointInRing(139.7, 35.66, ring), true);
  assert.equal(pointInRing(139.7 + 0.0100, 35.66, ring), false); // 約 900m 東
  assert.equal(pointInRing(139.7 + 0.0040, 35.66, ring), true); // 約 360m 東
});

test('filterPortals: BBOX（重複除去つき）', () => {
  const { portals } = parsePortalSource(fx('iitc-bookmarks.json'));
  const r = filterPortals(portals, [square]);
  assert.deepEqual(r.portals.map((p) => p.name), ['Portal A', 'Portal B', 'Portal C', 'Portal D', 'Portal E']);
  assert.equal(r.outside, 3);
  assert.equal(r.duplicates, 1);
});

test('filterPortals: Draw Tools の三角形（A,B,D のみ）', () => {
  const { portals } = parsePortalSource(fx('portals.csv'));
  const { rings } = parseAreaSource(fx('iitc-drawtools.json'));
  const r = filterPortals(portals, rings);
  assert.deepEqual(r.portals.map((p) => p.name), ['Portal A', 'Portal B', 'Portal D']);
  assert.equal(r.duplicates, 1);
});

test('portalsToText は parseLine で読み戻せる', () => {
  const src = [{ name: '像', lat: 35.1, lng: 139.2 }, { name: '時計', lat: 35.2, lng: 139.3, key: true }];
  const back = portalsToText(src).split('\n').map(parseLine);
  assert.deepEqual(back.map((b) => [b.name, b.lat, b.lng, b.key]), [['像', 35.1, 139.2, false], ['時計', 35.2, 139.3, true]]);
});
