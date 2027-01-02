# Tokyo Transit MCP Server — Claude Code 用プロジェクトガイド

東京圏の公共交通情報（鉄道・バス・水上バス・フェリー・空港フライト・コミュニティバス・シェアサイクル）を1つのMCPサーバーで横断検索するサーバーです。ODPT・気象庁(JMA)・GBFS・GTFS を統合し、天候・運行情報を加味した**留意メモ（LLM 向け）**を日本語・英語・中国語で生成します（ja/zh は `【留意】`、en は `[Note]`）。

**並行作業・開発規約は分割ルールにあります**: `.claude/rules/`（所有権・並行worktree・検証ゲート・コーディング規約）と `.claude/agents/`（ドメイン別サブエージェント）を参照してください。

---

## 前提条件

- **Node.js 20.3+**（ESM・`import` 構文。`"type": "module"`）
  - **Node.js 22.13+** では組み込み `node:sqlite`（外部 npm 依存ゼロ）により、L2 永続キャッシュ＋障害時 stale フォールバック（`.cache/transit-cache.sqlite`）および Worker 索引化 GTFS ストア（`.cache/gtfs-index.sqlite`・FTS5 trigram／座標索引）が自動有効化されます。Node 18/20 環境や `TOKYO_TRANSIT_SQLITE_CACHE=off` では従来のインメモリ＋`.cache/gtfs/*.zip` キャッシュへ自動フォールバックします（リアルタイム系・ユーザー座標は非永続化）。
- リポジトリ直下で `npm install` 済み（依存: `@modelcontextprotocol/sdk`・`axios`・`adm-zip`・`dotenv`）

## セットアップ（Claude Code から利用する場合）

### 1. APIキーは `.env` にのみ保存

**重要**: このサーバーのAPIキーは **MCPクライアントの env や設定ファイルには一切入れません**。リポジトリルートの `.env` **のみ**から読み込みます。`src/config.mjs` が `src/` を基準に `.env` を解決するため、MCPサーバーの起動時カレントディレクトリには**依存しません**。

```bash
# ODPT APIキー（必須: https://developer.odpt.org/ で取得）
echo 'ODPT_API_KEY=your_api_key_here' > .env

# AviationStack APIキー（任意・フライト時刻用: https://aviationstack.com/）
echo 'FLIGHT_API_KEY=your_flight_api_key_here' >> .env
```

`.env` は秘密情報を含むため**絶対にコミット・共有しない**でください（`.gitignore` で除外済み）。

### 2. Claude Code に MCP サーバーを登録

リポジトリ直下で以下を実行します（プロジェクトスコープ推奨）。

```bash
claude mcp add -s project tokyo-transit -- node src/index.mjs
claude mcp list   # 確認
```

- `src/index.mjs` の相対パスは Claude Code が MCP を起動する際の cwd に依存。cwd が不明な場合は絶対パス（`node /path/to/tokyo-transit-mcp/src/index.mjs`）を使用。
- **`.env` の読み込みはカレントディレクトリ非依存**なので、パスが通ればAPIキーは自動で読み込まれます。
- 別ディレクトリにクローンした場合はパスをクローン先に合わせてください。

### 3. 動作確認

```
東京の今日の天気と運行影響アドバイスを教えて
```
（→ `mcp__tokyo-transit__get_weather` が呼ばれる）

---

## 利用可能なツール（15種）

