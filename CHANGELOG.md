# 更新履歴（CHANGELOG）

Tokyo Transit MCP Server の過去の変更履歴（GitHub Releases とも併用）。

### v2.68.2（2027-01-01）— #154: `get_timetable` 直通先の他社駅名（行先）の多言語表示対応

- **#154 静的ローマ字→駅名辞書の拡充**: `src/handlers/search-route.mjs` に `buildStaticStationRomanToJa()` を追加し、`STATION_DISPLAY_NAMES`（鉄道駅・時刻表対象駅優先）→ `STATION_READINGS`（全 1,646 駅、ヘボン式 `n([bmp])→m$1` / `ii→i` 含む）→ `STATION_NAME_MAP`（ASCII キー）→ `ODPT_DESTINATION_ALIASES`（空港・旧称 ID 補完）→ バス停等の順で静的対応表をメモ化構築。`getStationRomanToJa()` がオフライン時でも東武・東急・小田急・西武・埼玉高速・JR 等の直通先駅名を解決可能。
- **#154 行先・方面解決の正規化**: `src/handlers/timetable.mjs` に `resolveRomanStationTail` を追加し、`translateRailDirection` と `buildRow` で正規化キー照合を適用。辞書未登録かつ小文字 ASCII の行先末尾は先頭・区切り後を大文字化して返す。
- **回帰テスト**: `tests/issue-154-regression.test.mjs` を新設（オフライン・4 ケース）。

### v2.68.1（2027-01-01）— #152/#153: SQLite 時刻表索引復元の駅 ID 照合修正＆GTFS ディスクキャッシュのテスト隔離

- **#152 SQLite 時刻表索引復元の駅 ID 照合修正**: `stationIdTail`（`src/handlers/timetable.mjs`）および `indexOdptTimetable` の `tailOf`（`src/lib/gtfs-sqlite.mjs`）を `.` / `:` 両区切り対応へ変更し、SQLite 索引ヒット（`sqlHit`）からの復元時に `odpt.Station:<事業者>.<路線>.<末尾>` 形式で駅 ID を組み立てるように修正。これにより東京メトロ単独駅（上野・銀座・渋谷等）や #151 フォールバック先（南千住等）が `NO_DATA` になる不具合を解消。`train_id` 未設定の複数列車が 1 行に結合されないよう行番号フォールバックを追加し、`odpt:train` 欠落時は `owl:sameAs` / `odpt:trainNumber` を保存。
- **#153 GTFS ディスクキャッシュのテスト隔離**: `src/lib/gtfs.mjs` に `resolveDiskCacheDir`（優先順位: `TOKYO_TRANSIT_GTFS_CACHE_DIR` → `TOKYO_TRANSIT_OFFLINE_NO_NET=1` → `isTestProcess` → `.cache/gtfs`）と `clearGtfsZipMemCache` を追加。テスト・オフライン実行時は既定でディスクキャッシュを読み書きせず、温まった `.cache/gtfs/*.zip` の混入を防止。起動時スイープも有効時のみ実行。
- **回帰テスト**: `tests/issue-152-153-regression.test.mjs` を新設（オフライン・7 ケース）。

### v2.68.0（2027-01-01）— #150/#151: `-test 地震` 未解決地点の模擬候補対応＆`get_timetable` の位置情報フォールバック

- **#150 `-test 地震` の模擬避難場所候補**: `getGroundEmergencyShelters` の `options.skipNetwork && options.mock && hazardField` 分岐を `!municipalityCode || !hazardField || !loc` の早期リターンより前へ移動。自治体コードや座標が解決できない地点（例: `東向島`、`from_location` のみ、座標未登録の架空地点）でも模擬候補 3 件（`data_available: true` / `mock: true` / `reason: "simulation_mock"` / `mock_data: ["ground_emergency_shelters"]`）を返す。非シミュレーション時の `location_not_covered` 明示と外部 API 呼び出し 0 件・生座標非露出は維持。
- **#151 `get_timetable` の位置情報対象外駅フォールバック**: `user_location` 指定時の最寄り駅が ODPT 時刻表対象外の場合、`nearest_uncovered_station`（`NO_DATA` / `reason: "not_covered_by_odpt"` / 代替リンク）と `nearby_covered_stations`（5km 以内・最大 5 件・距離/徒歩分/路線/徒歩経路リンク）を付与し、徒歩圏内（2km 以内）の次点対象駅へ自動フォールバック（`after: "now"` は対象駅までの徒歩分を加味・`fallback_notice` を 3 言語で返却）。徒歩圏外や 5km 以内に対象駅がない場合は外部通信 0 件で `NO_DATA`＋候補一覧を返す。括弧付き同名駅の駅 ID 照合を基本駅名へ正規化し、`get_timetable` のツール説明文を更新。
- **回帰テスト**: `tests/issue-150-151-regression.test.mjs` を新設（オフライン・11 ケース）。

### v2.66.0（2026-12-31）— `-test 地震` の避難場所候補を通信なしの模擬（モック）データで返す

`-test 地震` では外部取得を行わない方針を保ちつつ、避難場所候補が空になっていたため、通信せずに明示付きの模擬（モック）候補を返すようにしました。

- **模擬候補**: `ground_emergency_shelters` に `data_available: true`・`mock: true`・`reason: "simulation_mock"` と3件の模擬候補（`【模擬】模擬避難場所A/B/C`、距離300/650/1100m、`mock: true`）を返し、`mock_data: ["ground_emergency_shelters"]` を付与。候補名・住所・備考・出典・免責のすべてに模擬データであることを明記（ja/en/zh）。
- **本文表示**: 「🏠 模擬避難場所候補（シミュレーション用・実データではありません・近い順）」と注意書きを表示し、国土地理院データと誤認させない。
- **通信なし**: 外部 API 呼び出しは引き続き 0 件（`external_api_called: false`）。
- **ドキュメント**: README 日英中の地震・`-test` の記述を、`simulation_no_fetch` から `simulation_mock` に更新。
- **回帰テスト**: `tests/issue-148-regression.test.mjs` の地震ケースを模擬候補の検証に更新。

### v2.65.0（2026-12-31）— #149: 運休区間しか経路がない短距離区間の徒歩代替と参考表示

運休・障害で運行可能な代替経路がない場合（`route_operational: false`）に、運休区間を含むフォールバック経路を通常の経路見出しで出さず、徒歩代替または代替なしを明示するようにしました。

- **本文の見出し**: `route_operational: false` のときは「⚠️ 参考：運休区間を含む経路（現在利用できません）：A から B」と表示（ja/en/zh）。通常の「A から B までの経路」見出しは出さない。`routes` は互換のため残し `routes_are_reference_only: true` を付与。
- **徒歩代替**: 出発・到着駅の直線距離が 1.5km 以内なら `alternative_route`（`available: true`, `type: "walk"`, `straight_line_distance_m`, `walk_minutes`, `directions_url`, `caution`）を返し、本文冒頭側に距離・所要時間・注意書き付きで表示（悪天候時は足元注意を追記）。
- **抑止・代替なし**: 重災害・特別警報時は徒歩代替を抑止（`reason: "severe_disaster_suppression"`）、1.5km 超は `reason: "walking_distance_too_far"`、座標不明等は `reason: "no_operational_route"`。本文に「現在利用できる経路はありません」を表示。
- **回帰テスト**: `tests/issue-149-regression.test.mjs` を新設（#149 の再現ケース・御徒町ケース・重災害抑止・徒歩圏外・ja/en/zh・通常経路への非影響）。

### v2.64.0（2026-12-31）— #148: 障害モード総点検（安全性・明示・抑止の統一）

#148 の観察項目を一括対応しました（#146/#147 は v2.63.0 で対応済み）。

- **重災害時の補助情報抑止**: 台風・浸水／豪雨・火災・津波（`severity_level: emergency`）では、地震形式と同基準でコミュニティバス接続・駅周辺バス停・公的機関検索・Yahoo!乗換案内リンク・文化施設・到着地レンタサイクル・シェアサイクル代替を抑止し、`auxiliary_info_suppressed` に理由を返す。
- **シェアサイクル代替の適否**: 直線距離 5km 超は案内せず `cycling_alternative_suppressed`（`distance_too_far`）。案内時は `straight_line_distance_km`・`estimated_cycling_minutes`・`caution` を追加。高温時は抑止。
- **避難場所候補の失敗理由と本文の文章化**: `ground_emergency_shelters` に `reason` / `note` / `error` を追加（`location_not_covered` / `simulation_no_fetch` / `upstream_fetch_failed`）。地震形式の本文をフィールド羅列から利用者向けの文章に変更。
- **未知種別・複合種別**: 未知種別は `unsupported_failure_type: true`・`severity_level: unsupported` とし、根拠のない運休文を生成せず通常経路を返す。「台風と浸水」等の複合指定は `simulated_failure_types` に列挙し複数の留意を併記。
- **`-test` の外部API非依存**: シミュレーションでは GBFS（シェアサイクル）・国土地理院 GeoJSON の取得も行わず、`external_api_called: false` を返す。
- **深刻度の構造化**: `severity_level`（`emergency` / `suspension` / `advisory` / `unsupported`）を返し、README 日英中に定義表を記載。
- **文言修正**: 車両故障を「機材故障」「鉄道・バス・航空機を問わない」から車両基準の表現へ、停電の「雨天警戒」を「列車停止・設備障害」へ、熱中症の留意に休息・涼しい場所・体調不良時の対応を追加。
- **回帰テスト**: `tests/issue-148-regression.test.mjs` を新設（オフライン・全件 PASS）。

### v2.63.0（2026-12-31）— #146/#147: 部分運休の表示を全線運休と区別＋`-test` の発生路線・区間指定

`-test` シミュレーションの発生場所を指定できるようにし、区間運休・折り返し運転を全線運休と誤読しない表示に直しました。

- **#146 部分運休の表示と構造化出力の区別**:
  - `full_suspended_lines` / `partially_suspended_lines` を追加（`suspended_lines` は互換のため全障害路線を維持）。
  - 本文は全線運休のみ「⛔ 運転見合わせ路線」と表示し、部分運休は「⛔ 一部区間運転見合わせ路線：<路線>（<区間>）」と区間付きで表示。折り返し運転のみの路線は全線運休として表示しない（ja/en/zh）。
- **#147 `-test` の発生路線・区間指定**:
  - `-test 脱線事故@銀座線:銀座-赤坂見附` 記法を追加（全角＠／：／〜／～、英語駅名、`から` 区切りにも対応）。
  - 路線略称（銀座線 → 東京メトロ銀座線、山手線 → JR山手線）・英語/中国語表示名を解決。曖昧な場合は `AMBIGUOUS_LINE` で候補を提示。
  - 区間指定時は指定区間を運休・残区間を折り返し運転と仮定して代替経路を算出。区間未指定時は全線運休と仮定した旨を本文・`simulated_incident.assumption` に明示。路線未指定時は代替経路を算出せず理由を表示。
  - 構造化出力に `simulated_incident`（`line` / `section` / `section_specified` / `assumption` / `assumption_note`）を追加。
  - 遅延・熱中症・再開など運転継続が前提の種別は通常経路を算出するよう修正。
- **本文冒頭のシミュレーション明示**: `-test` の本文冒頭に模擬結果である旨を ja/en/zh で表示（地震形式を含む全形式）。
- **回帰テスト**: `tests/issue-146-147-regression.test.mjs` を新設（オフライン・全件 PASS）。

### v2.62.0（2026-12-30）— 交通網の大幅拡充＆健全性修復（計 141 路線・1,646 駅、+15 路線・+170 駅、単一連結・駅順修復）

首都圏および隣接エリアの路線網を全数監査し、孤立・ループ切断・駅順逆転・架空駅混入の修復と、未実装だった 15 路線・区間延伸（計 +170 駅）を一括反映しました。

- **既存網の孤立解消・ループ修復・駅列修正（セクション 1）**:
  - **JR中央本線**（高尾〜大月 9駅）を追加し、富士急行線（大月〜河口湖 17駅）のグラフ孤立を解消（連結成分 2 → 1、全駅単一連結）。
  - **都営大江戸線** の 6 の字ループを修復（`新宿西口` を東新宿側へ正配置し、`route-graph.mjs` で `都庁前 ⇔ 新宿西口` エッジを追加）。
  - **京浜東北線（根岸線）** を根岸〜大船（磯子・新杉田・洋光台・港南台・本郷台・大船）へ延伸（41 → 47駅）、`lineToOperatorId()` の `京浜東北線` / `東成田線` 解決漏れを修正。
  - **横浜市営地下鉄ブルーライン** から誤混入していた京急 `井土ヶ谷` を削除（33 → 32駅）。
  - 駅順逆転を 5 路線で修正（都営新宿線 `一之江→瑞江`、東京メトロ千代田線 `根津→千駄木`、JR中央線各停 `武蔵境` 追加＋`東小金井→武蔵小金井`、JR総武線各停・JR中央総武線各停 `幕張本郷→幕張`）。
  - **JR南武支線** へ `小田栄` 追加（4 → 5駅）、**東急大井町線** を `溝の口` へ延伸（15 → 18駅）。
- **1都3県主要 6 路線追加・同名別駅分離・ランドマーク解禁（セクション 2）**:
  - **横浜シーサイドライン**（14駅）・**京王競馬場線**（2駅、ODPT `Keio.Keibajo` 対応）・**東急こどもの国線**（3駅）・**流鉄流山線**（6駅＋`幸谷 ⇔ 新松戸` 徒歩連絡）・**JR内房線**（30駅）・**JR外房線**（27駅）を追加。
  - 同名別駅 `平和台（流鉄流山線）`・`永田（JR外房線）` を分離し、`detectLanguage` の `'天津'` へ否定後読みガードを追加して `安房天津` 誤判定を解消。
  - `八景島シーパラダイス` を `八景島` 駅へ更新し、マザー牧場・東京ドイツ村・市原ぞうの国・鴨川シーワールド・東京競馬場をランドマーク追加。
