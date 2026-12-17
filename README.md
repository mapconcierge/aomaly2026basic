# aomaly2026basic — 青学 AOmaly Basic（v0.2.0）

青学 Ingress 講座用ミニ Anomaly システム。

https://mapconcierge.github.io/aomaly2026basic/

Ingress を使った、研究室独自の小規模 Anomaly（ENL 対 RES のチーム戦）のための Web アプリです。
GitHub Pages だけで動きます（サーバー不要・ビルド不要）。

- **観戦画面** `index.html`：スコアボード、ターンごとの盤面地図、得点推移、内訳、CF一覧（60秒ごとに自動更新）
- **審判入力** `referee.html`：Intel マップを見ながら、所有陣営とリンクをクリックで入力。CFは自動検出し、GitHub に直接コミット
- **ルール** `rules.html`：`RULES.md` と試合ごとの設定値を表示
- **試合作成** `setup.html`：Intel のポータルリンクを貼り付けて `game.json` を作成

ルールの詳細は [RULES.md](RULES.md) を見てください。

## 公平性の仕組み

- 盤面はターンごとに `data/games/<試合ID>/turn-XX.json` として **Git にコミット**される。修正も含めてすべての履歴が残り、コミットの作成者で誰が入力したかが分かる
- 得点は `js/scoring.js` だけで計算される。ブラウザでも Node でも同じコードが動き、0.1点単位の整数で計算するので、誰が計算しても同じ結果になる
- 誰でも `node tools/verify.mjs data/games/<試合ID>` で得点を再計算して検証できる
- ゲーム上ありえない盤面（陣営の違うポータル間のリンク、交差するリンクなど）は審判画面で保存できない

## 設置手順

### 1. リポジトリを作って GitHub Pages を有効にする

1. GitHub に新しいリポジトリを作り（公開リポジトリ推奨。履歴を参加者全員が見られるため）、このフォルダの中身をそのまま push する
2. リポジトリの **Settings → Pages** で、Source を「Deploy from a branch」、Branch を `main` / `/ (root)` にする
3. 数分後に `https://mapconcierge.github.io/aomaly2026basic/` で観戦画面が開く（最初はデモ試合が表示される）

### 2. 審判ごとにトークンを作る

審判画面から GitHub に書き込むために、審判それぞれが **fine-grained personal access token** を作ります。
審判はリポジトリの collaborator（書き込み権限あり）に追加しておいてください。

1. GitHub の **Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token**
2. Repository access：**Only select repositories** でこのリポジトリだけを選ぶ
3. Permissions → Repository permissions → **Contents: Read and write**（他は不要）
4. 有効期限は試合期間に合わせて短くする
5. 審判画面の「GitHub接続設定」に owner / repo / branch / token を入力する（GitHub Pages 上なら owner と repo は自動で入る）

トークンはブラウザから GitHub API に送るだけで、他には送信しません。「このブラウザにトークンを保存する」にチェックしない限り、タブを閉じると消えます。

### 3. 試合を作る

1. Intel マップで対象ポータルを1つずつ選び、ポータル詳細の「Link」から URL（`pll=緯度,経度` を含む）をコピーする
2. `setup.html` を開き、1行に1ポータル「名前 + URL」を貼り付ける。拠点ポータルは行頭に `★` を付ける
3. 試合ID・開始日時（正時）・ターン数・得点設定を入れて「GitHubにコミット」（またはダウンロードした `game.json` を手動で `data/games/<試合ID>/` に置き、`data/games/index.json` に追加する）

### 4. 試合中の審判の流れ

1. 開始時刻に「ターン00（初期盤面）」を入力してコミット
2. 毎正時から10分以内に、審判画面を開く（進行中のターンが自動で選ばれ、直前ターンの盤面が引き継がれる）
3. Intel マップと見比べて、変わったポータルの所有陣営とリンクを直す
   - ポータルの陣営を変えると、そのポータルのリンクは自動で消える
   - CF候補のうち、実際にはCFになっていない三角形はチェックを外す
4. 入力チェックが「問題ありません」になったら「GitHubにコミット」
5. 観戦画面には GitHub Pages の更新後（通常1〜2分）に反映される

審判2人制にする場合は、それぞれが「JSONをダウンロード」し、片方の審判画面で「もう1人の入力と照合する」から相手の JSON を読み込んで差分を確認し、一致してからコミットします。

## 得点の検証・テスト

Node.js 18 以上で実行できます（依存パッケージなし）。

```sh
npm test                                  # 得点エンジンのテスト
node tools/verify.mjs data/games/demo     # 試合の得点を再計算して表示
node tools/verify.mjs data/games/demo --json
npm run serve                             # http://localhost:8000 でローカル確認
```

## ファイル構成

```
index.html / referee.html / rules.html / setup.html
css/style.css
js/scoring.js     得点計算エンジン（検証・CF検出・重数・面積・勝敗）
js/geo.js         幾何計算（球面三角形の面積、凸包、交差・包含判定）
js/data.js        データ読み込みと GitHub Contents API
js/map.js         MapLibre GL JS による盤面描画（Globe・OpenFreeMap 3D・Mapterhorn 地形）
js/area.js        エリア指定でのポータル抽出ロジック（IITC 書き出しの読み込み、内外判定）
js/areaTool.js    試合作成の地図上での BBOX・ポリゴン指定
js/viewer.js / referee.js / setup.js   各画面
data/games/index.json                  試合一覧
data/games/<試合ID>/game.json          試合設定（ポータル・開始時刻・ターン数・得点設定）
data/games/<試合ID>/turn-XX.json       ターンごとの盤面
tools/verify.mjs                       得点の独立検証
tests/scoring.test.mjs                 テスト
RULES.md                               ルール
```

### game.json

```json
{
  "id": "2027-01-lab",
  "title": "第1回 青学 AOmaly Basic",
  "timezone": "Asia/Tokyo",
  "start": "2027-01-10T13:00:00+09:00",
  "turns": 6,
  "scoring": { "portal": 2, "keyPortal": 5, "flipBonus": 3, "link": 1,
               "fieldBase": 3, "fieldAreaCoef": 10, "finalTurnMultiplier": 1, "measureWindowMin": 10 },
  "rules": { "preGameKeyFarming": true, "note": "" },
  "portals": [ { "id": "P01", "name": "中央広場の像", "lat": 35.681234, "lng": 139.767123, "key": true } ]
}
```

### turn-XX.json

```json
{
  "game": "2027-01-lab",
  "turn": 3,
  "measuredAt": "2027-01-10T07:03:00.000Z",
  "referee": "山田",
  "note": "",
  "portals": { "P01": "ENL", "P02": "RES", "P03": "NEU" },
  "links": [ ["P01", "P04"] ],
  "fields": [ ["P01", "P04", "P05"] ]
}
```

## ライセンス

CC0 1.0 Universal（[LICENSE](LICENSE)）

## 注意

- Ingress には公開 API がなく、Intel マップの自動取得は利用規約違反です。このアプリは盤面を自動取得せず、審判が目で確認して入力する前提です
- 地図は MapLibre GL JS で描画し、背景は OpenFreeMap（OpenStreetMap データ, ODbL）・OSM 標準タイル・任意の XYZ ラスタから選べます。3D 表示の標高は Mapterhorn を使っています
- デモ試合（`data/games/demo`）のポータル名と位置は架空です。本番の試合を作ったら `index.json` から外して構いません
