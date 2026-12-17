// MapLibre GL JS による盤面描画（観戦画面・審判画面・試合作成で共通）。
// maplibre-gl 6.x は ESM のみの配布なので、jsDelivr から ES module として import する（ビルド不要を維持）。
//
// 背景地図: OpenFreeMap（Liberty・3D建物）を既定とし、OSM 標準タイル・任意の XYZ ラスタに切り替え可能。
// 投影: Globe を既定とし、Web メルカトルに切り替え可能。
// 標高: Mapterhorn の terrarium PNG/WebP（raster-dem）。3D 表示のときだけ地形として使う。
// 盤面（CF・リンク・ポータル）は GeoJSON ソース＋レイヤで描く。スタイルを切り替えるたびに再登録する。

import * as maplibregl from 'https://cdn.jsdelivr.net/npm/maplibre-gl@6.22.0/dist/maplibre-gl.mjs';
import { linkTeam } from './scoring.js';
import { escapeHtml } from './data.js';

export const TEAM_COLORS = { ENL: '#2fd65a', RES: '#2e9bff', NEU: '#9aa3ad' };

const OFM_STYLE = 'https://tiles.openfreemap.org/styles/liberty';
const GLYPHS = 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf';
const LABEL_FONT = ['Noto Sans Bold'];
const DEM_TILES = 'https://tiles.mapterhorn.com/{z}/{x}/{y}.webp';
const OSM_ATTR = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';
const DEFAULT_PITCH_3D = 55;

const EMPTY = { type: 'FeatureCollection', features: [] };
const SRC = ['hull', 'fields', 'pending', 'links', 'portals'];

function rasterStyle(tiles, attribution) {
  return {
    version: 8,
    glyphs: GLYPHS,
    sources: { base: { type: 'raster', tiles: [tiles], tileSize: 256, maxzoom: 19, attribution } },
    layers: [{ id: 'base', type: 'raster', source: 'base' }],
  };
}

function styleFor(basemap, xyzUrl) {
  if (basemap === 'osm') return rasterStyle('https://tile.openstreetmap.org/{z}/{x}/{y}.png', OSM_ATTR);
  if (basemap === 'xyz' && xyzUrl) return rasterStyle(xyzUrl, '');
  return OFM_STYLE;
}

const DEFAULT_CENTER = [139.7122, 35.6603]; // 青学 渋谷キャンパス付近（game なしのときの初期位置）

function gameBounds(game) {
  const pts = [...game.portals.values()];
  const lngs = pts.map((p) => p.lng);
  const lats = pts.map((p) => p.lat);
  return [[Math.min(...lngs), Math.min(...lats)], [Math.max(...lngs), Math.max(...lats)]];
}

/**
 * @param el 地図を置く要素
 * @param game prepareGame の結果。null のときは盤面なしで作る（試合作成のエリア指定用）。後から setGame で渡せる
 * @param opts.center / opts.zoom game が null のときの初期位置
 * @param opts.view3d 3D 表示（地形＋傾き）を最初から有効にするか。既定 false
 *   （審判画面はタップ位置を読み取りやすくするため 2D 既定、観戦画面は 3D 既定）
 */
export function createMap(el, game, opts = {}) {
  const bounds = game ? gameBounds(game) : null;

  const ctx = {
    overlays: [], // style.load のたびに呼ばれる関数。背景を切り替えても、追加レイヤを再登録できる
    game,
    ready: false,
    last: null, // 最後に renderState に渡された { snap, opts }
    onPortalClick: null,
    view3d: !!opts.view3d,
    basemap: 'ofm',
    xyzUrl: '',
    projection: 'globe',
  };

  const map = new maplibregl.Map({
    container: el,
    style: OFM_STYLE,
    ...(bounds
      ? { bounds, fitBoundsOptions: { padding: 50, maxZoom: 19 } }
      : { center: opts.center || DEFAULT_CENTER, zoom: opts.zoom ?? 15 }),
    pitch: ctx.view3d ? DEFAULT_PITCH_3D : 0,
    maxPitch: 80,
    canvasContextAttributes: { antialias: true },
  });
  ctx.map = map;
  ctx.bounds = bounds;

  map.on('style.load', () => {
    map.setProjection({ type: ctx.projection === 'globe' ? 'globe' : 'mercator' });
    installOverlay(ctx);
    applyTerrain(ctx);
    for (const fn of ctx.overlays) fn(map);
    ctx.ready = true;
    if (ctx.last) draw(ctx);
  });
  map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'top-right');
  map.addControl(new SwitcherControl(ctx), 'top-left');
  return ctx;
}

// ---- 地形（Mapterhorn 標高） ----

function applyTerrain(ctx) {
  const { map } = ctx;
  if (!map.getSource('dem')) {
    map.addSource('dem', {
      type: 'raster-dem',
      tiles: [DEM_TILES],
      tileSize: 512,
      encoding: 'terrarium',
      maxzoom: 14,
      attribution: '<a href="https://mapterhorn.com/attribution">&copy; Mapterhorn</a>',
    });
  }
  map.setTerrain(ctx.view3d ? { source: 'dem', exaggeration: 1 } : null);
}