- **優先度中 8 路線追加・JR八高線延伸（セクション 2-B）**:
  - **JR成田線（我孫子支線 10駅・銚子方面 15駅）**・**JR総武本線**（17駅）・**JR東金線**（5駅）・**山万ユーカリが丘線**（6駅、`井野 ⇔ 公園` ループ接続）・**伊豆箱根鉄道大雄山線**（12駅）・**JR御殿場線**（19駅、`JR-Central` 解決＋`松田 ⇔ 新松田` 徒歩連絡）・**JR伊東線**（6駅）を追加し、**JR八高線** を寄居〜高崎へ延伸（16 → 24駅）。同名別駅 `足柄（JR御殿場線）` を分離。
- **データ同期・テスト**: 新設 170 駅すべての Wikipedia 公式座標・ひらがな読み（100%）・英中表示名（英語名重複 0）・期待駅数・README 日英中総数表記（141路線・1,646駅）を完全同期。回帰テスト 3 本を新設（48/48 PASS・全6データゲート exit 0）。

### v2.61.0（2026-12-30）— 2023〜2026年開業の首都圏新ランドマーク・複合施設・アリーナ 23 施設を追加

2023〜2026年に首都圏で開業した主要ランドマーク・大型複合施設・アリーナ 23 施設を `src/data/landmarks.mjs` に日英中 3 言語で追加しました。

- **2026年開業（8施設）**: 高輪ゲートウェイシティ（TAKANAWA GATEWAY CITY・ニュウマン高輪）／MoN Takanawa／TOFROM YAESU（トフロム八重洲）／TOKYO DREAM PARK（東京ドリームパーク）／ポケパーク カントー／OIMACHI TRACKS（大井町トラックス）／BASEGATE横浜関内／ワンダリア横浜
- **2025年開業（2施設）**: TOYOTA ARENA TOKYO（トヨタアリーナ東京）／BLUE FRONT SHIBAURA（ブルーフロント芝浦）
- **2023〜2024年開業・既開業未登録（13施設）**: 有明アーバンスポーツパーク／エミテラス所沢／渋谷サクラステージ／渋谷アクシュ／LaLa arena TOKYO-BAY／東急プラザ原宿 ハラカド／豊洲 千客万来／麻布台ヒルズ／虎ノ門ヒルズ ステーションタワー（TOKYO NODE）／Kアリーナ横浜／東急歌舞伎町タワー／東京ミッドタウン八重洲／渋谷スカイ（SHIBUYA SKY）
- **テスト**: `tests/new-landmarks-regression.test.mjs` を新設（全 `LANDMARK_DEFS` の駅実在性・カテゴリ整合・23施設の3言語解決・経路探索・周辺文化施設導出、45/45 PASS・全6データゲート exit 0）。

### v2.60.0（2026-12-30）— 脱線トラブル・区間運休・折り返し運転対応（駅間封鎖・終端乗換案内・JR/東武/京急/横浜市営連携・3言語詳細保持）

脱線トラブルおよび区間運休・折り返し運転時の運行状況判定・経路探索・乗り換え案内・多言語アナウンスを全面強化しました。

- **判定・安全性・アナウンス精度の改善（バッチ1）**:
  - `src/lib/train-status.mjs` 新設・`src/handlers/search-route.mjs` / `running-status.mjs` / `src/lib/gtfs-realtime.mjs`: 一部区間の運転再開＋折り返し運転・別区間見合わせ継続を復旧済み／平常運転に誤分類しない判定へ統一。将来の保守工事予告を現在運休と誤認しないガードと、振替輸送の否定・終了表現（「実施していません」等）の誤検知ガードを追加。
  - `src/handlers/search-route.mjs` / `route-format.mjs`: 座標モード（`hasCoordMode`）で運行中ルート（`routeOperational=true`）を運休フォールバックより優先ソートし、`candidate_routes` に `route_operational` と運休注記を追加。`route_operational=false` の警告を `emergency_alert` 併用時にも常時表示し、運休セグメントへ `suspended: true`・`⛔` 注記を付与。
  - `src/data/misc.mjs` / `search-route.mjs`: `FAILURE_TYPES` / `MULTILINGUAL_ADVICE` に `derailment`（脱線）を独立定義し人身事故への誤分類を解消。`emergency_alert.detail` の `odpt.Railway:` 除去を修正し複数運休路線の詳細を統合表示。ライブ非災害時の `adviceKey` を `derailment` / `service_suspension` として避難場所リンク案内との矛盾を解消。
- **区間運休・折り返し運転の経路探索＆終端駅乗換案内（バッチ2）**:
  - `src/lib/train-status.mjs` / `src/handlers/route-graph.mjs` / `search-route.mjs` / `route-format.mjs`: `parseLineDisruption()` で「A〜B駅間運休」「B〜C駅間折り返し運転」を構造化抽出し、`findShortestPath()` に駅間エッジ封鎖（`blockedEdges`）を導入。折り返し区間内の直通運行・折り返し終端駅での他路線乗換ルートを自動算出し、`turnback` セグメント注記・`turnback_operations`・`suspended_sections`・`turnback_transfer_notes`（3言語）を出力。
  - `running-status.mjs` / `gtfs-realtime.mjs` / `route-graph.mjs` / `search-route.mjs`: 脱線単体速報を `suspended` に分類。`preferredStartLine` / `preferredGoalLine` が封鎖・閉塞時は同駅の他路線ノードへフォールバック迂回。`-test` 路線指定時に迂回ルート探索を実行し、ライブ障害で経路に無関係な運休路線は `other_disrupted_lines` へ分離して誤 `EMERGENCY_MODE_ACTIVE` を防止。
- **運行情報取得カバレッジ拡大・英語/中国語詳細保持（バッチ3）**:
  - `src/handlers/running-status.mjs` / `search-route.mjs`: `search_route` の ODPT 取得対象に `YokohamaMunicipal` を追加し、`fetchDirectOperatorDisruptions()` 経由で JR東日本・東武・京急の公式運行状況（60秒 L1 キャッシュ共有・個社隔離）を統合。
  - `src/data/misc.mjs` / `src/lib/lang.mjs`: `TRAIN_INFO_TERM_MAP` に脱線・折り返し運転・駅間・振替未実施語彙を拡充し、`translateTrainInfoDetail()` で駅間レンジの構造化翻訳とフォールバック時の脱線・折り返し・区間・振替未実施情報の保持を実装。
- **テスト**: `tests/derailment-batch1-regression.test.mjs` / `batch2` / `batch3` を新設、`tests/v25834-regression.test.mjs` を 21 キー（63文）へ同期（44/44 PASS・全6データゲート exit 0）。

### v2.59.0（2026-12-29）— 徒歩経路リンク（#143）＆座標指定経路検索・候補総時間比較・運賃フォールバック・バス所要時間目安（#144）

イシュー #143・#144 の機能提案を実装しました。

- **#143 徒歩経路リンク `directions_url`・座標・精度/鮮度注記・プライバシー**:
  - `src/lib/geo.mjs`: `roundCoord(value, 5)`（約 1.1m 精度）、`directionsUrl(origin, dest, { mode = 'walking' })`（Google Maps URLs 公式形式・`dir_action=navigate` なし・範囲検証）、`evaluateLocationQuality`（`accuracy_m > 100m` / `observed_at` 10 分超経過の警告）を追加。
  - `src/lib/json-safe.mjs` / `src/lib/common.mjs`: `redactApiSecrets` で `origin=` / `saddr=` 座標を `[REDACTED]` 化。`buildGovFacilitySearchSupport` の現在地座標も小数点以下 5 桁へ丸め。
  - `src/handlers/nearby-format.mjs` / `src/handlers/nearby.mjs` / `src/index.mjs`: 全 4 種別（駅・バス停・シェアサイクル・水上バス/フェリー）の各項目に `lat` / `lon` / `directions_url` と本文の 3 言語「徒歩経路」リンクを追加。`mapsUrl`・`query` を 5 桁丸め、任意入力 `accuracy_m` / `observed_at` に対応、直線距離概算およびリンクタップ時の起点座標共有注記を明示。
  - `src/handlers/search-route.mjs` / `src/handlers/route-format.mjs`: `user_location` / `from_location` 指定時に出発駅までの徒歩経路ブロック `origin_walk` を追加。
- **#144 座標指定経路検索・到着候補比較・運賃対象外案内・バス所要時間目安**:
  - `src/index.mjs` / `src/handlers/search-route.mjs` / `src/handlers/route-format.mjs`: `search_route` に `from_location` / `to_location` / `to_name` を追加（`from` / `to` は任意化）。出発候補最大 2 駅 × 到着候補最大 3 駅を評価し、徒歩込み総時間（出発徒歩＋乗車＋到着徒歩）→乗換回数→総徒歩距離の順でランキング（`candidate_routes`・`destination_place`・`direct_directions_url`）。同一最寄り駅圏内は直接徒歩を案内、エリア外は `NO_DATA`（`isError` なし）。
  - `src/data/misc.mjs` / `src/handlers/fare.mjs` / `src/handlers/search-route.mjs`: `FARE_OPERATORS` と `lineToOperatorId()` を共通化し、ODPT 運賃対象外路線（JR・私鉄等）を含む経路では `fare_available: false`・`fare_unsupported_lines`・`fare_fallback_url`・3 言語 `fare_note` を経路結果内に明示。
  - `src/handlers/bus.mjs`: `computeBusEstimate()` を追加し、停留所数・乗換ベースの所要時間目安（`estimated_minutes`・推定明示）および乗換 4 回以上の過多警告（`excessive_transfers` / `excessive_transfers_note`）を付与。
- **テスト**: `tests/issue-143-144-regression.test.mjs` を新設、`tests/tools-list.test.mjs` を #144 スキーマへ同期（41/41 PASS）。

### v2.58.49（2026-12-29）— 全体精査に基づく安全性・ブレーカー・駅名解決・データ精度・多言語品質の一括改善

v2.58.48 基準の 3 層精査（共通ロジック/SQLite・データ/多言語・MCP/全14ハンドラ）で実測確認した不具合・改良点を一括反映しました。

- **安全性・サーキットブレーカー・SQLite / GTFS 基盤**:
  - `src/handlers/ferry.mjs`: `checkSevereWaterWeather()` の `jmaBreaker` 探査枠取得を 1 回へ統一し、片港でも気象取得に失敗した場合は fail-closed（`available: false`）へ変更。`fetchFerryData()` で `skipLive` 時の座標なしハードコード結果キャッシュ汚染を防止し、キャンセル時に探査枠を解放。
  - `src/config.mjs` / `src/advice/weather.mjs` / `src/handlers/bus.mjs` / `bus-fetch.mjs` / `search-route.mjs` / `station-info.mjs`: `CircuitBreaker.onFailure` からキャンセル例外・`RATE_LIMIT_BUDGET_EXCEEDED`・`cause` 経由の 401/403/404/410/429 を除外。新鮮キャッシュ先読み・探査枠取得元のみ `releaseHalfOpenProbe()`・並列フェッチでの `skipBreakerCheck` 伝播・SQLite 無効環境向け L1 stale フォールバックを追加。
  - `src/lib/toei-gtfs-timetable.mjs` / `src/lib/gtfs-sqlite.mjs` / `src/handlers/timetable.mjs` / `src/lib/gtfs-realtime.mjs` / `src/lib/gtfs.mjs`: 都営鉄道 GTFS フォールバック時刻表を 1 便単位へ展開して `after` フィルタ・`24:xx` 正規化・`signal` 貫通に対応。`GtfsSqliteIndex` の `stale_until` 検査・空 ZIP 拒否・`calendar_dates` 例外日反映、`alertsToRunningLines` の未開始未来期間除外、`fetchGtfsZipBuffer` の 401/403/429 予算超過即時終了を追加。
  - `package.json` / `package-lock.json` / `scripts/run-offline-tests.mjs`: npm 配布対象 `files` に `docs/README.{en,zh}.md` を追加、`adm-zip` を `^0.6.3` へ更新、`run-offline-tests.mjs` は既定で API キーを空固定してローカルでも完全オフライン実行化。
- **駅名解決・データ正確性**:
  - `src/lib/lang.mjs` / `src/handlers/route-graph.mjs` / `src/data/station-names*.mjs` / `src/handlers/station-info.mjs` / `timetable.mjs` / `fare.mjs`: 鉄道駅をバス停専用キーより優先逆引きし、`Shibuya Station` / `Ginza Station` / `横浜站` / `藏前站` / `しぶや駅` / 主要英中駅名の解決を修正。旧別名 4 件（`Shirokanedai`・`Hikifune`・`Yokosuka`・`国际展示场`）と英語名重複（`加茂宮`・`大山`）を解消。`Kasumigaseki`/`霞关` の曖昧候補誘導、かな曖昧候補の路線名付与、括弧付き駅名ラベルの他 3 ツール再入力に対応。
  - `src/data/bus-routes.mjs` / `municipality-names.mjs` / `src/handlers/bus.mjs` / `bus-graph.mjs` / `nearby-format.mjs` / `ferry-ports.mjs` / `misc.mjs`: 台東区めぐりんの `'松が谷'`（32.9km ワープ）削除、`BUSSTOP_ROMAN_TO_JA` 4 件・自治体/バス誤認（あきる野市・ちぃばす・くにっこ・`TokyoCommunity`）修正、コミュニティバス異系統乗換のセグメント分割、`buildStationGeoMap` の非鉄道キー 11 件除外、`FERRY_PORT_MAP` 中国語 5 港と `JMA_AREA_MAP`（横浜・大さん橋 / 鳥取 / 島根）を追加。
