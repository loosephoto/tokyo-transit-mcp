/**
 * 回帰テスト: 新規追加ランドマーク・施設（2023〜2026年開業 23施設）の駅解決・多言語・
 * 文化施設自動導出・不変条件（全ランドマークの station 実在性・カテゴリ整合）を検証。
 */
import assert from 'node:assert/strict';
import { LANDMARK_DEFS, CULTURAL_CATEGORY_NAMES } from '../src/data/landmarks.mjs';
import {
  STATION_TO_LINES,
  resolveStation,
  computeRoutes,
  getDestinationCulturalFacilities,
} from '../src/handlers/search-route.mjs';

// 1. 全 LANDMARK_DEFS の不変条件: station が STATION_TO_LINES に実在し、category も定義済み
for (const [key, def] of Object.entries(LANDMARK_DEFS)) {
  assert.ok(STATION_TO_LINES[def.station], `LANDMARK_DEFS.${key}.station (${def.station}) が RAILWAY_LINES に実在する`);
  if (def.category) {
    assert.ok(CULTURAL_CATEGORY_NAMES[def.category], `LANDMARK_DEFS.${key}.category (${def.category}) が CULTURAL_CATEGORY_NAMES に存在する`);
  }
  assert.ok(def.names?.ja?.length > 0, `LANDMARK_DEFS.${key}.names.ja あり`);
  assert.ok(def.names?.en?.length > 0, `LANDMARK_DEFS.${key}.names.en あり`);
  assert.ok(def.names?.zh?.length > 0, `LANDMARK_DEFS.${key}.names.zh あり`);
}

// 2. 新規追加 23 施設の ja / en / zh 解決と最寄り駅一致
const NEW_LANDMARK_CASES = [
  ['takanawa_gateway_city', '高輪ゲートウェイ', ['高輪ゲートウェイシティ', 'ニュウマン高輪', 'TAKANAWA GATEWAY CITY', '高轮门户城']],
  ['mon_takanawa', '泉岳寺', ['MoN Takanawa', 'モンタカナワ', 'The Museum of Narratives', '高轮叙事博物馆']],
  ['tofrom_yaesu', '東京', ['TOFROM YAESU', 'トフロム八重洲', 'TOFROM YAESU TOWER', 'TOFROM八重洲']],
  ['tokyo_dream_park', '東京ビッグサイト', ['TOKYO DREAM PARK', '東京ドリームパーク', 'Tokyo Dream Park', '东京梦想公园']],
  ['pokepark_kanto', '京王よみうりランド', ['ポケパーク カントー', 'ポケパークカントー', 'PokePark KANTO', '宝可梦乐园 关都']],
  ['oimachi_tracks', '大井町', ['OIMACHI TRACKS', '大井町トラックス', 'Oimachi Tracks', '大井町TRACKS']],
  ['basegate_yokohama_kannai', '関内', ['BASEGATE横浜関内', 'ベースゲート横浜関内', 'BASEGATE Yokohama Kannai', 'BASEGATE横滨关内']],
  ['wonderia_yokohama', '関内', ['ワンダリア横浜', 'WONDERIA Yokohama', 'WONDERIA横滨']],
  ['toyota_arena_tokyo', '青海', ['TOYOTA ARENA TOKYO', 'トヨタアリーナ東京', 'Toyota Arena Tokyo', '丰田体育馆东京']],
  ['blue_front_shibaura', '浜松町', ['BLUE FRONT SHIBAURA', 'ブルーフロント芝浦', 'Blue Front Shibaura', '芝浦蓝岸']],
  ['azabudai_hills', '神谷町', ['麻布台ヒルズ', 'Azabudai Hills', '麻布台之丘']],
  ['toranomon_hills_station_tower', '虎ノ門ヒルズ', ['虎ノ門ヒルズ ステーションタワー', 'TOKYO NODE', 'Toranomon Hills Station Tower', '虎之门之丘车站大厦']],
  ['toyosu_senkyaku_banrai', '市場前', ['豊洲 千客万来', '豊洲千客万来', 'Toyosu Senkyaku Banrai', '丰洲千客万来']],
  ['harakado', '明治神宮前', ['ハラカド', '東急プラザ原宿 ハラカド', 'Tokyu Plaza Harajuku Harakado', '东急广场原宿Harakado']],
  ['shibuya_sakura_stage', '渋谷', ['渋谷サクラステージ', 'Shibuya Sakura Stage', '涩谷樱花舞台']],
  ['shibuya_axsh', '渋谷', ['渋谷アクシュ', 'SHIBUYA AXSH', '涩谷AXSH']],
  ['shibuya_sky', '渋谷', ['渋谷スカイ', 'SHIBUYA SKY', 'Shibuya Scramble Square', '涩谷SKY']],
  ['tokyu_kabukicho_tower', '西武新宿', ['東急歌舞伎町タワー', 'Tokyu Kabukicho Tower', '东急歌舞伎町塔']],
  ['tokyo_midtown_yaesu', '東京', ['東京ミッドタウン八重洲', 'Tokyo Midtown Yaesu', '东京中城八重洲']],
  ['emi_terrace_tokorozawa', '所沢', ['エミテラス所沢', 'Emi Terrace Tokorozawa', 'Emi Terrace所泽']],
  ['k_arena_yokohama', '新高島', ['Kアリーナ横浜', 'K-Arena Yokohama', 'K-Arena横滨']],
  ['lala_arena_tokyo_bay', '南船橋', ['LaLa arena TOKYO-BAY', 'ららアリーナ 東京ベイ', '东京湾LaLa体育馆']],
  ['ariake_urban_sports_park', '有明テニスの森', ['有明アーバンスポーツパーク', 'livedoor URBAN SPORTS PARK', '有明城市运动公园']],
];

