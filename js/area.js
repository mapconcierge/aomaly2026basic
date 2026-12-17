// エリア指定でのポータル抽出ロジック（ブラウザと Node 共通・依存なし）
//
// 流れ: ポータルの元データ（IITC の書き出し等）を parsePortalSource で読み込み、
//       エリア（BBOX / ポリゴン / GeoJSON / IITC Draw Tools）を ring（[lng,lat] の配列）にして、
//       filterPortals で範囲内だけを取り出す。
// このモジュールは Intel に接続しない。入力はユーザーが自分で書き出したファイルや貼り付けテキストだけ。
//
// 座標は WGS84 (EPSG:4326)。内外判定は経緯度をそのまま平面とみなす光線法（試合エリアのような狭い範囲向け。
// 日付変更線をまたぐ範囲には使えない）。
//
// 注意: IITC Bookmarks / Draw Tools の JSON 形式は、実際の書き出しファイルでの確認が済んでいない
// （tests/fixtures は想定形式）。実物と違う場合は parseBookmarks / parseDrawTools を直すこと。

const round6 = (v) => Math.round(v * 1e6) / 1e6;
const validLatLng = (lat, lng) =>
  Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
const DEFAULT_NAME = '(名前なし)';

// ---- 1行テキスト（既存の setup.js から移動） ----