- **多言語品質・ハンドラ整合・細部硬化**:
  - `detectLanguage` の簡体字対応強化（全日本語駅誤判定 0 件）、47 都道府県英中ラベルの天気エリア解決、`getWeather` 英語表記・全角数字半角化・`雨か雪` 翻訳、`getCommunityBusStopDisplayName` の辞書参照＆英語スペース、`CULTURAL_CATEGORY_NAMES` 4 種追加・旧豊洲注記更新、羽田空港避難所座標と `ZH_HAZARD_LABELS` 補完。
  - `getStationInfo` の `owl:sameAs`/路線/事業者追加、`getOperatorRoutes` の正規化＆バス/フェリー誘導、`getRunningStatus` の `odptBreaker` 保護と未知/未対応事業者の区別、`index.mjs` の `search_fare` TX 誤記修正と `resolveErrLang` 改善、`parseTestMode`・`searchFlight`・`searchBus` の `-test` 修正、RFC 6750 Bearer マスク、半角カナ・接尾辞・`ヴ`行対応、Markdown 表 `|` エスケープ＆複数行 `NO_DATA` 整形、2019 年即位特例祝日、`CLAUDE.md` の Node 20.3+ 同期。
- **回帰テスト**: `tests/v25849-regression.test.mjs` を新設（40/40 PASS）。

### v2.58.48（2026-12-28）— 全ツールキャンセル貫通・3言語統一・ブレーカー保護・運行状況短期キャッシュ

v2.58.47 基準の再精査で抽出した、キャンセル処理の貫通・3言語統一・サーキットブレーカー誤カウント防止・破損ZIP防御・運行状況短期キャッシュ・バス出力整形を一括反映しました。

- **共通キャンセル判定・3言語応答ヘルパー（`src/lib/common.mjs`）**: `isAbortError(error, signal)` と `cancelledResponse(userLang)`（ja/en/zh 統一文言・`isError: true`）を追加し、主要ハンドラ全体で再利用。
- **全ツールへの `AbortSignal` 貫通・キャンセル時ブレーカー保護**:
  - `src/handlers/station-info.mjs`: `getStationInfo`・`getOperatorRoutes(args, ctx)` へ `signal` 貫通。キャンセル時に内蔵フォールバックで `SUCCESS` に化けないよう修正し、内蔵フォールバック構築を `buildInternalOperatorFallback()` へ共通化。
  - `src/advice/weather.mjs`: `getWeatherAdvice()` に `options.signal` を追加してキャンセル時は `jmaBreaker.onFailure()` を回避。`getWeather()` 入口/catch も統一し、`placeToMunicipality()` に `zhJaName()`・`toJapaneseStationName()` フォールバックを追加（英語・中国語の自治体解決を改善）。
  - `src/handlers/fare.mjs` / `src/handlers/timetable.mjs` / `src/handlers/flight.mjs` / `src/handlers/nearby.mjs` / `src/handlers/search-route.mjs`: 入口/catch のキャンセル応答を `cancelledResponse(userLang)` に統一し、`search-route` / `flight` から `getWeatherAdvice()` への `signal` 貫通と `fare` の `resolveFareStations()` 即時中断を追加。
  - `src/handlers/ferry.mjs`: `fetchFerryData` / `fetchJmaTsunamiSafety` / `checkSevereWaterWeather` / `listFerryPorts` / `searchFerry` へ `signal` 貫通、キャンセル時のブレーカー失敗加算回避、エラー・ログ出力への `redactApiSecrets()` 適用。
  - `src/handlers/bus-fetch.mjs` / `src/handlers/bus.mjs`: 取得系関数で全滅かつキャンセル時は stale 返却・ブレーカー失敗加算をせず `AbortError` を再送出。乗り継ぎ・バス停検索の両モードでキャンセル応答を統一。
- **バス応答の3言語化・構造統一（`src/handlers/bus.mjs`）**: 乗り継ぎモード・`betterAlternativeBlock`・バス停検索モードのコミュニティバス `operator` / `municipality` を `getCommunityBusDisplayName` / `getMunicipalityDisplayName` で 3 言語化。バス停検索モードの `AMBIGUOUS_BUS_STOP` を `buildErrorResponse` 経由に統一。
- **運行状況短期キャッシュ・防御強化（`src/handlers/running-status.mjs`）**: `fetchJREast()` に `typeof html !== 'string'` 防御を追加し、`getRunningStatus()` に 60 秒 TTL の L1 メモリキャッシュ（`running_status_op:` プレフィックス、SQLite 非永続）を導入。
- **破損 ZIP ディスクキャッシュ防御（`src/lib/gtfs.mjs`）**: `readDiskCache()` に `isZipBuffer(buf)` 検証を追加し、破損・非 ZIP キャッシュは自動削除して再取得へフォールバック。
- **回帰テスト**: `tests/v25848-regression.test.mjs` を新設し、`tests/v25824-regression.test.mjs` の配線検査を `cancelledResponse(` 互換に更新。

### v2.58.47（2026-12-28）— 共通ユーティリティ統合・巨大ハンドラ責務分割・時刻表祝日/時刻/方面改良・README分割・並列テストランナー導入

保守性・テスト速度・時刻表の使い勝手・多言語ドキュメント構成を底上げするリファクタリングおよび機能改良を一括反映しました。

- **共通ユーティリティ統合**:
  - `src/lib/heap.mjs` を新設（汎用 `MinHeap`: `.size()` / `.length` 互換・比較関数引数対応）し、`bus.mjs`（`bus-graph.mjs` 経由）と `search-route.mjs`（`route-graph.mjs` 経由）の二重実装を解消。
  - `src/lib/gtfs-sqlite.mjs` の重複 `haversineMeters` を削除し、`src/lib/geo.mjs` の `haversineM` を再利用。
  - `src/lib/kana-romaji.mjs` を `Map` ベースの O(1) ルックアップへ変更し、`katakanaToHiragana` を `src/lib/kana.mjs` から再利用。撥音「ん」の `y` 行後続判定バグ（`しんゆりがおか` → `shin'yurigaoka`）を修正。
- **巨大ハンドラの責務分割（既存 export 100% 互換・循環依存なし）**:
  - `src/handlers/bus.mjs`（1,800 行 → 816 行）＋ `bus-fetch.mjs`（625 行）＋ `bus-graph.mjs`（370 行）（全 26 export 再エクスポート）。
  - `src/handlers/search-route.mjs`（1,727 行 → 707 行）＋ `route-graph.mjs`（711 行）＋ `route-format.mjs`（318 行）（全 24 export 再エクスポート）。
  - `src/handlers/nearby.mjs`（845 行 → 615 行）＋ `nearby-format.mjs`（234 行）（`dataSourceUnavailableError` 再エクスポート）。
- **時刻表の日本の祝日対応・`after` フィルタ・方面均等化**:
  - `src/lib/jp-holidays.mjs` を新設（固定祝日・ハッピーマンデー・春分/秋分の日・2020/2021 五輪特例・国民の休日・振替休日・年末年始 12/30〜1/3）。
  - `get_timetable` の入力スキーマ（`src/index.mjs`）に任意引数 `after`（`HH:MM`）を追加。
  - `src/handlers/timetable.mjs`: `resolveTimetableCalendar` の祝日・年末年始対応、`parseAfterMinutes`（00:00〜03:59 は深夜 24:00〜27:59 扱い、不正時刻は `INVALID_INPUT`）、`selectBalancedTimetable`（方面ラウンドロビン均等配分）、種別（通勤快速・通勤急行・準特急・快速急行・Fライナー等）と駅名ベース方面の多言語訳拡充、都営 GTFS フォールバック時にも `after` フィルタ・均等配分を適用。
- **README 言語別分割・数値同期**:
  - `README.md`（137,520 B → 52,174 B・760 行、日本語メイン）、`docs/README.en.md`（44,648 B・732 行）、`docs/README.zh.md`（43,508 B・731 行）へ分割。
  - 全 3 ファイルで `126路線・1,476駅`、Node.js `20.3+`（`node:sqlite` は `22.13+`）、最新プロジェクト構成ツリー、Issue #103 / #109 対応済み表記へ同期。
- **並列テストランナー導入・`scripts/` 整理・回帰テスト追加**:
  - `scripts/run-offline-tests.mjs` を新設し、`tests/*.test.mjs` を自動収集して並列実行（既定 `min(CPU数, 6)`、`--concurrency=N` / `TOKYO_TRANSIT_TEST_CONCURRENCY` 対応）。
  - `package.json` の `test` と `.github/workflows/ci.yml` の `offline regression tests` を `npm test` に統一し、`tests/ci-test-parity.test.mjs` / `tests/v25812-regression.test.mjs` を更新。
  - 未参照スクリプト 51 本を `scripts/archive/` に退避し（直下は参照済み 30 本）、`scripts/README.md` を作成。
  - `tests/remaining-tasks.test.mjs` を追加。

検証: `npm run build`（57 ファイル OK）／`npm test`（オフライン 38/38 PASS・約 7.3 秒・並列度 6）／データ整合性ゲート 5/5 PASS／徒歩連絡テスト PASS／車両優先モックプローブ PASS。

### v2.58.46（2026-12-28）— 全体精査に基づくバグ修正・安全性強化・SQLite 活用・起動軽量化

コードベース全体（`src/` 全モジュール・`tests/`・`scripts/`・データ辞書・ドキュメント）の精査で抽出した不具合修正・安全判定強化・SQLite キャッシュ/索引改善・起動メモリ削減・テスト/配布整備を一括反映しました。

- **サーキットブレーカー `HALF-OPEN` 排他修正**: `weather.mjs`（`skipBreakerCheck` 未指定時のキャッシュヒット解放漏れ）、`ferry.mjs` / `station-info.mjs`（他リクエストの探査枠横取り解放）、`bus.mjs`（`fetchStationGeo` 成否報告漏れ・並列取得時の社数ぶん多重カウント解消・標柱時刻表キャッシュヒット解放）、`timetable.mjs`（`getTimetableRailways` 成功通知・`finally` 解放）。
- **安全判定・パース堅牢化**: `earthquake.mjs`（英語/中国語/「駅」付き避難所解決、不正 GeoJSON の 0 件キャッシュ汚染防止、座標検証、中国語ハザードラベル、`...context` による安全フィールド上書き防止）、`weather.mjs`（「台風一過」誤報除外、多言語一次細分区域/自治体解決、`#137` 離島誤解決防止）、`gtfs-realtime.mjs`（`active_period` / `is_deleted` / `ja-JP` / 解除文 / `effect` enum / `end` 境界チェック・`wireType` 検証）、`csv.mjs`（UTF-8 BOM 除去）、`time.mjs`（`HH:MM:SS`・分範囲検証）、`geo.mjs`（クランプ）。
- **ハンドラ群バグ修正**:
  - `bus.mjs`: 同一系統（`patternId`）の連続通常バスホップ結合（乗車区間のみノンステップ判定）、`fetchStationGeo` 二重発火・`withTimeout` タイマーリーク解消、`signal` 伝播と GTFS Worker 異常終了/タイムアウト/キャンセル対応、中国語候補フィルタの漢字保持、500m 以上離れた別事業者の同名バス停保持。
  - `search-route.mjs`: `buildDisplayText` への `landmark_info`・`degraded_mode`・`route_operational: false`・`destination_bike_share.stations`・距離単位 `m` 補完、GBFS `statuses` 名前空間分離＋`station_information.json` 1 時間 TTL キャッシュ。
  - `station-info.mjs`: `getOperatorRoutes('Toei')` が `toden` に奪われる照合順修正、OPEN/catch フォールバックの `railwayId` 尊重。
  - `ferry.mjs` / `nearby.mjs` / `flight.mjs` / `running-status.mjs` / `timetable.mjs`: 空正規化港名ガード・`zh` 同字港名 `headsign` 保持・`jmaBreaker` 適用・`search_radius_m` 最大値算出・`gtfs-sqlite` 近傍バス停統合・`flight.mjs` キャッシュキーの API キー除外・`odptBreaker` 適用・AviationStack 成功時のエラークリア・中国語事業者エイリアス・解除/否定表現判定・`getRailwayNameMap` in-flight 共有・`timetable.mjs` の `railway` フィルタ時都営 GTFS フォールバック。
- **SQLite キャッシュ/GTFS・多言語・データ最適化**: `kv-cache-sqlite.mjs` の `'running-status:railwayNameMap'` 永続化修正・読取例外時の誤削除防止、`sqlite-store.mjs` の検証スクリプト `:memory:` 分離、`gtfs-sqlite.mjs` / `toei-gtfs-timetable.mjs` の毎日運行便・`calendar_dates.txt` のみ・`H:MM:SS` 対応と共通化・prepared statement キャッシュ・初回 `sweepExpiredFeeds()`。`markdown.mjs` / `lang.mjs` / `kana.mjs` / `json-safe.mjs` / `common.mjs` 修正。`prefecture-bounds.mjs` を JSON 分離＋遅延ロード＋bbox 枝刈り化（起動 RSS **107.2MB → 92.3MB**）。`src/data/` 同一オブジェクト内重複キー **39 件** を除去。
- **配布・テスト・ドキュメント**: `src/index.mjs` の shebang と `pathToFileURL` + `realpathSync` 直接実行判定、`package.json` の `engines: ">=20.3.0"`・`files`・`scripts/check-syntax.mjs`（全 50 ファイル検査）導入、`npm test` のオフライン純化（`probe-all-lang.mjs` 分離）、`dotenv` の `quiet: true`、`SKILL.md` 更新履歴の `CHANGELOG.md` 分離（**88KB → 18KB**）、`tests/audit-fixes.test.mjs`（18 件）追加と `tests/ci-test-parity.test.mjs` の実ファイル突合強化。

検証: `npm run build`（50 ファイル OK）／`npm test`（オフライン 37/37 PASS）／データゲート 5/5 PASS／徒歩連絡テスト PASS／起動 RSS 107.2MB → 92.3MB・HeapUsed 43.5MB → 36.8MB・`SKILL.md` 88,107B → 18,261B。

### v2.58.45（2026-12-28）— node:sqlite による L1/L2 永続キャッシュと Worker 索引化 GTFS ストア

外部 npm 依存を増やさず Node.js 標準の `node:sqlite`（Node.js 22.13+ で自動有効）を使い、`.cache/` 配下に 2 つの永続ストアを追加した（静的マスターデータと `package-lock.json` の依存は変更なし）。Node 18/20・書込不能 FS・`TOKYO_TRANSIT_SQLITE_CACHE=off` では従来のインメモリ＋`.cache/gtfs/*.zip` へ自動フォールバックする。

