🌐 **Language / 言語 / 语言**: [日本語](#japanese) | [English](docs/README.en.md) | [中文](docs/README.zh.md)

---

<a id="japanese"></a>
# 🚃 Tokyo Transit MCP Server

**ODPT API + 気象庁 API を統合した東京圏総合交通情報MCPサーバー**

鉄道・モノレール・AGT・路面電車・水上バス・フェリー・バス・シェアサイクルまで、**東京圏の移動手段を1つのMCPサーバーで横断検索**できます。天候や運行情報を加味した**留意メモ（LLM 向け）**を、日本語・英語・中国語で生成します。

**Hermes Agentが正式リリースに伴いtokyo-transit-mcpも正式リリース版になりました。**

> **まず試すなら**：経路検索は「東京駅から渋谷まで」。天気や運行情報を加味した案内は「今日の天気と運行状況を踏まえて、浅草から東京駅までの経路を教えて」です。
> 経路探索は内蔵グラフで動くため `ODPT_API_KEY` がなくても試せます。リアルタイムの運行情報・時刻表・運賃などは ODPT のキーが必要です。

---

## ✨ 特徴

路線検索に加えて、気象データや交通オープンデータ（ODPT / GBFS / GTFS）を統合し、リアルタイムの運行情報と LLM 向けの留意メモを提供する高度なMCPサーバーです。主な特徴は次のとおりです。

### 🚉 全交通機関を統合

**計141路線・1,646駅を網羅**（経路探索はAPIキー不要の内蔵グラフで動作）：

| 種別 | 対応事業者（対応路線） |
|:---|:---|
| 🚃 鉄道 | **JR東日本**: 山手線、京浜東北線、中央線快速、中央総武線各停、総武線各停、総武線快速、埼京線、京葉線、武蔵野線・大宮支線、常磐線快速、常磐線各停、南武線、南武支線、東海道線、横須賀線、湘南新宿ライン、横浜線、青梅線、五日市線、鶴見線（本線・海芝浦支線・大川支線）、相模線、八高線、川越線、高崎線、宇都宮線、成田線<br>**東京メトロ**: 銀座線、丸ノ内線（支線含む）、日比谷線、東西線、千代田線、半蔵門線、有楽町線、副都心線、南北線<br>**都営地下鉄**: 浅草線、三田線、新宿線、大江戸線<br>**私鉄・第三セクター**: 小田急（小田原線・多摩線・江ノ島線）、京王（本線・高尾線・相模原線・動物園線・井の頭線）、西武（池袋線・新宿線・拝島線・秩父線・狭山線・有楽町線・多摩湖線・西武園線・多摩川線・国分寺線・豊島線）、東武（東上線・伊勢崎線・日光線・越生線・大師線・亀戸線・野田線・宇都宮線）、京急（本線・空港線・大師線・逗子線・久里浜線）、京成（本線・押上線・東成田線・金町線・千葉線・千原線・成田空港線）、**秩父鉄道（秩父本線）**、**関東鉄道（常総線・竜ヶ崎線）**、京成松戸線（旧新京成線）、東急（東横線・田園都市線・目黒線・新横浜線・大井町線・池上線・多摩川線）、相鉄（本線・いずみ野線・新横浜線）、北総鉄道、埼玉高速鉄道、東葉高速鉄道、芝山鉄道、つくばエクスプレス、りんかい線、みなとみらい線、箱根登山線、富士急行線、江ノ島電鉄<br>**横浜市営地下鉄**: ブルーライン、グリーンライン |
| 🚌 バス | 都営バス・西武バス・横浜市営バス（ODPT 並列取得）＋ JRバス関東・都内コミュニティバス41自治体・**千葉/埼玉/神奈川ローカルバス8社**（ちばフラワーバス・さいたま市営・東武バス（埼玉）・西武観光バス（秩父）・江ノ電バス・千葉中央バス・丸建つばさ交通・川越観光自動車）（GTFS-JP個別取得）。バス停検索・乗り継ぎ探索・**バス⇔電車⇔バス横断乗り継ぎ**・ノンステップバス表示に対応 |
| 🚡 AGT | ゆりかもめ・日暮里舎人ライナー・埼玉新都市交通（ニューシャトル）・西武山口線（おとぎ線） |
| 🚝 モノレール | 東京モノレール・多摩モノレール・湘南モノレール・千葉都市モノレール・**ディズニーリゾートライン（舞浜リゾートライン・4駅周回）** |
| 🚋 路面電車 | 都電荒川線（東京さくらトラム）・東急世田谷線 |
| 🚢 フェリー | 東海汽船（伊豆諸島・小笠原航路）。ODPT GTFS が利用できない場合は内蔵ポートリスト（19港）で検索。GTFS復旧は1時間ごとに自動再試行し、起動ログ（`[Ferry] 東海汽船: real GTFS ...`）で状態を確認可能 |
| 🚤 水上バス | 東京クルーズ（浅草〜お台場〜豊洲） |
| ✈️ フライト | 羽田(HND)・成田(NRT) の到着/出発フライト（AviationStack）。キー未設定時は空港アクセス経路のみ表示（graceful degradation） |
| 🚲 シェアサイクル | ドコモ・バイクシェア + ハローサイクリング（GBFS API・2ネットワーク約16,500ポート） |

### 📝 更新履歴

各バージョンの変更内容は **[GitHub Releases](https://github.com/loosephoto/tokyo-transit-mcp/releases)** に記載しています（最新: [v2.70.4](https://github.com/loosephoto/tokyo-transit-mcp/releases/tag/v2.70.4)）。README では履歴を二重管理しません（LLM 向けの要約は `SKILL.md`、詳細な変更履歴は `CHANGELOG.md` にあります）。

### 📌 留意メモ（LLM 向け）

天候や運行情報から、回答に織り込むための**留意メモ**を `ai_transit_advice` に生成します（ja/zh は `【留意】`、en は `[Note]` で始まる簡潔な1行）。利用者向けの完成文ではなく、LLM が自分の言葉で回答へ織り込むための入力です。同じ内容は本文（Markdown）にも独立ブロックとして出ます。

- **☀ 晴天時** — 移動への影響なし
- **☔ 雨天時** — 駅構内・階段・ホームの滑りやすさと、乗換時間の余裕を伝える
- **🌡 高温時** — 熱中症警戒と水分補給を促す
- **❄ 降雪時** — 凍結・遅延・運休の可能性と、余裕を持った移動を促す
- **🚨 緊急時** — 運転見合わせ・災害検知時は避難所リンクを案内

### 🛡 セーフティ＆フォールトトレランス

- **サーキットブレイカー** — 3回連続失敗で60秒クールダウン（段階的に延長）
- **統一キャッシュ管理** — API負荷を最大80%削減（最長24時間キャッシュ）
- **デグレードモード** — API障害時も部分稼働を継続
- **荒天・重災害時の安全ロジック** — 台風・浸水／豪雨・火災・津波・特別警報時は移動を促す補助情報（周辺バス停・公的機関検索・外部乗換検索リンク・シェアサイクル等）を抑止し、自転車代替は直線5km超・高温時も表示しない
- **LLMフレンドリーJSON** — 全エラーを、AIが状況・再試行可否・次の選択肢を解釈しやすい構造化データで出力

- **Markdown＋JSONの二段出力** — 応答本文はそのまま読める Markdown（表・箇条書き・リンク）で返し、機械向けの完全な JSON は 2 ブロック目と `structuredContent` に残す（`TOKYO_TRANSIT_TEXT_FORMAT=json|markdown|both` で切替、既定 both）

> [!WARNING]
> **地震時の交通モード別安全処理**
>
> 地震時は通常の経路・航路を「利用可能」として提示せず、安全確保を優先します。鉄道・トラム・バス・AGT・モノレールでは運転見合わせを前提に、落下物・架線・ホーム端から離れ、係員・自治体の指示を待つよう案内します。フェリー・水上バスでは乗船・水路移動を中止し、乗船前は岸辺・桟橋・水面から離れて指定避難場所または高台へ避難するよう案内します。乗船中は自己判断で下船・入水せず、船長・乗組員の指示に従うよう案内します。
>
> 地上交通で地震・津波・火災・浸水が発生した場合の `ground_emergency_shelters` は、国土地理院の地理院タイル CDN（`cyberjapandata.gsi.go.jp/xyz/skhb01..08`・ライブ取得優先、境界越え対応）から抽出した**対象災害対応の指定緊急避難場所候補**（直線距離順で最大5件、施設名・住所・座標・距離）を返します。自治体辞書未登録の駅・フェリー港・任意座標（`user_location`）では座標から最寄り自治体コードを自動逆引きし、上流通信障害時には運行圏 9 都県（茨城・栃木・群馬・埼玉・千葉・東京・神奈川・山梨・静岡）のオフライン収録スナップショット（`2026-11-14` 取得）へ自動フォールバックします（`data_freshness: "snapshot"`）。避難場所候補や地図リンクは、最寄りの避難先・開設状況・安全な避難経路を確定するものではないため、必ず当該市町村・気象庁等の公式避難情報と現場の指示を確認してください。`-test 地震` 等のシミュレーションでは外部取得・実データ利用を行わず、**模擬（モック）の候補**を `mock: true`・`reason: "simulation_mock"`・`mock_data: ["ground_emergency_shelters"]` と明示付きで返します。降雪・通常の運行障害では避難場所検索を表示せず、凍結時の転倒リスクを考慮してシェアサイクル代替も表示しません。

### 💬 自然言語で簡単検索

駅名・バス停・港名・ランドマーク名は、**部分一致・表記揺れ・略称・旧称・多言語名**を含む自然な表現から自動解決します。鉄道だけでなく、バス・コミュニティバス・フェリー・水上バス・空港アクセスをまたぐ**複数交通モードの横断検索**にも対応しています。出発地と到着地を「から」「まで」「to」「from ... to ...」「从 ... 到 ...」などで結んで、そのまま入力できます。

**検索例（日本語・英語・中国語）**:

1. **略称・通称から検索（日本語）**
   ```
   スカイツリーから浅草まで
   ```
2. **旧称・表記揺れを含むランドマーク検索（日本語）**
   ```
   雷門から東京ビッグサイトまでの経路
   ```
3. **ランドマーク名から最寄り駅を自動解決（日本語）**
   ```
   成田山新勝寺から新宿へ行きたい
   ```
4. **鉄道＋バスの横断検索（日本語）**
   ```
   東京ビッグサイトまでバスと電車で行くルート
   ```
5. **駅名の英語表記・観光地名から検索（英語）**
   ```
   Shibuya to Odaiba route
   ```
6. **空港アクセスを含む複数モード検索（英語）**
   ```
   Find a route from Haneda Airport to Narita Airport
   ```
7. **港名・フェリーを含む検索（英語）**
   ```
   Ferry route from Tokyo Takeshiba Pier to Oshima
   ```
8. **中国語の自然文によるランドマーク検索（中国語）**
   ```
   查询从浅草寺到东京晴空塔的路线
   ```
9. **中国語の鉄道＋バス横断検索（中国語）**
   ```
   请查询从东京站到东京迪士尼乐园的电车和巴士换乘
   ```
10. **略称・英語名・旧名を組み合わせた検索（英語）**
    ```
    How do I get from HND to Tokyo Skytree, including the last-mile option?
    ```

駅・バス停・港・ランドマークの候補が複数ある場合は、誤った地点を推測せず候補を提示して選択を求めます。ランドマーク入力時は最寄り駅を案内し、到着地点周辺では通常時にレンタサイクル情報も表示します。荒天・降雪・凍結・高温時は安全のため自転車案内を表示せず、シェアサイクル代替は駅間の直線距離が5kmを超える場合も案内しません。

> ⚠️ **ご注意**: 本サーバーは MCP クライアント（Claude Desktop / Hermes 等）上の LLM モデルを介して応答を表示します。モデルにより、検索結果や留意メモの**表示揺れ（表現の違い・省略の有無等）が若干発生する場合があります**。検索エンジン自体のJSON出力はモデルに依存せず一定ですが、最終的な文章化はモデルに左右されます。

### 🌐 マルチランゲージ

利用者の質問言語に合わせて、**応答全体を日本語・英語・中国語でローカライズ**します。留意メモだけでなく、経路の駅名・路線名、天気テキスト、エラーメッセージも同じ言語で返します。

| 質問の言語 | 推奨する `language` 指定 | 応答言語 |
|:---|:---|:---|
| 日本語 | `ja` または省略 | 日本語 |
| 英語 | `en` | 英語 |
| 中国語 | `zh` | 中国語 |

通常は質問文から自動判定します。駅名が日本語表記でも、英語・中国語で質問された場合は `language: "en"` / `language: "zh"` を指定すると、確実に希望言語で応答します。

### 🔧 テストモード（-test）

`search_route` に `-test <障害種別>` を付けると、20種類以上の障害シミュレーションが可能です。詳細は「[障害シミュレーション](#ja-test)」セクションを参照してください。

---

## 🧭 この README の読み進め方

- **初めて使う**：できること・できないこと → セットアップ → 会話での頼み方。
- **ツールを選びたい**：使用可能ツール（15 種）の早見表と詳細。
- **動かない・結果が変**：出力の読み方 → つまずいたとき → エラーハンドリング。
- **設定を調整したい**：必要な環境変数。API キーはリポジトリ直下の `.env` のみに置きます。
- **開発・データを触る**：検証・開発者向け情報 → CLAUDE.md / `.claude/rules/`。

## 🎯 できること・できないこと

**MCP（AI に外部の道具を追加する仕組み）** で動くサーバーで、会話を担当する AI が必要に応じてツールを呼び出します。利用者が直接コマンドを打つものではありません。

| やりたいこと | できること | 注意点 |
|---|---|---|
| 東京圏の経路を調べる | 鉄道・地下鉄・私鉄・モノレール・AGT・路面電車に加え、バス・フェリー・水上バスをまたぐ経路検索。天気・運行情報を加味した留意メモ付き | 経路・所要時間・運賃は参考情報です。提供元データや時刻表の遅延・欠損の影響を受けます |
| 駅名・地名を解決する | 駅名・バス停・港・ランドマークを、部分一致・旧称・略称・多言語・かな入力から解決 | 候補が複数あるときは自動で決めず、候補を提示します |
| 天気・運行情報・シェアサイクル | 気象庁・ODPT・GBFS のデータと、それらを踏まえた LLM 向け留意メモ（日/英/中） | API 障害時は一部データのみのデグレードになります。安全判断は公式情報を確認してください |
| 運賃・時刻表を調べる | 2 駅間の運賃検索、駅の時刻表検索 | 運賃は対象事業者が限られます。時刻表は ODPT の提供データに依存します |
| フライト時刻を調べる | 羽田・成田の発着時刻と空港アクセス経路 | フライト時刻は `FLIGHT_API_KEY` 設定時のみ。未設定では空港アクセス経路だけになります |
| 障害時の動きを試す | `search_route` に `-test <障害種別>` を付けると、外部 API を呼ばずに擬似障害を再現 | テスト用のシミュレーションで、実際の運行情報ではありません |
| 自分のアプリから使う | MCP クライアント（Claude Desktop / Claude Code / Hermes など）から stdio で接続 | サーバー単体は会話しません。クライアントの LLM が応答を文章にします |

---

## 📦 セットアップ

リポジトリのクローン、依存関係のインストール、MCPクライアント（Claude Desktop / Hermes 等）への設定追加の順に進めます。

```bash
# リポジトリをクローン
git clone https://github.com/loosephoto/tokyo-transit-mcp.git
cd tokyo-transit-mcp

# 依存関係インストール
npm install

# ODPT API キーを設定（https://developer.odpt.org/ から取得）
echo 'ODPT_API_KEY=your_api_key_here' > .env
# フライト時刻を利用する場合のみ設定（AviationStack APIキー・任意: https://aviationstack.com/）
echo 'FLIGHT_API_KEY=your_flight_api_key_here' >> .env
```

### MCP クライアント設定例（Claude Desktop / Hermes 等）

APIキーはMCPクライアントの設定ファイルには記載せず、リポジトリルートの `.env` **のみ**に保存します。サーバーは `src/config.mjs` の位置を基準に `.env` を読み込むため、MCPクライアントの起動時カレントディレクトリには依存しません。

```json
{
  "mcpServers": {
    "tokyo-transit": {
      "command": "node",
      "args": ["/path/to/tokyo-transit-mcp/src/index.mjs"]
    }
  }
}
```

`/path/to/tokyo-transit-mcp/.env` に以下を設定してください。

```dotenv
ODPT_API_KEY=your_api_key_here
FLIGHT_API_KEY=your_flight_api_key_here
```

`.env` は秘密情報を含むため、共有・コミットしないでください。

---

## 🛠 使用可能ツール

本MCPサーバーは**15種類のツール**を提供します。概要は早見表、詳細は各セクションを参照してください。

| # | ツール | 機能 | 主な引数 |
|:--|:--|:--|:--|
| 1 | `search_route` | 乗換ルート検索（天気・LLM 向け留意メモ付き） | `from`, `to` |
| 2 | `get_station_info` | 駅の基本情報（乗り入れ路線・事業者） | `station_name` |
| 3 | `get_weather` | 天気・気温（高温時は熱中症注意） | `area_name` |
| 4 | `search_fare` | 2駅間の運賃検索 | `from`, `to` |
| 5 | `get_timetable` | 駅の時刻表検索 | `station_name`, `railway` |
| 6 | `search_bus` | バス停/系統検索・乗り継ぎ・横断乗り継ぎ | `busstop_name` / `from`+`to` |
| 7 | `search_flight` | 空港フライト時刻・空港アクセス経路 | `airport`, `destination` |
| 8 | `list_transit_operators` | 交通事業者一覧（種別フィルタ付き） | `language`, `type_filter` |
| 9 | `get_operator_routes` | 事業者別の路線・駅一覧 | `operator_name` |
| 10 | `list_ferry_ports` | フェリー/水上バス港一覧 | `language` |
| 11 | `search_ferry` | 港間の航路・時刻表検索 | `from_port`, `to_port` |
| 12 | `list_community_buses` | 東京都コミュニティバス一覧（41自治体） | `language` |
| 13 | `get_running_status` | 交通事業者別のリアルタイム運行状況 | `operator`, `language` |
| 14 | `find_nearby_stops` | 位置情報（緯度経度）から最寄りの駅・バス停・シェアサイクル・水上バス/フェリー港を距離順で検索 | `lat`, `lon` |
| 15 | `find_nearby_shelters` | 駅名・ランドマーク名または緯度経度から、指定緊急避難場所（8災害種別）と指定避難所（一般／福祉）を法的に分離してオフライン検索（9都県収録・2026-11-14基準） | `location` / `lat`, `lon` |

### 1. `search_route` — 乗換ルート検索（メイン機能）

**機能**: 出発駅→到着駅のルートを検索し、天気・運行情報を自動取得して LLM 向けの留意メモを付加します。入力言語（日/英/中）に応じて応答全体（駅名・路線名・天気・エラー）を自動ローカライズします。

```
search_route(from: "渋谷", to: "新宿")
```

**パラメータ**:
- `from` (string) — 出発駅名（または最寄り駅に変換可能な施設名・ランドマーク名）
- `to` (string) — 到着駅名（または最寄り駅に変換可能な施設名・ランドマーク名）
- `language` (string, 任意) — 応答言語の強制指定 ja / en / zh。省略時は駅名から自動判定しますが、ユーザーのクエリ言語に合わせて指定すると確実にその言語で応答します（例: 英語で質問したのに駅名が日本語の場合に language: "en" を渡すと英語で返答）
- `user_location` (object, 任意) — 利用者の現在位置 `{ lat: number, lon: number }`。指定時は運転見合わせ時のシェアサイクル案内を現在地基準で表示（未指定時は出発駅基準）

> [!TIP]
> **施設名・ランドマークからも検索できます**
>
> 駅名ではなく、観光地・テーマパーク・神社仏閣・公園・美術館の名称を `from` / `to` に指定すると、最寄り駅へ自動変換して経路を検索します。英語・中国語の施設名・公園名・略称にも対応します。

| 分類 | 代表例 |
|:---|:---|
| テーマパーク・観光 | 東京ディズニーランド、サンリオピューロランド、六本木ヒルズ、皇居、浜離宮 |
| 神社仏閣・歴史 | 明治神宮、浅草寺、神田明神、成田山新勝寺、歌舞伎座 |
| 公園・庭園 | 舎人公園、代々木公園、小石川後楽園、清澄庭園、昭和記念公園 |
| 美術館・文化施設 | 森美術館、国立新美術館、teamLab、東京国立博物館、日本科学未来館 |

**入力例**:
```text
search_route(from: "東京", to: "サンリオピューロランド")
search_route(from: "Tokyo", to: "Mori Art Museum", language: "en")
search_route(from: "东京", to: "三丽鸥彩虹乐园", language: "zh")
search_route(from: "Shibuya", to: "Yoyogi Park", language: "en")
search_route(from: "涩谷", to: "代代木公园", language: "zh")
```

> [!NOTE]
> 到着駅周辺に文化・芸術施設がある場合、`destination_cultural_facilities` に施設名・カテゴリ・徒歩目安を表示します。美術館、博物館、劇場、伝統芸能、神社仏閣、科学館、水族館などを案内します。

**レスポンス例**:
```json
{
  "status": "SUCCESS",
  "from": "渋谷",
  "to": "新宿",
  "weather_text": "東京地方: 晴れ",
  "direct_search_url": "https://transit.yahoo.co.jp/...",
  "ai_transit_advice": "【留意】晴天で移動への影響なし。特段の注意は不要。",
  "community_bus_access": [{ "station": "渋谷", "buses": [{ "bus": "ハチ公バス", "stop": "渋谷駅東口" }] }],
  "gov_facility_search_support": { "...": "..." },
  "station_bus_stops": { "...": "..." },
  "fare_available": true
}
```

> 運休・荒天時の表示や代替経路のフィールド（`full_suspended_lines` / `partially_suspended_lines` / `alternative_route` / `auxiliary_info_suppressed` など）は「運行情報・障害時の表示」セクションを参照してください。

**テストモード**（障害シミュレーションの詳細は下記セクション参照）:
```
search_route(from: "東京 -test 人身事故", to: "新宿")
search_route(from: "新宿 -test 台風", to: "渋谷")
search_route(from: "Tokyo -test typhoon", to: "Shinjuku")
search_route(from: "东京 -test 台风", to: "新宿")
```

### 2. `get_station_info` — 駅情報取得

指定した駅の基本情報（乗り入れ路線・事業者等）を取得します。

```
get_station_info(station_name: "渋谷", operator: "tokyometro")
```

### 3. `get_weather` — 天気情報

気象庁APIから天気・気温を取得します。高温時は熱中症注意を表示します。

```
get_weather(area_name: "東京")
```

### 4. `search_fare` — 運賃検索

2駅間の運賃をODPTデータから検索します（東京メトロ・都営・横浜市営地下鉄・つくばエクスプレス・りんかい線・ゆりかもめ・多摩モノレール対応）。

> [!NOTE]
> ODPT が運賃データを提供するのは上記の事業者のみです。**運賃計算ができない路線**（JR東日本・JR東海・小田急・京王・西武・東武・京急・京成・相鉄・東急・みなとみらい線・箱根登山線・北総・埼玉高速・東葉高速・芝山鉄道・東京モノレールなど）や、事業者をまたぐ通し運賃は計算できません。その場合は `fallback_url`（Yahoo!路線情報）が返ります。

```
search_fare(from: "渋谷", to: "新宿")
```
```json
{
  "fares": [{ "operator": "TokyoMetro", "ticket": 200, "ic": 198 }]
}
```

### 5. `get_timetable` — 時刻表検索

指定駅の時刻表をODPTデータから検索します。

```
get_timetable(station_name: "渋谷", railway: "山手線")
```

### 6. `search_bus` — バス路線・乗り継ぎ検索

> [!TIP]
> 都営・西武・横浜市営バスに加え、都内41自治体のコミュニティバスを検索できます。ODPTのバス停順序データを使い、バス⇔電車⇔バスの横断経路にも対応します。

| できること | 指定方法 | 補足 |
|:---|:---|:---|
| バス停・系統を探す | `busstop_name` | バス名・自治体名でも検索可 |
| 乗り継ぎを探す | `from` + `to` | 異なる系統・事業者間にも対応 |
| 乗り物を優先する | `vehicle` | `bus` / `train` / `community_bus` / `ferry` / `any` |
| バリアフリー情報 | 自動表示 | ノンステップバス情報と自治体サイトを案内 |

```text
search_bus(busstop_name: "渋谷駅前")
search_bus(from: "渋谷駅前", to: "新橋駅前")
search_bus(from: "浅草", to: "上野", vehicle: "bus")
```

> [!NOTE]
> バス停検索はODPT障害時も内蔵のコミュニティバス/JRバス情報へ縮退します。統合乗り継ぎは停留所順序データが必要なため、ODPT障害時には経路を返せない場合があります。JRバス関東はバス停検索のみ対象です。

### 開発・回帰検証

開発時のビルド・並列オフラインテスト・データ整合性ゲートの実行手順は末尾の [検証・開発者向け情報](#-検証開発者向け情報) を参照してください。

### 7. `search_flight` — 空港フライト時刻・到着時刻表示

> [!TIP]
> 羽田・成田の到着/出発便と、空港から目的地への鉄道アクセスをまとめて確認できます。空港名は日本語・英語・中国語・IATAコードで指定できます。

| できること | 指定方法 | 補足 |
|:---|:---|:---|
| 空港の発着便を調べる | `airport` + `direction` | 羽田 / 成田 / HND / NRT 等 |
| 特定便を調べる | `flight_number` | 例: `NH001` |
| 到着後のアクセスを調べる | `destination` | 到着ターミナルから鉄道経路を提案 |
| 主要駅へのアクセスを見る | `destination` を省略 | 到着便では `access_routes` を自動表示 |

```text
search_flight(airport: "羽田空港", direction: "arrival")
search_flight(airport: "成田空港", direction: "arrival", destination: "東京駅")
search_flight(flight_number: "NH001", direction: "arrival")
```

> [!NOTE]
> フライト時刻の取得には [AviationStack](https://aviationstack.com/) API（`FLIGHT_API_KEY`）が必要です。無料プランは当日分のみ対応し、`flight_date` は利用できません。ODPT のリアルタイム発着は ANA(NH)・JAL(JL) の当日分のみのため、指定日が当日でない場合や未対応の航空会社では、当日の便をその条件の結果として返しません（取得できない旨と理由を明示します）。キー未設定時も、空港アクセス経路は表示します。

### 8. `list_transit_operators` — 交通事業者一覧

全事業者（鉄道・AGT・モノレール・路面電車・フェリー）を種別フィルタ付きで表示します。

```
list_transit_operators(language: "ja", type_filter: "all")
```

### 9. `get_operator_routes` — 事業者別路線一覧

指定した事業者の全路線と駅を表示します。

```
get_operator_routes(operator_name: "yurikamome")
```

### 10. `list_ferry_ports` — フェリー/水上バス港一覧

東海汽船（伊豆諸島航路）と東京クルーズ（水上バス）の全港を表示します。

```
list_ferry_ports(language: "ja")
```

### 11. `search_ferry` — フェリー/水上バス航路検索

港間の航路と時刻表を検索します。検索前に**気象庁の津波警報・注意報**を確認し、出発・到着港の津波予報区に有効な警報がある場合は、航路・時刻表を返さず水路移動を中止する安全案内へ切り替えます。

> [!WARNING]
> **津波警報・注意報時の水上交通安全処理**
>
> フェリー・水上バスへの乗船と水路移動を中止してください。乗船前は岸辺・桟橋・水面から離れ、自治体の指示に従って高台または津波対応の指定緊急避難場所へ避難します。乗船中は自己判断で下船・入水せず、船長・乗組員の指示に従ってください。
>
> 返却する `tsunami_emergency_shelter` には、国土地理院の自治体別GeoJSONから抽出した**津波対応・指定緊急避難場所候補**を距離順で含めます。施設名・住所・共通ID・座標・距離を返します。適合する避難場所・避難経路、開設状況は必ず自治体の公式避難情報で確認してください。

通常時のレスポンスには `maritime_safety_status` を含め、気象庁の津波情報を確認した時刻・公式情報リンクを返します。

```text
search_ferry(from_port: "東京", to_port: "大島")
search_ferry(from_port: "浅草", to_port: "浜離宮")
```

### 12. `list_community_buses` — 東京都コミュニティバス一覧

東京バス協会「東京バス案内WEB」掲載の**41自治体のコミュニティバス**を自治体別に一覧表示します（ちぃばす・ハチ公バス・ムーバス・すぎ丸・はなバス 等）。各バスの公式サイトURL付きで、時刻表・路線の詳細はリンク先で確認できます。日本語・英語・中国語の3言語対応です。

```
list_community_buses(language: "ja")   # ja / en / zh
```

### 13. `get_running_status` — リアルタイム運行状況

指定した交通事業者、または全事業者の公式運行状況を取得します。取得できない事業者は、公式ページへのリンク付きで案内します。

```text
get_running_status(operator: "tokyometro", language: "ja")
get_running_status(operator: "all", language: "en")
```

- `operator` (string, 任意) — 事業者キー（例: `jreast`, `tokyometro`, `toei`, `keikyu`）。省略または `all` で全事業者を検索します。
- `language` (string, 任意) — 応答言語 `ja` / `en` / `zh`。

レスポンスには事業者ごとの `available`、公式 `url`、更新時刻、路線別の `status` / `status_text` / `detail` を含みます。

### 14. `find_nearby_stops` — 最寄り駅・バス停検索

緯度経度（携帯電話のGPSなど位置情報）から、一番近い駅・バス停・シェアサイクルポート・水上バス/フェリー乗り場を距離順（徒歩換算つき）で返します。各項目には名称・距離・徒歩換算・乗り入れ路線（駅）・事業者と系統数（バス停）・貸出可能台数（シェアサイクル）・Google Maps リンクを含みます。半径内に0件のときは 1km → 2km → 5km に自動拡大し、その旨を明示します。ODPT 障害時も駅は内蔵座標で縮退応答します（バス停・シェアサイクル・港は「現在取得できません」と明示）。入力座標は保存・記録されません。

```text
find_nearby_stops(lat: 35.731, lon: 139.8148)                       # 駅＋バス停（既定）
find_nearby_stops(lat: 35.731, lon: 139.8148, type: "busstop")      # バス停のみ
find_nearby_stops(lat: 35.731, lon: 139.8148, type: "station", language: "en")
```

- `lat` / `lon` (number, 必須) — 緯度 / 経度。
- `type` (string, 任意) — `station` / `busstop` / `bike` / `ferry` / `all`（既定 `all`＝全部。`ferry` は水上バスとフェリー港の両方）。
- `radius_m` (number, 任意) — 検索半径（メートル・既定 1000）。
- `limit` (number, 任意) — 種別ごとの最大件数（既定 5）。
- `language` (string, 任意) — 応答言語 `ja` / `en` / `zh`（座標だけの入力では日本語になるため、英語/中国語で答えるときは必ず指定）。

バス停は都営・西武・横浜市営バスの3事業者、シェアサイクルは docomoバイクシェアと HELLO CYCLING（貸出可能なポートのみ表示）、水上バス/フェリーは東京クルーズ（浅草・浜離宮・日の出桟橋・お台場海浜公園・豊洲・竹芝）と東海汽船の乗り場が対象です。他社の運行エリアでは該当種別が「見つかりません」と注記します。

### 15. `find_nearby_shelters` — 周辺の指定緊急避難場所・指定避難所検索

駅名・ランドマーク名または緯度経度から、国土地理院「指定緊急避難場所・指定避難所データ」（運行圏 9 都県：茨城・栃木・群馬・埼玉・千葉・東京・神奈川・山梨・静岡、`2026-11-14` 取得オフラインスナップショット）を検索し、災害対策基本法第49条の4の**指定緊急避難場所**（命を守る緊急退避先・8災害種別）と同第49条の7の**指定避難所**（一定期間滞在・一般／福祉区分）を法的に分離して距離順で返します。外部通信なしで即応します（入力緯度経度は出力・地図リンクへ露出しません）。

```text
find_nearby_shelters(location: "東向島", hazard_type: "earthquake")
find_nearby_shelters(location: "スカイツリー", hazard_type: "flood", shelter_type: "emergency")
find_nearby_shelters(lat: 35.6896, lon: 139.7006, shelter_type: "designated", welfare_only: true)
```

- `location` (string, 任意) — 駅名・ランドマーク名（`lat`/`lon` 未指定時に必須）。
- `lat` / `lon` (number, 任意) — 基準点の緯度 / 経度。
- `hazard_type` (string, 任意) — `earthquake` / `tsunami` / `flood` / `storm_surge` / `fire` / `inland_flood` / `landslide` / `volcanic` / `all`（既定 `earthquake`）。
- `shelter_type` (string, 任意) — `emergency` / `designated` / `both`（既定 `both`）。
- `welfare_only` (boolean, 任意) — `true` で指定避難所を福祉避難所に絞り込み（既定 `false`）。
- `radius_m` (number, 任意) — 検索半径（100〜20000m・既定 3000m。0件時は 5km→10km→20km に自動拡大）。
- `limit` (number, 任意) — 種別ごとの最大件数（1〜20・既定 5）。
- `accuracy_m` (number, 任意) — 測位精度（m）。誤差内は方位を省略。
- `language` (string, 任意) — 応答言語 `ja` / `en` / `zh`。

> **出典および国土地理院「ご利用上の注意」**
>
> 出典：国土地理院「指定緊急避難場所・指定避難所データ」（市町村登録・2026年11月14日取得）を加工して作成（[Japan Open Data Lab](https://huggingface.co/datasets/japan-opendata/japan-evacuation-shelters-gsi)）
>
> 1. 本データは災害対策基本法第49条の4・第49条の7に基づき市町村長が指定した指定緊急避難場所・指定避難所の情報を各市町村に登録いただいたものです。最新でない場合や未掲載の場合があるため、最新かつ詳細の状況などは必ず当該市町村にご確認ください。
> 2. 「指定緊急避難場所」（災害の危険から命を守るために緊急的に避難する場所・災害種別ごとに指定）と「指定避難所」（災害が発生した場合に被災者が一定期間滞在するための施設）の違いを理解した上でご利用ください。
> 3. 本データ（国土地理院原典）は随時更新されますのでご注意ください（本サーバー収録分は `2026-11-14` 時点のスナップショットです）。
> 4. 本データを用いた情報を第三者に提供する場合は、上記 1〜3 の注意事項が正確に伝わるよう十分にご留意ください。
>
> データ再ビルド: `npm run evacuation:build`（SHA-256 検証・健全性チェック付き、`devDependencies` の `hyparquet` / `hyparquet-compressors` を使用しランタイム依存は増えません）。更新確認のみは `npm run evacuation:check`。GitHub Actions（`.github/workflows/update-evacuation-data.yml`）で毎週月曜に上流 `SHA256SUMS.txt` を確認し、差分がある場合は検証通過後に自動で PR を作成します。



---

<a id="ja-test"></a>
## 💬 会話での頼み方

引数を覚える必要はありません。まずは用途を普通の言葉で頼んでください。うまく伝わらないときはツール名を添えます。

**経路検索**

```text
浅草から東京駅までの経路を教えて。天気も踏まえて。
```

**天気・運行情報**

```text
今日の東京の天気と、運行に影響がありそうか教えて。
```

**バス・フェリーを含む検索**

```text
東京ビッグサイトまでバスと電車で行くルートを教えて。
```

**英語・中国語で聞く**

```text
Find a route from Haneda Airport to Narita Airport.
查询从浅草寺到东京晴空塔的路线
```

英語・中国語で質問するときは、`language` に `"en"` / `"zh"` を明示すると応答言語が安定します。

## 📊 出力の読み方

応答は **人間が読める Markdown** と **機械向けの JSON** の二段構成です。JSON は 2 ブロック目と `structuredContent` に入ります（`TOKYO_TRANSIT_TEXT_FORMAT=json|markdown|both`、既定 `both`）。

| 項目 | 読み方 |
|---|---|
| `status` | `SUCCESS`（成功）、`NO_DATA`（該当なし。エラーではない）、`ERROR`（失敗）、`CANCELLED`（キャンセル）、`EMERGENCY_MODE_ACTIVE`（地震等の緊急モード）、`TEST_MODE`（`-test` の模擬実行） |
| `error_type` | 失敗の種類（例: `INVALID_INPUT` / `API_TIMEOUT` / `CIRCUIT_BREAKER_OPEN` / `NETWORK_ERROR` / `RATE_LIMIT_BUDGET_EXCEEDED` / `STATION_NOT_FOUND` / `AMBIGUOUS_STATION` / `AMBIGUOUS_BUS_STOP` / `AMBIGUOUS_LINE` / `NO_ROUTE`） |
| `retryable` / `suggestions` / `fallback_url` | 再試行してよいか、次に試す案内、代替の外部検索リンク |
| `ai_transit_advice` | 天気・運行情報から作った **LLM 向けの留意メモ**（ja/zh は `【留意】`、en は `[Note]`）。完成した回答文ではありません |
| `candidates` など | 駅名・バス停などが曖昧なときに返る候補。表示された表記をそのまま再入力すると選べます |
| `full_suspended_lines` / `partially_suspended_lines` / `alternative_route` など | 運休の全線／一部の区別、重災害時の抑止、代替経路（徒歩含む）は「運行情報・障害時の表示」を参照 |

`status` が `ERROR` のときは、本文の `suggestions` を確認するか、少し待って再試行してください。

## 🔧 つまずいたとき

| 症状 | 確認・対処 |
|---|---|
| MCP クライアントにツールが出てこない | Node.js 20.3 以上か確認（`node:sqlite` 永続キャッシュ・GTFS 索引は Node.js 22.13+ で自動有効）。`mcp.json` の `args` は `src/index.mjs` の**絶対パス**にし、設定変更後はクライアントを再起動 |
| `ODPT_API_KEY is not set` の警告が出る | リポジトリ直下の `.env` に `ODPT_API_KEY=...` を書く（MCP クライアントの設定ファイルではない） |
| 天気・運行情報が取れない | 気象庁・ODPT の一時障害やレート制限の可能性。少し待って再実行し、`error_type` と `retryable` を確認 |
| `429` や `API_TIMEOUT` になる | 自動リトライとサーキットブレーカーが働きます。連続で叩かず、時間を置いて再実行 |
| 駅名が解決できない・候補が出る | 候補が出たら、表示された表記（例: `両国（JR総武線）`）をそのまま再入力。表記揺れは「〜駅」を付けない等でも変わります |
| 英語・中国語なのに日本語で返る | ツールの `language` に `"en"` / `"zh"` を明示 |
| フライト時刻が出ない | `FLIGHT_API_KEY` が未設定。空港アクセス経路だけ表示されます |
| 運賃が出ない | 運賃検索は対象事業者（東京メトロ・都営・横浜市営・TX・りんかい・ゆりかもめ・多摩モノレール）に限られます |
| `npm test` で FAIL する | `npm test` はライブ probe を含み、429 等で一時的に失敗することがあります。単体で再実行して切り分ける（検証・開発者向け情報） |

## 🚧 期待しないこと

| 期待されやすいこと | 実際の制約 |
|---|---|
| 運行情報・経路が常に最新・正確 | ODPT・気象庁など提供元の更新状況と障害に依存します。乗車前に公式情報も確認してください |
| どの経路・運賃でも検索できる | 運賃は一部事業者のみ。経路もデータに収録された路線・駅が対象です |
| 予約・決済・乗換案内の実行 | 検索のみで、予約・購入・精算はできません |
| 地震・荒天でも通常の案内 | 地震時は安全優先の案内に切り替わり、自転車案内などを抑止します。避難先の確定は公式情報と現場の指示を確認してください |
| フライト時刻が常に取れる | `FLIGHT_API_KEY` 設定時のみ。ODPT のリアルタイム便情報は運航日を持たないため、別日の指定には対応できません |
| モデルの表示文が毎回同じ | 最終的な文章化は MCP クライアントの LLM が行うため、表現が揺れることがあります |

---

## 🚦 運行情報・障害時の表示

運行情報・障害・荒天時は、利用できない経路や移動を促す補助情報を安全側に倒して表示します（`-test` シミュレーションでも同じ表示基準を使います）。

### 全線運休と一部区間運休の区別（#146）

- 本文は全線運休のみ「⛔ 運転見合わせ路線：<路線名>」と表示し、一部区間の運休は「⛔ 一部区間運転見合わせ路線：<路線名>（<区間>）」と区間付きで表示します。折り返し運転のみの路線は全線運休として表示しません（ja/en/zh）。
- 構造化出力は `suspended_lines`（互換のため全障害路線）に加え、`full_suspended_lines`（全線運休）と `partially_suspended_lines`（一部区間・折り返し）を返します。区間は `suspended_sections` / `turnback_operations` にあります。

### 重災害時の補助情報抑止（#148）

- 台風・浸水／豪雨・火災・津波（地震は専用の安全応答）と気象庁の特別警報時は、地震時と同基準で移動を促す補助情報（コミュニティバス接続・駅周辺バス停・公的機関検索・外部乗換検索（Yahoo!乗換案内）リンク・文化施設・到着地レンタサイクル・シェアサイクル代替）を抑止し、`auxiliary_info_suppressed`（`reason: "severe_disaster"`, `note`）を返します。

### シェアサイクル代替の適否（#148）

- 出発駅と到着駅の直線距離が 5km を超える場合は案内せず、`cycling_alternative_suppressed`（`reason: "distance_too_far"`, `straight_line_distance_km`, `note`）を返します。
- 案内する場合は `cycling_alternative` に `straight_line_distance_km`・`estimated_cycling_minutes`・`caution`（道路事情・天候・体力への注意）を添えます。高温（熱中症リスク）時は抑止します。

### 代替経路がない場合の表示（#149・v2.65.0）

運休・障害で運行可能な経路が見つからない場合（`route_operational: false`）、構造化出力の `routes` は互換のため残りますが `routes_are_reference_only: true` を付け、本文では「⚠️ 参考：運休区間を含む経路（現在利用できません）」と表示します（通常の「〜までの経路」見出しにはしません）。

- 出発・到着駅の直線距離が 1.5km 以内なら、徒歩代替を `alternative_route`（`available: true`, `type: "walk"`, `straight_line_distance_m`, `walk_minutes`, `directions_url`, `caution`）で提示し、本文の冒頭側に距離・所要時間・注意書き付きで表示します。
- 1.5km 超は `alternative_route: { available: false, reason: "walking_distance_too_far", note }`、重災害・特別警報時は `reason: "severe_disaster_suppression"`（徒歩代替を抑止）、座標不明等は `reason: "no_operational_route"` を返し、本文に「現在利用できる経路はありません」と表示します。

---

## 🚨 障害シミュレーション（-testモード）

開発時や動作検証時に実際の悪天候や交通障害を想定したテストが行えるよう、擬似的な障害を発生させるテストモードを用意しています。`search_route` に `-test` フラグを付けると、外部API（ODPT・気象庁・GBFS・国土地理院）を呼ばずにシミュレーションできます。日本語・英語・中国語のキーワード入力に対応しています。

**例**:
```
浅草から渋谷までの経路を調べて -test 地震
Check route from Asakusa to Shibuya -test typhoon
查询从浅草到涩谷的路线 -test 台风
```

| 日本語 | English | 中文 | シミュレーション内容 |
|:---|:---|:---|---|
| `台風` | `typhoon` | `台风` / `颱風` | 台風接近・特別警報・運転見合わせ |
| `地震` | `earthquake` | `地震` | 地震による一時運行停止 |
| `浸水` | `flood` | `积水` / `淹水` / `浸水` | 駅周辺浸水・運転見合わせ |
| `人身事故` | `accident` | `人身事故` / `人员伤亡` | 人身事故による運転見合わせ |
| `火災` | `fire` | `火灾` / `火災` | 火災による運行停止 |
| `車両故障` | `vehicle_failure` | `车辆故障` / `車輛故障` | 車両故障による運転見合わせ |
| `遅延` / `車両遅延` | `delay` / `train_delay` | `晚点` / `延误` | 車両遅延によるダイヤ乱れ（運転は継続） |
| `停電` | `blackout` / `power_outage` | `停电` / `停電` | 停電による列車停止 |
| `信号故障` | `signal_failure` | `信号故障` / `信號故障` | 信号故障による運行停止 |
| `猛暑` | `heatwave` / `extreme_heat` | `酷暑` / `高温` | 熱中症注意 |
| `熱中症` | `heatstroke` | `中暑` | 熱中症警戒アラート |
| `降雪` | `snow` / `snowfall` | `降雪` / `积雪` | 積雪による運行遅延・駅構内滑り注意 |
| `豪雨` | `heavy_rain` | `暴雨` / `豪雨` | 大雨による視界不良・浸水注意報 |
| `倒木` | `fallen_tree` | `倒木` / `树木倒伏` | 強風による倒木・運転見合わせ |
| `運転見合わせ` / `運休` | `service_suspension` | `暂停运行` / `停运` | 運転見合わせ・運休 |
| `再開` / `復旧` | `service_resumed` | `恢复运行` / `恢复运营` | 運転再開・復旧（遅延が残る場合あり） |
| `脱線事故` / `脱線` | `derailment` | `脱轨` / `脱轨事故` | 列車脱線事故による運転見合わせ・折り返し運転 |

### 発生路線・発生区間を指定する（脱線など）

`-test` の後ろに `障害種別@路線名:起点駅-終点駅` と書くと、発生路線と区間を指定できます（空白は入れずに 1 語で書きます）。

| 書き方 | 動作 |
|:---|:---|
| `脱線事故` | 路線・区間が未指定。代替経路を算出せず、その理由を本文と `simulated_incident.assumption` に表示します |
| `銀座線で脱線事故` | 路線の略称を解決（銀座線 → 東京メトロ銀座線）。区間が未指定なので全線運休と仮定し、その旨を明示します |
| `脱線事故@銀座線:銀座-赤坂見附` | 指定区間（銀座〜赤坂見附）を運休、残りの区間（浅草〜銀座 / 赤坂見附〜渋谷）を折り返し運転と仮定します |

- 路線名は正式名・略称（`銀座線`・`山手線` など）・英語/中国語の表示名（`Ginza` など）に対応します。複数に一致した場合は候補を返します。
- 区間の区切りは `-`・`〜`・`~`・`から` が使えます。英語の駅名（`Ginza~Akasaka-mitsuke` など）も使えます。
- 発生場所は構造化出力 `simulated_incident`（`line`・`section`・`section_specified`・`assumption`）で機械可読に返します。
- 遅延・熱中症・再開など運転継続が前提の種別は、運休を反映せず通常経路を算出します。
- 本文冒頭にシミュレーションである旨を表示します（ja/en/zh）。
- `suspended_lines` は従来との互換のため全障害路線（全線＋一部）を含みます。全線運休は `full_suspended_lines`、一部区間運休・折り返しは `partially_suspended_lines` で区別できます。

### 模擬実行の扱い（#148）

- **外部APIを呼びません**: `-test` では ODPT・気象庁・GBFS・国土地理院への取得を行わず、`simulated_incident.external_api_called: false`（地震形式は `external_api_called: false`）を返します。避難場所候補は外部取得せず、模擬（モック）候補を `mock: true`・`reason: "simulation_mock"`・`mock_data: ["ground_emergency_shelters"]` と明示して返します（候補名に `【模擬】`、本文に模擬候補の見出しと注意）。
- **本文冒頭に模擬表示**: 全形式（地震を含む）で「🧪 シミュレーション（-test）による模擬結果です。実際の運行情報ではありません。」を ja/en/zh で出します。
- **深刻度 `severity_level`**: クライアントが段階に応じて伝え分けできるよう、構造化出力に深刻度を付けます。

| severity_level | 対象（例） | 挙動 |
|:---|:---|:---|
| `emergency` | 台風・浸水／豪雨・火災・津波・地震 | 経路案内または移動を促す補助情報を抑止し、避難・安全確保の案内を優先 |
| `suspension` | 人身事故・脱線事故・車両故障・停電・信号故障・降雪・倒木・運転見合わせ | `EMERGENCY_MODE_ACTIVE`。代替経路・折り返し・振替輸送を案内 |
| `advisory` | 遅延・猛暑・熱中症・再開・ゲート/手荷物遅延・バス渋滞・フェリー欠航 | `TEST_MODE`。運転継続前提で通常経路＋留意を返す |
| `unsupported` | 未対応の障害種別 | 影響を反映せず、未対応である旨と通常経路を返す |

- **未知種別・複合種別**: 未対応の種別は `unsupported_failure_type: true`（`severity_level: "unsupported"`）とし、根拠のない運休文を生成せず通常経路を返します。「台風と浸水」のような複合指定は `simulated_failure_types` に列挙し、両方の留意を併記します。
- 重災害時の補助情報抑止とシェアサイクル代替の適否は、上記「運行情報・障害時の表示」セクションを参照（live の荒天・特別警報時も同じ基準）。
- **留意メモの扱い**: `ai_transit_advice` は LLM 向けの【留意】メモです。本文にそのまま置かれるので、クライアントが言い換える場合も安全上の内容（避難・運転見合わせ・振替輸送等）を落とさないでください。

---

## 🛡 エラーハンドリング

ネットワーク障害や外部APIのタイムアウトが発生した場合でも、LLMが迅速・適切にフォールバック処理や理由説明を行えるよう、全エラーは構造化された統一JSON形式で出力されます。

```json
{
  "status": "ERROR",
  "error_type": "NETWORK_ERROR",
  "error_code": 502,
  "retryable": false,
  "suggestions": ["Yahoo!路線情報の直接検索をご利用ください。"],
  "fallback_url": "https://transit.yahoo.co.jp/..."
}
```

| エラー種別 | HTTP相当 | リトライ可能 |
|:---|---|:---:|
| `API_TIMEOUT` | 408 | ✅ |
| `CIRCUIT_BREAKER_OPEN` | 503 | ✅ |
| `NETWORK_ERROR` | 502 | ❌ |
| `PARSE_ERROR` | 422 | ❌ |
| `INVALID_INPUT` | 400 | ❌ |
| `AMBIGUOUS_STATION` / `AMBIGUOUS_BUS_STOP` / `AMBIGUOUS_LINE` | 300 | ❌ |
| `STATION_NOT_FOUND` | 404 | ❌ |
| `NO_ROUTE` | 404 | ❌ |
| `DATA_UNAVAILABLE` | 503 | ✅ |
| `API_AUTH_ERROR` | 502 | ❌ |
| `API_SERVER_ERROR` | 502 | ✅ |
| `UNKNOWN_ERROR` | 500 | ❌ |

---

## 🔄 システム構成

MCPクライアントからのコンテキストリクエストを受け取り、各種オープンデータ・API（ODPT/気象庁/GBFS/GTFS）へ安全かつ高速にアクセスするアーキテクチャの概要です。

```
┌─────────────────────────────────────────┐
│           MCP Client                    │
│  (Claude Desktop / Hermes / etc.)      │
└──────────────────┬──────────────────────┘
                   │ stdio
┌──────────────────▼──────────────────────┐
│       Tokyo Transit MCP Server         │
│────────────────────────────────────────┤
│  search_route   get_weather            │
│  search_fare    get_timetable          │
│  search_bus     search_flight          │
│  get_station_info  get_operator_routes │
│  list_transit_operators  list_ferry_ports │
│  search_ferry   list_community_buses   │
│  get_running_status   find_nearby_stops │
│  find_nearby_shelters                  │
│────────────────────────────────────────┤
│  🛡 Circuit Breaker  📦 Cache Layer   │
│  🌐 Multilingual       🚲 GBFS Client │
└───┬────────┬────────┬────────┬─────────┘
    │        │        │        │
    ▼        ▼        ▼        ▼
 ODPT      JMA     GBFS     GTFS
  API      API     API     (Ferry)
```

---

## 📊 キャッシュ戦略

外部APIへの不要なリクエストを削減し、応答速度の向上とアクセス制限の回避を実現するため、データ特性に応じた適切なTTL（有効期限）を設定しています。

| データ | TTL | 理由 |
|:---|---:|:---|
| 天気情報 | 10分 | JMA更新頻度に準拠 |
| バス情報 | 10分 | 実データは静的 |
| シェアサイクル | 30秒 | リアルタイム情報 |
| 時刻表 | 1時間 | 静的データ |
| 運賃 | 24時間 | 変更レア |
| フェリーGTFS | 1時間 | 静的データ（ODPT GTFS取得不可時は内蔵ポートリストでフォールバック）。復旧監視: 起動ログの `[Ferry] 東海汽船: real GTFS ...` で実GTFS状態を確認、TTL経過ごとに自動再試行（issue #76） |

---

## 🔐 必要な環境変数

主要機能であるODPT（公共交通オープンデータセンター）連携には、以下の環境変数の設定が必要です。

| 変数 | 必須 | 説明 |
|:---|---:|:---|
| `ODPT_API_KEY` | ✅ | 必須（[ODPT](https://developer.odpt.org/) から取得） |
| `FLIGHT_API_KEY` | ⚪ | フライト時刻取得用（[AviationStack](https://aviationstack.com/)）。未設定時は空港アクセス経路のみ（graceful degradation） |
| `TOKYO_TRANSIT_TEXT_FORMAT` | ⚪ | 応答本文の形式: `both`（既定・Markdown＋JSON）/ `markdown`（より簡潔）/ `json`（従来の動作） |
| `TOKYO_TRANSIT_SQLITE_CACHE` | ⚪ | `off` で node:sqlite 永続キャッシュ（L2）と GTFS 索引を無効化（既定は Node.js 22.13+ で自動有効。無効時は従来のインメモリ＋`.cache/gtfs` キャッシュ） |
| `TOKYO_TRANSIT_CACHE_DB` | ⚪ | L2 永続キャッシュの SQLite ファイルパス（既定: `.cache/transit-cache.sqlite`） |
| `TOKYO_TRANSIT_GTFS_DB` | ⚪ | GTFS 索引の SQLite ファイルパス（既定: `.cache/gtfs-index.sqlite`） |

---

## 💾 データの保存と外部送信

- **API キーは `.env` のみ**：`ODPT_API_KEY` と（任意の）`FLIGHT_API_KEY` はリポジトリ直下の `.env` に保存し、MCP クライアントの設定やコードには書きません。`.env` は `.gitignore` で除外されています。
- **ローカルキャッシュ**：取得した GTFS の zip を `.cache/gtfs/` に最大 1 時間キャッシュします（`.gitignore` 対象）。期限切れのファイルは起動時と書き込み時に自動削除します。Node.js 22.13+ では、準静的データ（運賃・時刻表・バス停留所・避難所・天気など）の応答キャッシュと GTFS 索引を `.cache/transit-cache.sqlite`（最大 64MB）と `.cache/gtfs-index.sqlite` に保存し、期限切れ後も最大 7 日は通信障害時のフォールバックとして使います（`TOKYO_TRANSIT_SQLITE_CACHE=off` で無効化）。シェアサイクル・フライト・津波情報などのリアルタイム系とユーザー座標は保存しません。会話内容やユーザー入力の履歴はサーバーには保存しません（検索した駅名がキャッシュのキーとして残ることがあります）。
- **外部送信**：送信先は ODPT API・気象庁 API・GBFS（ドコモ・バイクシェア / ハローサイクリング）・GTFS の配信元、`FLIGHT_API_KEY` 設定時は AviationStack です。送るのは検索語・駅名・日時などの問い合わせに必要な情報と API キーです。
- **`-test` モード**：外部 API を呼ばずにローカルで擬似障害を返します。

## 🤖 自動的に使わせたいとき

登録しただけでは、会話のたびに AI が自動でこのサーバーを選ぶとは限りません。確実に使いたいときは会話でツール名（例: `mcp__tokyo_transit__search_route`）を指定するか、Hermes の `SOUL.md` のような毎回読まれる指示ファイルに判断規則を書きます（例: 「東京圏の経路・運行情報・駅情報は `mcp__tokyo_transit__` のツールを使う」）。

KANBAN のワーカーから使うときは、**ワーカーのプロファイル**に MCP サーバーを登録してください（プロファイルごとに `mcp_servers` は別です）。

---

## 🏗 プロジェクト構成

本プロジェクトのディレクトリ構造と主要ファイルの構成です。

```
tokyo-transit-mcp/
├── src/
│   ├── index.mjs                 # サーバー起動・ツール登録・エクスポート再公開
│   ├── config.mjs                # 共有状態（envConfig / cache / CircuitBreaker / API定数）
│   ├── data/                     # 路線・駅・バス・フェリー・ランドマーク・多言語辞書データ
│   │   ├── station-names.mjs             # マージ再エクスポート + RAILWAY/STATION_DISPLAY/LINE_DISPLAY
│   │   ├── station-names-*.mjs           # STATION_NAME_MAP のドメイン別セクション
│   │   ├── expected-railway-counts.mjs   # 路線別期待駅数（check-railway-integrity 参照）
│   │   ├── prefecture-bounds.json        # 都道府県バウンディングボックス（遅延ロード）
│   │   ├── railway-lines.mjs
│   │   ├── landmarks.mjs
│   │   ├── ferry-ports.mjs
│   │   ├── bus-routes.mjs
│   │   └── misc.mjs
│   ├── lib/                      # 純関数ユーティリティ（lang / csv / geo / time / heap / jp-holidays / kana / kana-romaji / common / sqlite-store / gtfs-sqlite 等）
│   ├── advice/                   # 留意メモ・天気・地震安全（transit-advice / weather / earthquake）
│   └── handlers/                 # 各ツール実装（search-route / route-graph / route-format / bus / bus-fetch / bus-graph / nearby / nearby-format / ferry / fare / timetable / flight / station-info / running-status）
├── tests/                        # 決定的オフライン回帰テスト（run-offline-tests.mjs で並列実行）
├── docs/                         # 多言語ドキュメント（README.en.md / README.zh.md / bus-en-todo.csv）
├── .claude/                      # Claude Code 並行作業支援
│   ├── agents/                   # ドメイン別サブエージェント
│   └── rules/                    # 所有権・並行worktree・検証ゲート・コーディング規約
├── scripts/                      # 構文チェック・並列テストランナー・データ整合性ゲート・ライブプローブ
│   ├── check-syntax.mjs          # src/ 配下全 .mjs ファイルの構文チェック
│   ├── run-offline-tests.mjs     # tests/*.test.mjs 並列実行ランナー
│   ├── probe-all-lang.mjs        # 多言語ライブプローブ（npm run test:probe）
│   ├── README.md                 # scripts 構成と archive の説明
│   └── archive/                  # 履歴用・単発調査スクリプト退避先
├── package.json
├── package-lock.json
├── README.md                     # 日本語ドキュメント（メイン）
├── CHANGELOG.md                  # 詳細更新履歴（SKILL.md から分離）
├── CLAUDE.md                     # Claude Code 用プロジェクトガイド
├── SKILL.md                      # プロジェクトスキル定義
├── mcp.json                      # MCPクライアント設定例
├── .env.example                  # 環境変数サンプル
└── .env                          # APIキー（gitignore推奨）
```

依存方向は `handlers → advice/data/lib → config` の一方通行（v2.39.0 モノリス分割・イシュー#75）。

---

## 🧪 検証・開発者向け情報

変更後は次の順で確認します（詳細は `CLAUDE.md` と `.claude/rules/testing.md`）。

```bash
npm run build                                   # src/ 配下の構文チェック（scripts/check-syntax.mjs）
npm test                                        # tests/*.test.mjs を並列実行（scripts/run-offline-tests.mjs）
npm run test:probe                              # ライブ API 多言語プローブ（ODPT キーとネットワークが必要）
node scripts/check-railway-integrity.mjs        # 路線駅数と期待値の整合
node scripts/check-line-geometry.mjs            # 駅順の幾何検査
node scripts/check-ghost-transfer.mjs           # 同名別駅による幽霊乗換
node scripts/audit-same-name-stations.mjs       # 同名駅監査
node scripts/test-bus-routes-expansion.mjs      # バス路線拡張データ整合
```

- CI（`.github/workflows/ci.yml`）は外部 API を叩かないオフラインのテストとデータ検査だけを実行します。
- `npm test` はオフライン決定的テストのみを並列実行します。ライブ API 検証は `npm run test:probe` を使用してください（提供元の 429 や一時障害で失敗することがあります）。
- 変更履歴は GitHub Releases および `CHANGELOG.md` に置き、README には書きません（LLM 向けの要約は `SKILL.md`）。

---

## 🐛 不具合・機能要望

不具合・機能要望は [GitHub Issues に報告する](https://github.com/loosephoto/tokyo-transit-mcp/issues) から送信してください。

### 🔍 品質・監査状況

- MCP ツールの `annotations`（`readOnlyHint` / `destructiveHint` / `idempotentHint` / `openWorldHint`）は全 15 ツールに付与済みです（[Issue #103](https://github.com/loosephoto/tokyo-transit-mcp/issues/103) 対応済み、`list_transit_operators` / `list_community_buses` / `find_nearby_shelters` は `openWorldHint: false`）。
- MIT `LICENSE` および `tests/` のオフライン自動テスト整備は完了済みです（[Issue #109](https://github.com/loosephoto/tokyo-transit-mcp/issues/109)）。
- 現行依存関係は SDK `1.32.3`、Axios `1.23.0`、Zod `4.6.7`。`npm audit` は脆弱性0件（2026年12月23日時点）ですが、OSVによる再監査は別途必要です。

## ⚠️ ライセンス

MIT License

---

## 🙏 謝辞

- [公共交通オープンデータセンター（ODPT）](https://www.odpt.org/)
- [気象庁 API](https://www.jma.go.jp/jma/index.html)
- [ドコモ・バイクシェア GBFS](https://docomo-cycle.jp/)
- [ハローサイクリング（OpenStreet）GBFS](https://www.hellocycling.jp/)
- [国土地理院 指定緊急避難場所・指定避難所データ](https://hinanmap.gsi.go.jp/hinanjocp/hinanbasho/koukaidate.html)（加工データセット: [japan-opendata/japan-evacuation-shelters-gsi](https://huggingface.co/datasets/japan-opendata/japan-evacuation-shelters-gsi)・2026-11-14 取得・CC BY 4.0 / 国土地理院コンテンツ利用規約互換）
