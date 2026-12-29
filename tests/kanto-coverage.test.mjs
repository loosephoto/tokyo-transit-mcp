// 欠落駅ゼロの検証と、東西南北の経路検索テスト
// 実行: node tests/kanto-coverage.test.mjs （外部 API は呼ばない）
//
// なぜ必要か:
//   以前の全駅確認は、国土数値情報の駅名と本サーバーの駅名を「ヶ／ケ」等をそろえてから比べていた。
//   そのため、データに「茅ケ崎」はあるのに「茅ヶ崎」と入力すると見つからない、という不具合を見逃した。
//   ここでは国交省の駅名を一切そろえず、そのまま検索に入力して、正しい場所の駅に着くことを確かめる。
import { readFileSync } from 'node:fs';
import axios from 'axios';
import { RAILWAY_LINES, STATION_COORDS } from '../src/data/railway-lines.mjs';
import { STATION_COORDS_EXTRA } from '../src/data/station-coords-extra.mjs';
import { computeRoutes, resolveStation, searchRoute, STATION_TO_LINES } from '../src/handlers/search-route.mjs';
import { placeToSubarea } from '../src/advice/weather.mjs';

const N02 = JSON.parse(readFileSync(new URL('./fixtures/n02-2024-stations.json', import.meta.url), 'utf8'));
let failures = 0;
// 外部通信を遮断する。天気や運休の実況（特別警報など）で経路案内が変わり、日によって結果が変わるのを防ぐ
axios.get = async () => { throw new Error('offline test'); };
const check = (cond, m, extra = '') => {
  if (cond) console.log(`  ✓ ${m}`);
  else { failures++; console.error(`  ✗ ${m} ${extra}`); }
};
const coordOf = (s) => {
  const v = STATION_COORDS_EXTRA[s] || STATION_COORDS[s];
  return v && (Array.isArray(v) ? v : [v.lat, v.lon]);
};
const kmBetween = (a, b) => Math.hypot((a[0] - b[0]) * 111, (a[1] - b[1]) * 90.5);

// 国交省データの事業者 → 本サーバーの路線名
const OPERATOR_LINES = {
  東日本旅客鉄道: /^(JR|京浜東北線|相鉄・JR直通線)/, 東海旅客鉄道: /^JR(御殿場線|東海道線（熱海以西）)/, 東京地下鉄: /^(東京メトロ|丸ノ内線支線)/,
  東京都: /^(都営|都電|日暮里)/, 東武鉄道: /^東武/, 東急電鉄: /^東急/, 西武鉄道: /^西武/, 京成電鉄: /^(京成|東成田線)/, 新京成電鉄: /^京成松戸線/,
  京浜急行電鉄: /^京急/, 京王電鉄: /^京王/, 小田急電鉄: /^小田急/, 横浜市: /^横浜市営/, 秩父鉄道: /^秩父/, 相模鉄道: /^相鉄/, 関東鉄道: /^関東鉄道/,
  伊豆箱根鉄道: /^伊豆箱根/, 上毛電気鉄道: /^上毛/, 上信電鉄: /^上信/, 首都圏新都市鉄道: /^つくば/, 宇都宮ライトレール: /^宇都宮ライト/,
  千葉都市モノレール: /^千葉都市/, 多摩都市モノレール: /^多摩モノ/, 富士山麓電気鉄道: /^富士急/, 小湊鐵道: /^小湊/, 真岡鐵道: /^真岡/,
  わたらせ渓谷鐵道: /^わたらせ/, ゆりかもめ: /^ゆりかもめ/, 伊豆急行: /^伊豆急行/, 鹿島臨海鉄道: /^鹿島臨海/, 北総鉄道: /^北総/, 江ノ島電鉄: /^江ノ島/,
  いすみ鉄道: /^いすみ/, 横浜シーサイドライン: /^横浜シーサイド/, 埼玉新都市交通: /^埼玉新都市/, ひたちなか海浜鉄道: /^ひたちなか/, 東京モノレール: /^東京モノレール/,
  小田急箱根: /^箱根登山線/, 銚子電気鉄道: /^銚子/, 東葉高速鉄道: /^東葉/, 野岩鉄道: /^野岩/, 埼玉高速鉄道: /^埼玉高速/, 東京臨海高速鉄道: /^りんかい/,
  湘南モノレール: /^湘南モノ/, 山万: /^山万/, 流鉄: /^流鉄/, 横浜高速鉄道: /^(みなとみらい|東急こどもの国)/, 舞浜リゾートライン: /^ディズニー/, 芝山鉄道: /^芝山/,
};
// 収録しない駅（理由を必ず書く）
const EXCLUDED = {
  '久留里線|平山': '久留里〜上総亀山は廃止方針のため対象外', '久留里線|上総松丘': '同上', '久留里線|上総亀山': '同上',
  '常磐線|偕楽園': '臨時駅（梅まつり期間のみ営業）',
};

