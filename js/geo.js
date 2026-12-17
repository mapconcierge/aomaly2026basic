// 幾何計算ユーティリティ（ブラウザ / Node 共通、依存なし）
// - 面積は球面上の測地線三角形として計算（地球半径は IUGG 平均半径）
// - 包含判定・交差判定は試合エリア中心のローカル平面投影で行う（数百m〜数km規模なら十分な精度）

export const EARTH_RADIUS_M = 6371008.8;
const DEG = Math.PI / 180;

function toUnitVector(p) {
  const lat = p.lat * DEG;
  const lng = p.lng * DEG;
  return [Math.cos(lat) * Math.cos(lng), Math.cos(lat) * Math.sin(lng), Math.sin(lat)];
}

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

/** 3点（{lat,lng}）を頂点とする球面三角形の面積 [m^2]（Van Oosterom–Strackee の公式） */
export function sphericalTriangleArea(p1, p2, p3) {
  const a = toUnitVector(p1);
  const b = toUnitVector(p2);
  const c = toUnitVector(p3);
  const numerator = Math.abs(dot(a, cross(b, c)));
  const denominator = 1 + dot(a, b) + dot(b, c) + dot(c, a);
  const excess = 2 * Math.atan2(numerator, denominator);
  return excess * EARTH_RADIUS_M * EARTH_RADIUS_M;
}

/** 試合エリア中心を原点とする正距円筒投影（メートル単位の x, y） */
export function makeProjection(points) {
  const lat0 = points.reduce((s, p) => s + p.lat, 0) / points.length;
  const lng0 = points.reduce((s, p) => s + p.lng, 0) / points.length;
  const kx = Math.cos(lat0 * DEG) * EARTH_RADIUS_M * DEG;
  const ky = EARTH_RADIUS_M * DEG;
  return (p) => ({ x: (p.lng - lng0) * kx, y: (p.lat - lat0) * ky });
}

/** 向き判定: 正なら反時計回り */
export function orient(a, b, c) {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

// 1mm 未満のずれは「線上」とみなす（面積スケールの許容誤差）
const EPS_LEN = 1e-3;

function orientSign(a, b, c) {
  const o = orient(a, b, c);
  const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  const dist = o / len; // c と直線 ab の符号付き距離
  if (Math.abs(dist) < EPS_LEN) return 0;
  return dist > 0 ? 1 : -1;
}

/** 線分 ab と cd が「真に」交差するか（端点を共有する場合は交差としない） */
export function segmentsCross(a, b, c, d) {
  const d1 = orientSign(a, b, c);
  const d2 = orientSign(a, b, d);
  const d3 = orientSign(c, d, a);
  const d4 = orientSign(c, d, b);
  return d1 * d2 < 0 && d3 * d4 < 0;
}

/** 点 p が三角形 abc の内部または辺上にあるか */
export function pointInTriangle(p, a, b, c) {
  const s1 = orientSign(a, b, p);
  const s2 = orientSign(b, c, p);
  const s3 = orientSign(c, a, p);
  const hasNeg = s1 < 0 || s2 < 0 || s3 < 0;
  const hasPos = s1 > 0 || s2 > 0 || s3 > 0;
  return !(hasNeg && hasPos);
}

/** 凸包（Andrew の monotone chain）。入力は {x,y,...} の配列、出力は反時計回りの頂点列 */
export function convexHull(points) {
  const pts = [...points].sort((p, q) => (p.x - q.x) || (p.y - q.y));
  if (pts.length <= 2) return pts;
  const lower = [];
  for (const p of pts) {
    while (lower.length >= 2 && orient(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (upper.length >= 2 && orient(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  upper.pop();
  lower.pop();
  return lower.concat(upper);
}

/** 凸多角形（{lat,lng} の頂点列）の球面上の面積 [m^2]（扇形三角形分割の和） */
export function convexPolygonArea(vertices) {
  let area = 0;
  for (let i = 1; i + 1 < vertices.length; i++) {
    area += sphericalTriangleArea(vertices[0], vertices[i], vertices[i + 1]);
  }
  return area;
}
