# 引き継ぎ文書：古橋研 Anomaly（aomaly2026basic）

作成日：2026-12-17（JST）
リポジトリ：https://github.com/mapconcierge/aomaly2026basic （ブランチ `main`）
公開予定URL：https://mapconcierge.github.io/aomaly2026basic/

---

## 1. プロジェクトの目的

青学 Ingress 講座で使う、小さなエリアでのミニ Anomaly を運営するための Web アプリです。

- ENL 対 RES のチーム戦。参加者は Lv5〜Lv8 が中心
- 1ターン＝1時間、試合の長さは1〜24ターン
- 公平性のために、勝敗と得点の計算はすべて自動で行い、誰でも検証できるようにする
- GitHub Pages で動く静的サイトにする。サーバーもビルドもなし

## 2. 現在の状態（2026-12-17 18時時点）

| 項目 | 状態 |
|---|---|
| ルール | v0.2 で確定（`RULES.md`）。ユーザーの承認済み |
| 実装 | 完了。PR #1 で `main` にマージ済み（`c216015`） |
| テスト | `npm test` で11件すべて成功 |
| ブラウザでの動作 | 4画面すべてを headless Chrome で表示・操作し、コンソールエラーなし |
| GitHub Pages | **未設定**。公開URLはまだ開けない |
| 審判画面からの GitHub コミット | **一度も試していない**（作業環境からブラウザ経由で GitHub に書き込めなかったため） |
| 本番の試合データ | 未作成。デモ試合（架空のポータル15個・4ターン）だけが入っている |

## 3. 次にやること（優先順）

1. **GitHub Pages を有効にする**（ユーザーが手動で行う予定）
   - Settings → Pages → Source「Deploy from a branch」、Branch `main` / `/ (root)`
   - 作業環境の GitHub API プロキシでは `/repos/{owner}/{repo}/pages` が 403 で使えなかった
2. **審判画面からのコミットを実際に試す**
   - fine-grained PAT を作る：このリポジトリのみ、Repository permissions の Contents を Read and write
   - 公開URLの `referee.html` を開き、「GitHub接続設定」にトークンを入れて、デモ試合のどこかのターンを保存し直してみる
   - 確認すること：コミットが作られる、既存ファイルの上書き（sha の指定）が通る、1〜2分後に観戦画面に反映される
   - 失敗しやすいところ：CORS（GitHub API は CORS 対応なので通るはず）、日本語のコミットメッセージ、Pages の CDN キャッシュ（最大10分）
3. **本番の試合を作る**
   - ユーザーが Intel マップで対象ポータル（10〜20個）の URL を集め、`setup.html` に貼り付ける
   - 拠点ポータル（2〜3個）、開始前のキー集めを許可するか、最終ターン倍率（×1か×2か）はまだ決まっていない。`setup.html` で試合ごとに設定できる
4. **リハーサル**：1〜2ターンの短い試合を一度やり、審判の入力が正時から10分以内に終わるかを確かめる
5. デモ試合を `data/games/index.json` から外すかどうか決める（本番の試合を作ると、`setup.html` からのコミットで新しい試合が既定になる）

## 4. ルール v0.2 の要点

詳細は `RULES.md`。得点計算の仕様はこの文書と `js/scoring.js` が一致している必要がある。

- 対象ポータル：試合ごとに事前登録したものだけが得点対象。エリア外のポータルが絡むリンクやCFは数えない
- 計測：各ターンの終わり（毎正時）のスナップショットだけで得点を計算する。ターン0は開始時の初期盤面で、得点には含めず、ターン1の奪取判定にだけ使う
- ターンごとの得点（既定値。`game.json` の `scoring` で変えられる）

| 項目 | 点数 |
|---|---|
| ポータル保持 | 1個につき2点、拠点ポータルは5点 |
| 奪取ボーナス | 前ターンに敵陣営だったポータルを今ターン保持していれば +3点（中立を経由していても、前ターンの計測が敵陣営なら対象） |
| リンク | 1本につき1点 |
| CF | 1枚につき (3 ＋ 10 × 面積比) × 重数 |

- 面積比：CFの面積 ÷ 全対象ポータルの凸包の面積。球面上で計算し、小数第4位で丸める
- 重数：そのCFを内側に含む自陣CFの枚数（自分自身も数える）
- 最終ターン倍率：×1 か ×2（試合ごとの設定）
- 勝敗：累計得点 → 最終ターンのCF点 → 最終ターンの保持ポータル数 → 引き分け
- 計測漏れ：直前ターンの盤面をそのまま引き継いで保存する。後から推測で埋めない