/** 1行をパース: [★]名前 + (Intel URL | 緯度,経度)。拠点は行頭の ★ または * */
export function parseLine(line) {
  let s = line.trim();
  if (!s) return null;
  let key = false;
  if (/^[★*]/.test(s)) {
    key = true;
    s = s.replace(/^[★*]\s*/, '');
  }
  let m = s.match(/[?&]pll=(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/);
  let coordText;
  if (m) {
    coordText = s.match(/https?:\/\/\S+/)?.[0] || m[0];
  } else {
    m = s.match(/(-?\d{1,3}\.\d+)\s*,\s*(-?\d{1,3}\.\d+)/);
    coordText = m?.[0];
  }
  if (!m) return { error: `座標が見つかりません: ${line}` };
  const lat = Number(m[1]);
  const lng = Number(m[2]);
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return { error: `座標が範囲外です: ${line}` };
  const name = s.replace(coordText, '').replace(/[\t,、]+/g, ' ').trim() || DEFAULT_NAME;
  return { name, lat: round6(lat), lng: round6(lng), key };
}

// ---- ポータルの元データ ----

/**
 * @returns {{ portals: {name:string, lat:number, lng:number, key?:boolean}[], format: string, warnings: string[] }}
 * format: iitc-bookmarks | geojson | json | csv | text | empty
 */
export function parsePortalSource(text) {
  const warnings = [];
  const src = String(text || '').replace(/^﻿/, '').trim();
  if (!src) return { portals: [], format: 'empty', warnings };

  if (src[0] === '{' || src[0] === '[') {
    let json;
    try {
      json = JSON.parse(src);
    } catch (e) {
      return { portals: [], format: 'json', warnings: [`JSON として読めません: ${e.message}`] };
    }
    const raw = fromJson(json);
    return finish(raw.portals, raw.format, warnings);
  }

  const lines = src.split(/\r?\n/);
  const header = splitRow(lines[0], lines[0].includes('\t') ? '\t' : ',').map((c) => c.trim().toLowerCase());
  const col = {
    name: header.findIndex((h) => /^(name|title|label|名前|名称|ポータル名)$/.test(h)),
    lat: header.findIndex((h) => /^(lat|latitude|緯度)$/.test(h)),
    lng: header.findIndex((h) => /^(lng|lon|long|longitude|経度)$/.test(h)),
  };
  if (col.lat >= 0 && col.lng >= 0) {
    const delim = lines[0].includes('\t') ? '\t' : ',';
    const out = [];
    lines.slice(1).forEach((line, i) => {
      if (!line.trim()) return;
      const cells = splitRow(line, delim);
      out.push({ name: col.name >= 0 ? cells[col.name] : '', lat: Number(cells[col.lat]), lng: Number(cells[col.lng]), row: i + 2 });
    });
    return finish(out, 'csv', warnings);
  }

  const out = [];
  lines.forEach((line, i) => {
    const r = parseLine(line);
    if (!r) return;
    if (r.error) warnings.push(`${i + 1}行目: ${r.error}`);
    else out.push({ ...r, row: i + 1 });
  });
  return finish(out, 'text', warnings);
}

function fromJson(json) {
  // IITC Bookmarks: { portals: { <folderId>: { label, bkmrk: { <id>: { guid, latlng:"lat,lng", label } } } } }
  if (json && !Array.isArray(json) && json.portals && typeof json.portals === 'object' && !Array.isArray(json.portals)) {
    return { format: 'iitc-bookmarks', portals: parseBookmarks(json.portals) };
  }
  // GeoJSON
  if (json && typeof json === 'object' && /^(FeatureCollection|Feature|Point|MultiPoint|GeometryCollection)$/.test(json.type || '')) {
    return { format: 'geojson', portals: parseGeoJsonPoints(json) };
  }
  // 汎用: [{ name|title|label, lat|latitude, lng|lon|longitude }]
  const arr = Array.isArray(json) ? json : Array.isArray(json?.portals) ? json.portals : null;
  if (arr) {
    return {
      format: 'json',
      portals: arr.map((o, i) => ({
        name: o?.name ?? o?.title ?? o?.label ?? '',
        lat: Number(o?.lat ?? o?.latitude ?? o?.latE6 / 1e6),
        lng: Number(o?.lng ?? o?.lon ?? o?.longitude ?? o?.lngE6 / 1e6),
        row: i + 1,
      })),
    };
  }
  return { format: 'json', portals: [] };
}

function parseBookmarks(folders) {
  const out = [];
  for (const folder of Object.values(folders)) {
    for (const b of Object.values(folder?.bkmrk || {})) {
      const m = String(b?.latlng ?? '').match(/(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)/);
      out.push({ name: b?.label ?? '', lat: m ? Number(m[1]) : NaN, lng: m ? Number(m[2]) : NaN, row: out.length + 1 });
    }
  }
  return out;
}

function parseGeoJsonPoints(json) {
  const out = [];
  const visit = (geom, props) => {
    if (!geom) return;
    const name = props?.name ?? props?.title ?? props?.label ?? '';
    if (geom.type === 'Point') out.push({ name, lng: Number(geom.coordinates?.[0]), lat: Number(geom.coordinates?.[1]), row: out.length + 1 });
    else if (geom.type === 'MultiPoint') for (const c of geom.coordinates || []) out.push({ name, lng: Number(c[0]), lat: Number(c[1]), row: out.length + 1 });
    else if (geom.type === 'GeometryCollection') for (const g of geom.geometries || []) visit(g, props);
  };
  if (json.type === 'FeatureCollection') for (const f of json.features || []) visit(f.geometry, f.properties);
  else if (json.type === 'Feature') visit(json.geometry, json.properties);
  else visit(json, null);
  return out;
}

/** 名前・座標の検査と整形 */
function finish(raw, format, warnings) {
  const portals = [];
  let bad = 0;
  for (const r of raw) {
    if (!validLatLng(r.lat, r.lng)) {
      bad++;
      continue;
    }
    const p = { name: String(r.name ?? '').trim() || DEFAULT_NAME, lat: round6(r.lat), lng: round6(r.lng) };
    if (r.key) p.key = true;
    portals.push(p);
  }
  if (bad) {
    warnings.push(
      `座標が読めない／範囲外の項目を ${bad}件 除きました` +
        (portals.length === 0 && bad > 0 ? '（緯度と経度が逆になっていないか確認してください）' : ''),
    );
  }
  return { portals, format, warnings };
}

function splitRow(line, delim) {
  const cells = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') q = false;
      else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === delim) {
      cells.push(cur);
      cur = '';
    } else cur += ch;
  }
  cells.push(cur);
  return cells;
}

// ---- エリア ----

/** BBOX [west, south, east, north] → ring */
export function bboxToRing([w, s, e, n]) {
  return [[w, s], [e, s], [e, n], [w, n], [w, s]];
}

/** 円（中心 lat/lng・半径 m）→ ring（正 n 角形で近似） */
export function circleToRing(lat, lng, radiusM, n = 64) {
  const dLat = radiusM / 111320;
  const dLng = radiusM / (111320 * Math.cos((lat * Math.PI) / 180));
  const ring = [];
  for (let i = 0; i < n; i++) {
    const a = (2 * Math.PI * i) / n;
    ring.push([round6(lng + dLng * Math.cos(a)), round6(lat + dLat * Math.sin(a))]);
  }
  ring.push(ring[0]);
  return ring;
}

/**
 * GeoJSON（Polygon / MultiPolygon / Feature / FeatureCollection / GeometryCollection）
 * または IITC Draw Tools の書き出し（[{type:'polygon'|'rectangle'|'circle', latLngs|latLng,...}]）から ring の配列を作る。
 * 穴（内側リング）は無視し、外周だけを使う。
 * @returns {{ rings: number[][][], format: string, warnings: string[] }}
 */