// ---- 盤面レイヤ ----

function installOverlay(ctx) {
  const { map } = ctx;
  for (const id of SRC) if (!map.getSource(id)) map.addSource(id, { type: 'geojson', data: EMPTY });
  const add = (layer) => { if (!map.getLayer(layer.id)) map.addLayer(layer); };

  add({ id: 'hull', type: 'line', source: 'hull',
    paint: { 'line-color': '#e8c547', 'line-width': 1.5, 'line-dasharray': [4, 4] } });
  add({ id: 'fields-fill', type: 'fill', source: 'fields',
    paint: { 'fill-color': ['get', 'color'], 'fill-opacity': ['get', 'opacity'] } });
  add({ id: 'fields-hl', type: 'line', source: 'fields', filter: ['==', ['get', 'hl'], 1],
    paint: { 'line-color': '#ffffff', 'line-width': 2 } });
  add({ id: 'pending', type: 'line', source: 'pending',
    paint: { 'line-color': '#ffffff', 'line-width': 1.2, 'line-dasharray': [3, 3] } });
  add({ id: 'links', type: 'line', source: 'links',
    layout: { 'line-cap': 'round' },
    paint: { 'line-color': ['get', 'color'], 'line-width': 2.5, 'line-opacity': 0.95 } });
  add({ id: 'portals', type: 'circle', source: 'portals',
    paint: {
      'circle-radius': ['get', 'radius'],
      'circle-color': ['get', 'color'],
      'circle-opacity': ['get', 'opacity'],
      'circle-stroke-color': ['get', 'stroke'],
      'circle-stroke-width': ['get', 'strokeWidth'],
      'circle-pitch-alignment': 'map',
    } });
  add({ id: 'portal-labels', type: 'symbol', source: 'portals',
    layout: {
      'text-field': ['get', 'id'],
      'text-font': LABEL_FONT,
      'text-size': 11,
      'text-anchor': 'left',
      'text-offset': [1.1, 0],
      'text-allow-overlap': true,
      'text-ignore-placement': true,
    },
    paint: { 'text-color': '#ffffff', 'text-halo-color': '#000000', 'text-halo-width': 1.5 } });

  if (!ctx.handlersBound) {
    ctx.handlersBound = true;
    const popup = new maplibregl.Popup({ closeButton: false, closeOnClick: false, offset: 12 });
    map.on('mouseenter', 'portals', (e) => {
      map.getCanvas().style.cursor = ctx.onPortalClick ? 'pointer' : '';
      popup.setLngLat(e.features[0].geometry.coordinates).setHTML(e.features[0].properties.tip).addTo(map);
    });
    map.on('mouseleave', 'portals', () => {
      map.getCanvas().style.cursor = '';
      popup.remove();
    });
    map.on('click', 'portals', (e) => {
      if (ctx.onPortalClick) ctx.onPortalClick(e.features[0].properties.id);
    });
  }
}

const lnglat = (p) => [p.lng, p.lat];

function draw(ctx) {
  const { map, game } = ctx;
  if (!game) {
    for (const id of SRC) map.getSource(id)?.setData(EMPTY);
    return;
  }
  if (!ctx.last) return;
  const { snap, opts } = ctx.last;
  const P = game.portals;
  const pos = (id) => lnglat(P.get(id));
  const fc = (features) => ({ type: 'FeatureCollection', features });
  const set = (id, data) => map.getSource(id)?.setData(data);

  const ring = game.hull.map(lnglat);
  set('hull', fc([{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: [...ring, ring[0]] } }]));

  const hlKey = opts.highlightField ? [...opts.highlightField].sort().join() : null;
  const triangle = (ids) => { const c = ids.map(pos); return [[...c, c[0]]]; };
  set('fields', fc((opts.fields || []).map((f) => {
    const hl = hlKey !== null && f.vertices.join() === hlKey;
    return {
      type: 'Feature',
      properties: { color: TEAM_COLORS[f.team], opacity: hl ? 0.45 : 0.16, hl: hl ? 1 : 0 },
      geometry: { type: 'Polygon', coordinates: triangle(f.vertices) },
    };
  })));
  set('pending', fc((opts.pendingFields || []).map((f) => ({
    type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: triangle(f)[0] },
  }))));
  set('links', fc((snap.links || []).map((l) => ({
    type: 'Feature',
    properties: { color: TEAM_COLORS[linkTeam(snap, l) || 'NEU'] },
    geometry: { type: 'LineString', coordinates: l.map(pos) },
  }))));
  set('portals', fc([...P.values()].map((p) => {
    const owner = snap.portals?.[p.id] || 'NEU';
    const selected = opts.selected === p.id;
    return {
      type: 'Feature',
      properties: {
        id: p.id,
        color: TEAM_COLORS[owner],
        opacity: owner === 'NEU' ? 0.55 : 0.95,
        radius: p.key ? 11 : 8,
        stroke: selected ? '#ffffff' : p.key ? '#e8c547' : '#11161c',
        strokeWidth: selected ? 4 : p.key ? 3 : 2,
        tip: `<b>${escapeHtml(p.id)}</b> ${escapeHtml(p.name || '')}${p.key ? ' ★拠点' : ''}<br>${owner}`,
      },
      geometry: { type: 'Point', coordinates: lnglat(p) },
    };
  })));
  map.setLayoutProperty('portal-labels', 'visibility', opts.showLabels === false ? 'none' : 'visible');
}