- **L1/L2 永続 KV キャッシュ（`.cache/transit-cache.sqlite`）**: 準静的データ（運賃・駅ローマ字辞書・時刻表・バス系統/標柱時刻表・停留所/駅座標・フェリー GTFS・GSI 避難所・気象庁天気・路線名マップ）をホワイトリスト方式で永続化。`fetched_at` / `expires_at` / `stale_until` を分離し、通信障害・ブレーカー OPEN 時は `cache.getStale()` で最終正常スナップショット（最大 7 日）へ縮退。リアルタイム系（`bike_share` / `flight_data` / `jma_tsunami`）、短 TTL の `bus_data`（< 60s）、未登録キー（ユーザー座標等）は非永続化。`maxBytes`（既定 64MB）超過時は `fetched_at` が古い順に自動逐出＋`PRAGMA incremental_vacuum(64)`。`SyncedCacheMap extends Map` で `cache._store` の Map 互換を維持しつつ L1 逐出時も L2 を保持。
- **Worker 索引化 GTFS ストア（`.cache/gtfs-index.sqlite`）**: `gtfs-bus-worker.mjs` のワーカースレッド上で ZIP 解凍・全途中停留所（`routeStops`）抽出・SQLite 原子更新（`BEGIN IMMEDIATE … COMMIT`）まで完結。3 文字以上は FTS5 `trigram`、1〜2 文字は `LIKE` 前方一致優先。`searchStops` / `getRoutesForStop` / `findNearbyStops` を提供し、`fetchAllBuses` は SQLite ヒット時に ZIP 取得・Worker 起動を省略、TTL 切れ時も SHA-256 一致なら再パースせず延長。`toei-gtfs-timetable.mjs` は SQLite クエリ＋SHA-256 タッチ＋stale フォールバックへ移行。
- **安全設計**: `sqlite-store.mjs` で `node:sqlite` を動的ロード（`DatabaseSync` / `Database` 両対応）、WAL・`busy_timeout=5000`・破損時自動再生成・`user_version` スキーマ管理。リーフモジュールは `console.log` を呼ばず MCP stdio の stdout 純度を維持。テスト実行時は `:memory:` に分離。
- テスト: `tests/sqlite-cache.test.mjs`（16 件）・`tests/gtfs-sqlite.test.mjs`（12 件）を追加し、`package.json` / CI の双方に登録。CI は Node 20/22 のマトリクスに拡張。
- 検証: offline 36 本 PASS／データゲート 5 本 PASS／`TOKYO_TRANSIT_SQLITE_CACHE=off` で 3 本 PASS／実 ODPT キーで `probe-all-lang` 35/35 PASS。実測: `fetchAllBuses` 初回 7.6s → SQLite ヒット 0.37s、GTFS 索引 7 フィード 17.7MB、都営時刻表 577ms → 48ms、SQLite 経路と従来ビルダーの出力が全組み合わせで一致。

### v2.58.44（2026-12-23）— v2.58.43 回帰テストの mtime 境界判定を FS 時刻精度非依存へ

`tests/v25843-regression.test.mjs` の S-10（TTL ちょうどのファイルは残る）が、mtime の秒・小数部下位で older に丸まる環境（CI の ext4）で FAIL したため、判定を 1 秒マージン（`now - TTL + 1000`）に変更した。製品コード（`sweepExpiredDiskCache` の `<=` 判定）は v2.58.43 から変更なし。

### v2.58.43（2026-12-23）— GTFS ディスクキャッシュの期限切れ掃除

`src/lib/gtfs.mjs` の `.cache/gtfs` ディスクキャッシュは参照されたキーの期限切れしか削除せず、二度と参照されないキー（日付フォールバック `url|YYYYMMDD`）の zip は TTL を過ぎても残っていた（実測: 2026-12-23 時点で 8 件 29MB が TTL 1 時間を 5 日超過）。`sweepExpiredDiskCache()` を追加し、起動時と書き込み後に期限切れの `.zip` と書きかけの `.tmp` を削除する（他のプロセスとの競合・未作成ディレクトリは無視）。回帰テスト `tests/v25843-regression.test.mjs` を追加。

### v2.58.42（2026-12-23）— 依存更新（監査 0 件）と低リスク修正・MCP 定義の同期

`npm audit` 12 件（critical 2 / high 5 / moderate 5）を 0 件に解消。回帰テスト `tests/v25842-regression.test.mjs`（19 件・外部 API 不要）を追加。

- **依存更新**: `@modelcontextprotocol/sdk` 1.30.0 → 1.32.3、`axios` 1.20.0 → 1.23.0、`zod` 3.25.76 → 4.6.7、推移的依存（cross-spawn / proxy-addr / follow-redirects / body-parser / hono / @hono/node-server / fast-uri / ip-address / qs）も `npm audit fix` で更新し `npm audit` 0 件。README（日英中）の依存版・監査表記を更新。
- **zod v4 対応**: `inputSchema` を `z.object(...).strict()` に変更して `additionalProperties: false` を JSON Schema に明示。`outputSchema` の passthrough は `additionalProperties: {}` になるため既存テストを意味的に等価な形へ更新。
- **天気**: `pickMaxTemp` はデータ無しを `null`、0℃ を `0` として区別。`zhJaName` は簡体字「站」接尾辞（涩谷站・横滨站）も除去。
- **かな検索**: カタカナ「エキ」系接尾辞（シブヤエキ）に対応。
- **フェリー**: `-test 台風` 等の疑似障害モードは外部 API（JMA 津波・海上天気）に依存せず決定的に応答（オフラインで `MARITIME_SAFETY_UNKNOWN` に化けていた問題を解消）。
- **GTFS**: `fetchGtfsZipBuffer` が `AbortSignal` を受け取り HTTP まで貫通。GTFS-RT デコーダは varint 長・長さ超過・固定長途中終端を例外にして境界検査を追加。
- **性能**: `reverseStationName` の無制限 Map キャッシュを撤去。`translateTrainInfoDetail` の辞書・合成 RegExp を言語ごとに 1 回だけ構築して再利用。
- **MCP 定義**: 静的データのみの `list_transit_operators` / `list_community_buses` は `openWorldHint: false`。`search_fare` の説明を実対応 7 社に、`list_transit_operators` の説明に「バス」を追記。
- **多言語・文言**: `get_timetable` の中国語 0 件メッセージに ODPT 対象路線の説明を追加。`find_nearby_stops` のヘルメット表記を現行法（努力義務）に修正。

### v2.58.41（2026-12-23）— 検索精度・ハンドラ堅牢化（運行状況・事業者路線・フライト・駅読み辞書）

実測監査で確定した中位 4 件と実データ誤り 7 駅を修正。回帰テスト `tests/v25841-regression.test.mjs`（22 件・外部 API 不要）を追加。

- **運行状況の遅延分類**: `classifyStatus` は「一部」を含む遅延だけを partial とし、単純な遅延・遅れ・ダイヤ乱れは delay に分類（delay が到達不能な死んだコードだった）。`tests/running-status.test.mjs` の期待値も更新。
- **事業者別路線一覧**: `getOperatorRoutes` は単一路線事業者（都電荒川線・日暮里・舎人ライナー等）に都営地下鉄 4 線を混入させない。BOM 付き / text/plain の JSON を `parseJsonResponse` で復号。ODPT ブレーカー OPEN 時は内蔵グラフで縮退応答。
- **フライト検索**: 応答に `detected_language` を付与し、便名のみ指定時の表示（便名: / Flight: / 航班:）を応答言語へ。AviationStack 再試行で制限パラメータを外した結果は `airline_iata` / `flight_status` で再フィルタしてからキャッシュ。
- **駅読み・英名辞書**: 中山=なかやま / 黒川=くろかわ / 白山=はくさん、能見台=Nokendai / 大田郷=Otago / 谷村町=Yamuramachi / 新田（東武伊勢崎線）=Shinden（ja.wikipedia 記事冒頭で照合）。

### v2.58.40（2026-12-23）— 安全・復旧系の修正（避難場所・サーキットブレーカー・キャッシュ汚染・表示欠落）

実測監査（hermes-freeagent-bind による 3 モデル査読込み）で確定した重大・中位 9 件を修正。回帰テスト `tests/v25840-regression.test.mjs`（27 件・外部 API 不要）を追加。

- **地震・津波の緊急避難場所**: `getGroundEmergencyShelters` が `STATION_COORDS_EXTRA` を参照するよう統合。竹芝・新橋・大手町・羽田空港等 14 地点で常に `null` だった避難場所候補が返るようになった。`search_ferry` の津波時応答は港名を正規化してから渡す。
- **jmaBreaker の HALF-OPEN 二重取得**: `getWeatherAdvice` に `skipBreakerCheck` を追加し、`get_weather` / `search_route` の入口で探査枠を取得済みなら再取得しない。クールダウン明けに HTTP 0 回で失敗し自動復旧できなかった問題を解消（キャッシュ命中時は探査枠を解放）。
- **odptBreaker の OPEN 破壊・無視**: `searchBus` は ODPT 未試行（ハードコードのみ）の結果で `onSuccess()` を呼ばず、劣化スナップショットを通常 TTL（10 分）で保存しない（5 秒のみ）。標柱時刻表の取得も OPEN 中は行わない。`fetchFerryData` は OPEN 中に実 GTFS ソースをスキップする（従来はログのみで HTTP 4 回発火）。
- **getTimetable の探査枠リーク**: 対象外路線・キャッシュ命中の早期 return で `releaseHalfOpenProbe()` を呼ぶ。
- **search_route 本文のコミュニティバス接続**: `buildDisplayText` が配列を単一オブジェクトとして読み、本文から全件欠落していた問題を修正。
- **ランドマーク乗っ取り**: `normalizeStationName` は `LANDMARK_LOOKUP` 登録名を別駅へ書き換えない。`Yanaka`（谷中）が栃木県の「家中」へ、`Yomiuriland` が「読売ランド前」へ解決される問題を解消（6 ランドマーク）。
- **自転車データの空キャッシュ**: キャンセル中断時・全ネットワーク失敗時の `{sources:[]}` を 30 秒キャッシュしない。
- **runTool のタイマー解放**: 進捗タイマーと abort リスナーを `finally` で解放（ハンドラ例外時の 5 秒タイマー残留を解消）。
- **フェリー表示**: 実 GTFS（東海汽船・東京クルーズ）のデータソースを en/zh で `(hardcoded)` と誤表示しない。
### v2.58.39（2026-12-18）— 14 件の不具合修正（経路・バス・天気・フェリー・フライト・時刻表・駅情報・運賃）

- **経路検索（#135・#138）**: `station-names-zh-old.mjs` の誤別名（`テレコムセンター→東京ビッグサイト`、`新宿西口→新宿`）を解除し、`normalizeStationName` で `STATION_TO_LINES` の正式駅名を優先保護。`buildRouteSegments` / `computeRoutes` で同一駅乗換エッジを乗車駅数から除外し、乗車駅数・推定所要時間・`path` の重複を解消（例: 外苑前→乃木坂 1乗換・2駅・9分）。
- **バス・コミュニティバス（#136・#140）**: `buildSegmentsFromPath` の鉄道・コミュニティバス区間末尾インデックス（`i = end + 1` → `i = end`）を修正し、後続の最終バス区間・乗換区間が欠落する不具合を解消。コミュニティバスグラフで一方向循環路線（明示 `oneWay` または始点===終点の環状定義）の逆向きエッジ追加を止め、北めぐりん等の逆走案内を防止（往復運行は双方向維持）。
- **天気予報（#137・#139）**: `JMA_AREA_MAP` に `伊豆大島`・`小笠原`・`小笠原諸島` を補完、`placeToSubarea` で駅サフィックス付き入力に島嶼細分区域を当てないよう修正（`大島駅` / `Ojima` → 東京地方・江東区、`伊豆大島` → 伊豆諸島北部、`大島` 単独は離島維持＋区別案内）。`isTokyoAreaName` で英語逆引き後の `jaName` も座標照合し、都内英語駅名（645駅）の `INVALID_INPUT` を解消。
- **水上バス・フェリー（#127・#134）**: `filterTripsByPortOrder` で同一便の `stop_sequence` 数値順（出発港→到着港、循環再訪対応）を満たす便だけを採用し、逆方向・片港便の混入を防止（該当 0 件は `NO_DATA`）。通常入力の同一港判定を気象庁照会より前に移し、オフライン回帰テストが気象庁通信可否に依存せず `INVALID_INPUT` で安定通過するよう修正（異港の津波・荒天安全ゲートは維持）。
- **フライト・時刻表・駅情報・運賃（#128・#129・#130・#131・#132・#133）**:
  - `search_flight`（#128）: 空港と便名の併記時に両条件を ODPT/AviationStack クエリへ含め、`filterFlightsByAirport` で別空港便・別空港アクセス経路の混入を防止。
  - `get_timetable` / 都営GTFS（#129・#131・#133）: `date` の実在日検証を外部通信前に追加（`2026-02-29` 等は 0 通信 `INVALID_INPUT`）。`matchTimetableRailwayIds` で `ODPT_RAILWAY_NAME_MAP`（日英中）と 2 段別名を完全一致優先で解決し、出力路線名の再入力と支線/本線分離を両立。都営GTFS フォールバックで `calendar.txt`・`calendar_dates.txt` による有効 `service_id` 絞り込みを実装。
  - `get_station_info`（#130）: `NON_RAIL_OPERATORS`（AGT・モノレール・路面電車）を ODPT 問い合わせへ反映し、バス/フェリー/未知事業者は明示エラー、内蔵グラフフォールバック時も指定事業者の路線だけに絞り込み。
  - `search_fare`（#132）: `HALF-OPEN` 探査枠の二重取得を解消し、復旧確認通信を実行して成否で状態を更新、キャッシュ命中時も確認中フラグを `releaseHalfOpenProbe()` で解放。
- 追加テスト: `tests/v25839-regression.test.mjs`（#127〜#140 全14件・完全オフライン決定的）を `package.json` と CI に追加。