console.log('-- 国交省の駅名をそのまま入力して検索（欠落駅ゼロ） --');
const verify = (rows) => {
  const notFound = [], wrongPlace = [], noLine = [], noRoute = [], sameName = [], skipped = [];
  const routeCache = new Map();
  const canRoute = (s) => {
    if (s === '東京') return true;
    const e = computeRoutes(s, '東京').error;
    if (e !== 'AMBIGUOUS_STATION') return !e;
    // 両国・赤坂 など、同名駅の候補を提示する駅は、路線名を添えれば検索できることを確かめる
    return STATION_TO_LINES[s].every(({ line }) => computeRoutes(`${s} ${line}`, '東京').from === s);
  };
  const reachable = (s) => {
    if (!routeCache.has(s)) routeCache.set(s, canRoute(s));
    return routeCache.get(s);
  };
  for (const [operator, line, name, , lat, lon] of rows) {
    if (EXCLUDED[`${line}|${name}`]) { skipped.push(name); continue; }
    const label = `${operator} ${line} ${name}`;
    const here = (s) => { const c = coordOf(s); return !!c && kmBetween(c, [lat, lon]) < 1.5; };
    const r = resolveStation(name);
    const found = r.station ? [r.station] : (r.candidates || []);
    if (!found.length) { notFound.push(label); continue; }
    let hit = found.find(here);
    if (!hit) {
      // 同名の別駅（中野・大和 など）: 代表駅が選ばれるのは正しい。路線名を添えれば届くことを確かめる
      const mine = Object.keys(RAILWAY_LINES).find((l) => OPERATOR_LINES[operator]?.test(l) && RAILWAY_LINES[l].some((s) => s.startsWith(`${name}（`) && here(s)));
      const q = mine && resolveStation(`${name} ${mine}`);
      if (q?.station && here(q.station)) { hit = q.station; sameName.push(`${name}（${mine}）`); }
    }
    if (!hit) { wrongPlace.push(`${label} → ${found.join('/')}`); continue; }
    const re = OPERATOR_LINES[operator];
    // 同じ場所にある同名駅（両国／両国（大江戸線）など）は、どちらかが当該事業者の路線にあればよい
    const variants = [hit, ...found, ...Object.keys(STATION_TO_LINES).filter((s) => s.startsWith(`${name}（`))].filter((s) => here(s));
    if (!re || !variants.some((s) => (STATION_TO_LINES[s] || []).some((e) => re.test(e.line)))) noLine.push(`${label} → ${hit}`);
    if (!reachable(hit)) noRoute.push(label);
  }
  return { notFound, wrongPlace, noLine, noRoute, sameName, skipped };
};
for (const [title, rows, min] of [['関東1都6県', N02.kanto, 2300], ['伊豆・富士方面', N02.izu_fuji, 70]]) {
  const v = verify(rows);
  check(rows.length >= min, `${title}: 照合対象 ${rows.length}件（駅名 ${new Set(rows.map((r) => r[2])).size}種類）`);
  check(!v.notFound.length, `${title}: 見つからない駅 0`, v.notFound.join(' / '));
  check(!v.wrongPlace.length, `${title}: 別の場所の駅に解決される駅 0`, v.wrongPlace.join(' / '));
  check(!v.noLine.length, `${title}: 当該事業者の路線に載っていない駅 0`, v.noLine.join(' / '));
  check(!v.noRoute.length, `${title}: 東京駅まで経路が引けない駅 0`, v.noRoute.join(' / '));
  if (v.sameName.length) console.log(`    同名の別駅は路線名つきで確認: ${v.sameName.join('、')}`);
  if (v.skipped.length) console.log(`    収録対象外: ${v.skipped.join('、')}`);
}

console.log('-- 表記ゆれ・JRや路線名つきの入力 --');
for (const [q, want] of [
  ['茅ヶ崎', '茅ケ崎'], ['茅ケ崎', '茅ケ崎'], ['茅が崎', '茅ケ崎'], ['JR茅ヶ崎駅', '茅ケ崎'], ['茅ヶ崎 相模線', '茅ケ崎'],
  ['阿佐ケ谷', '阿佐ヶ谷'], ['向ケ丘遊園', '向ヶ丘遊園'], ['箱根ヶ崎', '箱根ケ崎'], ['市ケ谷', '市ヶ谷'], ['お茶の水', '御茶ノ水'], ['四ッ谷', '四ツ谷'],
  ['JR小田原', '小田原'], ['小田原駅', '小田原'], ['小田原市', '小田原'], ['東海道線 小田原', '小田原'], ['小田急小田原線 小田原', '小田原'],
  ['JR品川', '品川'], ['JR品川駅', '品川'], ['品川区', '品川'], ['Odawara', '小田原'], ['おだわら', '小田原'],
]) {
  const r = computeRoutes(q, want === '東京' ? '品川' : '東京');
  check(r.from === want, `${q} → ${want}`, JSON.stringify(r).slice(0, 160));
}
for (const q of ['旭区', '中央区']) check(!!computeRoutes(q, '東京').error, `${q}: 駅を推測しない`);