/**
 * 盤面を描画する。スタイル読み込み前に呼ばれても、読み込み完了後に描画される。
 * opts.fields: computeFields の結果（重数付き）
 * opts.onPortalClick(id): ポータルクリック時
 * opts.selected: 選択中ポータルID（リンク入力中の始点など）
 * opts.highlightField: 強調表示する CF の頂点配列
 * opts.pendingFields: 候補だが未確定の CF（点線で表示）
 * opts.showLabels: false でポータルIDラベルを隠す
 */
/** 盤面の対象（ポータル・凸包）を差し替えて、その範囲に移動する。game が null なら盤面を空にする */
export function setGame(ctx, game, { fit = true } = {}) {
  ctx.game = game;
  ctx.bounds = game ? gameBounds(game) : null;
  if (game && fit) ctx.map.fitBounds(ctx.bounds, { padding: 50, maxZoom: 19, duration: 0 });
  if (ctx.ready) draw(ctx);
}

export function renderState(ctx, snap, opts = {}) {
  ctx.last = { snap, opts };
  ctx.onPortalClick = opts.onPortalClick || null;
  if (ctx.ready) draw(ctx);
}

// ---- 切り替えコントロール（投影・背景地図・XYZ URL・3D） ----

class SwitcherControl {
  constructor(ctx) { this.ctx = ctx; }

  onAdd(map) {
    const ctx = this.ctx;
    const div = document.createElement('div');
    div.className = 'maplibregl-ctrl map-switcher';
    div.innerHTML = `
      <label>投影
        <select data-k="projection">
          <option value="globe">Globe</option>
          <option value="mercator">Web メルカトル</option>
        </select></label>
      <label>背景
        <select data-k="basemap">
          <option value="ofm">OpenFreeMap</option>
          <option value="osm">OSM 標準</option>
          <option value="xyz">XYZ ラスタ</option>
        </select></label>
      <input data-k="xyz" type="url" placeholder="https://…/{z}/{x}/{y}.png" hidden>
      <label class="chk"><input data-k="view3d" type="checkbox"> 3D（地形・傾き）</label>
      <button type="button" data-k="fit">エリアに合わせる</button>`;
    const q = (k) => div.querySelector(`[data-k="${k}"]`);
    q('projection').value = ctx.projection;
    q('view3d').checked = ctx.view3d;

    q('projection').addEventListener('change', (e) => {
      ctx.projection = e.target.value;
      map.setProjection({ type: ctx.projection });
    });
    const applyBasemap = () => {
      q('xyz').hidden = ctx.basemap !== 'xyz';
      if (ctx.basemap === 'xyz' && !ctx.xyzUrl) return;
      // 差分更新（既定）だと後から足したレイヤの扱いが不定になるので、必ず読み直して style.load でオーバーレイを再登録する
      map.setStyle(styleFor(ctx.basemap, ctx.xyzUrl), { diff: false });
    };
    q('basemap').addEventListener('change', (e) => { ctx.basemap = e.target.value; applyBasemap(); });
    q('xyz').addEventListener('change', (e) => {
      const u = e.target.value.trim();
      if (u && !/\{z\}.*\{x\}.*\{y\}|\{z\}.*\{y\}.*\{x\}/.test(u)) { e.target.setCustomValidity('{z} {x} {y} を含む URL'); e.target.reportValidity(); return; }
      e.target.setCustomValidity('');
      ctx.xyzUrl = u;
      applyBasemap();
    });
    q('view3d').addEventListener('change', (e) => {
      ctx.view3d = e.target.checked;
      applyTerrain(ctx);
      map.easeTo({ pitch: ctx.view3d ? DEFAULT_PITCH_3D : 0, duration: 600 });
    });
    q('fit').addEventListener('click', () => ctx.bounds && map.fitBounds(ctx.bounds, { padding: 50, maxZoom: 19, pitch: ctx.view3d ? DEFAULT_PITCH_3D : 0, bearing: 0 }));

    // スイッチャー上の操作が地図のドラッグ等に伝わらないようにする
    for (const ev of ['mousedown', 'dblclick', 'touchstart', 'wheel']) div.addEventListener(ev, (e) => e.stopPropagation());
    this.div = div;
    return div;
  }

  onRemove() { this.div?.remove(); }
}