for (const [key, expectedStation, queries] of NEW_LANDMARK_CASES) {
  assert.ok(LANDMARK_DEFS[key], `${key} が LANDMARK_DEFS に定義されている`);
  for (const q of queries) {
    const res = resolveStation(q);
    assert.equal(res.station, expectedStation, `resolveStation("${q}") → ${expectedStation} (actual: ${res.station})`);
    assert.equal(res.ambiguous, false, `resolveStation("${q}") が曖昧にならない`);
  }
}

// 3. 経路探索 E2E（ランドマーク入力から実ルート算出）
{
  const r1 = computeRoutes('新宿', '高輪ゲートウェイシティ');
  assert.equal(r1.to, '高輪ゲートウェイ');
  assert.ok(r1.routes?.length > 0, '新宿 → 高輪ゲートウェイシティ 経路算出OK');

  const r2 = computeRoutes('東京', 'TOYOTA ARENA TOKYO');
  assert.equal(r2.to, '青海');
  assert.ok(r2.routes?.length > 0, '東京 → TOYOTA ARENA TOKYO 経路算出OK');

  const r3 = computeRoutes('渋谷', 'BASEGATE横浜関内');
  assert.equal(r3.to, '関内');
  assert.ok(r3.routes?.length > 0, '渋谷 → BASEGATE横浜関内 経路算出OK');

  const r4 = computeRoutes('新宿', 'ポケパーク カントー');
  assert.equal(r4.to, '京王よみうりランド');
  assert.ok(r4.routes?.length > 0, '新宿 → ポケパーク カントー 経路算出OK');
}

// 4. 降車駅周辺の文化・ランドマーク自動導出と重複抑止（神谷町の麻布台ヒルズが二重にならない）
{
  const takanawaJa = getDestinationCulturalFacilities('高輪ゲートウェイ', 'ja');
  assert.ok(takanawaJa.some(f => f.name === '高輪ゲートウェイシティ'), '高輪ゲートウェイ降車時の周辺施設に導出');
  const kamiyachoJa = getDestinationCulturalFacilities('神谷町', 'ja');
  assert.equal(kamiyachoJa.filter(f => f.name === '麻布台ヒルズ').length, 1, '神谷町の麻布台ヒルズは重複なし');
  const kannaiEn = getDestinationCulturalFacilities('関内', 'en');
  assert.ok(kannaiEn.some(f => f.name === 'BASEGATE Yokohama Kannai'), '関内の英語導出OK');
  assert.ok(kannaiEn.some(f => f.name === 'WONDERIA Yokohama'), 'ワンダリア横浜の英語導出OK');
}

console.log(`✅ new-landmarks-regression tests: ${NEW_LANDMARK_CASES.length} facilities all passed`);
