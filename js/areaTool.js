// 試合作成の地図上で、エリア（BBOX / ポリゴン）を指定し、候補ポータルを表示する。
// map.js の ctx.overlays に登録するので、背景地図を切り替えても表示が消えない。
// 内外判定などの計算は area.js（純粋ロジック）。ここは MapLibre の描画とクリック操作だけ。

import { bboxToRing, pointInRings } from './area.js';

const COLOR = '#e8c547';
const EMPTY = { type: 'FeatureCollection', features: [] };

export function createAreaTool(ctx, { onChange } = {}) {
  const map = ctx.map;
  const state = {
    rings: [], // 確定したエリア
    candidates: [], // 候補ポータル [{name, lat, lng}]
    mode: 'none', // none | bbox | polygon
    verts: [], // 描画中の頂点 [lng, lat]
    hover: null, // マウス位置 [lng, lat]
  };

  // ---- 描画 ----
  const set = (id, data) => map.getSource(id)?.setData(data);

  function refresh() {
    set('area', {
      type: 'FeatureCollection',
      features: state.rings.map((r) => ({ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [r] } })),
    });
    set('area-draft', draftData());
    set('candidates', {
      type: 'FeatureCollection',
      features: state.candidates.map((p) => ({
        type: 'Feature',
        properties: { name: p.name, inside: state.rings.length > 0 && pointInRings(p.lng, p.lat, state.rings) ? 1 : 0 },
        geometry: { type: 'Point', coordinates: [p.lng, p.lat] },
      })),
    });
  }

  function draftData() {
    const feats = [];
    const pts = [...state.verts];
    if (state.hover && state.mode !== 'none' && pts.length) pts.push(state.hover);
    if (state.mode === 'bbox' && state.verts.length === 1 && state.hover) {
      feats.push({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: bboxToRing(bboxOf(state.verts[0], state.hover)) } });
    } else if (state.mode === 'polygon' && pts.length >= 2) {
      feats.push({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: pts } });
    }
    for (const v of state.verts) feats.push({ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: v } });
    return { type: 'FeatureCollection', features: feats };
  }

  function install() {
    for (const id of ['area', 'area-draft', 'candidates']) if (!map.getSource(id)) map.addSource(id, { type: 'geojson', data: EMPTY });
    const add = (l) => { if (!map.getLayer(l.id)) map.addLayer(l); };
    add({ id: 'area-fill', type: 'fill', source: 'area', paint: { 'fill-color': COLOR, 'fill-opacity': 0.18 } });
    add({ id: 'area-line', type: 'line', source: 'area', paint: { 'line-color': '#e0a800', 'line-width': 2.5, 'line-dasharray': [3, 2] } });
    add({ id: 'area-draft-line', type: 'line', source: 'area-draft', filter: ['==', '$type', 'LineString'],
      paint: { 'line-color': '#ffffff', 'line-width': 1.5, 'line-dasharray': [2, 2] } });
    add({ id: 'area-draft-pt', type: 'circle', source: 'area-draft', filter: ['==', '$type', 'Point'],
      paint: { 'circle-radius': 4, 'circle-color': COLOR, 'circle-stroke-color': '#11161c', 'circle-stroke-width': 1.5 } });
    add({ id: 'candidates', type: 'circle', source: 'candidates',
      paint: {
        'circle-radius': ['case', ['==', ['get', 'inside'], 1], 5, 3.5],
        'circle-color': ['case', ['==', ['get', 'inside'], 1], COLOR, '#9aa3ad'],
        'circle-opacity': ['case', ['==', ['get', 'inside'], 1], 1, 0.7],
        'circle-stroke-color': '#11161c',
        'circle-stroke-width': 1,
      } });
    refresh();
  }
  ctx.overlays.push(install);
  if (ctx.ready) install();

  // ---- 操作 ----
  const canvas = () => map.getCanvas();

  function begin(mode) {
    cancel();
    state.mode = mode;
    map.doubleClickZoom.disable();
    canvas().style.cursor = 'crosshair';
    onChange?.(snapshot());
  }

  function end() {
    state.mode = 'none';
    state.verts = [];
    state.hover = null;
    map.doubleClickZoom.enable();
    canvas().style.cursor = '';
    refresh();
  }

  function cancel() {
    if (state.mode !== 'none') end();
  }

  function finishPolygon() {
    if (state.mode !== 'polygon' || state.verts.length < 3) return false;
    state.rings = [[...state.verts, state.verts[0]]];
    end();
    onChange?.(snapshot());
    return true;
  }

  function undoVertex() {
    if (state.mode === 'none') return;
    state.verts.pop();
    refresh();
    onChange?.(snapshot());
  }

  const far = (a, b) => {
    const pa = map.project(a);
    const pb = map.project(b);
    return Math.hypot(pa.x - pb.x, pa.y - pb.y) >= 4;
  };

  map.on('click', (e) => {
    if (state.mode === 'none') return;
    const pt = [round(e.lngLat.lng), round(e.lngLat.lat)];
    if (state.mode === 'bbox') {
      if (state.verts.length === 0) {
        state.verts = [pt];
        refresh();
      } else {
        const b = bboxOf(state.verts[0], pt);
        if (b[0] === b[2] || b[1] === b[3]) return; // 面積ゼロは無視
        state.rings = [bboxToRing(b)];
        end();
        onChange?.(snapshot());
      }
    } else if (state.mode === 'polygon') {
      const last = state.verts[state.verts.length - 1];
      if (last && !far(last, pt)) return; // ダブルクリックの2回目などで同じ位置に重ねない
      state.verts.push(pt);
      refresh();
      onChange?.(snapshot());
    }
  });
  map.on('dblclick', (e) => {
    if (state.mode === 'polygon') {
      e.preventDefault();
      finishPolygon();
    }
  });
  map.on('mousemove', (e) => {
    if (state.mode === 'none' || state.verts.length === 0) return;
    state.hover = [e.lngLat.lng, e.lngLat.lat];
    set('area-draft', draftData());
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') cancel();
  });

  const snapshot = () => ({ mode: state.mode, vertices: state.verts.length, rings: state.rings });

  return {
    startBBox: () => begin('bbox'),
    startPolygon: () => begin('polygon'),
    finishPolygon,
    undoVertex,
    cancel,
    get mode() { return state.mode; },
    get rings() { return state.rings; },
    /** 確定したエリアを差し替える（BBOX の数値入力・ファイル読み込み用） */
    setRings(rings, { fit = false } = {}) {
      cancel();
      state.rings = rings;
      refresh();
      if (fit && rings.length) {
        const xs = rings.flat().map((c) => c[0]);
        const ys = rings.flat().map((c) => c[1]);
        map.fitBounds([[Math.min(...xs), Math.min(...ys)], [Math.max(...xs), Math.max(...ys)]], { padding: 60, maxZoom: 19, duration: 400 });
      }
      onChange?.(snapshot());
    },
    clear() {
      cancel();
      state.rings = [];
      refresh();
      onChange?.(snapshot());
    },
    /** 候補ポータル（元データ）を灰色で表示。エリア内のものは黄色になる */
    setCandidates(portals, { fit = false } = {}) {
      state.candidates = portals;
      refresh();
      if (fit && portals.length) {
        const xs = portals.map((p) => p.lng);
        const ys = portals.map((p) => p.lat);
        map.fitBounds([[Math.min(...xs), Math.min(...ys)], [Math.max(...xs), Math.max(...ys)]], { padding: 60, maxZoom: 19, duration: 400 });
      }
    },
    /** 現在の表示範囲 [w, s, e, n] */
    viewBounds() {
      const b = map.getBounds();
      return [round(b.getWest()), round(b.getSouth()), round(b.getEast()), round(b.getNorth())];
    },
  };
}

const round = (v) => Math.round(v * 1e6) / 1e6;
const bboxOf = (a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])];