### v2.58.38（2026-12-14）— search_flight の日付・航空会社・遅延の扱いを修正

- `flight_date` が検索条件に効いていなかった（#123）。ODPT のリアルタイム発着は当日分しか返さないため、当日以外の指定では ODPT を呼ばず AviationStack の日付指定に回す。AviationStack 側も、無料プランが `flight_date` を無視して返す他日の便を `filterFlightsByDate` で除外する（日付を持たない応答も採用しない）。応答に `flight_date_requested` / `flight_date_applied` / `data_source` を追加し、当日の便を別日の結果として返さないことを明示。
- 航空会社 IATA コード（NH/JL）をそのまま `odpt.Operator:` に連結して 0 件になっていた（#124）。`ODPT_AIRLINE_IATA_MAP` で ANA/JAL へ変換し、未対応コードでは絞り込みを黙って解除せず、ODPT が ANA(NH)・JAL(JL) のみ扱う旨を留意メモに出す。
- 遅延計算が 12 時間超の差で片側に決め打ちしていた（#125）。`flightDelayDetail` で日付付き ISO は厳密計算、時刻のみは通常解釈＋`ambiguous`＋候補（`delay_candidates_minutes`）を返す。例: 予定 00:05・実績 23:55 は 1,430 分遅延ではなく 10 分早着（同日 1,430 分遅延の可能性は候補として保存）。
- `tests/json-api-hardening.test.mjs` が CI で実行されていなかった（#126）。CI に追加し、`tests/ci-test-parity.test.mjs` で `package.json` の `test` と CI の列挙を両方向に突き合わせる（新テストの追加漏れを CI で止める）。
- 追加テスト: `tests/v25838-regression.test.mjs`（日付 8 件・航空会社 10 件・遅延 14 件ほか計 40 assert）。

### v2.58.37（2026-12-08）— JSON 処理の堅牢化と API 呼び出し障壁の解消

- `src/lib/json-safe.mjs` を新設し、`jsonResponse()` で `NaN` / `Infinity`・孤立サロゲート・`BigInt`・循環参照を安全に正規化（非オブジェクト応答も `outputSchema` 適合化）。`parseJsonResponse()` で BOM 付き / `text/plain` JSON 応答のサイレント空化を全ハンドラで解消。
- `fare` / `station-info` / `timetable` / `running-status` / `search-route` / `bus` の素の ODPT `axios.get` を `retryOnRateLimit`（`withOdptSlot` 経由）へ統一し、429 バーストによる失敗を抑止。`withOdptSlot` の `AbortSignal` 対応、`Retry-After` 大文字・`0` 秒対応、`DEFAULT_HTTP_HEADERS` 付与、API キーマスク（`redactApiSecrets`）、`ETIMEDOUT` / `AbortError` の `API_TIMEOUT` 分類を追加。

### v2.58.36（2026-12-07）— package-lock.json の版ずれを修正し、版表記の同期をテストで固定

- `package-lock.json` のルート `version` / `packages[""].version` が **v2.57.1 のまま**残っていた（`package.json` は 2.58.35）。`npm install` は lock を書き換えるため、clone 直後に作業ツリーが汚れて見える原因でもあった。今回の版で 2.58.36 に同期。
- `tests/tools-list.test.mjs` に版表記の一致検証を追加: `package.json` / `package-lock.json` の 2 か所 / `client.getServerVersion().version` の **4 値が同一**であることを assert する（lock だけ取り残す事故を CI で止める）。
- 検証: `npm run build` / オフライン回帰テスト 26 本すべて exit 0 / 整合検査 5 本 exit 0 / `node scripts/probe-all-lang.mjs` 35 ケース PASS 35・FAIL 0。

### v2.58.35（2026-12-01）— 層別実測監査に基づく 13 件の不具合修正・多言語整合改善

- **曖昧駅ラベル再入力の en/zh 破綻修正**: 括弧形式をスペース分割より先に評価し、日英中の駅名逆引き・路線名ヒント照合に統一（ja 15/15・en 15/15・zh 15/15 全件再入力可能）。
- **`find_nearby_stops` 半径フィルタ＆入力ガード**: シェアサイクル・水上バス/フェリーを確定した実効半径（`bike_radius_m` / `ferry_radius_m`）で絞り込むよう修正。`lat`/`lon` の `null`/空文字を `INVALID_INPUT` とし、`radius_m`/`limit` の `null` は既定値にフォールバック。
- **レート制限・エラー処理・GTFS-RT・気象の不具合修正**: `withOdptSlot` の 120ms 最小間隔を予約先取り方式にして並列レースを解消。`handleApiError` の 429 文言 3 言語化・`null` ガード・`isRateLimitError` の単語境界判定。`alertsToRunningLines` で汎用見出し時も `description` から運行ステータスを判定。`pickMaxTemp` で負気温＋空文字が 0℃ になるバグを修正。
- **Markdown・多言語・事業者ラベルの整合**: `toMarkdown` の見出し/打ち切り注記を ja/en/zh 化、テーブル URL 内の `|` を `%7C` エスケープ、`NO_DATA` メッセージ重複を抑止。`list_transit_operators` の鉄道 22 社 `label` を 3 言語表示名（`RAIL_OPERATOR_LABELS`）に統一。`detectLanguage` の日本語常用熟語（到着・過去・附近・如何等）誤判定、`kana.mjs` の typo、`time.mjs` の境界値、`tests/language-detection.test.mjs` のループ入れ子バグを修正。
- **検証**: `tests/v25835-regression.test.mjs`（オフライン決定的）を追加し、`npm test` と CI（`.github/workflows/ci.yml`）に登録。

### v2.58.34（2026-12-01）— アドバイス出力を「LLM 向けの留意メモ」に統一

- 応答本文が要約式 Markdown になり、LLM が content を読んで回答を組む前提に変わったため、
  `ai_transit_advice` を利用者向けの会話文（旧: 機械ヘッダー + 呼びかけ調 + 絵文字）から
  **LLM 向けの留意メモ**へ変更した。ja/zh は `【留意】`、en は `[Note]` で始まる簡潔な 1 行（体言止め・指示形）。
- `src/data/misc.mjs` の `MULTILINGUAL_ADVICE` 20 種 × 3 言語 = 60 文を書き換え
  （安全要素: 避難・運転見合わせ・振替輸送・代替ルートはすべて保持）。
- `search_route` のツール説明に【留意の扱い/NOTE HANDLING】を追加: 留意行はそのまま貼らず、
  内容を踏まえて回答に織り込む（安全・危険・代替手段の指示は省略しない）。`ai_transit_advice` は
  「原文のまま表示」対象の列挙から外した。
- 検証: `tests/v25834-regression.test.mjs`（6 ブロック）を追加 — 全 60 文の見出し・語調・長さ、
  Markdown での独立ブロック配置、JSON ブロックからの除外、`buildDisplayText` の表示順、
  ツール説明文、src/scripts/tests に旧文言・絵文字が残らないこと。npm test と CI にも追加。

### v2.58.33（2026-11-24）— 応答本文を Markdown 化し、JSON は 2 ブロック目／`structuredContent` に維持

- 14 ツールのうち 12 ツールは `content` に整形なしの JSON 文字列だけを返していた（`search_route` と
  `find_nearby_stops` のみ `displayText` の整形テキストあり）。LLM・人間が長い JSON を読み直す必要があり、
  表構造（事業者一覧・駅一覧・運賃）が読み取りづらかった。
- `src/lib/markdown.mjs`（汎用レンダラ）を追加し、`jsonResponse` の `content` を
  **1 ブロック目 = Markdown / 2 ブロック目 = JSON** の 2 段構成にした（`TOKYO_TRANSIT_TEXT_FORMAT`
  で `both`（既定）/ `markdown` / `json` を切替）。
  - 平坦なオブジェクト配列 → 表、入れ子を含む配列 → 小見出し＋表、入れ子オブジェクト → 小見出し。
  - 表は必ず行頭に出す（リスト内インデントだと Markdown としてレンダリングされない）。
  - URL は `<url>`、欠損は `—`、長い配列は 100 行で打ち切って件数を明示（全件は `structuredContent`）。
- `ai_transit_advice` は Markdown ブロックに**原文のまま**置き、JSON ブロックからは従来どおり除外する
  （#94 / #122 の安全要件とプローブ互換を維持）。`displayText` 指定ツールは従来どおり単一テキストのまま。
- 実測（v2.58.33, 2026-11-24）: `list_transit_operators`（ferry 2件）Markdown 439 / JSON 609 文字、
  `get_operator_routes`（ゆりかもめ16駅）Markdown 571 / JSON 1,432、
  `search_fare`（東京→新宿）Markdown 320 / JSON 385、`get_station_info`（新宿11件）Markdown 1,164。
- 検証: `tests/v25833-regression.test.mjs`（26 アサーション）を追加 — 表の非インデント・値の完全一致
  （JSON ブロック = payload）・`ai_transit_advice` の扱い・`isError` 維持・行数上限と `structuredContent` の全件保持・
  `TOKYO_TRANSIT_TEXT_FORMAT` の3値・実ツール（`list_transit_operators`）の2ブロック出力。
  offline 回帰 24 本すべて exit=0、`scripts/probe-all-lang.mjs` 35/35 PASS。

### v2.58.32（2026-11-19）— 曖昧駅の候補表示ラベルをそのまま再入力可能に修正

- 路線健全性チェック（126路線×隣接1区間）で発見: search_route が同名別駅（両国・小川町・霞ヶ関ほか7駅）で
  表示する候補ラベル「両国（JR総武線）」はグラフの実キーでなく、再入力すると STATION_NOT_FOUND、
  基本名を再入力すると再び候補提示に戻る袋小路だった（15候補ラベル中7ラベルが再入力不能・実測）。
- resolveStation が「駅名（路線名）」括弧形式（全角・半角括弧両方）を路線ヒントとして解決するようにした。
  実キー（両国（大江戸線）など括弧付き正式キー）は従来どおり完全一致が優先され、挙動不変。
- ついでに発見した潜在バグを修正: 路線ヒント「東京メトロ」は normalizeLineHint で空文字列になり、
  `X.includes('')` が常に真となるため全候補に誤マッチしていた（実測: 霞ヶ関 東京メトロ）。
  正規化後が空の比較を行わないガードをスペース形式・括弧形式の両方に入れた。
- 霞ケ関/霞ヶ関（ケ/ヶ U+30B1/U+30F6）の表記揺れにも対応（括弧形式の基本名で入れ替えを試す）。
- 検証: tests/v25832-regression.test.mjs（19アサーション）— 7曖昧駅15候補ラベル全件の再入力可能性、
  従来挙動の不変性（基本名は候補提示・実キーは直接解決）、search_route のエンドツーエンド
  （案内ラベルをそのまま再入力 → 1区間の経路が見つかる）を検証。

### v2.58.31（2026-11-19）— find_nearby_stops にシェアサイクル・水上バス/フェリー港を追加

- `type` を5値に拡張: `station` / `busstop` / **`bike`** / **`ferry`** / `all`（既定 all は全種別を同時返す）。
- シェアサイクル: GBFS（docomo-cycle-tokyo + HELLOCYCLING・CC BY 4.0）から貸出可能（is_renting かつ台数>0）なポートだけを距離順で返す。貸出可能台数・返却空枠つき。fetchBikeShareData の既存キャッシュを再利用。
- 水上バス・フェリー: フェリーGTFS の stop 座標から最寄り乗り場を計算。水上バス（東京クルーズ6港）とフェリー（東海汽船ほか）を kind で分離し、節を分けて表示。座標なしのハードコード代替港は対象外。fetchFerryData の既存キャッシュを再利用。
- 障害時の縮退: 駅は内蔵座標で縮退応答（従来どおり）。シェアサイクル/港が取得不能のときは単一 type 指定なら `DATA_UNAVAILABLE`（ERROR）、type=all なら他種別を返しつつ ⚠️ 注記で明示（副次データソースの失敗で全体を失敗させない）。
- 要約行を一般化: 全種別が同半径なら一行形式、異なれば種別ごとに実効半径を併記（例: 「駅2件（半径1km内）・水上バス1件（半径5km内）」）。
- 検証: tests/nearby-stops.test.mjs を87アサーションに拡張（bike の貸出可否フィルタ・拡大ラダー・kind 分離・3種別の縮退を決定的に検証）。probe-all-lang に実データ2ケース追加（渋谷で最寄り docomo ポート、浅草で水上バス浅草乗り場を確認）。

### v2.58.30（2026-11-19）— 位置情報から最寄りの駅・バス停を検索する `find_nearby_stops` を追加（#121）

- 新ツール `find_nearby_stops`（14個目）: 緯度経度から半径内の駅・バス停を距離順で返す。要約行（件数）・距離・徒歩換算（80m/分）・乗り入れ路線（駅）・事業者と系統数（バス停）・Google Maps リンクを各項目に付ける。
- 0件時は 1km→2km→5km に段階的に自動拡大し、拡大した旨を応答に明示する（海上・対応エリア外は NO_DATA）。
- ODPT 障害時: 駅は内蔵座標辞書（STATION_COORDS + EXTRA・1,487駅）で縮退応答し `station_source: internal` で明示。バス停は `DATA_UNAVAILABLE`（type=busstop）または注記付き（type=all）で「現在取得できません」を明示。
- `fetchBusStopGeo` に停留所ごとのポール数・系統数（odpt:busroutePattern のユニーク数）・公式英語名（title.en）・読み（odpt:kana）を追加（既存消費者は lat/lon/operator のみ読むため後方互換）。英語名の長音記号は NFD で ASCII へ折りたたみ、title.en が無い停留所は読みを自前ローマ字化（kana-romaji）。
- プライバシー: 入力座標はリクエスト処理以外に使わない。キャッシュ書き込み・ログ出力なし（回帰テストでキャッシュキー不変を検証）。
- 検証: `tests/nearby-stops.test.mjs`（58アサーション・注入 fixture で完全決定的）+ `scripts/probe-all-lang.mjs` に4ケース追加（白鬚橋付近 35.731,139.8148 の実データで最寄りバス停が水神前になることを確認）。