export function parseAreaSource(text) {
  const warnings = [];
  const src = String(text || '').replace(/^﻿/, '').trim();
  if (!src) return { rings: [], format: 'empty', warnings };
  let json;
  try {
    json = JSON.parse(src);
  } catch (e) {
    return { rings: [], format: 'json', warnings: [`JSON として読めません: ${e.message}`] };
  }
  const rings = [];
  let format = 'geojson';
  if (Array.isArray(json)) {
    format = 'iitc-drawtools';
    for (const o of json) {
      if ((o?.type === 'polygon' || o?.type === 'rectangle') && Array.isArray(o.latLngs)) {
        rings.push(closeRing(o.latLngs.map((p) => [Number(p.lng), Number(p.lat)])));
      } else if (o?.type === 'circle' && o.latLng) {
        rings.push(circleToRing(Number(o.latLng.lat), Number(o.latLng.lng), Number(o.radius)));
      }
    }
    if (!rings.length) warnings.push('Draw Tools のデータにポリゴン・矩形・円がありません');
  } else {
    const visit = (g) => {
      if (!g) return;
      if (g.type === 'Polygon') rings.push(closeRing(g.coordinates?.[0]));
      else if (g.type === 'MultiPolygon') for (const poly of g.coordinates || []) rings.push(closeRing(poly?.[0]));
      else if (g.type === 'GeometryCollection') (g.geometries || []).forEach(visit);
      else if (g.type === 'Feature') visit(g.geometry);
      else if (g.type === 'FeatureCollection') (g.features || []).forEach(visit);
    };
    visit(json);
    if (!rings.length) warnings.push('Polygon / MultiPolygon が見つかりません');
  }
  const good = rings.filter((r) => r && r.length >= 4 && r.every((c) => validLatLng(c[1], c[0])));
  if (good.length !== rings.length) warnings.push(`不正なポリゴンを ${rings.length - good.length}件 除きました`);
  return { rings: good, format, warnings };
}

function closeRing(coords) {
  if (!Array.isArray(coords) || coords.length < 3) return null;
  const ring = coords.map((c) => [Number(c[0]), Number(c[1])]);
  const a = ring[0];
  const b = ring[ring.length - 1];
  if (a[0] !== b[0] || a[1] !== b[1]) ring.push([a[0], a[1]]);
  return ring;
}

/** ring の外接矩形 [w, s, e, n] */
export function ringsBounds(rings) {
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  for (const r of rings) for (const [x, y] of r) {
    w = Math.min(w, x); e = Math.max(e, x); s = Math.min(s, y); n = Math.max(n, y);
  }
  return [w, s, e, n];
}

/** 光線法。境界上の点は内側として扱う（頂点・辺の上を含む） */
export function pointInRing(lng, lat, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    // 辺の上
    const cross = (lng - xi) * (yj - yi) - (lat - yi) * (xj - xi);
    if (Math.abs(cross) < 1e-12 && lng >= Math.min(xi, xj) - 1e-12 && lng <= Math.max(xi, xj) + 1e-12 &&
        lat >= Math.min(yi, yj) - 1e-12 && lat <= Math.max(yi, yj) + 1e-12) return true;
    if ((yi > lat) !== (yj > lat) && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export const pointInRings = (lng, lat, rings) => rings.some((r) => pointInRing(lng, lat, r));

/**
 * 範囲内のポータルだけを返す。同じ座標（1e-6 度）の重複は最初の1件だけ残す。
 * @returns {{ portals: object[], outside: number, duplicates: number }}
 */
export function filterPortals(portals, rings) {
  const seen = new Set();
  const out = [];
  let outside = 0;
  let duplicates = 0;
  for (const p of portals) {
    if (!pointInRings(p.lng, p.lat, rings)) {
      outside++;
      continue;
    }
    const k = `${p.lat.toFixed(6)},${p.lng.toFixed(6)}`;
    if (seen.has(k)) {
      duplicates++;
      continue;
    }
    seen.add(k);
    out.push(p);
  }
  return { portals: out, outside, duplicates };
}

/** 抽出結果を setup.html のテキスト欄の形式（1行1ポータル: [★]名前<TAB>緯度,経度）にする */
export function portalsToText(portals) {
  return portals.map((p) => `${p.key ? '★' : ''}${p.name}\t${p.lat},${p.lng}`).join('\n');
}