### ユーザーが選んだ設計判断

- チームは ENL 対 RES（ゲーム内の陣営をそのまま使う）
- 盤面は中立の審判が Intel マップを見て手で入力する。Intel の自動取得は利用規約違反なので実装しない。IITC も使わない
- データはリポジトリ内の JSON に置き、ターンごとにコミットする。履歴が公開されて検証できるようにするため
- CF得点は面積も加味する（「重数×3点」だけの案から変更した）
- 任意で、ENL と RES から1人ずつ出す審判2人制にできる。JSON を照合する機能がある

## 5. アーキテクチャ

素の JavaScript（ES modules）と MapLibre GL JS 6.22.0（jsDelivr の ES module）で作っている。依存パッケージもビルド手順もない。

```
index.html / js/viewer.js    観戦：スコアボード、ターン別地図（スライダー）、累計推移SVG、内訳、CF一覧。60秒ごとに更新
referee.html / js/referee.js 審判入力：所有陣営とリンクを入力、CF自動検出、GitHubにコミット、照合
setup.html / js/setup.js     試合作成：Intel URL（pll=緯度,経度）から game.json を作り、index.json にも追加
rules.html                   RULES.md を marked（cdnjs）で表示し、試合の設定値の表も出す
js/scoring.js                得点エンジン（ブラウザと Node で共通、依存なし）★中心
js/geo.js                    幾何計算：球面三角形の面積、凸包、交差判定、包含判定
js/data.js                   Pages 上の JSON の読み込み、GitHub Contents API（GET/PUT）
js/area.js                   エリア抽出の純粋ロジック（IITC Bookmarks / CSV / GeoJSON / テキストの読み込み、BBOX・ポリゴン・Draw Tools、内外判定）。tests/area.test.mjs
js/areaTool.js               試合作成の地図上での BBOX 2点クリック・ポリゴン描画と候補ポータル表示
js/map.js                    MapLibre での描画。既定は Globe＋OpenFreeMap Liberty（3D建物）。Mapterhorn 地形、投影・背景・XYZ・3D の切り替えUI付き
tools/verify.mjs             得点の独立検証 CLI
tests/scoring.test.mjs       node:test で11件
data/games/index.json        試合一覧（default フラグ付き）
data/games/<id>/game.json    試合設定
data/games/<id>/turn-XX.json ターンごとの盤面（00〜24）
.nojekyll                    Jekyll を通さないため
```

### scoring.js の設計上の約束

- **得点は 0.1点単位の整数（tenths）で持つ**。表示するときに `fmtPts()` で10で割る。浮動小数の誤差と、環境ごとの丸めの違いを避けるため
- 面積比は小数第4位に丸めてから使う。`Math.sin` などの結果はブラウザによって最後の桁が違うことがあるため
- 主な関数：`prepareGame` → `validateSnapshot` → `detectFieldCandidates` → `computeFields` → `scoreTurn` → `scoreGame`。照合用に `diffSnapshots`
- `scoreGame` は、途中のターンが欠けているか不整合があるところで集計を止め、`warnings` に理由を入れる
- `normalizeSnapshot` / `serializeSnapshot`：リンクとCFを整列し、キーの順番を固定して保存する（Git の差分を読みやすくするため）
- 検証で弾くもの：陣営の違うポータル間のリンク、交差するリンク（陣営を問わない）、辺にリンクがないCF、未登録のポータル

### 幾何計算

- 面積は Van Oosterom–Strackee の公式で球面三角形として計算する。地球半径は 6371008.8 m
- 包含と交差の判定は、エリア中心の正距円筒投影（メートル単位）で行う。1mm 未満のずれは「線上」とみなす
- 同じ陣営のCFは、リンクが交差しないので、入れ子になっているか内部が重ならないかのどちらかになる。そのため「3頂点すべてが相手の三角形の内側または辺上にある」で包含を判定できる

### 審判画面の動き

- 開くと進行中のターンを選び、保存済みならそれを、なければ直前ターンの盤面を引き継いで開く
- ポータルの陣営を変えると、そのポータルに付いているリンクを自動で消す
- CF候補は同陣営のリンク3本で閉じた三角形。初期状態ではすべて確定扱いで、チェックを外すと除外される（除外したものは `st.rejected` に入る）
- ゲームでは作成順によって、三角形でもCFにならない場合があるため、最終的には審判が確認する
- トークンは sessionStorage に置く。チェックを入れたときだけ localStorage に保存する
- トークンがあれば GitHub API から最新の盤面を読む（Pages の反映待ちを避けるため）