console.log('-- 停車駅と駅順（実際の列車に合わせた訂正の回帰防止） --');
const st = RAILWAY_LINES;
const order = (l, ...s) => { const i = st[l].indexOf(s[0]); return i >= 0 && s.every((x, k) => st[l][i + k] === x); };
for (const [l, no] of [
  ['JR東海道線', ['鶴見', '新子安', '東神奈川', '東戸塚']], ['JR常磐線快速', ['綾瀬', '亀有', '金町']], ['JR京葉線', ['西船橋']],
  ['JR埼京線', ['さいたま新都心']], ['横浜市営地下鉄ブルーライン', ['井土ヶ谷']], ['東武伊勢崎線', ['押上']],
]) check(!no.some((s) => st[l].includes(s)), `${l}: 停車しない ${no.join('・')} が無い`);
check(order('JR東海道線', '川崎', '横浜', '戸塚', '大船', '藤沢', '辻堂', '茅ケ崎', '平塚', '大磯', '二宮', '国府津', '鴨宮', '小田原', '早川', '根府川', '真鶴', '湯河原', '熱海'), '東海道線: 川崎〜熱海の駅順');
check(order('JR横須賀線', '大船', '北鎌倉', '鎌倉', '逗子', '東逗子', '田浦', '横須賀', '衣笠', '久里浜'), '横須賀線: 大船〜久里浜の駅順');
check(order('東京メトロ千代田線', '湯島', '根津', '千駄木', '西日暮里'), '千代田線: 湯島→根津→千駄木');
check(order('都営新宿線', '船堀', '一之江', '瑞江', '篠崎'), '新宿線: 船堀→一之江→瑞江→篠崎');
check(order('JR総武線各停', '津田沼', '幕張本郷', '幕張', '新検見川'), '総武線各停: 幕張本郷→幕張');
check(order('JR中央線各停', '武蔵境', '東小金井', '武蔵小金井', '国分寺'), '中央線: 武蔵境→東小金井→武蔵小金井');
check(!st['JR武蔵野線大宮支線'], '旅客停車のない大宮支線（西浦和〜与野）は収録しない');
check(st['箱根登山線'].length === 11 && st['箱根登山線'].at(-1) === '強羅', '箱根登山線: 小田原〜強羅の全11駅');

console.log('-- 東西南北の経路検索（実際の searchRoute を呼ぶ） --');
// [出発, 到着, 乗換の上限, 所要時間の下限, 上限]
const ROUTES = [
  ['茅ヶ崎', '築地', 2, 55, 95], ['小田原', '品川', 0, 65, 90], ['藤沢', '東京', 0, 40, 60], ['大船', '茅ヶ崎', 0, 8, 20], ['茅ヶ崎', '小田原', 0, 20, 40],
  ['小田原', '熱海', 0, 18, 32], ['横須賀', '東京', 0, 60, 90], ['高崎', '東京', 0, 95, 130], ['銚子', '東京', 1, 110, 170], ['日光', '東京', 1, 130, 185],
  ['JR小田原', 'JR品川', 0, 65, 90], ['水戸', '東京', 1, 110, 150], ['館山', '東京', 1, 100, 150], ['水上', '東京', 1, 150, 210], ['黒磯', '東京', 1, 140, 190],
  ['奥多摩', '東京', 2, 90, 145], ['西武秩父', '池袋', 1, 85, 125], ['強羅', '東京', 1, 100, 150], ['久里浜', '新宿', 1, 70, 115], ['橋本', '茅ヶ崎', 0, 40, 70],
  ['伊東', '東京', 1, 115, 160], ['伊豆急下田', '東京', 2, 180, 240], ['修善寺', '東京', 2, 150, 210], ['河口湖', '新宿', 2, 120, 185],
];
for (let i = 0; i < ROUTES.length; i += 6) {
  const part = ROUTES.slice(i, i + 6);
  const got = await Promise.all(part.map(([from, to]) => searchRoute({ from, to, language: 'ja' })));
  part.forEach(([from, to, maxT, lo, hi], k) => {
    const p = got[k].structuredContent || {};
    const s = p.routes?.[0]?.summary;
    check(p.status === 'SUCCESS' && s.transfers <= maxT && s.estimated_minutes >= lo && s.estimated_minutes <= hi,
      `${from}→${to}: ${s?.estimated_minutes}分 乗換${s?.transfers}`, JSON.stringify(p).slice(0, 200));
  });
}

console.log('-- 天気の区域（駅の所在地の予報を使う） --');
for (const [s, sub] of [['小田原', '140020'], ['箱根湯本', '140020'], ['熱海', '220020'], ['伊東', '220020'], ['三島', '220030'], ['河口湖', '190020'],
  ['茅ヶ崎', null], ['横須賀', null]]) { // null = 県の代表区域（神奈川県東部）と同じ
  check(placeToSubarea(s) === sub, `${s}: ${sub || '県の代表区域'}`, String(placeToSubarea(s)));
}

console.log('');
if (failures) { console.error(`❌ ${failures} 件の失敗`); process.exit(1); }
console.log('✅ ALL PASS');
process.exit(0);
