// データの読み込み（GitHub Pages 上の静的 JSON）と書き込み（GitHub Contents API）

import { prepareGame } from './scoring.js';

export const DATA_ROOT = 'data/games';

const bust = () => `?t=${Date.now()}`;
const pad2 = (n) => String(n).padStart(2, '0');
export const turnPath = (gameId, turn) => `${DATA_ROOT}/${gameId}/turn-${pad2(turn)}.json`;
export const gamePath = (gameId) => `${DATA_ROOT}/${gameId}/game.json`;

async function fetchJSON(url) {
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) {
    const err = new Error(`${url}: HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

/** 試合一覧（data/games/index.json） */
export async function loadGameIndex() {
  return fetchJSON(`${DATA_ROOT}/index.json${bust()}`);
}

/** 試合設定を読み込んで前処理済みの game を返す */
export async function loadGame(gameId, gh = null) {
  const config = gh ? await ghGetJSON(gh, gamePath(gameId)) : await fetchJSON(gamePath(gameId) + bust());
  if (!config) throw new Error(`試合 ${gameId} が見つかりません`);
  return prepareGame(config);
}

/**
 * 全ターンのスナップショットを読み込む（存在するものだけ）。
 * gh（GitHub 接続情報）があれば API から最新を取得、なければ Pages 上のファイルを取得。
 */
export async function loadSnapshots(game, gh = null) {
  const id = game.config.id;
  const jobs = [];
  for (let t = 0; t <= game.config.turns; t++) {
    const p = turnPath(id, t);
    jobs.push(
      (gh ? ghGetJSON(gh, p) : fetchJSON(p + bust())).catch((e) => {
        if (e.status === 404) return null;
        throw e;
      }),
    );
  }
  const results = await Promise.all(jobs);
  return results.filter(Boolean);
}

// ---------- GitHub Contents API ----------

/** GitHub Pages の URL（<owner>.github.io/<repo>/）からリポジトリを推定 */
export function guessRepo() {
  const host = location.hostname;
  const m = host.match(/^([^.]+)\.github\.io$/i);
  if (!m) return { owner: '', repo: '' };
  const seg = location.pathname.split('/').filter(Boolean)[0];
  const repo = seg && !seg.endsWith('.html') ? seg : `${m[1]}.github.io`;
  return { owner: m[1], repo };
}

function ghHeaders(gh) {
  return {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${gh.token}`,
    'X-GitHub-Api-Version': '2022-11-28',
  };
}

const ghUrl = (gh, path) =>
  `https://api.github.com/repos/${encodeURIComponent(gh.owner)}/${encodeURIComponent(gh.repo)}/contents/${path}`;

function b64encodeUtf8(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

function b64decodeUtf8(b64) {
  const bin = atob(b64.replace(/\n/g, ''));
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

/** ファイルのメタ情報（sha）と内容。存在しなければ null */
export async function ghGetFile(gh, path) {
  const res = await fetch(`${ghUrl(gh, path)}?ref=${encodeURIComponent(gh.branch || 'main')}`, {
    headers: ghHeaders(gh),
    cache: 'no-store',
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`GitHub 読み込み失敗 (${res.status}): ${await res.text()}`);
  const j = await res.json();
  return { sha: j.sha, text: b64decodeUtf8(j.content || '') };
}

export async function ghGetJSON(gh, path) {
  const f = await ghGetFile(gh, path);
  if (!f) {
    const e = new Error(`${path}: not found`);
    e.status = 404;
    throw e;
  }
  return JSON.parse(f.text);
}

/** ファイルを作成または更新してコミットする */
export async function ghPutFile(gh, path, text, message) {
  const existing = await ghGetFile(gh, path);
  const body = {
    message,
    content: b64encodeUtf8(text),
    branch: gh.branch || 'main',
  };
  if (existing) body.sha = existing.sha;
  const res = await fetch(ghUrl(gh, path), {
    method: 'PUT',
    headers: { ...ghHeaders(gh), 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`GitHub への書き込み失敗 (${res.status}): ${await res.text()}`);
  const j = await res.json();
  return { created: !existing, commitUrl: j.commit?.html_url, sha: j.content?.sha };
}

// ---------- 表示用 ----------

export function fmtTime(date, tz = 'Asia/Tokyo', withDate = true) {
  if (!date) return '—';
  const d = date instanceof Date ? date : new Date(date);
  return d.toLocaleString('ja-JP', {
    timeZone: tz,
    ...(withDate ? { month: 'numeric', day: 'numeric' } : {}),
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}