### v2.58.29（2026-11-14）— 残りを人手キュレーション用 CSV に切り出し（404 → 408 件 / 81.9%）

- 路線名つき駅名の停留所（大江戸線蔵前駅→Kuramae Station、京成町屋駅→Machiya Station、上野駅入谷口→Ueno Station Iriya Exit、北赤羽駅浮間口→Kita-Akabane Station Ukima Exit）を駅辞書から生成（+4 件）。
- 残り 90 件は **`docs/bus-en-todo.csv`（ja,en,zh,municipality,bus,official_url）** に書き出し、`npm run bus:en:import` で取り込む方式にした。自治体の公式サイトを見て en/zh を記入するだけで反映される（空欄行は無視、ASCII 以外は拒否）。
- 自治体サイトは日本語のみ（台東区めぐりんのページを実測確認）、ODPT・Wikipedia にも当該停留所が無いため、機械で埋めると誤りになる。

### v2.58.28（2026-11-14）— ODPT の公式英語名でバス停を補完（388 → 404 件 / 81.1%）

- **ODPT `odpt:BusstopPole` に公式の英語名と読みがある**ことを発見（`title.en`＝"Nitemmon (Nitemmon Gate)"、`odpt:kana`＝にてんもん）。Wikipedia に記事が無い停留所の正解はここにあった。`scripts/fill-bus-en-odpt.mjs`（`npm run bus:en:odpt`）を追加し +16 件。
- 事業者は BUS_OPERATORS + KeioBus / NishiTokyoBus / OdakyuBus / TokyuBus / SotetsuBus の計 6,696 停留所を索引化。
- ODPT の英語名は長音記号付き（Ōmon / Kōkō）なので **NFD で ASCII に正規化**。
- `odpt:kana` からのローマ字は語間が崩れるため、第四小学校前→Daiyon Elementary School-mae、市立病院入口→Shiritsu Hospital Entrance、キヤノン本社通用門前→Canon HQ Main Gate は手修正。
- 残り 94 件はコミュニティバス独自の停留所（台東区めぐりん・荒川区・あきる野・国立・小金井など）で ODPT にも Wikipedia にも存在しない。

### v2.58.27（2026-11-14）— バス停の英語表記 376 → 388 件（77.9%）

- 「地名 (自治体)」の形で町名記事を引く方式（`fill-bus-en-search.mjs`、`--no-search` で検索 API を回避）を実装し +12 件。清川一丁目→Kiyokawa 1-chome、竜泉三丁目→Ryusen 3-chome、堀ノ内三丁目→Horinouchi 3-chome など。
- 2 つの取りこぼしを修正: (1) `extracts`（explaintext）は太字マークアップが落ちるので `'''` を任意扱いにする (2) 前方一致は「記事名が地名で始まる」方向のみ許可（逆方向を許すと「橋場老人福祉館西」に「橋場」の読みを当てて字が落ちる）。
- 語中の `ou` は形態素境界を壊す（ほりのうち→horinochi）ため、`simplify(s, {ouAtEndOnly:true})` を追加して語末だけ縮約。
- 機械生成で語間が崩れる 2 件（一葉記念館入口・鳥越神社前）は OVERRIDE で手修正。
- 残り 110 件は町名記事自体がない／施設名で読みの出典がないもの。日本語のまま。

### v2.58.26（2026-11-14）— バス停名の検索ベース解決ツール（データは据え置き）

- `scripts/fill-bus-en-search.mjs`（`npm run bus:en:search`）を追加。Wikipedia の**検索**で地名記事の候補を出し、記事タイトルが地名と前方一致し、かつ冒頭の振り仮名が取れたものだけ採用する。記事タイトル推定方式（`fill-bus-en-wiki.mjs`）が「清川→姓の記事」「堀ノ内→堀之内（中世）」のような誤読を拾う問題への対処。
- **このセッションでは実行できず**（Wikimedia が同一 IP に 429 を返し続けた。検索 API も同様）。データは 376/498（75.5%）のまま。
- 使い方: 時間をおいて `npm run bus:en:search -- --dry` で結果を確認 → `--` 無しで適用。冪等。

### v2.58.25（2026-11-14）— バス停の自治体名＋役所を辞書から生成（366 → 376 件）

- 「港区役所前」「立川市役所」のような停留所は `MUNICIPALITY_DISPLAY_NAMES`（港区→Minato City 等）から決定論的に作れるため、`fill-bus-en.mjs` に自治体ルールを追加（+10 件、75.5%）。
- **残り 122 件は自動化できないと結論**。実測で内訳は (a) 記事が存在しない（港区役所・二天門・吉原大門・立川市役所） (b) 同名の別記事に飛ぶ（清川→姓の記事、堀ノ内→堀之内=中世武士の館）で、**読みを拾うと誤りになる**。人手のキュレーションか ODPT の英語データが必要。
- `fill-bus-en-wiki.mjs` に `--limit=N` / `--slow` を追加（Wikimedia のバースト制限対策）。

### v2.58.24（2026-11-14）— search_route の CANCELLED 統一・シェアサイクルの signal 対応

- `searchRoute` の本体を `searchRouteInner` に分離し、外側で**キャンセルを統一**。内部の取得は `Promise.allSettled` のため中断が例外にならず「縮退した SUCCESS」を返していた（bus / running-status と挙動が不揃い）。signal 中断時は必ず `CANCELLED`。
- `findNearestBikeStations(..., signal)` を追加し、GBFS 取得（`fetchBikeShareData`）まで渡す。中断時は即座に空で返る。
- 実測: 事前 abort 0ms / 実行中 abort 335ms / signal 無しは SUCCESS のまま。

### v2.58.23（2026-11-14）— バス停読み取りの取りこぼし修正（リダイレクト追従・冒頭 4,000 字）

- `fill-bus-en-wiki.mjs` の 2 つの取りこぼしを修正:
  (1) `redirects=1` で返るページのキーは**転送先**タイトルなので、転送元→転送先の対応表を持って引く（無いと「清川→清川 (台東区)」のような記事が全部空振り。実測 0 件の原因）。
  (2) 記事冒頭の読み取り窓を 300 → 4,000 字に拡大（Infobox テンプレートが長い記事で読みに届かない）。
- データ自体は据え置き（366/498 = 73.5%）。残り 131 件は **Wikimedia のレート制限**でこのセッション中に取り切れず。`npm run bus:en:wiki` は冪等なので、時間をおいて数回実行すれば埋まる。

### v2.58.22（2026-11-14）— 駅読み 100% 被覆（1,476/1,476）

- 自動抽出で残っていた 27 駅を、**根拠つきの人手表** `scripts/fill-station-readings-curated.mjs`（`npm run readings:curated`）で固定。表には各読みの典拠（Wikipedia 記事名／Infobox のよみがな／記事内の記述）を併記。
- 自動で取れなかった理由は 3 系統: (1) 曖昧さ回避ページ（日本橋・平井・市ケ谷など） (2) 駅名と記事タイトルが違う（阿佐ヶ谷→阿佐ケ谷駅、麴町→麹町駅、佐貫→龍ケ崎市駅） (3) 複数駅の共同記事（永山駅・多摩センター駅・勝田台駅）。
- 停留場の読みは**接尾辞を閉じ括弧の直前でのみ採用**しないと「おおつかえきまえ→おおつか」になり JR 大塚と衝突する（実測）。表では おおつかえきまえ / おうじえきまえ / まちやえきまえ を明示。
- 結果: 欠落 27 → 0（カバレッジ 98.2% → **100%**）。かな入力の往復は 1,441 件が駅名一致・35 件が同名別駅の候補提示・破綻 0。

### v2.58.21（2026-11-14）— キャンセルの HTTP 貫通（bus / running-status / search-route）

- v2.58.16 で `get_timetable` / `search_flight` は対応済みだったが、`search_bus` / `get_running_status` / `search_route` は「CANCELLED を返すだけで通信は完走」だった。
- bus は内部タイムアウト用の AbortController しか持っていなかったため、**`AbortSignal.any([内部, 外部])` で合成**して 4 本の取得（BusroutePattern / BusTimetable / BusstopStationLinks / StationGeo）に渡す。外部キャンセル時は「タイムアウト→空データで継続」にせず外へ投げ、`CANCELLED` を返す。
- running-status は 6 本の取得（JR東日本・東武・京急のスクレイピング、odpt:Railway、odpt:TrainStatus、GTFS-RT）に signal を通し、キャンセルは「未取得」に縮退させず `CANCELLED`。
- search-route も 3 本（odpt:Station / GBFS / odpt:TrainInformation）に signal を追加。
- 実測: 事前 abort で search_bus 223ms / running-status 1〜3ms、実行中 abort で search_bus 277ms（従来は 30 秒ブロックで通信継続）。

### v2.58.20（2026-11-14）— プローブのレート制限リトライ（テストの flake 解消）

- `npm test` の live probe が ODPT のレート制限で `search_fare` / `get_timetable` の en/zh を 4 件 FAIL にすることがあった（同じコードで 3 分後に 29/29）。**コードの退行とインフラの揺らぎを混同しない**ため、`src/lib/probe-retry.mjs` を追加。
- リトライ対象は `API_TIMEOUT`（429/timeout）/ `NETWORK_ERROR` / `API_SERVER_ERROR` / `CIRCUIT_BREAKER_OPEN` と、メッセージに 429・timeout・breaker を含むものだけ。`INVALID_INPUT` や `NO_ROUTE` は再試行しない（隠蔽を防ぐ）。
- 待機は 5s → 15s、初回 + 2 回まで。probe は `↻` 行でリトライを可視化する。

### v2.58.19（2026-11-14）— バス停の英語表記 295 → 366 件（73.5%）

- 残っていた「読みの推定が要る 203 件」を、**Wikipedia の記事冒頭の振り仮名から読みだけ取り、ローマ字化は自前実装**で行う方式で 71 件補完（366/498 = 73.5%）。
- `src/lib/kana-romaji.mjs` を新設（ヘボン式・促音・ん・長音簡略化）。駅読み 1,449 件 × 駅名英字表記で **94.1% 一致**することを自己検証に組み込み、テストで下限 93% を固定。
- `scripts/fill-bus-en-wiki.mjs`（`npm run bus:en:wiki`、`--dry`）を追加。接尾辞は**かなの末尾で切り分ける**ので「隅田公園→Sumida Park」「浅草警察署前→Asakusa Police Station-mae」「府中競馬正門前駅→Fuchu Keiba Seimon-mae Station」のように出る。読みが取れない 132 件は日本語のまま（推測で埋めない）。
- 実測の改善例: 三ノ輪二丁目→Minowa 2-chome（pykakasi は San no wa）、芝浦四丁目→Shibaura 4-chome、台東病院→Taito Hospital。

### v2.58.18（2026-11-14）— コミュニティバス停留所の英語表記 12 → 295 件

- 41 社・停留所 498 件のうち en 表記は 12 件（2.4%）だけだった。停留所名の大半は「◯◯駅前」「◯◯駅北口」＝駅名＋接尾辞なので、駅名辞書 `STATION_DISPLAY_NAMES` から**決定論的に**生成する `scripts/fill-bus-en.mjs`（`npm run bus:en`、`--dry` あり、冪等）を追加し **283 件を補完**（295/498 = 59.2%）。
- **読みの推定が要る 203 件は機械翻訳しない**と決めた。実測で pykakasi は「堀ノ内→Hori no Nai」「三ノ輪→San no wa」「イオンモール→Ionmooru」「芝中団地中央→Shiba Chuudan Chichuu Ou」、LLM は「柴崎町→Kibazaki」「町田→Matsuda」と外した。誤った英語より日本語のままの方がまし。
- 既存 221 件の手修正は保持（マージして kana 順に再生成）。辞書は 504 件・en/zh 全件あり。

### v2.58.17（2026-11-14）— 駅読みの欠落 74 → 27 駅（カバレッジ 98.2%）

- 曖昧さ回避ステージを作り直した。**wikitext を `prop=revisions` で 40 タイトルずつ一括取得**し、行「[[◯◯駅 (東京都)|◯◯駅]] … 路線名」から路線名一致で候補を選び、**選んだ候補だけ** `prop=extracts` でまとめ取り（20 件/リクエスト）する 3 段構成。
- 読みの接尾辞に **`ていりゅうじょう`（停留場）** を追加。都電荒川線の停留場 21 駅が一度に解決した（`あらかわいっちゅうまえ` 等）。
- 記事が曖昧さ回避でない場合は `'''◯◯駅'''（よみえき）` を冒頭から拾う経路を追加（市ヶ谷→市ケ谷駅のような表記差も variants で吸収）。
- 実測: 読み 1,249 → **1,449 件**（欠落 220 → **27 駅**、カバレッジ 84.9% → **98.2%**）。全 1,449 件が `resolveStation(reading)` で駅に解決することをテストで固定（しきい値 97% / 1,440 件に引き上げ）。
- 残り 27 駅は「永山駅」「多摩センター駅」のような共同駅記事・廃駅・ディズニーリゾートラインの長い駅名など、記事タイトルが駅名と一致しない系統。`npm run readings:fill` を時間をおいて回すか、個別に辞書へ追記する。

### v2.58.16（2026-11-14）— キャンセルを HTTP まで貫通させる（AbortSignal の横断）

- MCP の `notifications/cancelled` で `runTool` が早期に `CANCELLED` を返しても、**handler 内の HTTP は完走していた**（31 秒ブロックの実測）。→ `runTool` が `handler(args, { signal })` を渡し、`get_timetable` / `search_flight` が `axios` と 429 バックオフ待ちを中断する。
- `abortableSleep(ms, signal)` を追加し、`retryOnRateLimit` が待機中でも中断に応答するようにした（従来は最大 30 秒のバックオフを待ち切った）。
- handler はキャンセル時に API エラーではなく `status: 'CANCELLED'` を返す（`isError: true`）。
- 実測: 事前 abort で `get_timetable` 3ms / `search_flight` 即時、実行中 abort で 173〜309ms に短縮（従来は 15〜31 秒）。

