🌐 **Language / 言語 / 语言**: [日本語](#japanese) | [English](#english) | [中文](#chinese)

---

<a id="japanese"></a>
# 🚃 Kanto Transit MCP Server

**ODPT API + 気象庁 API を統合した関東圏総合交通情報MCPサーバー**

鉄道・モノレール・AGT・路面電車・水上バス・フェリー・バス・シェアサイクルまで、**関東1都6県の移動手段を1つのMCPサーバーで横断検索**できます。天候や運行情報を加味した**留意メモ（LLM 向け）**を、日本語・英語・中国語で生成します。

**Hermes Agentが正式リリースに伴いtokyo-transit-mcpも正式リリース版になりました。**

> **まず試すなら**：経路検索は「東京駅から渋谷まで」。天気や運行情報を加味した案内は「今日の天気と運行状況を踏まえて、浅草から東京駅までの経路を教えて」です。
> 経路探索は内蔵グラフで動くため `ODPT_API_KEY` がなくても試せます。リアルタイムの運行情報・時刻表・運賃などは ODPT のキーが必要です。

---

## ✨ 特徴

路線検索に加えて、気象データや交通オープンデータ（ODPT / GBFS / GTFS）を統合し、リアルタイムの運行情報と LLM 向けの留意メモを提供する高度なMCPサーバーです。主な特徴は次のとおりです。

### 🚉 全交通機関を統合

**計169路線・1,980駅を網羅**（経路探索はAPIキー不要の内蔵グラフで動作）：

| 種別 | 対応事業者（対応路線） |
|:---|:---|
| 🚃 鉄道 | **JR東日本**: 山手線、京浜東北線、中央線快速、中央総武線各停、総武線各停、総武線快速、埼京線、京葉線、武蔵野線・大宮支線、常磐線快速、常磐線各停、南武線、南武支線、東海道線、横須賀線、湘南新宿ライン、横浜線、青梅線、五日市線、鶴見線（本線・海芝浦支線・大川支線）、相模線、八高線、川越線、高崎線、宇都宮線、成田線<br>**東京メトロ**: 銀座線、丸ノ内線（支線含む）、日比谷線、東西線、千代田線、半蔵門線、有楽町線、副都心線、南北線<br>**都営地下鉄**: 浅草線、三田線、新宿線、大江戸線<br>**私鉄・第三セクター**: 小田急（小田原線・多摩線・江ノ島線）、京王（本線・高尾線・相模原線・動物園線・井の頭線）、西武（池袋線・新宿線・拝島線・秩父線・狭山線・有楽町線・多摩湖線・西武園線・多摩川線・国分寺線・豊島線）、東武（東上線・伊勢崎線・日光線・越生線・大師線・亀戸線・野田線・宇都宮線）、京急（本線・空港線・大師線・逗子線・久里浜線）、京成（本線・押上線・東成田線・金町線・千葉線・千原線・成田空港線）、**秩父鉄道（秩父本線）**、**関東鉄道（常総線・竜ヶ崎線）**、京成松戸線（旧新京成線）、東急（東横線・田園都市線・目黒線・新横浜線・大井町線・池上線・多摩川線）、相鉄（本線・いずみ野線・新横浜線）、北総鉄道、埼玉高速鉄道、東葉高速鉄道、芝山鉄道、つくばエクスプレス、りんかい線、みなとみらい線、箱根登山線、富士急行線、江ノ島電鉄<br>**横浜市営地下鉄**: ブルーライン、グリーンライン |
| 🗾 関東全域（北関東・房総・神奈川西部） | JR上越線、JR両毛線、JR吾妻線、JR信越線、JR水戸線、JR水郡線、JR水郡線（常陸太田支線）、JR日光線、JR烏山線、JR宇都宮線（宇都宮以北）、JR東北本線（黒磯以北）、JR総武本線、JR成田線（銚子方面）、JR成田線（我孫子支線）、JR内房線、JR外房線、JR東金線、JR久留里線、JR鹿島線、JR中央本線（高尾以西）、JR御殿場線、東武佐野線、東武小泉線、東武小泉線（太田方面）、東武桐生線、東武鬼怒川線、京王競馬場線、東急こどもの国線、野岩鉄道会津鬼怒川線、上毛電気鉄道上毛線、上信電鉄上信線、わたらせ渓谷鐵道わたらせ渓谷線、真岡鐵道真岡線、宇都宮ライトレール、ひたちなか海浜鉄道湊線、鹿島臨海鉄道大洗鹿島線、流鉄流山線、銚子電気鉄道線、小湊鐵道線、いすみ鉄道いすみ線、山万ユーカリが丘線、横浜シーサイドライン、伊豆箱根鉄道大雄山線。このほか常磐線を大津港、八高線を高崎、京浜東北・根岸線を大船まで収録<br>※ 新幹線・特急・ケーブルカーは対象外。長期運休区間（いすみ鉄道全線、小湊鐵道 高滝〜上総中野。2026年12月5日時点）は可能な限り避け、通る場合は注意を表示します |
| 🚌 バス | 都営バス・西武バス・横浜市営バス（ODPT 並列取得）＋ JRバス関東・都内コミュニティバス41自治体・**千葉/埼玉/神奈川ローカルバス8社**（ちばフラワーバス・さいたま市営・東武バス（埼玉）・西武観光バス（秩父）・江ノ電バス・千葉中央バス・丸建つばさ交通・川越観光自動車）（GTFS-JP個別取得）。バス停検索・乗り継ぎ探索・**バス⇔電車⇔バス横断乗り継ぎ**・ノンステップバス表示に対応 |
| 🚡 AGT | ゆりかもめ・日暮里舎人ライナー・埼玉新都市交通（ニューシャトル）・西武山口線（おとぎ線） |
| 🚝 モノレール | 東京モノレール・多摩モノレール・湘南モノレール・千葉都市モノレール・**ディズニーリゾートライン（舞浜リゾートライン・4駅周回）** |
| 🚋 路面電車 | 都電荒川線（東京さくらトラム）・東急世田谷線 |
| 🚢 フェリー | 東海汽船（伊豆諸島・小笠原航路）。ODPT GTFS が利用できない場合は内蔵ポートリスト（19港）で検索。GTFS復旧は1時間ごとに自動再試行し、起動ログ（`[Ferry] 東海汽船: real GTFS ...`）で状態を確認可能 |
| 🚤 水上バス | 東京クルーズ（浅草〜お台場〜豊洲） |
| ✈️ フライト | 羽田(HND)・成田(NRT) の到着/出発フライト（AviationStack）。キー未設定時は空港アクセス経路のみ表示（graceful degradation） |
| 🚲 シェアサイクル | ドコモ・バイクシェア + ハローサイクリング（GBFS API・2ネットワーク約16,500ポート） |

### 📝 更新履歴

各バージョンの変更内容は **[GitHub Releases](https://github.com/loosephoto/tokyo-transit-mcp/releases)** に記載しています（最新: [v2.58.44](https://github.com/loosephoto/tokyo-transit-mcp/releases/tag/v2.58.44)）。README では履歴を二重管理しません（LLM 向けの要約は `SKILL.md` の「更新履歴」にあります）。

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
- **荒天時安全ロジック** — 台風・浸水時は自転車案内を自動非表示
- **LLMフレンドリーJSON** — 全エラーを、AIが状況・再試行可否・次の選択肢を解釈しやすい構造化データで出力

- **Markdown＋JSONの二段出力** — 応答本文はそのまま読める Markdown（表・箇条書き・リンク）で返し、機械向けの完全な JSON は 2 ブロック目と `structuredContent` に残す（`TOKYO_TRANSIT_TEXT_FORMAT=json|markdown|both` で切替、既定 both）

> [!WARNING]
> **地震時の交通モード別安全処理**
>
> 地震時は通常の経路・航路を「利用可能」として提示せず、安全確保を優先します。鉄道・トラム・バス・AGT・モノレールでは運転見合わせを前提に、落下物・架線・ホーム端から離れ、係員・自治体の指示を待つよう案内します。フェリー・水上バスでは乗船・水路移動を中止し、乗船前は岸辺・桟橋・水面から離れて指定避難場所または高台へ避難するよう案内します。乗船中は自己判断で下船・入水せず、船長・乗組員の指示に従うよう案内します。
>
> 地上交通で地震が発生した場合は、`ground_emergency_shelters` に国土地理院の自治体別GeoJSONから抽出した**地震対応の指定緊急避難場所候補**を、出発駅からの直線距離順で最大5件表示します。施設名・住所・共通ID・座標・距離を返します。避難場所候補や地図リンクは、最寄りの避難先・開設状況・安全な避難経路を確定するものではないため、必ず自治体・気象庁等の公式避難情報と現場の指示を確認してください。降雪・通常の運行障害では避難場所検索を表示せず、凍結時の転倒リスクを考慮してシェアサイクル代替も表示しません。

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

駅・バス停・港・ランドマークの候補が複数ある場合は、誤った地点を推測せず候補を提示して選択を求めます。ランドマーク入力時は最寄り駅を案内し、到着地点周辺では通常時にレンタサイクル情報も表示します。荒天・降雪・凍結時は安全のため自転車案内を表示しません。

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
- **ツールを選びたい**：使用可能ツール（14 種）の早見表と詳細。
- **動かない・結果が変**：出力の読み方 → つまずいたとき → エラーハンドリング。
- **設定を調整したい**：必要な環境変数。API キーはリポジトリ直下の `.env` のみに置きます。
- **開発・データを触る**：検証・開発者向け情報 → CLAUDE.md / `.claude/rules/`。

## 🎯 できること・できないこと

**MCP（AI に外部の道具を追加する仕組み）** で動くサーバーで、会話を担当する AI が必要に応じてツールを呼び出します。利用者が直接コマンドを打つものではありません。

| やりたいこと | できること | 注意点 |
|---|---|---|
| 関東1都6県の経路を調べる | 鉄道・地下鉄・私鉄・モノレール・AGT・路面電車に加え、バス・フェリー・水上バスをまたぐ経路検索。天気・運行情報を加味した留意メモ付き | 経路・所要時間・運賃は参考情報です。提供元データや時刻表の遅延・欠損の影響を受けます |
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

本MCPサーバーは**14種類のツール**を提供します。概要は早見表、詳細は各セクションを参照してください。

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

### 1. `search_route` — 乗換ルート検索（メイン機能）

**機能**: 出発駅→到着駅のルートを検索し、天気・運行情報を自動取得して LLM 向けの留意メモを付加します。入力言語（日/英/中）に応じて応答全体（駅名・路線名・天気・エラー）を自動ローカライズします。

```
search_route(from: "渋谷", to: "新宿")
```

**パラメータ**:
- `from` (string) — 出発駅名（または最寄り駅に変換可能な施設名・ランドマーク名）
- `to` (string) — 到着駅名（または最寄り駅に変換可能な施設名・ランドマーク名）
- `language` (string, 任意) — 応答言語の強制指定 ja / en / zh。省略時は駅名から自動判定しますが、ユーザーのクエリ言語に合わせて指定すると確実にその言語で応答します（例: 英語で質問したのに駅名が日本語の場合に language: "en" を渡すと英語で返答）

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
- `user_location` (object, 任意) — 利用者の現在位置 `{ lat: number, lon: number }`。指定時は運転見合わせ時のシェアサイクル案内を現在地基準で表示（未指定時は出発駅基準）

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

コード変更後は、構文チェックと多言語回帰プローブを実行します。`npm test` は検索結果だけでなく、`weather_text`、`nearby_suggestions`、駅名・路線名などの補助表示も検査します。

```bash
npm run build       # node --check src/index.mjs
npm test            # tools/list検証 + 代表ツールテスト + 全35ケースの日英中回帰
npm run test:tools  # MCP tools/list検証（14ツールのannotations）＋代表ツール正常系・エラー系
npm run test:walk   # 近接異名駅（徒歩連絡）・同名別駅・路線データ整合性の回帰
npm run test:bus    # バス乗り継ぎ実APIプローブ（API状況により長時間化）
npm run test:vehicle # vehicle優先の決定的モック回帰
```

`tests/` 配下の決定的テスト（`tests/tools-list.test.mjs`・`tests/handlers-basic.test.mjs`）は、
外部スキャナーが認識できる通常のテストファイルとして、全14ツールの列挙・annotations・
代表的な正常系/入力エラー系/多言語系・エラー応答の `isError: true`（#101）を検証します。
`scripts/` の実データプローブは補助検証として維持しています。

`npm test` の終了コードをCIの品質ゲートに使用できます。実APIを使うバス乗り継ぎプローブがタイムアウトしても、決定的なモック回帰とは別に評価してください。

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
| `status` | `SUCCESS`（成功）、`NO_DATA`（該当なし。エラーではない）、`ERROR`（失敗）、`CANCELLED`（キャンセル）、`EMERGENCY_MODE_ACTIVE`（地震等の緊急モード） |
| `error_type` | 失敗の種類（例: `INVALID_INPUT` / `API_TIMEOUT` / `CIRCUIT_BREAKER_OPEN` / `NETWORK_ERROR` / `RATE_LIMIT_BUDGET_EXCEEDED` / `STATION_NOT_FOUND` / `AMBIGUOUS_STATION` / `NO_ROUTE`） |
| `retryable` / `suggestions` / `fallback_url` | 再試行してよいか、次に試す案内、代替の外部検索リンク |
| `ai_transit_advice` | 天気・運行情報から作った **LLM 向けの留意メモ**（ja/zh は `【留意】`、en は `[Note]`）。完成した回答文ではありません |
| `candidates` など | 駅名・バス停などが曖昧なときに返る候補。表示された表記をそのまま再入力すると選べます |

`status` が `ERROR` のときは、本文の `suggestions` を確認するか、少し待って再試行してください。

## 🔧 つまずいたとき

| 症状 | 確認・対処 |
|---|---|
| MCP クライアントにツールが出てこない | Node.js 18 以上か確認。`mcp.json` の `args` は `src/index.mjs` の**絶対パス**にし、設定変更後はクライアントを再起動 |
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

## 🚨 障害シミュレーション（-testモード）

開発時や動作検証時に実際の悪天候や交通障害を想定したテストが行えるよう、擬似的な障害を発生させるテストモードを用意しています。`search_route` に `-test` フラグを付けると実際の外部APIを呼ばずにシミュレーションできます。日本語・英語・中国語のキーワード入力に対応しています。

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
│       Kanto Transit MCP Server         │
│────────────────────────────────────────┤
│  search_route   get_weather            │
│  search_fare    get_timetable          │
│  search_bus     search_flight          │
│  get_station_info  get_operator_routes │
│  list_transit_operators  list_ferry_ports │
│  search_ferry   list_community_buses   │
│  get_running_status   find_nearby_stops │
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

---

## 💾 データの保存と外部送信

- **API キーは `.env` のみ**：`ODPT_API_KEY` と（任意の）`FLIGHT_API_KEY` はリポジトリ直下の `.env` に保存し、MCP クライアントの設定やコードには書きません。`.env` は `.gitignore` で除外されています。
- **ローカルキャッシュ**：取得した GTFS の zip を `.cache/gtfs/` に最大 1 時間キャッシュします（`.gitignore` 対象）。期限切れのファイルは起動時と書き込み時に自動削除します。会話内容やユーザー入力の履歴はサーバーには保存しません。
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
│   ├── index.mjs            # サーバー起動・ツール登録・エクスポート再公開（v2.39.0 で155行にスリム化）
│   ├── config.mjs           # 共有状態（envConfig / cache / CircuitBreaker / API定数）
│   ├── data/                # 路線・駅・バス・フェリー・ランドマーク・多言語辞書データ
│   │   ├── station-names.mjs             # マージ再エクスポート + RAILWAY/STATION_DISPLAY/LINE_DISPLAY
│   │   ├── station-names-*.mjs           # STATION_NAME_MAP の7ドメインセクション（並行編集用に分割）
│   │   ├── expected-railway-counts.mjs   # 路線別期待駅数（check-railway-integrity 参照）
│   │   ├── railway-lines.mjs
│   │   ├── landmarks.mjs
│   │   ├── ferry-ports.mjs
│   │   ├── bus-routes.mjs
│   │   └── misc.mjs
│   ├── lib/                 # 純関数ユーティリティ（lang / csv / geo / time / common）
│   ├── advice/              # 留意メモ・天気・地震安全（transit-advice / weather / earthquake）
│   └── handlers/            # 各ツール実装（search-route / bus / ferry / fare / timetable / flight / station-info）
├── .claude/                 # Claude Code 並行作業支援
│   ├── agents/              # ドメイン別サブエージェント（station-data / bus-data / landmark-data / ferry-flight-data / test-runner / code-reviewer）
│   └── rules/               # 所有権・並行worktree・検証ゲート・コーディング規約
├── scripts/            # 回帰検証プローブ（多言語・バス乗り継ぎ・言語検出）
│   ├── probe-all-lang.mjs
│   ├── probe-bus-transfer-lang.mjs
│   ├── probe-language-detection.mjs
│   └── split-station-names.mjs   # STATION_NAME_MAP 分割ツール（履歴・セクション対応表）
├── package.json
├── package-lock.json
├── README.md
├── CLAUDE.md            # Claude Code 用プロジェクトガイド
├── SKILL.md             # プロジェクトスキル定義
├── mcp.json             # MCPクライアント設定例
├── .env.example         # 環境変数サンプル
└── .env                 # APIキー（gitignore推奨）
```

依存方向は `handlers → advice/data/lib → config` の一方通行（v2.39.0 モノリス分割・イシュー#75）。

---

## 🧪 検証・開発者向け情報

変更後は次の順で確認します（詳細は `CLAUDE.md` と `.claude/rules/testing.md`）。

```bash
npm run build                                   # 構文チェック（node --check src/index.mjs）
npm test                                        # 回帰テスト + ライブ probe（ODPT キーとネットワークが必要）
node scripts/check-railway-integrity.mjs        # 路線駅数と期待値の整合
node scripts/check-line-geometry.mjs            # 駅順の幾何検査
node scripts/check-ghost-transfer.mjs           # 同名別駅による幽霊乗換
```

- CI（`.github/workflows/ci.yml`）は外部 API を叩かないオフラインのテストとデータ検査だけを実行します。
- `npm test` に含まれるライブ probe は、提供元の 429 や一時障害で失敗することがあります。FAIL したら単体で再実行して切り分けてください。
- 変更履歴は GitHub Releases に置き、README には書きません（LLM 向けの要約は `SKILL.md`）。

---

## 🐛 不具合・機能要望

不具合・機能要望は [GitHub Issues に報告する](https://github.com/loosephoto/tokyo-transit-mcp/issues) から送信してください。

### 🔍 品質・監査状況

- MCP ツールの `annotations`（`readOnlyHint` / `destructiveHint` / `idempotentHint` / `openWorldHint`）の不足は [Issue #103](https://github.com/loosephoto/tokyo-transit-mcp/issues/103) で追跡しています。
- 依存関係のOSV監査、MIT `LICENSE`、MCPツールの自動テスト整備は [Issue #109](https://github.com/loosephoto/tokyo-transit-mcp/issues/109) で追跡しています。
- 現行依存関係は SDK `1.32.3`、Axios `1.23.0`、Zod `4.6.7`。`npm audit` は脆弱性0件（2026年12月23日時点）ですが、OSVによる再監査は別途必要です。

## ⚠️ ライセンス

MIT License

---

## 🙏 謝辞

- [公共交通オープンデータセンター（ODPT）](https://www.odpt.org/)
- [気象庁 API](https://www.jma.go.jp/jma/index.html)
- [ドコモ・バイクシェア GBFS](https://docomo-cycle.jp/)
- [ハローサイクリング（OpenStreet）GBFS](https://www.hellocycling.jp/)

---

<a id="english"></a>
# 🚃 Kanto Transit MCP Server

**Integrated Tokyo Metropolitan Area Public Transit Information MCP Server powered by ODPT API + Japan Meteorological Agency API**

Search across every mode of transport in the Tokyo area — trains, monorails, AGT, trams, water buses, ferries, buses, and bike-sharing — through a single MCP server. A concise note for the LLM (not user-facing prose) is generated from weather and operational status in Japanese, English, and Chinese.

**With the official release of Hermes Agent, tokyo-transit-mcp is now an officially released version as well.**

> **First steps**: ask "How do I get from Tokyo Station to Shibuya?" for route search, or "Given today's weather and service status, how should I get from Asakusa to Tokyo Station?" for weather- and disruption-aware advice.
> Route search runs on the embedded graph, so it works even without `ODPT_API_KEY`. Real-time service status, timetables, fares and similar ODPT data require the key.

---

## ✨ Features

Beyond simple route search, this server integrates weather data and public transit open data (ODPT / GBFS / GTFS) to deliver real-time transit advice. Key features:

### 🚉 Integrated Transit Agencies

**Covers 169 lines / 1,980 stations** (route search runs on the built-in graph without an API key):

| Type | Supported Operators (Lines) |
|:---|:---|
| 🚃 Railways | **JR East**: Yamanote, Keihin-Tohoku, Chuo (Rapid), Chuo-Sobu (Local), Sobu (Local), Sobu (Rapid), Saikyo, Keiyo, Musashino (incl. Osaki Branch), Joban (Rapid), Joban (Local), Nambu, Nambu Branch, Tokaido, Yokosuka, Shonan-Shinjuku, Yokohama, Ome, Itsukaichi, Tsurumi (Main / Umishibaura Branch / Okawa Branch), Sagami, Hachiko, Kawagoe, Takasaki, Utsunomiya, Narita<br>**Tokyo Metro**: Ginza, Marunouchi (incl. branch), Hibiya, Tozai, Chiyoda, Hanzomon, Yurakucho, Fukutoshin, Namboku<br>**Toei Subway**: Asakusa, Mita, Shinjuku, Oedo<br>**Private / third-sector**: Odakyu (Odawara, Tama, Enoshima), Keio (Main, Takao, Sagamihara, Dobutsuen, Inokashira), Seibu (Ikebukuro, Shinjuku, Haijima, Chichibu, Sayama, Yurakucho, Tamako, Seibuen, Tamagawa, Kokubunji, Toshima), Tobu (Tojo, Isesaki, Nikko, Ogose, Daishi, Kameido, Noda, Utsunomiya), Keikyu (Main, Airport, Daishi, Zushi, Kurihama), Keisei (Main, Oshiage, Higashi-Narita, Kanamachi, Chiba, Chihara, Narita Sky Access), **Chichibu Railway (Chichibu Main Line)**, **Kanto Railway (Joso, Ryugasaki)**, Keisei Matsudo Line (formerly Shin-Keisei), Tokyu (Toyoko, Den-en-toshi, Meguro, Shin-Yokohama, Oimachi, Ikegami, Tamagawa), Sotetsu (Main, Izumino, Shin-Yokohama), Hokuso, Saitama Rapid, Toyo Rapid, Shibayama, Tsukuba Express, Rinkai, Minatomirai, Hakone Tozan, Fujikyu, Enoshima Electric Railway<br>**Yokohama Municipal Subway**: Blue Line, Green Line |
| 🗾 Wider Kanto | JR Joetsu Line, JR Ryomo Line, JR Agatsuma Line, JR Shinetsu Line, JR Mito Line, JR Suigun Line, JR Suigun Line (Hitachi-Ota Branch), JR Nikko Line, JR Karasuyama Line, JR Utsunomiya Line (Utsunomiya-Kuroiso), JR Tohoku Main Line (north of Kuroiso), JR Sobu Main Line, JR Narita Line (Choshi), JR Narita Line (Abiko Branch), JR Uchibo Line, JR Sotobo Line, JR Togane Line, JR Kururi Line, JR Kashima Line, JR Chuo Main Line (west of Takao), JR Gotemba Line, Tobu Sano Line, Tobu Koizumi Line, Tobu Koizumi Line (Ota), Tobu Kiryu Line, Tobu Kinugawa Line, Keio Keibajo Line, Tokyu Kodomonokuni Line, Yagan Railway Aizu Kinugawa Line, Jomo Electric Railway Jomo Line, Joshin Electric Railway Joshin Line, Watarase Keikoku Railway, Moka Railway Moka Line, Utsunomiya Light Rail, Hitachinaka Seaside Railway Minato Line, Kashima Rinkai Railway Oarai-Kashima Line, Ryutetsu Nagareyama Line, Choshi Electric Railway, Kominato Railway, Isumi Railway Isumi Line, Yamaman Yukarigaoka Line, Yokohama Seaside Line, Izuhakone Railway Daiyuzan Line. The Joban Line now reaches Otsuko, the Hachiko Line Takasaki, and the Keihin-Tohoku/Negishi Line Ofuna.<br>Shinkansen, limited expresses and cable cars are not covered. Long-term suspended sections (Isumi Railway; Kominato Railway Takataki - Kazusa-Nakano, as of 2026-12-05) are avoided where possible and flagged when used |
| 🚌 Buses | Toei / Seibu / Yokohama City Bus (parallel ODPT merge) + JR Bus Kanto & 41 Tokyo community buses & **8 local bus operators in Chiba/Saitama/Kanagawa** (Chiba Flower Bus, Saitama City Bus, Tobu Bus (Saitama), Seibu Kanko Bus (Chichibu), Enoden Bus, Chiba Chuo Bus, Maruken Tsubasa Kotsu, Kawagoe Kanko Bus) (individual GTFS-JP feeds). Stop search, transfer search, **bus⇔train⇔bus cross-modal transfers**, and non-step bus display supported |
| 🚡 AGT | Yurikamome, Nippori-Toneri Liner, Saitama New Urban Transit (New Shuttle), Seibu Yamaguchi Line (Otogi Line) |
| 🚝 Monorails | Tokyo Monorail, Tama Monorail, Shonan Monorail, Chiba Urban Monorail, **Disney Resort Line (Maihama Resort Line, 4-station loop)** |
| 🚋 Trams | Toden Arakawa Line (Tokyo Sakura Tram), Tokyu Setagaya Line |
| 🚢 Ferries | Tokai Kisen (Izu Islands & Ogasawara routes). Falls back to the built-in port list (19 ports) when ODPT GTFS is unavailable |
| 🚤 Water Buses | Tokyo Cruise (Asakusa - Odaiba - Toyosu) |
| ✈️ Flights | Haneda (HND) / Narita (NRT) arrivals & departures (AviationStack). Without a key, airport access routes are shown only (graceful degradation) |
| 🚲 Bike Sharing | Docomo Bike Share + HELLOCYCLING (GBFS API, 2 networks, ~16,500 ports) |

### 📝 Update History

Release notes are published in **[GitHub Releases](https://github.com/loosephoto/tokyo-transit-mcp/releases)** (latest: [v2.58.44](https://github.com/loosephoto/tokyo-transit-mcp/releases/tag/v2.58.44)). This README does not duplicate the history (an LLM-facing summary lives in `SKILL.md`).

### 📌 Notes for the LLM (`ai_transit_advice`)

Generates a concise **note** in `ai_transit_advice` for the model to weave into its answer (`[Note]` in English, `【留意】` in Japanese/Chinese). It is not user-facing prose to paste verbatim. The same note also appears as its own block in the Markdown body.

- **☀ Sunny** — no impact on travel
- **☔ Rainy** — slippery floors/stairs and extra transfer time
- **🌡 High Temperature** — heatstroke alert and hydration reminder
- **❄ Snow** — icy surfaces, delays, possible suspensions; allow extra time
- **🚨 Emergency** — shelter/evacuation links on suspensions or disasters

### 🛡 Safety & Fault Tolerance

- **Circuit Breaker** — 3 consecutive failures → 60s cooldown (gradually extended)
- **Unified Cache Management** — reduces API load by up to 80% (up to 24h caching)
- **Degraded Mode** — keeps partial operation during API disruptions
- **Severe Weather Logic** — automatically hides bike guidance during typhoons or flooding
- **LLM-Friendly JSON** — errors are emitted as structured data so AI can interpret context, retryability, and next options

- **Markdown + JSON output** — the response body is human/LLM-readable Markdown (tables, bullets, links), while the complete machine-readable JSON stays in the second content block and `structuredContent` (`TOKYO_TRANSIT_TEXT_FORMAT=json|markdown|both`, default both)

> [!WARNING]
> **Earthquake safety by transport mode**
>
> During an earthquake, normal routes and water routes are not presented as available; safety takes priority. For rail, tram, bus, AGT, and monorail, the guidance assumes a safety suspension and tells users to stay clear of falling objects, overhead wires, and platform edges while awaiting staff and local-authority instructions. For ferries and water buses, it tells users not to board or continue water travel; before boarding, move away from shorelines, piers, and the water toward designated shelters or higher ground. On board, do not disembark or enter the water on your own; follow the captain and crew instructions.
>
> For an earthquake affecting ground transport, `ground_emergency_shelters` returns up to five **earthquake-designated emergency-shelter candidates** extracted from GSI municipality GeoJSON, ordered by straight-line distance from the origin station. It includes names, addresses, common IDs, coordinates, and distance. Candidates and map links do not establish the nearest safe destination, opening status, or a safe evacuation route; always follow local-authority, JMA, and on-site instructions. Snowfall and ordinary service disruptions do not show shelter search; bike-share alternatives are also hidden during snow/ice conditions because of fall risk.

### 💬 Easy Search in Natural Language

Station, bus stop, and port names are **automatically resolved by partial match, notation variance, and legacy names**, so exact input is not required. Simply pass natural expressions in Japanese, English, or Chinese — e.g. "route from Skytree to Telecom Center", "Odaiba to Toyosu", or "bus to Tokyo Big Sight".

**Search examples**:
```
route from Skytree to Telecom Center
Shibuya to Odaiba route
查询从浅草到台场的路线
bus stop near Tokyo Big Sight
ferry to Oshima from Tokyo
```

> ⚠️ **Note**: This server displays responses through an LLM model on the MCP client (Claude Desktop / Hermes, etc.). Depending on the model, **minor display variance (differences in wording, whether the note is omitted, etc.) may occur** for the search results and the note. The search engine's own JSON output is model-independent and consistent, but the final phrasing depends on the model in use.

### 🌐 Multi-Language Support

The full response — AI advice, station and line names, weather text, and errors — is localized in Japanese, English, or Chinese to match the user's question.

| User's language | Recommended `language` value | Response language |
|:---|:---|:---|
| Japanese | `ja` or omit | Japanese |
| English | `en` | English |
| Chinese | `zh` | Chinese |

The language is normally inferred from the question. When Japanese station names are used in an English or Chinese request, pass `language: "en"` or `language: "zh"` to ensure the intended response language.

### 🔧 Test Mode (-test)

Adding `-test <disruption_type>` to `search_route` simulates 20+ types of transport disruptions. See the "[Disruption Simulation](#en-test)" section for details.

---

## 🧭 How to read this README

- **New here**: What it can / cannot do → Setup → Asking in conversation.
- **Choosing a tool**: the 14-tool quick reference and the details below it.
- **Something is broken or results look odd**: Reading the output → Troubleshooting → Error handling.
- **Adjusting settings**: Required environment variables. API keys go only in `.env` at the repository root.
- **Development / data work**: Developer verification → CLAUDE.md and `.claude/rules/`.

## 🎯 What it can and cannot do

This server uses **MCP (a way to give an AI external tools)**. The AI handling the conversation calls the tools as needed; you do not run commands directly.

| What you want | What it can do | Caveats |
|---|---|---|
| Look up routes across the Kanto region | Route search across railways, subways, private lines, monorails, AGT, trams, buses, ferries and water buses, with a weather/service-aware note for the LLM | Routes, durations and fares are reference information. They depend on provider data and timetable delays or gaps |
| Resolve station and place names | Resolve stations, bus stops, ports and landmarks from partial names, old names, abbreviations, other languages and kana input | When several candidates match, it does not guess silently; it lists candidates for you to choose |
| Weather, service status, bike sharing | Japan Meteorological Agency (JMA), ODPT and GBFS data plus a concise LLM-oriented note in Japanese, English or Chinese | On API failures it degrades to partial data. Check official sources for safety decisions |
| Fares and timetables | Fare search between two stations and station timetable lookup | Fare coverage is limited to certain operators. Timetables depend on ODPT data |
| Flight times | Haneda/Narita departures and arrivals plus airport access routes | Flight times require `FLIGHT_API_KEY`; without it only airport access routes are shown |
| Test failure behaviour | `search_route` with `-test <disruption>` simulates disruption locally without calling external APIs | Simulation only; not real service information |
| Use from your own app | Connect from an MCP client (Claude Desktop, Claude Code, Hermes, etc.) over stdio | The server does not chat by itself; the client's LLM writes the answer |

---

## 📦 Setup

Clone the repository, install dependencies, then add the configuration to your MCP client (Claude Desktop / Hermes, etc.).

```bash
# Clone the repository
git clone https://github.com/loosephoto/tokyo-transit-mcp.git
cd tokyo-transit-mcp

# Install dependencies
npm install

# Set your ODPT API key (Get one from https://developer.odpt.org/)
echo 'ODPT_API_KEY=your_api_key_here' > .env
# Only if using flight times: set AviationStack API key (optional: https://aviationstack.com/)
echo 'FLIGHT_API_KEY=your_flight_api_key_here' >> .env
```

### MCP Client Configuration Example (Claude Desktop / Hermes, etc.)

Keep API keys **only** in the repository-root `.env`; do not put them in the MCP client's configuration file. The server resolves `.env` relative to `src/config.mjs`, so it does not depend on the MCP client's working directory.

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

Set the keys in `/path/to/tokyo-transit-mcp/.env`:

```dotenv
ODPT_API_KEY=your_api_key_here
FLIGHT_API_KEY=your_flight_api_key_here
```

Do not share or commit `.env`; it contains secrets.

---

## 🛠 Available Tools

This MCP server provides **14 tools**. See the quick-reference table for an overview and the sections below for details.

| # | Tool | Function | Main params |
|:--|:--|:--|:--|
| 1 | `search_route` | Route search (with weather & AI advice) | `from`, `to` |
| 2 | `get_station_info` | Station info (lines & operators) | `station_name` |
| 3 | `get_weather` | Weather & temperature (heatstroke alert when hot) | `area_name` |
| 4 | `search_fare` | Fare between two stations | `from`, `to` |
| 5 | `get_timetable` | Timetable for a station | `station_name`, `railway` |
| 6 | `search_bus` | Bus stop/route search, transfers, cross-modal | `busstop_name` / `from`+`to` |
| 7 | `search_flight` | Flight times & airport access routes | `airport`, `destination` |
| 8 | `list_transit_operators` | Operator list (with type filter) | `language`, `type_filter` |
| 9 | `get_operator_routes` | Routes & stations by operator | `operator_name` |
| 10 | `list_ferry_ports` | Ferry / water bus ports list | `language` |
| 11 | `search_ferry` | Ferry / water bus route search | `from_port`, `to_port` |
| 12 | `list_community_buses` | Tokyo community buses (41 municipalities) | `language` |
| 13 | `get_running_status` | Real-time service status by operator | `operator`, `language` |
| 14 | `find_nearby_stops` | Nearest stations / bus / bike share / water bus by coordinates | `lat`, `lon` |

### 1. `search_route` — Route Search (Main Feature)

**Function**: Searches a route from departure to arrival station, automatically fetches weather and transit status, and adds AI advice. The entire response (station/line names, weather, errors) is auto-localized to the input language (ja/en/zh).

```
search_route(from: "Shibuya", to: "Shinjuku")
```

**Parameters**:
- `from` (string) — Departure station name
- `to` (string) — Arrival station name
- `language` (string, optional) — Force response language `ja` / `en` / `zh`. When omitted, the language is auto-detected from the station names; pass the user's query language to guarantee the response language (e.g. pass `language: "en"` when the user asked in English even if the station names are Japanese)
- `user_location` (object, optional) — User's current location `{ lat: number, lon: number }`. When provided, bike-share guidance during service suspensions is based on the current location (otherwise on the departure station)

> [!TIP]
> **Search with attraction and landmark names**
>
> Use attraction, theme park, shrine, temple, park, or museum names in `from` / `to`; they are converted to the nearest station before route search. English and Chinese facility names, park names, and common aliases are supported.

| Category | Examples |
|:---|:---|
| Theme parks & attractions | Tokyo Disneyland, Sanrio Puroland, Roppongi Hills, Imperial Palace, Hama-rikyu |
| Shrines, temples & history | Meiji Shrine, Sensoji, Kanda Myojin, Naritasan Shinshoji, Kabukiza |
| Parks & gardens | Toneri Park, Yoyogi Park, Koishikawa Korakuen, Kiyosumi Gardens, Showa Kinen Park |
| Museums & cultural venues | Mori Art Museum, The National Art Center, teamLab, Tokyo National Museum, Miraikan |

**Examples**:
```text
search_route(from: "Tokyo", to: "Sanrio Puroland", language: "en")
search_route(from: "Tokyo", to: "Mori Art Museum", language: "en")
search_route(from: "东京", to: "三丽鸥彩虹乐园", language: "zh")
search_route(from: "Shibuya", to: "Yoyogi Park", language: "en")
search_route(from: "涩谷", to: "代代木公园", language: "zh")
```

> [!NOTE]
> When cultural or arts facilities are available around the arrival station, `destination_cultural_facilities` contains their names, categories, and walking estimates. It may include museums, theatres, traditional performing arts, shrines/temples, science museums, and aquariums.

**Response Example**:
```json
{
  "status": "SUCCESS",
  "from": "Shibuya",
  "to": "Shinjuku",
  "weather_text": "Tokyo Area: Sunny",
  "direct_search_url": "https://transit.yahoo.co.jp/...",
  "ai_transit_advice": "[Note] Clear weather; no impact on travel.",
  "community_bus_access": [{ "station": "Shibuya", "buses": [{ "bus": "Hachiko Bus", "stop": "Shibuya Stn East Exit" }] }],
  "gov_facility_search_support": { "...": "..." },
  "station_bus_stops": { "...": "..." },
  "fare_available": true
}
```

**Test Mode** (see the Disruption Simulation section below for details):
```
search_route(from: "Tokyo -test typhoon", to: "Shinjuku")
search_route(from: "Shinjuku -test earthquake", to: "Shibuya")
search_route(from: "东京 -test 台风", to: "新宿")
```

### 2. `get_station_info` — Station Info

Gets basic station information (serving lines, operators, etc.).

```
get_station_info(station_name: "Shibuya", operator: "tokyometro")
```

### 3. `get_weather` — Weather Info

Fetches weather and temperature from the JMA API. Displays a heatstroke caution when hot.

```
get_weather(area_name: "Tokyo")
```

### 4. `search_fare` — Fare Search

Searches fares between two stations from ODPT data (Tokyo Metro, Toei, Yokohama Municipal Subway, Tsukuba Express, Rinkai Line, Yurikamome, Tama Monorail).

> [!NOTE]
> Only the operators above provide fare data to ODPT. Fares **cannot be computed** for JR East, JR Central, Odakyu, Keio, Seibu, Tobu, Keikyu, Keisei, Sotetsu, Tokyu, Minatomirai Line, Hakone Tozan, Hokuso, Saitama Railway, Toyo Rapid, Shibayama Railway, Tokyo Monorail, etc., nor for through-fares across multiple operators. In such cases a `fallback_url` (Yahoo! Transit) is returned.

```
search_fare(from: "Shibuya", to: "Shinjuku")
```
```json
{
  "fares": [{ "operator": "TokyoMetro", "ticket": 200, "ic": 198 }]
}
```

### 5. `get_timetable` — Timetable Search

Searches the timetable of a station from ODPT data.

```
get_timetable(station_name: "Shibuya", railway: "Yamanote Line")
```

### 6. `search_bus` — Bus Route & Transfer Search

> [!TIP]
> Search Toei, Seibu, Yokohama City, and community buses across 41 Tokyo municipalities. ODPT stop-order data also enables bus⇔train⇔bus cross-modal routes.

| What you can do | Parameter | Notes |
|:---|:---|:---|
| Find stops and routes | `busstop_name` | Bus and municipality names are accepted |
| Find transfers | `from` + `to` | Supports transfers across routes and operators |
| Prefer a mode | `vehicle` | `bus` / `train` / `community_bus` / `ferry` / `any` |
| Check accessibility | Automatic | Shows non-step bus information and municipal guidance |

```text
search_bus(busstop_name: "Shibuya Station")
search_bus(from: "Shibuya Station", to: "Shimbashi Station")
search_bus(from: "Asakusa", to: "Ueno", vehicle: "bus")
```

> [!NOTE]
> Stop search falls back to built-in community-bus/JR Bus data during ODPT outages. Integrated transfer search needs stop-order data and may not return a route during an ODPT outage. JR Bus Kanto supports stop search only.

### Development & regression checks

After code changes, run the syntax check and multilingual regression probes. `npm test` checks not only the main results but also auxiliary fields such as `weather_text`, `nearby_suggestions`, station names, and line names.

```bash
npm run build        # node --check src/index.mjs
npm test             # 35 Japanese / English / Chinese regression cases
npm run test:bus     # live bus-transfer probe; may take a long time depending on the API
npm run test:vehicle # deterministic vehicle-preference mock regression
```

Use the exit code of `npm test` as the CI quality gate. A timeout in the live bus-transfer probe should be evaluated separately from the deterministic mock regressions.

### 7. `search_flight` — Airport Flight Times & Arrival Display

> [!TIP]
> Check Haneda/Narita arrivals or departures together with rail access to a destination. Airport names can be given in Japanese, English, Chinese, or as IATA codes.

| What you can do | Parameter | Notes |
|:---|:---|:---|
| Look up arrivals/departures | `airport` + `direction` | Haneda / Narita / HND / NRT, etc. |
| Look up a specific flight | `flight_number` | Example: `NH001` |
| Find post-arrival access | `destination` | Suggests rail access from the arrival terminal |
| See major-station access | Omit `destination` | Arrival searches auto-return `access_routes` |

```text
search_flight(airport: "Haneda Airport", direction: "arrival")
search_flight(airport: "Narita Airport", direction: "arrival", destination: "Tokyo Station")
search_flight(flight_number: "NH001", direction: "arrival")
```

> [!NOTE]
> Flight times require the [AviationStack](https://aviationstack.com/) API (`FLIGHT_API_KEY`). The free plan supports current-day data only and does not support `flight_date`. ODPT realtime data covers ANA (NH) and JAL (JL) for the current day only, so a non-today `flight_date` or an unsupported airline never returns current-day flights as that result (the response states why). Airport access routes remain available without a key.

### 8. `list_transit_operators` — Transit Operators List

Lists all operators (rail, AGT, monorail, tram, ferry) with a type filter.

```
list_transit_operators(language: "en", type_filter: "all")
```

### 9. `get_operator_routes` — Routes by Operator

Lists all routes and stations of a given operator.

```
get_operator_routes(operator_name: "yurikamome")
```

### 10. `list_ferry_ports` — Ferry / Water Bus Ports List

Lists all ports of Tokai Kisen (Izu Islands routes) and Tokyo Cruise (water buses).

```
list_ferry_ports(language: "en")
```

### 11. `search_ferry` — Ferry / Water Bus Route Search

Searches routes and timetables between ports. Before returning them, it checks **JMA tsunami warnings/advisories**. When an active warning applies to the tsunami forecast area of either port, it stops route/timetable guidance and switches to water-travel safety guidance.

> [!WARNING]
> **Water-transport safety during a tsunami warning/advisory**
>
> Do not board a ferry or water bus, and stop water travel. Before boarding, move away from shorelines, piers, and the water; follow local-authority instructions to higher ground or a tsunami-designated emergency shelter. On board, do not disembark or enter the water on your own; follow the captain and crew instructions.
>
> The returned `tsunami_emergency_shelter` contains **tsunami-designated emergency-shelter candidates** extracted from GSI municipality GeoJSON, ordered by distance. It includes names, addresses, common IDs, coordinates, and distance. Always verify the appropriate shelter, opening status, and evacuation route through official local-authority information.

During normal conditions, the response includes `maritime_safety_status` with the JMA tsunami-information check time and official source link.

```text
search_ferry(from_port: "Tokyo", to_port: "Oshima")
search_ferry(from_port: "Asakusa", to_port: "Hama-rikyu")
```

### 12. `list_community_buses` — Tokyo Community Buses

Lists **41 community buses across Tokyo wards/cities** published by the Tokyo Bus Association, including Chii-bus, Hachiko Bus, Mu-Bus, Sugimaru, and Hanabus. Each entry comes with the official municipal website URL for timetables and routes. Available in Japanese, English, and Chinese.

```
list_community_buses(language: "ja")   # ja / en / zh
```

### 13. `get_running_status` — Real-time Service Status

Retrieves official service status for a specified operator or all operators. If live data cannot be retrieved, the response falls back gracefully with the official page link.

```text
get_running_status(operator: "tokyometro", language: "en")
get_running_status(operator: "all", language: "en")
```

- `operator` (string, optional) — Operator key such as `jreast`, `tokyometro`, `toei`, or `keikyu`. Omit it or use `all` to query all operators.
- `language` (string, optional) — Response language: `ja`, `en`, or `zh`.

The response includes each operators `available` flag, official `url`, update time, and line-level `status`, `status_text`, and `detail`.

### 14. `find_nearby_stops` — Nearest Stations & Bus Stops

Given latitude/longitude (e.g. from a phone's GPS), returns the nearest stations, bus stops, bike share ports, and water bus / ferry piers in distance order with walking-time estimates. Each item includes the name, distance, walking time, serving lines (stations), operator and route count (bus stops), rentable bike count (bike share), and a Google Maps link. If nothing is found within the radius, the search expands automatically (1 km → 2 km → 5 km) and says so. Even during an ODPT outage, stations are answered from the built-in coordinate dictionary (bus stops / bike share / piers report "currently unavailable"). Input coordinates are never stored or logged.

```text
find_nearby_stops(lat: 35.731, lon: 139.8148)                       # stations + bus stops (default)
find_nearby_stops(lat: 35.731, lon: 139.8148, type: "busstop")      # bus stops only
find_nearby_stops(lat: 35.731, lon: 139.8148, type: "station", language: "en")
```

- `lat` / `lon` (number, required) — Latitude / longitude.
- `type` (string, optional) — `station` / `busstop` / `bike` / `ferry` / `all` (default `all` = everything; `ferry` covers both water bus piers and ferry terminals).
- `radius_m` (number, optional) — Search radius in meters (default 1000).
- `limit` (number, optional) — Max results per type (default 5).
- `language` (string, optional) — Response language `ja` / `en` / `zh`. Coordinates alone resolve to Japanese, so specify it when answering in English or Chinese.

Bus stops cover Toei, Seibu, and Yokohama City Bus; bike share covers docomo bike share and HELLO CYCLING (rentable ports only); water bus / ferry covers Tokyo Cruise (Asakusa, Hamarikyu, Hinode Pier, Odaiba, Toyosu, Takeshiba) and Tokai Kisen piers. Uncovered kinds are noted as such.



---

<a id="en-test"></a>
## 💬 Asking in conversation

You do not need to memorise arguments. Start by asking in plain language; if the request is not understood, mention the tool name.

**Route search**

```text
How do I get from Asakusa to Tokyo Station, taking the weather into account?
```

**Weather and service status**

```text
What is the weather in Tokyo today, and could it affect train operations?
```

**Bus and ferry searches**

```text
How do I get from Tokyo Big Sight to Odaiba by bus and train?
```

**Asking in Japanese or Chinese**

```text
浅草から東京駅までの経路を教えて
查询从浅草寺到东京晴空塔的路线
```

When you ask in English or Chinese, explicitly set `language` to `"en"` or `"zh"` for stable response language.

## 📊 Reading the output

Responses have two parts: **human-readable Markdown** and **machine-oriented JSON**. The JSON appears in the second content block and in `structuredContent` (`TOKYO_TRANSIT_TEXT_FORMAT=json|markdown|both`, default `both`).

| Field | How to read it |
|---|---|
| `status` | `SUCCESS` (ok), `NO_DATA` (no match; not an error), `ERROR` (failed), `CANCELLED` (cancelled), `EMERGENCY_MODE_ACTIVE` (emergency mode such as an earthquake) |
| `error_type` | Kind of failure (examples: `INVALID_INPUT`, `API_TIMEOUT`, `CIRCUIT_BREAKER_OPEN`, `NETWORK_ERROR`, `RATE_LIMIT_BUDGET_EXCEEDED`, `STATION_NOT_FOUND`, `AMBIGUOUS_STATION`, `NO_ROUTE`) |
| `retryable` / `suggestions` / `fallback_url` | Whether retrying may help, suggested next steps, and a fallback external search link |
| `ai_transit_advice` | The **LLM-oriented note** derived from weather and service status (starts with `【留意】` in ja/zh and `[Note]` in en). It is not a finished user-facing answer |
| `candidates` and similar fields | When a station or bus stop is ambiguous, the returned candidates. Re-enter the displayed label as-is to choose one |

When `status` is `ERROR`, check `suggestions` in the body or wait a little and retry.

## 🔧 Troubleshooting

| Symptom | Check and fix |
|---|---|
| Tools do not appear in the MCP client | Check Node.js is 18 or newer. Use an **absolute path** to `src/index.mjs` in `mcp.json`, and restart the client after changing settings |
| Warning `ODPT_API_KEY is not set` appears | Put `ODPT_API_KEY=...` in `.env` at the repository root (not in the MCP client settings file) |
| Weather or service status is unavailable | Possibly a temporary JMA/ODPT failure or rate limit. Wait and retry, and check `error_type` and `retryable` |
| You see `429` or `API_TIMEOUT` | Automatic retries and the circuit breaker are active. Avoid rapid repeated calls; wait and retry |
| A station name is not resolved or candidates appear | If candidates are shown, re-enter the displayed label as-is (for example `Ryogoku (JR Sobu Line)` in the response's language). Try variations such as dropping "Station" |
| An English or Chinese question returns Japanese | Set the tool's `language` to `"en"` or `"zh"` explicitly |
| No flight times appear | `FLIGHT_API_KEY` is not set. Only airport access routes are shown |
| No fare appears | Fare search covers only certain operators (Tokyo Metro, Toei, Yokohama Municipal, TX, Rinkai, Yurikamome, Tama Monorail) |
| `npm test` fails | `npm test` includes live probes, which can fail temporarily due to 429s etc. Re-run the failing test individually to isolate it (see Developer verification) |

## 🚧 What not to expect

| Common expectation | Actual constraint |
|---|---|
| Service status and routes are always current and accurate | Depends on update timing and failures at ODPT, JMA and other providers. Check official sources before travelling |
| Every route and fare is searchable | Fares cover only some operators. Routes cover the lines and stations included in the data |
| Booking, payment or actually executing a journey | Search only; no reservations, purchases or fare settlement |
| Normal guidance during earthquakes or severe weather | During earthquakes guidance switches to safety-first mode and suppresses bike recommendations etc. Confirm evacuation destinations with official information and on-site instructions |
| Flight times are always available | Only with `FLIGHT_API_KEY`. ODPT real-time flight data has no operating date, so other dates cannot be specified |
| The model's wording is always identical | The MCP client's LLM writes the final prose, so phrasing may vary |

---

## 🚨 Disruption Simulation (-test mode)

To test system behavior under severe weather or transit disruptions during development, a test mode is provided. Appending `-test <disruption_type>` to `search_route` triggers simulated responses without calling real APIs. Supports multilingual keywords (English, Japanese, Chinese).

**Example**:
```
Check route from Asakusa to Shibuya -test typhoon
Check route from Asakusa to Shibuya -test earthquake
查询从浅草到涩谷的路线 -test 台风
```

| English | Japanese | Chinese | Simulation Details |
|:---|:---|:---|---|
| `typhoon` | `台風` | `台风` / `颱風` | Typhoon approaching, emergency warning, service suspended |
| `earthquake` | `地震` | `地震` | Earthquake service suspension |
| `flood` | `浸水` | `积水` / `淹水` / `浸水` | Station area flooding, service suspended |
| `accident` | `人身事故` | `人身事故` / `人员伤亡` | Personal accident delay / service suspended |
| `fire` | `火災` | `火灾` / `火災` | Fire incident service suspended |
| `vehicle_failure` | `車両故障` | `车辆故障` / `車輛故障` | Train vehicle failure, service suspended |
| `delay` / `train_delay` | `遅延` / `車両遅延` | `晚点` / `延误` | Train/vehicle delay, service continues with disrupted timetable |
| `blackout` / `power_outage` | `停電` | `停电` / `停電` | Power outage train stoppage |
| `signal_failure` | `信号故障` | `信号故障` / `信號故障` | Signal failure service suspended |
| `heatwave` / `extreme_heat` | `猛暑` | `酷暑` / `高温` | Extreme heat / heatstroke warning |
| `heatstroke` | `熱中症` | `中暑` | Heatstroke alert |
| `snow` / `snowfall` | `降雪` | `降雪` / `积雪` | Snowfall delays & slippery platform warnings |
| `heavy_rain` | `豪雨` | `暴雨` / `豪雨` | Heavy rain / flood advisory |
| `fallen_tree` | `倒木` | `倒木` / `树木倒伏` | Service suspended due to fallen trees from strong winds |
| `service_suspension` | `運転見合わせ` / `運休` | `暂停运行` / `停运` | Train service suspension |
| `resumed` / `service_resumed` | `再開` / `復旧` | `恢复运行` / `恢复运营` | Services resumed (residual delays may remain) |

---

## 🛡 Error Handling

All errors are returned in a unified JSON format so that LLMs can quickly and appropriately fall back or explain the reason.

```json
{
  "status": "ERROR",
  "error_type": "NETWORK_ERROR",
  "error_code": 502,
  "retryable": false,
  "suggestions": ["Please search directly on Yahoo! Transit."],
  "fallback_url": "https://transit.yahoo.co.jp/..."
}
```

| Error Type | Equivalent HTTP | Retryable |
|:---|---|:---:|
| `API_TIMEOUT` | 408 | ✅ |
| `CIRCUIT_BREAKER_OPEN` | 503 | ✅ |
| `NETWORK_ERROR` | 502 | ❌ |
| `PARSE_ERROR` | 422 | ❌ |
| `INVALID_INPUT` | 400 | ❌ |

---

## 🔄 System Architecture

Architecture overview showing context requests from MCP clients routed to open APIs (ODPT/JMA/GBFS/GTFS) safely and efficiently.

```
┌─────────────────────────────────────────┐
│           MCP Client                    │
│  (Claude Desktop / Hermes / etc.)      │
└──────────────────┬──────────────────────┘
                   │ stdio
┌──────────────────▼──────────────────────┐
│       Kanto Transit MCP Server         │
│────────────────────────────────────────┤
│  search_route   get_weather            │
│  search_fare    get_timetable          │
│  search_bus     search_flight          │
│  get_station_info  get_operator_routes │
│  list_transit_operators  list_ferry_ports │
│  search_ferry   list_community_buses   │
│  get_running_status   find_nearby_stops │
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

## 📊 Caching Strategy

Appropriate TTLs (Time To Live) are configured according to data update frequencies to reduce unnecessary API calls and ensure high performance.

| Data | TTL | Reason |
|:---|---:|:---|
| Weather Info | 10 mins | Based on JMA update frequency |
| Bus Info | 10 mins | Static real data |
| Bike Share | 30 secs | Real-time availability |
| Timetables | 1 hour | Static schedule data |
| Fares | 24 hours | Rarely changes |
| Ferry GTFS | 1 hour | Static schedule data (falls back to the built-in port list when ODPT GTFS is unavailable) |

---

## 🔐 Required Environment Variables

Integrating with ODPT (Open Data Center for Public Transportation) requires the following environment variables.

| Variable | Required | Description |
|:---|---:|:---|
| `ODPT_API_KEY` | ✅ | Required (obtained from [ODPT](https://developer.odpt.org/)) |
| `FLIGHT_API_KEY` | ⚪ | For flight times ([AviationStack](https://aviationstack.com/)). Without it, only airport access routes are shown (graceful degradation) |
| `TOKYO_TRANSIT_TEXT_FORMAT` | ⚪ | Response body format: `both` (default, Markdown + JSON) / `markdown` (slimmer) / `json` (previous behavior) |

---

## 💾 Data storage and external requests

- **API keys only in `.env`**: `ODPT_API_KEY` and the optional `FLIGHT_API_KEY` are stored in `.env` at the repository root, not in MCP client settings or code. `.env` is ignored by `.gitignore`.
- **Local cache**: Downloaded GTFS zip files are cached in `.cache/gtfs/` for up to one hour (ignored by `.gitignore`). Expired cache files are removed automatically at startup and on each cache write. The server does not store conversation content or user input history.
- **External requests**: Requests go to the ODPT API, the Japan Meteorological Agency API, GBFS (Docomo Bike Share / Hello Cycling), GTFS providers, and — when `FLIGHT_API_KEY` is set — AviationStack. Only the information needed for the query (search terms, station names, dates, etc.) and the API key are sent.
- **`-test` mode**: Returns simulated disruptions locally without calling external APIs.

## 🤖 Making the AI use it automatically

Registering the server does not guarantee that the AI will pick it on every turn. To make it reliable, mention the tool name in conversation (e.g. `mcp__tokyo_transit__search_route`), or put a rule in an always-read instruction file such as Hermes' `SOUL.md` (e.g. "Use `mcp__tokyo_transit__` tools for routes, service status and station information in Greater Tokyo").

For KANBAN workers, register the MCP server in the **worker's profile** (each profile has its own `mcp_servers`).

---

## 🏗 Project Structure

Directory layout and key files of this project.

```
tokyo-transit-mcp/
├── src/
│   ├── index.mjs            # Server bootstrap, tool registration, re-exports (slimmed to 155 lines in v2.39.0)
│   ├── config.mjs           # Shared state (envConfig / cache / CircuitBreaker / API constants)
│   ├── data/                # Lines/stations/buses/ferries/landmarks/multilingual dictionaries
│   │   ├── station-names.mjs             # Merge re-export + RAILWAY/STATION_DISPLAY/LINE_DISPLAY
│   │   ├── station-names-*.mjs           # 7 domain sections of STATION_NAME_MAP (split for parallel editing)
│   │   ├── expected-railway-counts.mjs   # Expected station counts per line (used by check-railway-integrity)
│   │   ├── railway-lines.mjs
│   │   ├── landmarks.mjs
│   │   ├── ferry-ports.mjs
│   │   ├── bus-routes.mjs
│   │   └── misc.mjs
│   ├── lib/                 # Pure-function utilities (lang / csv / geo / time / common)
│   ├── advice/              # AI advice / weather / earthquake safety (transit-advice / weather / earthquake)
│   └── handlers/            # Tool implementations (search-route / bus / ferry / fare / timetable / flight / station-info)
├── .claude/                 # Claude Code parallel-work support
│   ├── agents/              # Domain subagents (station-data / bus-data / landmark-data / ferry-flight-data / test-runner / code-reviewer)
│   └── rules/               # Ownership / parallel worktree / verification gate / coding conventions
├── scripts/            # Regression probes (multilingual / bus transfer / language detection)
│   ├── probe-all-lang.mjs
│   ├── probe-bus-transfer-lang.mjs
│   ├── probe-language-detection.mjs
│   └── split-station-names.mjs   # STATION_NAME_MAP split tool (history & section map)
├── package.json
├── package-lock.json
├── README.md
├── CLAUDE.md            # Claude Code project guide
├── SKILL.md             # Project skill definition (v2.58.0)
├── mcp.json             # MCP client configuration example
├── .env.example         # Environment variables sample
└── .env                 # API Keys
```

Dependency direction is one-way: `handlers → advice/data/lib → config` (v2.39.0 monolith split, issue #75).

---

## 🧪 Developer verification

After changes, run these checks (see `CLAUDE.md` and `.claude/rules/testing.md` for details).

```bash
npm run build                                   # syntax check (node --check src/index.mjs)
npm test                                        # regression tests + live probe (needs ODPT key and network)
node scripts/check-railway-integrity.mjs        # railway station counts vs expectations
node scripts/check-line-geometry.mjs            # station-order geometry checks
node scripts/check-ghost-transfer.mjs           # phantom transfers between same-name stations
```

- CI (`.github/workflows/ci.yml`) runs only offline tests and data checks that do not call external APIs.
- The live probe in `npm test` can fail due to provider 429s or temporary outages. If it fails, re-run that test individually to isolate the cause.
- Release notes live on GitHub Releases, not in this README (the LLM-oriented summary is in `SKILL.md`).

---

## 🐛 Bug Reports and Feature Requests

Please report bugs and feature requests through the [GitHub Issues tracker](https://github.com/loosephoto/tokyo-transit-mcp/issues).

### 🔍 Quality and Audit Status

- Missing MCP tool `annotations` (`readOnlyHint` / `destructiveHint` / `idempotentHint` / `openWorldHint`) is tracked in [Issue #103](https://github.com/loosephoto/tokyo-transit-mcp/issues/103).
- OSV dependency auditing, the MIT `LICENSE`, and automated MCP tool tests are tracked in [Issue #109](https://github.com/loosephoto/tokyo-transit-mcp/issues/109).
- Current dependencies are SDK `1.32.3`, Axios `1.23.0` and Zod `4.6.7`. `npm audit` reports zero vulnerabilities (as of 2026-12-23); an OSV rescan remains required.

## ⚠️ License

MIT License

---

## 🙏 Acknowledgments

- [Open Data Center for Public Transportation (ODPT)](https://www.odpt.org/)
- [Japan Meteorological Agency (JMA) API](https://www.jma.go.jp/jma/index.html)
- [Docomo Bike Share GBFS](https://docomo-cycle.jp/)
- [HELLOCYCLING (OpenStreet) GBFS](https://www.hellocycling.jp/)

---

<a id="chinese"></a>
# 🚃 Kanto Transit MCP Server

**整合 ODPT API + 日本气象厅 API 的东京圈综合交通信息 MCP 服务器**

铁路、单轨铁路、AGT、有轨电车、水上巴士、轮渡、公交与共享单车——**东京圈的全部出行方式可通过一个 MCP 服务器跨方式查询**。结合天气与运行状况，生成日语、英语、中文的**留意提示**（供 LLM 使用，非直接输出的成文）。

**随着 Hermes Agent 正式发布，tokyo-transit-mcp 也已成为正式发布版本。**

> **先试试看**：路线搜索可以问“从东京站到涩谷怎么走”；结合天气和运行信息的建议可以问“结合今天的天气和运行状况，从浅草到东京站怎么走？”。
> 路线搜索使用内置图数据，即使没有 `ODPT_API_KEY` 也可以试用。实时运行信息、时刻表、票价等 ODPT 数据需要设置密钥。

---

## ✨ 特性

本服务器不仅提供简单的路线搜索，更整合了气象数据与各类公共交通开放数据（ODPT / GBFS / GTFS），提供实时运行信息与供 LLM 使用的留意提示。主要特性如下：

### 🚉 整合所有公共交通工具

**共覆盖169条线路/1,980站**（路线搜索由无需 API 密钥的内置图执行）：

| 类别 | 支持的运营商（线路） |
|:---|:---|
| 🚃 铁路 | **JR东日本**：山手线、京滨东北线、中央线快速、中央总武线各站停车、总武线各站停车、总武线快速、埼京线、京叶线、武藏野线（含大崎支线）、常磐线快速、常磐线各站停车、南武线、南武支线、东海道线、横须贺线、湘南新宿线、横滨线、青梅线、五日市线、鹤见线（本线・海芝浦支线・大川支线）、相模线、八高线、川越线、高崎线、宇都宫线、成田线<br>**东京地铁**：银座线、丸之内线（含支线）、日比谷线、东西线、千代田线、半藏门线、有乐町线、副都心线、南北线<br>**都营地铁**：浅草线、三田线、新宿线、大江户线<br>**私铁・第三部门**：小田急（小田原线・多摩线・江之岛线）、京王（本线・高尾线・相模原线・动物园线・井之头线）、西武（池袋线・新宿线・拜岛线・秩父线・狭山线・有乐町线・多摩湖线・西武园线・多摩川线・国分寺线・丰岛线）、东武（东上线・伊势崎线・日光线・越生线・大师线・龟户线・野田线・宇都宫线）、京急（本线・机场线・大师线・逗子线・久里浜线）、京成（本线・押上线・东成田线・金町线・千叶线・千原线・成田机场线）、**秩父铁道（秩父本线）**、**关东铁道（常总线・龙崎线）**、京成松户线（原新京成线）、东急（东横线・田园都市线・目黑线・新横滨线・大井町线・池上线・多摩川线）、相铁（本线・泉野线・新横滨线）、北总铁道、埼玉高速铁道、东叶高速铁道、芝山铁道、筑波快线、临海线、港未来线、箱根登山线、富士急行线、江之岛电铁<br>**横滨市营地铁**：蓝线、绿线 |
| 🗾 关东全域 | JR上越线、JR两毛线、JR吾妻线、JR信越线、JR水户线、JR水郡线、JR水郡线（常陆太田支线）、JR日光线、JR乌山线、JR宇都宫线（宇都宫以北）、JR东北本线（黑矶以北）、JR总武本线、JR成田线（铫子方向）、JR成田线（我孙子支线）、JR内房线、JR外房线、JR东金线、JR久留里线、JR鹿岛线、JR中央本线（高尾以西）、JR御殿场线、东武佐野线、东武小泉线、东武小泉线（太田方向）、东武桐生线、东武鬼怒川线、京王赛马场线、东急儿童国线、野岩铁道会津鬼怒川线、上毛电气铁道上毛线、上信电铁上信线、渡良濑溪谷铁道、真冈铁道真冈线、宇都宫轻轨、常陆那珂海滨铁道凑线、鹿岛临海铁道大洗鹿岛线、流铁流山线、铫子电气铁道线、小凑铁道线、夷隅铁道夷隅线、山万优加利丘线、横滨海滨线、伊豆箱根铁道大雄山线。另外常磐线延伸至大津港，八高线至高崎，京滨东北・根岸线至大船<br>不含新干线、特急和缆车。长期停运区间（夷隅铁道全线、小凑铁道 高泷～上总中野，截至2026年12月5日）会尽量避开，经过时会显示提示 |
| 🚌 公交 | 都营/西武/横滨市营公交（ODPT 并行获取）+ JR巴士关东及东京 41 个自治体的社区公交（GTFS-JP 单独数据源）+ **千叶/埼玉/神奈川8家地方公交**（千叶花巴士・埼玉市营・东武巴士（埼玉）・西武观光巴士（秩父）・江之电巴士・千叶中央巴士・丸建翼交通・川越观光汽车）。支持公交站查询、换乘搜索、**公交⇔电车⇔公交跨方式换乘**及无障碍公交显示 |
| 🚡 AGT | 百合海鸥号（Yurikamome）、日暮里-舍人线、埼玉新都市交通（新交通系统）、西武山口线（御伽线） |
| 🚝 单轨铁路 | 东京单轨电车、多摩单轨电车、湘南单轨电车、千叶都市单轨电车、**迪士尼度假区线（舞浜度假区线・4站环线）** |
| 🚋 有轨电车 | 都电荒川线（东京樱花路面电车）、东急世田谷线 |
| 🚢 轮渡 | 东海汽船（伊豆群岛、小笠原航线）。ODPT GTFS 不可用时回退至内置港口列表（19 港） |
| 🚤 水上巴士 | 东京观光汽船（浅草〜台场〜丰洲） |
| ✈️ 航班 | 羽田 (HND) / 成田 (NRT) 的到达/出发航班（AviationStack）。未配置密钥时仅显示机场接驳路线（优雅降级） |
| 🚲 共享单车 | Docomo 共享单车 + HELLOCYCLING（GBFS API，双网络约16,500个站点） |

### 📝 更新历史

各版本的变更内容发布在 **[GitHub Releases](https://github.com/loosephoto/tokyo-transit-mcp/releases)**（最新：[v2.58.44](https://github.com/loosephoto/tokyo-transit-mcp/releases/tag/v2.58.44)）。README 不再重复维护更新历史（面向 LLM 的摘要见 `SKILL.md` 的「更新履歴」）。

### 📌 给 LLM 的留意提示（`ai_transit_advice`）

根据天气与运行状况，在 `ai_transit_advice` 中生成**留意提示**（中文/日文以 `【留意】` 开头，英文以 `[Note]` 开头），供模型在回答中融合表达，而不是直接照搬的成文。该提示也会作为独立区块出现在 Markdown 正文中。

- **☀ 晴天** — 对出行无影响
- **☔ 雨天** — 站内及楼梯湿滑，提醒预留换乘时间
- **🌡 高温** — 中暑警戒与补水提醒
- **❄ 降雪** — 结冰、延误和可能停运，建议预留充足时间
- **🚨 紧急情况** — 停运或检测到灾害时提供避难所链接

### 🛡 安全性与容错

- **断路器** — 连续 3 次失败后冷却 60 秒（逐步延长）
- **统一缓存管理** — 最多降低 80% API 负载（最长缓存 24 小时）
- **降级模式** — API 故障时保持部分功能运行
- **恶劣天气安全逻辑** — 台风或洪水时自动隐藏自行车指引
- **LLM 友好 JSON** — 以便 AI 理解当前状况、是否可重试和下一步选择的结构化数据输出所有错误

- **Markdown ＋ JSON 双输出** — 响应正文为可直接阅读的 Markdown（表格・列表・链接），机器可用的完整 JSON 保留在第二块与 `structuredContent` 中（`TOKYO_TRANSIT_TEXT_FORMAT=json|markdown|both`，默认 both）

> [!WARNING]
> **按交通方式区分的地震安全处理**
>
> 地震时不会将常规路线或水路航线显示为可用，安全优先。对铁路、有轨电车、公交、AGT 和单轨电车，系统假定正在进行安全检查而暂停运行，并提示远离高空坠物、架空电线和站台边缘，等待工作人员和当地政府指示。对轮渡和水上巴士，系统提示停止登船和水路出行；登船前应远离岸边、码头和水面，前往指定避难场所或高处。乘船中请勿自行下船或进入水中，应遵从船长和船员指示。
>
> 当地面交通受地震影响时，`ground_emergency_shelters` 会从国土地理院的自治体 GeoJSON 中提取最多5个**适用于地震的指定紧急避难场所候选**，按距出发站的直线距离排序，并返回名称、地址、共通ID、坐标和距离。候选地点与地图链接并不代表已确认的最近安全目的地、开放状态或安全避难路线；请始终遵从当地政府、气象厅和现场工作人员的指示。降雪和一般运行故障不显示避难场所搜索；考虑到冰雪路面跌倒风险，降雪/结冰时也不显示共享单车替代方案。

### 💬 自然语言轻松搜索

车站名、公交站名、港口名均支持**部分匹配、表记差异及旧名自动解析**，无需精确输入即可直观搜索。只需直接传入日语、英语或中文的自然表达，例如「从晴空塔到电信中心」「Odaiba 到 Toyosu」「到东京国际展览中心的巴士」即可。

**搜索示例**:
```
从晴空塔到电信中心的路线
Shibuya to Odaiba route
查询从浅草到台场的路线
东京国际展览中心附近的巴士站
从东京前往大岛的渡轮
```

> ⚠️ **注意**: 本服务器通过 MCP 客户端（Claude Desktop / Hermes 等）上的 LLM 模型显示回答。因模型不同，搜索结果与留意提示的**显示可能存在细微差异（措辞不同、是否省略提示等）**。搜索引擎自身的 JSON 输出与模型无关且保持一致，但最终表述取决于所使用的模型。

### 🌐 多语言支持

自动识别输入语言，并**将整个响应本地化为该语言**——不仅是留意提示，路线中的站名、线路名、天气文本和错误消息也会以用户的语言返回。

| 输入 | 响应语言 |
|:---|:---|
| `お台場→羽田空港` | 日语 |
| `Odaiba -> Haneda` | 英语 |
| `台场到羽田机场` | 中文 |

包含符号（箭头、斜杠、括号）的英语输入，以及包含简体字或中文功能词（到・从・前往・出发 等）的输入均可准确识别。

### 🔧 测试模式 (-test)

在 `search_route` 中加入 `-test <故障类型>` 即可模拟 20 多种交通中断或灾害场景。详见「[故障模拟](#zh-test)」一节。

---

## 🧭 本 README 的阅读顺序

- **初次使用**：能做什么・不能做什么 → 安装与设置 → 在对话中提问。
- **想选择工具**：可用工具（14 种）速查表及详细说明。
- **无法正常工作或结果异常**：输出解读 → 常见问题 → 错误处理。
- **想调整设置**：必需的环境变量。API 密钥只放在仓库根目录的 `.env` 中。
- **开发与数据维护**：验证与开发者信息 → CLAUDE.md / `.claude/rules/`。

## 🎯 能做什么・不能做什么

本服务器通过 **MCP（为 AI 提供外部工具的机制）** 运行。由负责对话的 AI 根据需要调用工具，而不是由您直接输入命令。

| 想要做的事 | 可以做的事 | 注意事项 |
|---|---|---|
| 查询东京圈路线 | 横跨铁路、地铁、私铁、单轨、AGT、有轨电车以及巴士、轮渡、水上巴士的路线搜索，并附带结合天气与运行信息的提示 | 路线、所需时间和票价仅供参考，受提供方数据和时刻表延迟或缺失影响 |
| 解析站名和地名 | 从部分匹配、旧称、简称、多语言和假名输入解析车站、公交站、港口和地标 | 有多个候选时不会自动猜测，而是列出候选供您选择 |
| 天气、运行信息、共享单车 | 气象厅、ODPT、GBFS 数据以及面向 LLM 的留意提示（日/英/中） | API 故障时只会降级提供部分数据。安全判断请确认官方信息 |
| 查询票价和时刻表 | 两站之间的票价搜索、车站时刻表搜索 | 票价仅限部分运营商。时刻表依赖 ODPT 提供的数据 |
| 查询航班时刻 | 羽田、成田的出发/到达时刻和机场交通路线 | 仅在设置 `FLIGHT_API_KEY` 时提供航班时刻；未设置时只显示机场交通路线 |
| 测试故障时的行为 | 在 `search_route` 中加上 `-test <故障类型>`，可在不调用外部 API 的情况下模拟故障 | 仅供测试，并非真实运行信息 |
| 从自己的应用使用 | 通过 MCP 客户端（Claude Desktop、Claude Code、Hermes 等）以 stdio 连接 | 服务器本身不进行对话，由客户端的 LLM 组织回答 |

---

## 📦 安装与设置

请依次完成克隆代码库、安装依赖项，并将配置添加到您的 MCP 客户端（如 Claude Desktop 或 Hermes）。

```bash
# 克隆代码库
git clone https://github.com/loosephoto/tokyo-transit-mcp.git
cd tokyo-transit-mcp

# 安装依赖
npm install

# 设置 ODPT API 密钥（可从 https://developer.odpt.org/ 获取）
echo 'ODPT_API_KEY=your_api_key_here' > .env
# 仅在需要航班时刻时设置（AviationStack API 密钥・可选: https://aviationstack.com/）
echo 'FLIGHT_API_KEY=your_flight_api_key_here' >> .env
```

### MCP 客户端配置示例（Claude Desktop / Hermes 等）

API 密钥**仅**保存于仓库根目录的 `.env` 中，不要写入 MCP 客户端配置文件。服务器会以 `src/config.mjs` 的位置为基准读取 `.env`，不依赖 MCP 客户端的工作目录。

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

请在 `/path/to/tokyo-transit-mcp/.env` 中设置：

```dotenv
ODPT_API_KEY=your_api_key_here
FLIGHT_API_KEY=your_flight_api_key_here
```

`.env` 包含密钥，请勿分享或提交到版本库。

---

## 🛠 可用工具

本 MCP 服务器共提供 **14 个工具**。概览请参考速查表，详细说明请参考各小节。

| # | 工具 | 功能 | 主要参数 |
|:--|:--|:--|:--|
| 1 | `search_route` | 换乘路线搜索（含天气与供 LLM 的留意提示） | `from`, `to` |
| 2 | `get_station_info` | 车站信息（线路与运营商） | `station_name` |
| 3 | `get_weather` | 天气与气温（高温时提示中暑注意） | `area_name` |
| 4 | `search_fare` | 两站之间的票价查询 | `from`, `to` |
| 5 | `get_timetable` | 车站时刻表查询 | `station_name`, `railway` |
| 6 | `search_bus` | 公交站/线路查询、换乘、跨方式换乘 | `busstop_name` / `from`+`to` |
| 7 | `search_flight` | 航班时刻与机场接驳路线 | `airport`, `destination` |
| 8 | `list_transit_operators` | 交通运营商列表（支持类型筛选） | `language`, `type_filter` |
| 9 | `get_operator_routes` | 按运营商列出路线与车站 | `operator_name` |
| 10 | `list_ferry_ports` | 轮渡/水上巴士港口列表 | `language` |
| 11 | `search_ferry` | 港口间航线与时刻表查询 | `from_port`, `to_port` |
| 12 | `list_community_buses` | 东京都社区公交一览（41 个自治体） | `language` |
| 13 | `get_running_status` | 按运营商查询实时运行状况 | `operator`, `language` |
| 14 | `find_nearby_stops` | 按坐标查询最近的车站/公交站/共享单车/水上巴士 | `lat`, `lon` |

### 1. `search_route` — 换乘路线搜索（核心功能）

**功能**: 查询出发站至到达站的路线，自动获取天气与运行状态并附带供 LLM 使用的留意提示。整个响应（站名、线路名、天气、错误消息）将按输入语言（日/英/中）自动本地化。

```
search_route(from: "渋谷", to: "新宿")
```

**参数**:
- `from` (string) — 出发车站名称
- `to` (string) — 到达车站名称
- `language` (string, 可选) — 强制指定响应语言 `ja` / `en` / `zh`。省略时根据站名自动判定；若按用户的查询语言指定，可确保以该语言响应（例：用户用英语提问但站名为日语时，传入 `language: "en"` 即可获得英语回复）
- `user_location` (object, 可选) — 用户当前位置 `{ lat: number, lon: number }`。指定时，运行中断期间的共享自行车指引以当前位置为基准（未指定时以出发站为基准）

> [!TIP]
> **也可用设施和地标名称搜索**
>
> 在 `from` / `to` 中填写景点、主题乐园、神社寺院、公园或美术馆名称，系统会先转换为最近车站再搜索路线。支持英语、中文的设施名、公园名和常用别名。

| 分类 | 示例 |
|:---|:---|
| 主题乐园与景点 | 东京迪士尼乐园、三丽鸥彩虹乐园、六本木之丘、皇居、滨离宫 |
| 神社寺院与历史 | 明治神宫、浅草寺、神田明神、成田山新胜寺、歌舞伎座 |
| 公园与庭园 | 舍人公园、代代木公园、小石川后乐园、清澄庭园、昭和纪念公园 |
| 美术馆与文化设施 | 森美术馆、国立新美术馆、teamLab、东京国立博物馆、日本科学未来馆 |

**输入示例**:
```text
search_route(from: "东京", to: "三丽鸥彩虹乐园", language: "zh")
search_route(from: "Tokyo", to: "Mori Art Museum", language: "en")
search_route(from: "涩谷", to: "代代木公园", language: "zh")
search_route(from: "Shibuya", to: "Yoyogi Park", language: "en")
```

> [!NOTE]
> 若到达站周边有文化或艺术设施，`destination_cultural_facilities` 会显示其名称、分类和步行参考时间。可能包括美术馆、博物馆、剧场、传统艺能、神社寺院、科学馆和水族馆。

**响应示例**:
```json
{
  "status": "SUCCESS",
  "from": "渋谷",
  "to": "新宿",
  "weather_text": "东京地区: 晴",
  "direct_search_url": "https://transit.yahoo.co.jp/...",
  "ai_transit_advice": "【留意】天气晴朗，对出行无影响。",
  "community_bus_access": [{ "station": "涩谷", "buses": [{ "bus": "哈奇公巴士", "stop": "涩谷站东口" }] }],
  "gov_facility_search_support": { "...": "..." },
  "station_bus_stops": { "...": "..." },
  "fare_available": true
}
```

**测试模式**（故障模拟详见下文）:
```
search_route(from: "东京 -test 人身事故", to: "新宿")
search_route(from: "新宿 -test 台风", to: "涩谷")
search_route(from: "Tokyo -test typhoon", to: "Shinjuku")
```

### 2. `get_station_info` — 获取车站信息

获取指定车站的基本信息（途经线路、运营商等）。

```
get_station_info(station_name: "渋谷", operator: "tokyometro")
```

### 3. `get_weather` — 获取天气信息

从气象厅 API 获取天气与气温。高温时显示中暑注意。

```
get_weather(area_name: "東京")
```

### 4. `search_fare` — 票价查询

从 ODPT 数据查询两站之间的票价（东京地下铁、都营、横滨市营地铁、筑波快线、临海线、百合海鸥号、多摩单轨电车）。

> [!NOTE]
> 仅有上述运营商向 ODPT 提供票价数据。**无法计算票价**的线路包括 JR东日本、JR东海、小田急、京王、西武、东武、京急、京成、相铁、东急、港区未来线、箱根登山、北总、埼玉高速、东叶高速、芝山铁道、东京单轨电车等，以及跨运营商的全程票价。此时将返回 `fallback_url`（雅虎路线情报）。

```
search_fare(from: "渋谷", to: "新宿")
```
```json
{
  "fares": [{ "operator": "TokyoMetro", "ticket": 200, "ic": 198 }]
}
```

### 5. `get_timetable` — 时刻表查询

从 ODPT 数据查询指定车站的时刻表。

```
get_timetable(station_name: "渋谷", railway: "山手線")
```

### 6. `search_bus` — 公交路线与换乘查询

> [!TIP]
> 可搜索都营、西武、横滨市营公交以及东京 41 个自治体的社区公交。利用 ODPT 的站点顺序数据，也支持公交⇔电车⇔公交的跨方式路线。

| 可进行的操作 | 参数 | 说明 |
|:---|:---|:---|
| 查找公交站和线路 | `busstop_name` | 也可输入巴士名称或自治体名称 |
| 查找换乘 | `from` + `to` | 支持跨线路、跨运营商换乘 |
| 优先某种交通方式 | `vehicle` | `bus` / `train` / `community_bus` / `ferry` / `any` |
| 查看无障碍信息 | 自动显示 | 显示无台阶巴士信息及自治体指引 |

```text
search_bus(busstop_name: "涩谷站前")
search_bus(from: "涩谷站前", to: "新桥站前")
search_bus(from: "浅草", to: "上野", vehicle: "bus")
```

> [!NOTE]
> ODPT 发生故障时，公交站搜索会降级使用内置的社区公交/JR 巴士数据。综合换乘需要站点顺序数据，故障时可能无法返回路线。JR 巴士关东仅支持公交站搜索。

### 开发与回归验证

代码变更后，请运行语法检查和多语言回归探针。`npm test` 不仅检查主要结果，也会检查 `weather_text`、`nearby_suggestions`、车站名和线路名等辅助显示字段。

```bash
npm run build        # node --check src/index.mjs
npm test             # 35 个日文/英文/中文回归用例
npm run test:bus     # 公交换乘实时 API 探针，可能因 API 状况耗时较长
npm run test:vehicle # 乘车工具优先的确定性 mock 回归
```

可以使用 `npm test` 的退出码作为 CI 质量门槛。实时公交换乘探针超时，应与确定性 mock 回归分开判断。

### 7. `search_flight` — 机场航班时刻与到达信息

> [!TIP]
> 可同时查看羽田/成田的到达或出发航班，以及前往目的地的铁路接驳。机场名称可使用日语、英语、中文或 IATA 代码。

| 可进行的操作 | 参数 | 说明 |
|:---|:---|:---|
| 查询到达/出发航班 | `airport` + `direction` | 羽田 / 成田 / HND / NRT 等 |
| 查询特定航班 | `flight_number` | 例如：`NH001` |
| 查询到达后的接驳 | `destination` | 推荐从到达航站楼出发的铁路路线 |
| 查看主要车站接驳 | 省略 `destination` | 到达查询自动返回 `access_routes` |

```text
search_flight(airport: "羽田机场", direction: "arrival")
search_flight(airport: "成田机场", direction: "arrival", destination: "东京站")
search_flight(flight_number: "NH001", direction: "arrival")
```

> [!NOTE]
> 航班时刻需要 [AviationStack](https://aviationstack.com/) API（`FLIGHT_API_KEY`）。免费套餐仅支持当日数据，且不支持 `flight_date`。ODPT 实时数据仅覆盖 ANA(NH) 与 JAL(JL) 的当日航班，因此指定其他日期或未支持的航空公司时，不会把当日航班作为该条件的结果返回（会说明无法获取的原因）。未配置密钥时仍可显示机场接驳路线。

### 8. `list_transit_operators` — 交通运营商列表

列出全部运营商（铁路、AGT、单轨、有轨电车、轮渡），支持类型筛选。

```
list_transit_operators(language: "zh", type_filter: "all")
```

### 9. `get_operator_routes` — 按运营商列出路线

列出指定运营商的全线路与车站。

```
get_operator_routes(operator_name: "yurikamome")
```

### 10. `list_ferry_ports` — 轮渡/水上巴士港口列表

列出东海汽船（伊豆群岛航线）与东京观光汽船（水上巴士）的全部港口。

```
list_ferry_ports(language: "zh")
```

### 11. `search_ferry` — 轮渡/水上巴士航线搜索

查询港口之间的航线与时刻表。返回结果前会检查**气象厅的海啸警报/注意报**；当出发港或到达港所属的海啸预报区有有效警报时，系统不返回航线或时刻表，而切换为水路安全指引。

> [!WARNING]
> **海啸警报/注意报期间的水上交通安全**
>
> 请停止乘坐轮渡、水上巴士和水路出行。登船前请远离岸边、码头和水面，并遵从当地政府指示前往高处或海啸对应的指定紧急避难场所。乘船中请勿自行下船或进入水中，应遵从船长和船员的指示。
>
> 返回的 `tsunami_emergency_shelter` 包含从国土地理院自治体 GeoJSON 中提取的**海啸对应指定紧急避难场所候选**，按距离排序，并返回名称、地址、共通ID、坐标和距离。请始终通过当地政府的官方信息确认适合的避难场所、开放状态和避难路线。

正常情况下，响应会包含 `maritime_safety_status`，其中提供气象厅海啸信息的检查时间和官方来源链接。

```text
search_ferry(from_port: "东京", to_port: "大岛")
search_ferry(from_port: "浅草", to_port: "滨离宫")
```

### 12. `list_community_buses` — 东京都社区公交一览

按自治体列出东京巴士协会「东京巴士指南WEB」收录的 **41 条社区公交**（ちぃばす、哈奇公巴士、ムーバ斯、すぎ丸、はな巴士 等）。每条均附带官方网址，时刻表与路线详情请在链接中确认。支持日语、英语、中文。

```
list_community_buses(language: "ja")   # ja / en / zh
```

### 13. `get_running_status` — 实时运行状况

查询指定运营商或全部运营商的官方实时运行状况。无法直接获取实时数据时，会附带官网链接并优雅降级。

```text
get_running_status(operator: "tokyometro", language: "zh")
get_running_status(operator: "all", language: "zh")
```

- `operator`（字符串，可选）— 运营商键，例如 `jreast`、`tokyometro`、`toei`、`keikyu`。省略或使用 `all` 时查询全部运营商。
- `language`（字符串，可选）— 响应语言：`ja`、`en` 或 `zh`。

响应包含各运营商的 `available`、官网 `url`、更新时间，以及按线路列出的 `status`、`status_text` 和 `detail`。

### 14. `find_nearby_stops` — 最近车站/公交站查询

根据纬度/经度（例如手机的 GPS 定位），按距离顺序返回最近的车站、公交站、共享单车停靠点和水上巴士/轮渡乘船处，并附带步行时间估算。每项包含名称、距离、步行时间、途经线路（车站）、运营商与线路数（公交站）、可借车辆数（共享单车）以及 Google 地图链接。半径内没有结果时会自动扩大搜索范围（1km → 2km → 5km）并明确说明。即使 ODPT 故障，车站也会使用内建坐标数据正常应答（公交站/共享单车/乘船处则明确提示"当前无法获取"）。输入的坐标不会被保存或记录。

```text
find_nearby_stops(lat: 35.731, lon: 139.8148)                       # 车站＋公交站（默认）
find_nearby_stops(lat: 35.731, lon: 139.8148, type: "busstop")      # 仅公交站
find_nearby_stops(lat: 35.731, lon: 139.8148, type: "station", language: "zh")
```

- `lat` / `lon`（数字，必填）— 纬度 / 经度。
- `type`（字符串，可选）— `station` / `busstop` / `bike` / `ferry` / `all`（默认 `all`＝全部。`ferry` 同时包含水上巴士与轮渡港口）。
- `radius_m`（数字，可选）— 搜索半径（米・默认 1000）。
- `limit`（数字，可选）— 每类结果的上限（默认 5）。
- `language`（字符串，可选）— 响应语言 `ja` / `en` / `zh`（仅输入坐标时默认日语，用中文回答时请务必指定）。

公交站覆盖都营、西武、横滨市营公交三家运营商；共享单车覆盖 docomo共享单车与 HELLO CYCLING（仅显示可租借的停靠点）；水上巴士/轮渡覆盖东京游览船（浅草、滨离宫、日出码头、台场、丰洲、竹芝）与东海汽船的乘船处。未覆盖的种类会明确注明。



---

<a id="zh-test"></a>
## 💬 在对话中提问

不需要记住参数。先用自然语言说明目的即可；如果没有正确理解，再补充工具名称。

**路线搜索**

```text
从浅草到东京站怎么走？请结合天气考虑。
```

**天气与运行信息**

```text
今天东京的天气如何，是否会影响电车运行？
```

**包含巴士、轮渡的搜索**

```text
从东京国际展示场到台场，坐巴士和电车怎么走？
```

**用日语或英语提问**

```text
浅草から東京駅までの経路を教えて
Find a route from Haneda Airport to Narita Airport.
```

用英语或中文提问时，请明确指定 `language` 为 `"en"` 或 `"zh"`，这样回答语言会更稳定。

## 📊 输出解读

回答由 **便于人阅读的 Markdown** 和 **面向程序的 JSON** 两部分组成。JSON 位于第二个内容块和 `structuredContent` 中（`TOKYO_TRANSIT_TEXT_FORMAT=json|markdown|both`，默认为 `both`）。

| 字段 | 解读方式 |
|---|---|
| `status` | `SUCCESS`（成功）、`NO_DATA`（无匹配结果，并非错误）、`ERROR`（失败）、`CANCELLED`（已取消）、`EMERGENCY_MODE_ACTIVE`（地震等紧急模式） |
| `error_type` | 失败类型（例如 `INVALID_INPUT`、`API_TIMEOUT`、`CIRCUIT_BREAKER_OPEN`、`NETWORK_ERROR`、`RATE_LIMIT_BUDGET_EXCEEDED`、`STATION_NOT_FOUND`、`AMBIGUOUS_STATION`、`NO_ROUTE`） |
| `retryable` / `suggestions` / `fallback_url` | 是否可以重试、后续建议、备用外部搜索链接 |
| `ai_transit_advice` | 根据天气和运行信息生成的 **面向 LLM 的留意提示**（ja/zh 以 `【留意】` 开头，en 以 `[Note]` 开头），不是面向用户的完整回答 |
| `candidates` 等 | 车站或公交站不明确时返回的候选。按显示的名称原样重新输入即可选择 |

当 `status` 为 `ERROR` 时，请查看正文中的 `suggestions`，或稍等片刻后重试。

## 🔧 常见问题

| 症状 | 检查与处理 |
|---|---|
| MCP 客户端中没有出现工具 | 确认 Node.js 为 18 或更高版本。`mcp.json` 的 `args` 请使用 `src/index.mjs` 的**绝对路径**，修改设置后重启客户端 |
| 出现 `ODPT_API_KEY is not set` 警告 | 在仓库根目录的 `.env` 中写入 `ODPT_API_KEY=...`（不是 MCP 客户端的设置文件） |
| 无法获取天气或运行信息 | 可能是气象厅、ODPT 的临时故障或速率限制。稍等后重试，并检查 `error_type` 和 `retryable` |
| 出现 `429` 或 `API_TIMEOUT` | 会自动重试并启用熔断器。请避免连续频繁调用，稍等后再试 |
| 站名无法解析或出现候选 | 出现候选时，请按显示的名称原样重新输入（例如回答语言中的 `両国（JR総武線）` 等）。也可以尝试去掉“站”等写法变化 |
| 用英语或中文提问却返回日语 | 在工具的 `language` 中明确指定 `"en"` 或 `"zh"` |
| 没有显示航班时刻 | 未设置 `FLIGHT_API_KEY`。此时只显示机场交通路线 |
| 没有显示票价 | 票价搜索仅支持部分运营商（东京地铁、都营、横滨市营、TX、临海、百合海鸥、多摩单轨） |
| `npm test` 失败 | `npm test` 包含在线探测，可能因 429 等临时失败。请单独重新运行以区分原因（见验证与开发者信息） |

## 🚧 不要期待的事

| 容易有的期待 | 实际限制 |
|---|---|
| 运行信息和路线始终最新、准确 | 取决于 ODPT、气象厅等提供方的更新情况和故障。出行前请同时确认官方信息 |
| 任何路线和票价都能搜索 | 票价仅限部分运营商。路线也仅限数据中收录的线路和车站 |
| 预约、支付、实际执行行程 | 仅提供搜索，不能预约、购买或结算 |
| 地震或恶劣天气时仍给出通常指引 | 地震时切换为安全优先的指引，并抑制自行车引导等。避难地点请以官方信息和现场指示为准 |
| 随时都能获取航班时刻 | 仅在设置 `FLIGHT_API_KEY` 时可用。ODPT 的实时航班信息不包含运行日期，无法指定其他日期 |
| 模型每次显示的文字都相同 | 最终文字由 MCP 客户端的 LLM 生成，表述可能略有差异 |

---

## 🚨 故障模拟（-test 模式）

为了在开发和验证过程中模拟恶劣天气或交通中断，可使用测试模式。在 `search_route` 中指定 `-test <故障类型>` 即可触发模拟响应，无需调用实际 API。支持中文、英文、日文多语言关键字。

**示例**:
```
查询从浅草到涩谷的路线 -test 台风
查询从浅草到涩谷的路线 -test 地震
Check route from Asakusa to Shibuya -test typhoon
```

| 中文 | English | 日文 | 模拟内容 |
|:---|:---|:---|---|
| `台风` / `颱風` | `typhoon` | `台風` | 台风接近、特别警报、暂停运营 |
| `地震` | `earthquake` | `地震` | 地震导致临时暂停运营 |
| `积水` / `淹水` / `浸水` | `flood` | `浸水` | 车站周边积水、暂停运营 |
| `人身事故` / `人员伤亡` | `accident` | `人身事故` | 人身事故导致暂停运营 |
| `火灾` / `火災` | `fire` | `火災` | 火灾导致暂停运营 |
| `车辆故障` / `車輛故障` | `vehicle_failure` | `車両故障` | 车辆故障导致暂停运营 |
| `晚点` / `延误` | `delay` / `train_delay` | `遅延` / `車両遅延` | 车辆延误导致时刻表混乱（运营仍在继续） |
| `停电` / `停電` | `power_outage` / `blackout` | `停電` | 停电导致列车停运 |
| `信号故障` / `信號故障` | `signal_failure` | `信号故障` | 信号故障导致暂停运营 |
| `酷暑` / `高温` | `heatwave` | `猛暑` | 酷暑预警 |
| `中暑` | `heatstroke` | `熱中症` | 防暑降温预警 |
| `降雪` / `积雪` | `snow` | `降雪` | 积雪导致晚点及车站防滑提醒 |
| `暴雨` / `豪雨` | `heavy_rain` | `豪雨` | 大雨导致视线不良及积水预警 |
| `倒木` / `树木倒伏` | `fallen_tree` | `倒木` | 因强风倒木・暂停运行 |
| `暂停运行` / `停运` | `service_suspension` | `運転見合わせ` / `運休` | 列车暂停运行 |
| `恢复运行` / `恢复运营` | `service_resumed` | `再開` / `復旧` | 已恢复运行（可能仍有残余晚点） |

---

## 🛡 错误处理

网络故障或外部 API 超时时，所有错误均统一输出为结构化 JSON 格式，方便 LLM 快速进行降级处理或说明原因。

```json
{
  "status": "ERROR",
  "error_type": "NETWORK_ERROR",
  "error_code": 502,
  "retryable": false,
  "suggestions": ["请直接访问 Yahoo! 路线情报进行搜索。"],
  "fallback_url": "https://transit.yahoo.co.jp/..."
}
```

| 错误类型 | 对应 HTTP 状态 | 可重试 |
|:---|---|:---:|
| `API_TIMEOUT` | 408 | ✅ |
| `CIRCUIT_BREAKER_OPEN` | 503 | ✅ |
| `NETWORK_ERROR` | 502 | ❌ |
| `PARSE_ERROR` | 422 | ❌ |
| `INVALID_INPUT` | 400 | ❌ |

---

## 🔄 系统架构

MCP 客户端的请求通过 stdio 传递给服务器，服务器安全高效地整合 ODPT、气象厅、GBFS 及 GTFS 等接口。

```
┌─────────────────────────────────────────┐
│           MCP Client                    │
│  (Claude Desktop / Hermes / etc.)      │
└──────────────────┬──────────────────────┘
                   │ stdio
┌──────────────────▼──────────────────────┐
│       Kanto Transit MCP Server         │
│────────────────────────────────────────┤
│  search_route   get_weather            │
│  search_fare    get_timetable          │
│  search_bus     search_flight          │
│  get_station_info  get_operator_routes │
│  list_transit_operators  list_ferry_ports │
│  search_ferry   list_community_buses   │
│  get_running_status   find_nearby_stops │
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

## 📊 缓存策略

根据数据更新频率设置合理的 TTL（生存时间），以减少不必要的 API 请求，提高响应速度。

| 数据 | TTL | 原因 |
|:---|---:|:---|
| 天气信息 | 10分钟 | 匹配日本气象厅更新频率 |
| 公交信息 | 10分钟 | 实际数据相对静态 |
| 共享单车 | 30秒 | 实时车辆可用性 |
| 时刻表 | 1小时 | 静态运行计划 |
| 票价 | 24小时 | 极少变动 |
| 轮渡 GTFS | 1小时 | 静态运行计划（ODPT GTFS 不可用时回退至内置港口列表） |

---

## 🔐 必需的环境变量

与 ODPT（公共交通开放数据中心）集成需要设置以下环境变量。

| 变量 | 必需 | 说明 |
|:---|---:|:---|
| `ODPT_API_KEY` | ✅ | 必需（可从 [ODPT](https://developer.odpt.org/) 获取） |
| `FLIGHT_API_KEY` | ⚪ | 航班时刻获取用（[AviationStack](https://aviationstack.com/)）。未配置时仅显示机场接驳路线（优雅降级） |
| `TOKYO_TRANSIT_TEXT_FORMAT` | ⚪ | 响应正文格式：`both`（默认，Markdown＋JSON）/ `markdown`（更精简）/ `json`（沿用旧行为） |

---

## 💾 数据保存与外部发送

- **API 密钥只放在 `.env`**：`ODPT_API_KEY` 和可选的 `FLIGHT_API_KEY` 保存在仓库根目录的 `.env` 中，不写入 MCP 客户端设置或代码。`.env` 已被 `.gitignore` 排除。
- **本地缓存**：下载的 GTFS zip 会缓存在 `.cache/gtfs/` 中，最长 1 小时（已被 `.gitignore` 排除）。过期的缓存文件会在启动时和每次写入缓存时自动删除。服务器不保存对话内容或用户输入历史。
- **外部发送**：请求发送到 ODPT API、气象厅 API、GBFS（Docomo Bike Share / Hello Cycling）、GTFS 提供方，以及设置 `FLIGHT_API_KEY` 时的 AviationStack。仅发送查询所需的信息（搜索词、站名、日期等）和 API 密钥。
- **`-test` 模式**：不调用外部 API，而是在本地返回模拟故障。

## 🤖 让 AI 自动使用

仅注册服务器并不能保证 AI 每轮都会自动选择它。想稳定使用时，请在对话中指定工具名称（例如 `mcp__tokyo_transit__search_route`），或在 Hermes 的 `SOUL.md` 这类每次都会读取的说明文件中写入规则（例如“东京圈的路线、运行信息、车站信息使用 `mcp__tokyo_transit__` 工具”）。

从 KANBAN 工作进程使用时，请在**该工作进程的配置文件（profile）**中注册 MCP 服务器（每个配置文件的 `mcp_servers` 相互独立）。

---

## 🏗 项目结构

本项目的目录结构及主要文件：

```
tokyo-transit-mcp/
├── src/
│   ├── index.mjs            # 服务器启动・工具注册・导出名重新导出（v2.39.0 精简至155行）
│   ├── config.mjs           # 共享状态（envConfig / cache / CircuitBreaker / API常量）
│   ├── data/                # 线路・车站・巴士・轮渡・地标・多语言词典数据
│   │   ├── station-names.mjs             # 合并再导出 + RAILWAY/STATION_DISPLAY/LINE_DISPLAY
│   │   ├── station-names-*.mjs           # STATION_NAME_MAP 的7个域分节（为并行编辑拆分）
│   │   ├── expected-railway-counts.mjs   # 各线路期望车站数（check-railway-integrity 引用）
│   │   ├── railway-lines.mjs
│   │   ├── landmarks.mjs
│   │   ├── ferry-ports.mjs
│   │   ├── bus-routes.mjs
│   │   └── misc.mjs
│   ├── lib/                 # 纯函数工具（lang / csv / geo / time / common）
│   ├── advice/              # 留意提示・天气・地震安全（transit-advice / weather / earthquake）
│   └── handlers/            # 各工具实现（search-route / bus / ferry / fare / timetable / flight / station-info）
├── .claude/                 # Claude Code 并行作业支持
│   ├── agents/              # 分域子代理（station-data / bus-data / landmark-data / ferry-flight-data / test-runner / code-reviewer）
│   └── rules/               # 所有权・并行worktree・验证门槛・编码规范
├── scripts/            # 回归验证探针（多语言 / 公交换乘 / 语言检测）
│   ├── probe-all-lang.mjs
│   ├── probe-bus-transfer-lang.mjs
│   ├── probe-language-detection.mjs
│   └── split-station-names.mjs   # STATION_NAME_MAP 拆分工具（历史・分节对照）
├── package.json
├── package-lock.json
├── README.md
├── CLAUDE.md            # Claude Code 项目指南
├── SKILL.md             # 项目技能定义
├── mcp.json             # MCP 客户端配置示例
├── .env.example         # 环境变量示例
└── .env                 # API 密钥
```

依赖方向为 `handlers → advice/data/lib → config` 单向（v2.39.0 单体拆分・议题#75）。

---

## 🧪 验证与开发者信息

修改后请按以下顺序确认（详细内容见 `CLAUDE.md` 和 `.claude/rules/testing.md`）。

```bash
npm run build                                   # 语法检查（node --check src/index.mjs）
npm test                                        # 回归测试 + 在线探测（需要 ODPT 密钥和网络）
node scripts/check-railway-integrity.mjs        # 线路车站数与期望值的一致性
node scripts/check-line-geometry.mjs            # 车站顺序的几何检查
node scripts/check-ghost-transfer.mjs           # 同名不同站导致的幽灵换乘检查
```

- CI（`.github/workflows/ci.yml`）仅运行不访问外部 API 的离线测试和数据检查。
- `npm test` 中的在线探测可能因提供方的 429 或临时故障而失败。FAIL 时请单独重新运行以定位原因。
- 更新记录放在 GitHub Releases，不写入 README（面向 LLM 的摘要见 `SKILL.md`）。

---

## 🐛 问题反馈与功能建议

请通过 [GitHub Issues](https://github.com/loosephoto/tokyo-transit-mcp/issues) 提交问题报告和功能建议。

### 🔍 质量与审计状态

- MCP 工具 `annotations`（`readOnlyHint` / `destructiveHint` / `idempotentHint` / `openWorldHint`）缺失问题见 [Issue #103](https://github.com/loosephoto/tokyo-transit-mcp/issues/103)。
- OSV 依赖审计、MIT `LICENSE` 以及 MCP 工具自动化测试见 [Issue #109](https://github.com/loosephoto/tokyo-transit-mcp/issues/109)。
- 当前依赖版本为 SDK `1.32.3`、Axios `1.23.0`、Zod `4.6.7`。`npm audit` 报告0项漏洞（截至 2026-12-23），但仍需单独进行 OSV 复审。

## ⚠️ 许可证

MIT License

---

## 🙏 致谢

- [公共交通开放数据中心 (ODPT)](https://www.odpt.org/)
- [日本气象厅 API](https://www.jma.go.jp/jma/index.html)
- [Docomo Bike Share GBFS](https://docomo-cycle.jp/)
- [HELLOCYCLING（OpenStreet）GBFS](https://www.hellocycling.jp/)