| ツール | 機能 |
|:--|:--|
| `search_route` | 乗換ルート検索（天気・LLM 向け留意メモ・多言語・コミュニティバス駅接続・到着地周辺レンタサイクル案内） |
| `get_station_info` | 駅の基本情報（乗り入れ路線・事業者） |
| `get_weather` | 天気・気温・LLM 向け留意メモ |
| `search_fare` | 2駅間の運賃検索（東京メトロ・都営・横浜市営・TX・りんかい・ゆりかもめ・多摩モノレールのみ） |
| `get_timetable` | 指定駅の時刻表検索 |
| `search_bus` | バス停/系統検索・乗り継ぎ・横断乗り継ぎ |
| `search_flight` | 空港フライト時刻・空港アクセス経路（AviationStack・任意） |
| `list_transit_operators` | 交通事業者一覧（種別フィルタ付き） |
| `get_operator_routes` | 事業者別の路線・駅一覧 |
| `list_ferry_ports` | フェリー/水上バス港一覧 |
| `search_ferry` | 港間の航路・時刻表検索 |
| `list_community_buses` | 東京都コミュニティバス一覧（41自治体） |
| `get_running_status` | 交通事業者別のリアルタイム運行状況 |
| `find_nearby_stops` | 緯度経度から最寄りの駅・バス停・シェアサイクル・水上バス/フェリー港を距離順で検索（徒歩換算・Mapsリンクつき・0件時は半径自動拡大） |
| `find_nearby_shelters` | 駅名・ランドマーク名または緯度経度から、国土地理院オフライン収録データ（9都県・2026-11-14基準）の指定緊急避難場所（8災害種別）と指定避難所（一般／福祉）を法的に分離して距離順検索 |

## 利用パターン

- **多言語**: 入力言語（日/英/中）を自動判定。ユーザーが英語（中国語）質問なら `language: "en"`（`"zh"`）を**明示指定**（駅名が日本語のままの英語質問では自動判定がズレる）。
- **ランドマーク**: 「スカイツリー」「羽田空港」等も最寄り駅に解決。
- **曖昧駅名**: 複数候補ならサイレント推測せず**候補提示（disambiguation）**。候補の表示表記（例: `両国（JR総武線）`）をそのまま再入力すると解決できます（v2.58.32）。
- **障害シミュレーション**: `search_route` に `-test <障害種別>`（例: `"東京 -test 台風"`）。津波等の災害系では安全のため自転車案内が抑止される。

## 開発ワークフロー

コード変更後は必ず検証（詳細は `.claude/rules/testing.md`）:

```bash
npm run build && npm test
node scripts/test-walk-transfer-stations.mjs
node scripts/check-railway-integrity.mjs
```

**並行作業**: `.claude/rules/parallel-work.md` に従い、機能ブランチ＋git worktree（`claude -w <name>`）で分離。所有ファイルは `.claude/rules/file-ownership.md` を参照。

---

## リリース手順

1. 版を上げる — **4 か所を同一値**にする: `package.json` の `version` / `src/index.mjs` の冒頭コメントと `new McpServer({…, version})` / `README.md` の日英中 3 か所の「最新: vX.Y.Z」リンク / `package-lock.json`（`npm install --package-lock-only` でルート `version` と `packages[""].version` を同期）。`tests/tools-list.test.mjs` がこの 4 値の一致を検証する（lock だけ取り残すと CI で落ちる）。README の総数表記（計N路線・M駅）と `SKILL.md` の記述も実装と一致させる
2. 検証（`.claude/rules/testing.md`）を通す
3. コミット（`fix: vX.Y.Z — 日本語の要約`）→ `git push origin main` → `vX.Y.Z` タグを打つ
4. **同じ本文で GitHub Release を作成**する — **変更点の一次置き場は Releases**（README には書かない。本文＝要約・変更点の箇条書き・検証行・`**Full Changelog**` リンク）
5. `SKILL.md` の `## 更新履歴` は **LLM 向けの要約として残す**（README 側は Releases へのリンクのみ）

- `gh` が無い環境では GitHub API（`POST /repos/<owner>/<repo>/releases`）で作成する。トークンは `git credential fill`（`protocol=https` / `host=github.com`）から取る。

---

## ライセンス・参考

- MIT License
- ODPT公式: https://www.odpt.org/ ／ APIドキュメント: https://developer.odpt.org/
- 気象庁API / Docomo Bike Share GBFS