### v2.58.15（2026-11-14）— 駅名の読み（かな）の欠落 220 駅を 74 駅まで補完

**背景**: `STATION_READINGS` が 220/1,476 駅（14.9%）欠落していた（監査で実測）。かな入力（「うえの」「アサカ」）は読み辞書を優先するため、欠落駅はローマ字索引へのフォールバックになり精度が落ちる。

**やったこと**
- `scripts/build-station-readings.mjs` を丸ごと再生成したところ、Wikipedia のレート制限と曖昧さ回避ページの増加で **1,249 → 1,109 件に退行**した（実測・5分13秒）。
- そこで**欠落分だけを足す** `scripts/fill-station-readings.mjs` を追加（既存は保持してマージ）。取得は (1)「◯◯駅」記事冒頭 → (2) 識別子を外した基本名 → (3) 曖昧さ回避ページの候補から路線名一致で選択 → (4) かなだけの駅名はそのまま、の順。
- 記事タイトル直後の括弧を最優先するよう読み抽出を修正（従来は「候補が 1 つだけ」が条件で、本文に別の読みが混ざる記事＝大塚駅などが拾えなかった）。曖昧さ回避記事は本文が基本名で始まるため、識別子を外した前方一致も見る。
- `build-station-readings.mjs` に**件数ガード**を追加（生成結果が既存より少なければ書き込まず exit 1、`--force` で上書き）。

**結果**
- 読み 1,249 → **1,402 件**、欠落 220 → **74 駅**、カバレッジ **84.9% → 95.0%**。
- 全 1,402 件が `resolveStation(reading)` で駅名に解決できることをテストで固定（かな入力の往復）。
- 残り 74 駅は同名別駅（三田・大塚・日本橋など）が中心で、Wikimedia のレート制限で連続実行できないため次回に持ち越し。`npm run readings:fill` で再開できる。

### v2.58.13（2026-11-14）— CI の初回実行で見つかったテストの誤判定を修正

- `tests/v25811-regression.test.mjs` の「ODPT に到達できるか」の判定が `structuredContent` の有無だけで、**ERROR 応答でも到達可能と誤判定**していた。GitHub Actions（キー未設定・外部ネットワーク無し）ではこれが原因で NO_DATA 系のアサーションが ERROR で落ち、CI が赤くなった（実測: v2.58.12 の初回 CI 実行が failure）。
- 判定を `status === 'SUCCESS'` かつ `ODPT_API_KEY` が設定されている場合に限定し、未到達時は通信系の検証を SKIP する。CI では SKIP して緑、ローカル（キーあり）では従来どおり全項目を検証する。
- 機能変更なし（テストのみ）。

### v2.58.12（2026-11-14）— 監査バッチ3: 言語判定の誤判定・ゲートの骨格・CI・outputSchema

**言語判定**
- zh の語彙リストから日本語の常用語（時間・最近・問題・銀行・種類・多少・資料）を削除し、字形リストからも日本語と共通の `号`・`選`・`種` を除外。「新宿 時間」「池袋 問題」「浅草 種類」が zh 判定されていた（実測 16 ケース中 6 件 FAIL）。判定は簡体字専用字と中国語にしか無い語に限定し、全 1,468 駅名が ja 判定のままであることをテストで固定。

**ゲート（CI の土台）**
- `check-railway-integrity`: `process.exit` が 1 箇所も無く、期待駅数と実データが食い違っても常に exit 0 だった → 不整合があれば exit 1（負のテストで検証）。
- `check-line-geometry`: 常時 exit 1 でゲートとして機能していなかった → `scripts/geometry-baseline.json` にカテゴリ別の既知件数（gap 19 / cv 18 / side 13 / mono 33 / cross 0 / coord 0）を持たせ、**増えた分だけ fail**。`--update-baseline` で更新、`GEOMETRY_STRICT=1` で従来の厳格動作。
- `.github/workflows/ci.yml` を追加（build + オフライン回帰 12 本 + データゲート 5 本。外部 API 不要）。CI に載せられることを確かめるため、プロキシを死んだアドレスに向けて全テストを実行し、通信なしで通るものだけを採用。

**MCP 仕様**
- 13 ツールすべてに `outputSchema` を追加（`status` 必須・`additionalProperties: true`）。従来は 13/13 未定義で、クライアントが `structuredContent` を検証できなかった。SDK 1.30 は Zod（または生の shape）を要求するため `.passthrough()` を使う。MCP 経由の実呼び出しで SUCCESS / NO_DATA の両方が検証を通ることを確認。

### v2.58.11（2026-11-14）— 監査バッチ2: 座標衝突・時刻表の取得範囲・ferry 誘導・NO_DATA 統一

**データ**
- 座標キー「大島」の衝突を解消。伊豆大島港と都営新宿線「大島」駅が同じキーで 107.8km 離れた別地点を指し、`weather.mjs`（EXTRA 優先＝駅）と `search-route.mjs`（本辞書優先＝港）で解決先が反転していた。港側を `大島（伊豆大島）` に改名して名前空間を分離（駅は `STATION_COORDS_EXTRA` の `大島`）。

**時刻表（性能・正確性）**
- `railway` フィルタを「取得」にも適用。従来は全 21 路線 × 2 calendar = 42 本を無条件取得し（実測 45req / 57.8MB / 2.5s）、JR 指定でも 55MB 捨てて NO_DATA を返していた。ODPT 対象外の路線名は取得せず即 NO_DATA（実測 56〜137ms）、対象路線は 2 本だけ取得（銀座線フィルタ実測 472ms）。
- 取得を `retryOnRateLimit` 配下（同時 3・最小間隔 120ms・総予算 20 秒）に置き、無制限並列をやめた。
- **部分失敗（429 等で一部の路線だけ落ちた）スナップショットをキャッシュしない**。従来は全滅時のみ捨てていたため、25% 欠けたデータが 1 時間「正常」として返り続けた。応答に `partial` / `missing_sources` を明示。

**乗り物選択の整合**
- `search_bus` の `vehicle:'ferry'` は乗り継ぎグラフに ferry 辺が 0 本で絶対に達成不能だった（黙って鉄道経路へ差し替え）。港名がバス停名と衝突する（江東区の「大島」等）ため辺は張らず、`status: NO_DATA` + `redirect_tool: search_ferry` で明示的に誘導する。

**空結果の語彙統一**
- 「データ無し」が `NO_DATA` / `NOT_FOUND` / `SUCCESS + null` / `SUCCESS + available:false` の 4 語彙に分裂していた。`search_fare`（該当運賃なし）・`search_ferry`（航路なし）・`search_bus`（経路なし）を `NO_DATA` に統一（`isError` は付けない＝失敗ではなく「該当なし」）。

### v2.58.10（2026-11-14）— 監査バッチ1: 運行情報パーサのフィールド誤りと 429 無防備の修正

**運行情報（最重要）**
- GTFS-RT Alert のフィールド番号が公式 proto と全てずれていた（header=8/desc=10/informed_entity=4/effect=6/cause=5）。実フィード（東京メトロ 247B/1alert）では存在するフィールドが 5,6,7,10,11 のみで、header 空・routes 空・effect と cause が入れ替わっていた。→ header_text=10 / description_text=11 / informed_entity=5 / cause=6 / effect=7 に修正。運行情報の詳細文と路線別情報が復活した。
- route_id が路線名に解決できない場合（ODPT は "4" のような数値 ID を返す）は「全線」へフォールバック（"4・5・9" のような意味不明な表示を防ぐ）。

**レート制限・障害時の挙動**
- `get_operator_routes` が素の axios.get で 429 をリトライしなかった（`npm test` の FAIL 2 件の原因）→ `retryOnRateLimit` 配下に置き、失敗時は内蔵 RAILWAY_LINES から路線一覧を組み立てて `degraded: true` で返す。
- `retryOnRateLimit` に総予算（既定 20 秒）と 1 回の待機上限（5 秒）・ジッタを導入。実測 31,136ms ブロックしていた 429 退避が上限付きになる。Retry-After は数値と HTTP-date の両方を解釈。
- CircuitBreaker の OPEN→HALF-OPEN 遷移で探査フラグを立てておらず、同時 2 件が通過していた（実測 5 回中 2 件）→ 遷移時に 1 件だけ通す。報告漏れがあってもクールダウン経過後に探査が復活する（恒久停止の解消）。

**スキーマとデータ**
- `get_station_info.operator` の enum に非鉄道 28 事業者（ゆりかもめ・都電・各バス・フェリー2社）を追加。`list_transit_operators.type_filter` に bus / ferry を追加（18 社に到達できなかった）。
- 「仙川」の英語名 Senkawa（千川と衝突）→ Sengawa。
- JR埼京線に「さいたま新都心」を追加（19→20駅、期待駅数も同期）。

### v2.58.9（2026-11-10）— かな入力対応とデータ不整合の修正（駅列切断・表記分裂・英語名の誤字）

**かな入力の対応**
- ひらがな・カタカナの駅名入力（例: 「うえの」「アサカ」）が一切解決できなかった不具合を修正。駅名の読み辞書（1,249駅）とローマ字表示名からの索引の2段構えで解決し、同音異字（仙川=せんがわ／千川=せんかわ）も区別する。候補が複数ある場合は従来通り曖昧提示。

**データ修正**
- JR総武線各停が「千葉」で途切れていた（東千葉・都賀・四街道・物井・佐倉 がグラフに無い）→ 追加し 22→27 駅に。千葉→佐倉 が直通（5駅・13分）で解決
- 同一駅「茅ケ崎」が 茅ヶ崎／茅ケ崎 の2ノードに分裂 → 公式表記「茅ケ崎」に統一（5路線の単一ノードに）
- 南阿佐ヶ谷 の座標欠落（座標辞書が大文字表記）を修正
- 英語名の誤字 35 件修正（仏子=Buko→Bushi、反町=Torimachi→Tammachi、和田町=Wadacho→Wadamachi、国府台=Kofudai→Kounodai 等）
- 実在しない駅「川和中央」「東新田」を辞書から削除
- コミュニティバスの駅エントリ3件を実ルートに整合、小田急バスの停留所一覧に「二子玉川駅」追加

**コード修正**
- 同一駅・同一港・空白入力なのに SUCCESS を返していた search_route / search_fare / search_ferry / search_bus に INVALID_INPUT ガード
- get_weather で「大阪」「京都」「名古屋」等の地名が東京(130000)の天気を返す不具合を修正（全国の府県名・主要都市を予報区マップに追加）
- get_running_status で operator キー（all / jreast）により英語応答になっていたのを修正
- getJstDateStr(new Date(NaN)) が例外を投げるのを修正、GTFS 生時刻（11:00:00 / 34:59:00）を正規化
- getDisplayLineName('線') が都営新宿線に誤ヒットするのを修正、半角カナ・句読点のみの入力の言語判定を修正
- CircuitBreaker の HALF-OPEN が全並列を許可していたのを探査1件に制限
- バスの community_bus 区間が後続の bus 区間を飲み込む表示バグを修正

**検証**: `npm test` 29/29 PASS（新規回帰 tests/v2589-regression.test.mjs 込み）、`check-railway-integrity` 全126路線 OK、`check-ghost-transfer` 未分離0件、`audit-same-name-stations` 欠落0件、`test-walk-transfer-stations` ALL PASS

### v2.58.8（2026-10-29）— 監査で発見した不都合の修正（GTFSキャッシュTTL・多言語判定・駅座標・幽霊乗換防止など）

- GTFS zip メモリキャッシュに TTL 判定を追加（期限切れでディスク/ネットワークへフォールバック）
- GTFS-RT `translatedText` で language='ja' を優先選択
- `reverseStationName` を import 時に O(1) Map 構築へ変更
- `detectLanguage` の中国語語彙から日英と共通の語（地震/人身事故/信号故障/降雪/` bus`）を除去
- gtfs-bus-worker の停名用と系統用の `seen` Set を分離
- 座標欠落35駅を STATION_COORDS_EXTRA に追加（Wikipedia 座標）
- 阿佐ヶ谷の表記揺れ（南阿佐ケ谷→南阿佐ヶ谷）を統一、STATION_COORDS の重複キー4件を削除
- landmarks `railway_museum` の駅名を `鉄道博物館` に訂正
- station-info の ODPT 応答に Array.isArray ガードと optional chaining を追加
- bus: transfer NOT_FOUND の `buses` 参照を除去、`fetchBusstopPoleTimetables` を retry/breaker 対応に
- running-status: JR East パース0件を throw（公式ページ縮退）
- ferry: 全ライブソース失敗時に短TTL（5分）で再試行
- timetable: truncated スナップショットをキャッシュしない
- index: `resolveErrLang` を busstop_name/operator/airport 等まで拡張
- csv: RFC4180 準拠の引用符開始判定

**検証**: `npm test` 29/29 PASS、`check-railway-integrity` 全126路線 OK、`check-ghost-transfer` 未分離0件、`test-walk-transfer-stations` ALL PASS、`audit-same-name-stations` 3/3 OK

### v2.58.7（2026-10-20）— バス経路探索の性能改善（57.4秒→93ms）と ODPT レート制限対策

`probe-all-lang` の実行時間が 2分42秒 → 14秒（12倍）になり、タイムアウトによる不安定な失敗（29件中4〜10件 FAIL）が解消しました。

**最大の原因: `normalizeStationName` の線形走査（`src/handlers/search-route.mjs`）**

`STATION_DISPLAY_NAMES`（約2,000駅）の全エントリを毎回走査していたため、バス経路探索では停留所名の正規化が約76,000回発生し（=1.5億回の文字列比較）、`buildTransferGraph` だけで **57.4秒**を要していました。逆引き Map を構築し O(1) で引くようにした。

```
buildTransferGraph: 57,411ms → 93ms   （ノード数7,618・結果は同一）
search_bus 1回      : 58秒 → 0.4秒
probe-all-lang 全体 : 2分42秒 → 14秒
```

**その他の改善**

