// 関東全域への拡張（茨城・栃木・群馬・千葉・神奈川の未収録路線）の回帰テスト
// 実行: node tests/kanto-expansion.test.mjs （外部 API 不要）
import { RAILWAY_LINES, LONG_TERM_SUSPENSIONS, DISTANCE_TIMED_LINES } from '../src/data/railway-lines.mjs';
import { KANTO_STATION_COORDS, KANTO_STATION_DISPLAY_NAMES, STATION_NAME_KANTO, KANTO_SUBAREA } from '../src/data/kanto-stations.mjs';
import { STATION_DISPLAY_NAMES, LINE_DISPLAY_NAMES } from '../src/data/station-names.mjs';
import { STATION_COORDS_EXTRA } from '../src/data/station-coords-extra.mjs';
import { STATION_READINGS } from '../src/data/station-readings.mjs';
import { computeRoutes, getDestinationCulturalFacilities, resolveStation, buildDisplayText, buildSuspensionNotices, STATION_TO_LINES } from '../src/handlers/search-route.mjs';
import { stationToJmaArea, placeToSubarea, prefectureCodeFromCoords } from '../src/advice/weather.mjs';
import { getOperatorRoutes } from '../src/handlers/station-info.mjs';

let failures = 0;
const ok = (m) => console.log(`  ✓ ${m}`);
const check = (cond, m, extra = '') => { if (cond) ok(m); else { failures++; console.error(`  ✗ ${m} ${extra}`); } };
const route = (a, b) => { const r = computeRoutes(a, b); return r.error ? r : r.routes[0]; };

console.log('-- データの整合 --');
{
  const all = new Set(Object.values(RAILWAY_LINES).flat());
  const names = Object.keys(KANTO_STATION_COORDS);
  check(names.length === 504, `追加駅 504（実際 ${names.length}）`);
  check(names.every(s => all.has(s)), '座標だけで路線に無い駅が無い');
  const miss = names.filter(s => !STATION_DISPLAY_NAMES[s]?.en || !STATION_DISPLAY_NAMES[s]?.zh || !STATION_READINGS[s] || !STATION_COORDS_EXTRA[s]);
  check(!miss.length, '全追加駅に英語・中国語・読み・座標がある', miss.join(','));
  const bad = Object.entries(STATION_NAME_KANTO).filter(([, v]) => !all.has(v));
  check(!bad.length, '別名の解決先がすべて実在駅', JSON.stringify(bad));
  const noLine = Object.keys(RAILWAY_LINES).filter(l => DISTANCE_TIMED_LINES[l] && !LINE_DISPLAY_NAMES[l]);
  check(!noLine.length, '郊外路線に英中の路線名がある', noLine.join(','));
  check(Object.keys(DISTANCE_TIMED_LINES).every(l => RAILWAY_LINES[l]), 'DISTANCE_TIMED_LINES の路線が実在');
}

console.log('-- 孤立駅が無い --');
{
  const iso = Object.keys(STATION_TO_LINES).filter(s => s !== '東京' && computeRoutes('東京', s).error === 'NO_ROUTE');
  check(!iso.length, '全駅が東京駅から到達可能', iso.join(','));
}

console.log('-- 名前解決（日英中・かな・別名・同名駅） --');
for (const [q, want] of [
  ['銚子', '銚子'], ['Choshi', '銚子'], ['铫子', '銚子'], ['ちょうし', '銚子'], ['Awa-Kamogawa', '安房鴨川'], ['AwaKamogawa', '安房鴨川'],
  ['姉ヶ崎', '姉ケ崎'], ['袖ヶ浦', '袖ケ浦'], ['竜王峡', '龍王峡'], ['水上', '水上'], ['みなかみ', '水上'], ['京成千葉', '京成千葉'],
  ['中野', '中野'], ['なかの', '中野'], ['大和', '大和'], ['平和台', '平和台'], ['足柄', '足柄'],
  ['中野（わたらせ渓谷線）', '中野（わたらせ渓谷線）'], ['中野 わたらせ渓谷線', '中野（わたらせ渓谷線）'], ['大和 水戸線', '大和（水戸線）'],
  ['平和台 流山線', '平和台（流山線）'], ['赤坂 上毛線', '赤坂（上毛線）'], ['永田 外房線', '永田（外房線）'],
  ['マザー牧場', '君津'], ['鴨川シーワールド', '安房鴨川'], ['草津温泉', '長野原草津口'], ['Hitachi Seaside Park', '勝田'],
]) {
  const r = resolveStation(q);
  check(r.station === want, `${q} → ${want}`, JSON.stringify(r));
}
for (const q of ['永田', '赤坂', '神戸', '長野', '大津']) {
  check(resolveStation(q).ambiguous === true, `${q}: 無言で推測せず候補を提示`, JSON.stringify(resolveStation(q)));
}