### データ形式

`game.json`

```json
{ "id": "demo", "title": "…", "timezone": "Asia/Tokyo", "start": "2026-12-10T13:00:00+09:00", "turns": 4,
  "scoring": { "portal": 2, "keyPortal": 5, "flipBonus": 3, "link": 1, "fieldBase": 3, "fieldAreaCoef": 10,
               "finalTurnMultiplier": 1, "measureWindowMin": 10 },
  "rules": { "preGameKeyFarming": true, "note": "" },
  "portals": [ { "id": "P01", "name": "…", "lat": 35.68, "lng": 139.76, "key": true } ] }
```

`turn-XX.json`：`game, turn, measuredAt(ISO), referee, note, portals{id: ENL|RES|NEU}, links[[a,b]], fields[[a,b,c]]`

## 6. よく使うコマンド

```sh
npm test                                   # node --test tests/scoring.test.mjs
node tools/verify.mjs data/games/demo      # 得点を再計算して表示。--json で機械可読
npm run serve                              # python3 -m http.server 8000
```

デモ試合の正しい結果は ENL 163点、RES 91.5点で ENL の勝ち。エンジンを変えたら、この結果が変わらないことを回帰チェックにする。

## 7. 注意点・既知の制約

- ブラウザで確認するときは、MapLibre（jsDelivr）と marked（cdnjs）を CDN から読み込む。地図のスタイル・タイル・標高も外部サービス（OpenFreeMap / Mapterhorn）なので、ネットワークが制限された環境では地図を確認できない
- MapLibre 6 は ESM のみの配布で、`<script>` では読めない。`js/map.js` から import している
- 審判画面と試合作成は 3D オフが既定（タップ位置を読みやすくするため）。観戦画面は 3D オンが既定
- `python3 -m http.server 8000` は他のアプリがポート 8000 を使っていると起動できない。その場合は別ポートを使う
- GitHub Pages は CDN に最大10分ほどキャッシュする。観戦画面は `?t=` を付けてキャッシュを避けているが、反映には1〜2分かかる
- 試合の一覧はディレクトリを一覧できないので、`turn-00`〜`turn-NN` を並列に取りに行き、404 のものを無視している
- `setup.html` は試合を作るたびに `index.json` の `default` を新しい試合に付け替える
- 開始時刻は正時（00分）にする必要がある（`setup.html` で検証している）
- Codex（chatgpt-codex-connector）の自動レビューがこのリポジトリで有効だが、利用上限に達していてレビューは失敗している。コードへの指摘はない

## 7.5 試合作成のエリア抽出（v0.2.0 以降）

- 流れ：ポータルの元データ（審判が自分の IITC で書き出したファイル／貼り付け）を読み込む → エリアを BBOX・ポリゴン描画・GeoJSON／IITC Draw Tools で指定 → 範囲内を抽出して「ポータル一覧」に入れる → 既存の game.json 生成へ
- **サイトは Intel に接続しない**（自動取得は利用規約違反になるため。ユーザー確認済み）。IITC は審判の環境で動かす
- **未確認**：IITC の Bookmarks / Draw Tools の JSON 形式は記憶に基づく想定形式で、`tests/fixtures` も想定形式。実際の IITC の書き出しファイルで動作確認が必要。違えば `js/area.js` の `parseBookmarks` / `parseAreaSource` を直す
- 内外判定は経緯度を平面とみなす光線法（狭いエリア向け）。境界上の点は内側。ポリゴンの穴は無視
- 50件を超えて抽出すると警告（想定は10〜20件）
- 試合作成の地図は常駐（毎回作り直さない）。`map.js` の `createMap(el, null)` で盤面なしでも作れ、`setGame` で差し替える。背景を切り替えても追加レイヤが残るよう `ctx.overlays` に登録する

## 8. 未決事項・改善の候補

- 本番エリアのポータル一覧、拠点ポータル、キー集めの可否、最終ターン倍率
- 審判画面の入力が10分以内に終わるか（リハーサルで確認する）
- 改善の候補（ユーザーの要望はまだない）
  - GitHub Actions で、push のたびに `npm test` と `verify.mjs` を全試合に対して実行する
  - 観戦画面に、各ターンで何が変わったか（奪取・新しいリンク・消えたCF）を表示する
  - 審判画面のスマホでの使い勝手（ポータルが密集していると地図でタップしにくい。一覧のボタンでも操作はできる）