| 内容 | 詳細 |
|---|---|
| GTFS zip のディスクキャッシュ | `.cache/gtfs` に zip を保存し、プロセス再起動をまたいで再ダウンロードを回避（9事業者・27MB） |
| GTFS ソースの並列化 | 9事業者の zip 取得・ワーカーパースを逐次から並列へ（`Promise.all`、マージ順は operatorId ソートで安定化） |
| ODPT レート制限対策 | 同時接続数3・最小リクエスト間隔120ms のセマフォと、429時の指数バックオフリトライ（最大5回・1s→2s→4s→8s→16s）を追加 |
| ブレーカーの429除外 | 429（レート制限）は回復可能な一時障害のため失敗カウントに含めない（404/410 と同様の扱い） |
| キャッシュTTL延長 | バス時刻表（ノンステップ情報、1社7.5MB）を10分→1時間へ |

**検証**: `npm test` 3回連続 29/29 PASS、probe-all-lang 10回連続 29/29 PASS、`check-railway-integrity` 全126路線 OK、`check-ghost-transfer` 未分離0件、`test-walk-transfer-stations` ALL PASS、`audit-same-name-stations` 3件中全てOK、`test-bus-routes-expansion` ALL PASS

### v2.58.6（2026-10-20）— 大宮駅の誤座標を訂正し、路線幾何検査の乖離系を全件解消

`check-line-geometry.mjs --wikipedia --all-stations`（Wikipedia/Wikidata 参照のフル走査）で|大宮|の座標が実位置から約3kmずれていたことを検出しました。

- **大宮駅の座標を訂正**: `35.908095, 139.656606` → `35.906278, 139.623833`（Wikipedia infobox、埼玉県さいたま市大宮区錦町）

**検査結果（Wikipedia 有効時の最終状態）**

```
                              修正前   修正後
[4] 共通路線との駅順矛盾        1件     0件
[5] ローカル座標 vs Wikidata乖離  1件     0件
[6] Wikipedia 記事なし          3件     0件
検出合計                       101件    83件
```

残る83件はすべて「隣接駅間乖離」「路線連続性低下」「弦不整合」「単調性違反」であり、快速/複線路線における正当な駅スキップと、路線方位が方位不变の曲線であることに起因する検出です（例: JR総武線各停の津田沼→幕張本郷は南東方向の屈曲、JR京葉線の二俣新町→南船橋は東南方向）。

**検証**: 回帰テスト `tests/line-geometry-regression.test.mjs` に大宮座標の照合を追加

### v2.58.5（2026-10-20）— 実在しない駅名と路線駅順の誤りを修正

`scripts/check-line-geometry.mjs`（座標に基づく路線幾何検査）が出力した検出を Wikipedia 日本語版と突合し、**実在しない駅名を含む路線データ**を修正しました。

| 路線 | 内容 |
|---|---|
| 横浜市営地下鉄グリーンライン | 実在しない「**川和中央**」「**東新田**」を含み、駅順も逆だった（センター南/センター北・北山田/東山田の前後が Wikipedia と逆）→ Wikipedia の正順10駅（G01 中山〜G10 日吉）へ修正。ブルーラインとの共通5駅の前後関係も矛盾（乖離4.87km）していた |
| 京王高尾線 | 「**目白台**」は Wikipedia 記事が存在しない表記 → 正しくは「**めじろ台**」（KO50、八王子市めじろ台一丁目）。座標と英中表示名も追加 |
| 東武宇都宮線 | 実在しない「**栃木**」駅が混入し、野州大塚→栃木→壬生 で弦が折り返していた → Wikipedia の正順11駅（TN-12 新栃木〜TN-40 東武宇都宮）へ修正。※「栃木」自体は東武日光線には実在するため、日光線側の「栃木」站は保持 |

**検査結果の改善**（`check-line-geometry.mjs`）

```
検出合計          101件 → 85件
共通路線との駅順矛盾   1件 →  0件
座標乖離               1件 →  0件
```

残る検出は JR湘南新宿ライン・JR東海道線・JR横須賀線などの快速/複線路線における正当な駅スキップ（各路線の停車駅集合が異なるため）。

**検証**: 回帰テスト `tests/line-geometry-regression.test.mjs` を追加し `npm test` に組み込み

### v2.58.4（2026-10-20）— 共通ロジック層とハンドラ層の実測不具合を修正

共通ロジック層（12件）とハンドラ層（20件）のコード監査で実測確認した重大度の高い不具合を修正しました。

**共通ロジック層**

- [重大] `getDisplayLineName` の部分一致による無関係な路線への誤答（「東京」→"Tokyo Metro Ginza Line"、「JR」→"JR Yamanote Line"、「池袋」→"Seibu Ikebukuro Line"、「上野」→"JR Ueno-Tokyo Line"）→ 末尾一致に限定し、最も限定的な路線名を優先するよう修正
- [重大] 台風予報（`weather="台風"`）で `isSevere=false` となり「晴れ」アドバイスへ分岐していた → 台風・雷・強風（予報文内）・大雨/霧などを荒天として検出
- [重大] 英語・中国語駅名が全て東京都(130000)へフォールバックしていた（Shibuya/Yokohama/Chiba 等）→ `toJapaneseStationName` で逆引きし日本語駅名へ正規化してから解決
- [重大] 4xx（400/404/422）が「ネットワーク障害(502)」に誤分類されていた → `INVALID_INPUT` / `NO_ROUTE` / `PARSE_ERROR` へ正しく分類
- 気象庁 API 障害時に「晴れ」を返していた → 「情報を取得できない」ことを明示する `unavailable` メッセージを追加

**ハンドラ層**

- [重大] `normalizeFerryPortName('')` が空文字を実在港「横浜・大さん橋」に変換していた → 空文字の早期リターンを追加
- [重大] 実GTFSの `route_short_name` が空文字で「航路名：」が空欄になっていた → `route_long_name` → 「出発港 → 到着港」の順でフォールバック
- [重大] `list_community_buses` の en/zh で全41件が日本語のまま返されていた → バス名・自治体名を多言語化（自治体名の辞書 `src/data/municipality-names.mjs` を新規追加、辞書の表記揺れは `COMMUNITY_BUS_NAME_ALIASES` で吸収）

**検証**: 回帰テスト `tests/common-logic-regression.test.mjs` を追加し `npm test` に組み込み（`npm test` 29/29 PASS、共通ロジック層回帰 44件全 PASS）

### v2.58.3（2026-10-20）— コード監査に基づく多言語判定・GTFS 404・路線駅列の修正

3名のサブエージェントによる実測ベース監査（共通ロジック層12件・データ層20件・ハンドラ20件）で確認した問題のうち、重大度の高いものを修正しました。

**多言語判定（`src/lib/lang.mjs`）**

- [重大] 日本語のランドマーク名（浅草寺・雷門・晴空塔）が中国語語彙リストに登録されており、漢字のみの日本語入力が `zh` と判定されていた（日本語ユーザーが中国語で応答される）→ 語彙リストから削除
- [重大] 繁体字の中国語入力（深圳・車站・問題・時間・銀行など）がすべて `ja` にフォールバックしていた → 繁体字シグナルと語彙リストを追加
- 繁体字シグナルに「場・機・机」を含めると「十日市場」「小机」が日本語の駅名なのに `zh` になる二次的誤判定が生じるため、該当字形を除外
- 回帰テスト `tests/language-detection.test.mjs` を追加し `npm test` に組み込み（全1,468駅が `ja` と判定されることを確認）

**GTFS 404 が ODPT サーキットブレーカーを汚染（`src/config.mjs`）**

- [重大] GTFS ファイル（旧 `date` の期限切れなど）の 404 が `odptBreaker.onFailure` に計数され、3件でブレーカーが OPEN になり、鉄道の時刻表・運賃検索（JSON API）まで全面停止していた → 404/410 は恒久不在として失敗カウントから除外
- 段階クールダウンが `OPEN` 中の追加失敗でも進む問題を修正

**路線駅列の欠落・逆順（`src/data/railway-lines.mjs`）**

| 路線 | 内容 |
|---|---|
| JR横須賀線 | 「新橋・東逗子・田浦・横須賀・衣笠」の5駅が欠落（19駅→14駅だった）→ 補完 |
| JR総武線快速 | 駅順が逆順（津田沼→千葉→東千葉→都賀…）。快速の停車駅は稲毛までで千葉が終点 → 修正 |
| JR東海道線 | 「鶴見・新子安・東神奈川」が欠落 → 補完（v2.58.2） |
| 京成成田空港線 | 「東松戸」が欠落 → 補完（v2.58.2） |

**期待駅数ファイルの検証範囲を拡大（`src/data/expected-railway-counts.mjs`）**

- 検証対象が 12 路線（1,200駅中 9.5%）で、114 路線・約1,800駅が未検証だった → 全 126 路線に拡大

**その他**

- フェリーの `trip_headsign` 多言語化（v2.58.1）で「東京・竹芝」と「竹芝」の入れ子構造による二重置換を修正
- 検証: `npm test` 29/29 PASS（新規回帰2件込み）、`check-railway-integrity` 全126路線 OK、`check-ghost-transfer` 未分離0件

### v2.58.2（2026-10-20）— 路線駅列の欠落（東松戸・鶴見・新子安・東神奈川）を補完

- `JR東海道線` の駅列から「鶴見・新子安・東神奈川」が欠落していた（Wikipedia 線路名称上の東海道本線は24駅・ローカルは21駅）。補完により「川崎」「横浜」が同一駅であるにもかかわらず同名別駅と誤検出される問題を解消
- `京成成田空港線`（成田スカイアクセス線）の駅列から「東松戸」が欠落していた（Wikipedia infobox「駅数 8駅」・ローカルは7駅）。補完により「京成高砂」「新鎌ヶ谷」の誤検出を解消
- 監査スクリプト `scripts/audit-same-name-stations.mjs` を追加（Wikipedia で確認済みの同名別駅3件の分離状態と、路線駅列の欠落をオフライン照合）
- 検証: `npm test` 29/29 PASS、`check-railway-integrity` PASS、`audit-same-name-stations` 欠落0件

### v2.58.1（2026-10-20）— ODPT GTFS の固定日指定を廃止し date=current へ移行

- **重大**: 各 GTFS ソースの「有効期間内の固定日付」ハードコードが陳腐化し、バス7社・フェリー2社で**恒久的に404**になっていた。ODPT の GTFS 固定 URL は `date=current` で現在の有効リソースを返すため、全ソースを `date=current` に変更
  - 実測: 京王バス(1724停名)・関東バス(870)・西東京バス(1086)・川崎市バス(527)・川崎鶴見臨港バス(433)・京成バス千葉ウエスト(128) が実 GTFS から取得可能に
  - フェリーは東海汽船の実GTFSが回復し、**37本の航路で発着時刻**が取得可能に（従来はハードコード代替のみで時刻表なし）
- `gtfsFetchDates()` が 'current' / 'next' キーワードを扱えるよう変更
- フェリーの `trip_headsign` を多言語化（en → "Chichijima Island"、zh → "父岛"）。実GTFS取得で生じた en/zh 応答での日本語残存を解消

### v2.58.0（2026-10-20）— 同名別駅の統合による「幽霊乗換」の解消

- **重大**: 地理的に離れている同名駅がグラフ上で1ノードに統合されていたため、実在しない乗換（幽霊乗換）が出力されていた。3件を識別子付き駅名に分離:
  - `赤坂（富士急行線）`（山梨県都留市 FJ05, 35.5662/138.9162）⇔ `赤坂`（東京メトロ千代田線, 東京都港区, 35.6724/139.7365）— 約75km離隔
  - `十日市場（富士急行線）`（山梨県都留市 FJ09, 35.5389/138.8875）⇔ `十日市場`（JR横浜線, 横浜市, 35.5263/139.5166）— 約57km離隔
  - `栄町（千葉モノレール）`（千葉市中央区 CM16, 35.6130/140.1186）⇔ `栄町`（都電荒川線, 東京都北区, 35.7509/139.7422）— 約37km離隔
- 実挙動: `富士山→代々木上原` は「富士急行線赤坂→メトロ赤坂」の幽霊乗換で 47分・乗換1回のルートを返していたが、修正後は実在しない経路として `NO_ROUTE` を返し、駅名指定時は候補提示（disambiguation）を行う
- `AMBIGUOUS_STATION_NAMES` / `AMBIGUOUS_STATION_LINES` に3件を登録し、`「赤坂 富士急行線」`等の路線名ヒントで一意解決できるようにした
- `STATION_DISPLAY_NAMES` に識別子付き駅名の英中表示名を追加
- `STATION_COORDS_EXTRA` に識別子付き駅名の権威座標を追加（Wikipedia infobox 座標・2026-10 確認）
- 回帰テスト `tests/samename-transfer.test.mjs` を追加し `npm test` に組み込み（分離・候補提示・路線名ヒント・幽霊乗換なし・主要経路の回帰を検証）
- 検証スクリプト `scripts/check-ghost-transfer.mjs` を追加（同名別駅の未分離を自動検出。Wikipedia で確認済みの3件の分離状態を検証し、未分離があれば exit 1）
- 検証: `npm test`（29/29 + 新規回帰 PASS）、`check-railway-integrity`、`test-walk-transfer-stations` PASS

### v2.57.1（2026-10-03）— 新橋周辺バス標柱時刻表の英中表示漏れ修正と安全監査テスト改善

- `search_bus(busstop)` の `stop_timetable.entries` に含まれる「新橋五丁目」「新橋六丁目」「新橋駅北口」の英中表示名を追加し、日本語のまま残る不具合を修正
- 上記3停留所について英中の決定的回帰テストを追加
- `scripts/test-safety-audit.mjs` が MCP の `structuredContent` を優先して使うよう修正し、`content` にJSONテキストがない応答を空データと誤判定する問題を解消
- 依存関係監査で検出された Axios / `ip-address` の既知脆弱性もsemver範囲内の更新で解消し、`npm audit` 0件を確認
- 検証: `npm test`（29/29 PASS）、安全監査、徒歩連絡・路線整合性チェック PASS