console.log('-- 経路と所要時間 --');
for (const [a, b, max, lo, hi] of [
  ['千葉', '銚子', 0, 85, 125], ['高崎', '水上', 0, 55, 80], ['大宮', '高崎', 0, 75, 100], ['大宮', '宇都宮', 0, 70, 95],
  ['上野', '水戸', 0, 110, 140], ['千葉', '安房鴨川', 0, 100, 130], ['渋川', '大前', 0, 80, 105], ['宇都宮', '日光', 0, 38, 55],
  ['我孫子', '成田', 0, 30, 50], ['東京', '館山', 1, 100, 150], ['新宿', '大月', 1, 65, 100], ['新杉田', '金沢八景', 0, 20, 40],
]) {
  const r = route(a, b);
  check(!r.error && r.summary.transfers <= max && r.summary.estimated_minutes >= lo && r.summary.estimated_minutes <= hi,
    `${a}→${b}: 乗換${r.summary?.transfers} ${r.summary?.estimated_minutes}分`, r.error || '');
}
{
  const r = route('新宿', '小田原');
  check(r.summary.transfers === 0, `新宿→小田原 は従来どおり乗換なし（${r.segments[0].line}）`);
}

console.log('-- 長期運休区間 --');
{
  check(LONG_TERM_SUSPENSIONS.every(s => /^\d{4}-\d{2}-\d{2}$/.test(s.as_of) && s.url && s.note.ja && s.note.en && s.note.zh), '運休情報に時点・出典・3言語がある');
  const r = route('五井', '大原');
  check(!r.suspensions && !r.segments.some(s => /小湊|いすみ/.test(s.line)), '五井→大原: 運休中の小湊・いすみを避ける', JSON.stringify(r.segments));
  const o = route('東京', '大多喜');
  check(o.suspensions?.length >= 1, '大多喜: 他に経路が無いので運休の注意付きで返す');
  const t = route('五井', '高滝');
  check(!t.suspensions, '五井→高滝: 運転区間なので注意は付かない');
  for (const [l, re] of [['ja', /⛔ 列車運休中/], ['en', /⛔ No trains/], ['zh', /⛔ 列车停运/]]) {
    check(re.test(buildDisplayText({ long_term_suspensions: buildSuspensionNotices(o.suspensions, l) }, l)), `${l}: 本文に運休注意が出る`);
  }
  check(!RAILWAY_LINES['JR久留里線'].includes('上総亀山'), '廃止方針の 久留里〜上総亀山 は収録しない');
}

console.log('-- 天気の区域 --');
{
  const bad = Object.entries(KANTO_SUBAREA).filter(([s, sub]) => stationToJmaArea(s).slice(0, 2) !== sub.slice(0, 2)).map(([s]) => s);
  check(!bad.length, '県コードと一次細分区域が一致', bad.join(','));
  const no = Object.entries(KANTO_STATION_COORDS).filter(([s, c]) => !KANTO_SUBAREA[s] && /^(08|09|10|11|12|13|14)/.test(prefectureCodeFromCoords(...c) || '')).map(([s]) => s);
  check(!no.length, '関東の追加駅すべてに区域がある', no.join(','));
  check(placeToSubarea('水上') === '100020' && placeToSubarea('館山') === '120030' && placeToSubarea('Choshi') === '120020', '水上=群馬北部 / 館山=千葉南部 / Choshi=千葉北東部');
  check(placeToSubarea('大島') === '130020' && placeToSubarea('大島駅') === null, '離島と都内の「大島」の区別は従来どおり');
}

console.log('-- 観光地 --');
{
  const n = getDestinationCulturalFacilities('東武日光').map(f => f.name);
  check(!n.includes('華厳の滝'), 'バスが必要な施設を「徒歩約5分」と案内しない', n.join(','));
  check(getDestinationCulturalFacilities('上州富岡').some(f => f.name === '富岡製糸場' && f.walk_min === 15), '徒歩圏の施設は徒歩時間つきで案内する');
}

console.log('-- 事業者 --');
for (const [k, n] of [['joshin', 21], ['choshi', 10], ['moka', 17], ['isumi', 14], ['seasideline', 14], ['utsunomiyalrt', 19]]) {
  const r = await getOperatorRoutes({ operator_name: k, language: 'ja' });
  const p = r.structuredContent || JSON.parse(r.content.at(-1).text);
  check(p.status === 'SUCCESS' && p.routes?.[0]?.station_count === n, `${k}: ${n}駅`, JSON.stringify(p).slice(0, 200));
}

console.log('');
if (failures) { console.error(`❌ ${failures} 件の失敗`); process.exit(1); }
console.log('✅ ALL PASS');
process.exit(0);
