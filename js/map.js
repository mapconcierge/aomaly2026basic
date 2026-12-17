// Leaflet による盤面描画（観戦画面・審判画面で共通）。Leaflet はグローバル L として読み込む。

import { linkTeam } from './scoring.js';
import { escapeHtml } from './data.js';

export const TEAM_COLORS = { ENL: '#2fd65a', RES: '#2e9bff', NEU: '#9aa3ad' };

export function createMap(el, game) {
  const map = L.map(el, { zoomControl: true, attributionControl: true, zoomSnap: 0.25 });
  L.tileLayer('https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png', {
    maxZoom: 20,
    subdomains: 'abcd',
    attribution: '&copy; OpenStreetMap contributors &copy; CARTO',
  }).addTo(map);
  const pts = [...game.portals.values()].map((p) => [p.lat, p.lng]);
  map.fitBounds(L.latLngBounds(pts).pad(0.08));

  // 得点計算の基準になる「エリア（凸包）」を点線で表示
  L.polygon(game.hull.map((p) => [p.lat, p.lng]), {
    color: '#e8c547',
    weight: 1,
    dashArray: '4 6',
    fill: false,
    interactive: false,
  }).addTo(map);

  const layer = L.layerGroup().addTo(map);
  return { map, layer, game };
}

/**
 * 盤面を描画する。
 * opts.fields: computeFields の結果（重数付き）
 * opts.onPortalClick(id): ポータルクリック時
 * opts.selected: 選択中ポータルID（リンク入力中の始点など）
 * opts.highlightField: 強調表示する CF の頂点配列
 * opts.pendingFields: 候補だが未確定の CF（点線で表示）
 */
export function renderState(ctx, snap, opts = {}) {
  const { layer, game } = ctx;
  layer.clearLayers();
  const P = game.portals;
  const ll = (id) => [P.get(id).lat, P.get(id).lng];

  for (const f of opts.fields || []) {
    const hl = opts.highlightField && f.vertices.join() === [...opts.highlightField].sort().join();
    L.polygon(f.vertices.map(ll), {
      stroke: hl,
      color: '#fff',
      weight: 2,
      fillColor: TEAM_COLORS[f.team],
      fillOpacity: hl ? 0.45 : 0.16,
      interactive: false,
    }).addTo(layer);
  }
  for (const f of opts.pendingFields || []) {
    L.polygon(f.map(ll), {
      color: '#ffffff',
      weight: 1,
      dashArray: '3 5',
      fill: false,
      interactive: false,
    }).addTo(layer);
  }

  for (const l of snap.links || []) {
    const team = linkTeam(snap, l) || 'NEU';
    L.polyline(l.map(ll), {
      color: TEAM_COLORS[team],
      weight: 2.5,
      opacity: 0.95,
      interactive: false,
    }).addTo(layer);
  }

  for (const p of P.values()) {
    const owner = snap.portals?.[p.id] || 'NEU';
    const selected = opts.selected === p.id;
    const m = L.circleMarker([p.lat, p.lng], {
      radius: p.key ? 11 : 8,
      color: selected ? '#ffffff' : p.key ? '#e8c547' : '#11161c',
      weight: selected ? 4 : p.key ? 3 : 2,
      fillColor: TEAM_COLORS[owner],
      fillOpacity: owner === 'NEU' ? 0.55 : 0.95,
    }).addTo(layer);
    m.bindTooltip(
      `<b>${escapeHtml(p.id)}</b> ${escapeHtml(p.name || '')}${p.key ? ' ★拠点' : ''}<br>${owner}`,
      { direction: 'top', offset: [0, -8] },
    );
    if (opts.showLabels !== false) {
      L.marker([p.lat, p.lng], {
        icon: L.divIcon({ className: 'portal-label', html: escapeHtml(p.id), iconSize: [40, 14], iconAnchor: [-8, 18] }),
        interactive: false,
      }).addTo(layer);
    }
    if (opts.onPortalClick) m.on('click', () => opts.onPortalClick(p.id));
  }
}
