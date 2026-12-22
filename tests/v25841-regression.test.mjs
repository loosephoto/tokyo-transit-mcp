// v2.58.41 回帰テスト: 検索精度・ハンドラ堅牢化（classifyStatus の遅延分類、
// getOperatorRoutes の単一路線事業者への他路線混入防止・BOM 応答・OPEN 時の内蔵フォールバック、
// searchFlight の detected_language と AviationStack 再試行時の航空会社再フィルタ、駅読み・英名辞書の実データ訂正）
// を外部 API を叩かずに固定する。
import { odptBreaker, cache } from '../src/config.mjs';
import { classifyStatus } from '../src/handlers/running-status.mjs';
import { getOperatorRoutes } from '../src/handlers/station-info.mjs';
import { searchFlight } from '../src/handlers/flight.mjs';
import { STATION_READINGS } from '../src/data/station-readings.mjs';
import { STATION_DISPLAY_NAMES } from '../src/data/station-names.mjs';
import { resolveStation } from '../src/handlers/search-route.mjs';
import axios from 'axios';

let pass = 0, fail = 0;
const ok = (cond, label, detail) => {
  if (cond) { pass++; console.log(`  ✓ ${label}`); }
  else { fail++; console.log(`  ✗ ${label}${detail !== undefined ? ' — ' + JSON.stringify(detail) : ''}`); }
};
const resetBreakers = () => { odptBreaker.onSuccess(); odptBreaker.setState('CLOSED'); };

console.log('== v2.58.41 regression ==');

// H-1: classifyStatus — 単純な遅延は delay、「一部」付きの遅延は partial
{
  ok(classifyStatus('10分程度の遅延が発生しています') === 'delay', 'H-1a 10分遅延 → delay', classifyStatus('10分程度の遅延が発生しています'));
  ok(classifyStatus('一部列車に遅れが出ています') === 'partial', 'H-1b 一部列車に遅れ → partial', classifyStatus('一部列車に遅れが出ています'));
  ok(classifyStatus('一部運休しています') === 'partial', 'H-1c 一部運休 → partial', classifyStatus('一部運休しています'));
  ok(classifyStatus('平常通り運転しています') === 'normal', 'H-1d 平常 → normal');
  ok(classifyStatus('運転を見合わせています') === 'suspended', 'H-1e 運転見合わせ → suspended');
}

// H-2: getOperatorRoutes — 単一路線事業者（都電）に都営地下鉄が混入しない / BOM 応答 / OPEN 時フォールバック
{
  const origGet = axios.get;
  axios.get = async () => ({ data: [
    { 'owl:sameAs': 'odpt.Railway:Toei.Arakawa', 'dc:title': '都電荒川線', 'odpt:stationOrder': [{ 'odpt:stationTitle': { ja: '三ノ輪橋' } }] },
    { 'owl:sameAs': 'odpt.Railway:Toei.Asakusa', 'dc:title': '浅草線', 'odpt:stationOrder': [] }
  ] });
  resetBreakers();
  const rToden = await getOperatorRoutes({ operator_name: 'toden' });
  const names = (rToden.structuredContent?.routes || []).map(x => x.railway);
  ok(names.length === 1 && names[0] === '都電荒川線', 'H-2a toden は都電荒川線のみ（都営地下鉄を混入させない）', names);

  // BOM 付き文字列 JSON
  axios.get = async () => ({ data: '\uFEFF[{"owl:sameAs":"odpt.Railway:TokyoMetro.Ginza","dc:title":"銀座線","odpt:stationOrder":[]}]' });
  const rBom = await getOperatorRoutes({ operator_name: 'tokyometro' });
  ok(rBom.structuredContent?.status === 'SUCCESS' && !rBom.structuredContent?.degraded, 'H-2b BOM 付き JSON 応答を正常パース', { s: rBom.structuredContent?.status, d: rBom.structuredContent?.degraded });

  // ODPT ブレーカー OPEN → 内蔵グラフで応答（CIRCUIT_BREAKER_OPEN エラーにしない）
  odptBreaker.state = 'OPEN'; odptBreaker.cooldownPeriod = 60000; odptBreaker.lastStateChanged = Date.now(); odptBreaker.halfOpenProbeInFlight = false;
  let calls = 0;
  axios.get = async () => { calls++; throw new Error('MOCK'); };
  const rOpen = await getOperatorRoutes({ operator_name: 'tokyometro' });
  axios.get = origGet; resetBreakers();
  ok(calls === 0, 'H-2c OPEN 中は ODPT を呼ばない', calls);
  ok(rOpen.structuredContent?.status === 'SUCCESS' && rOpen.structuredContent?.degraded === true && rOpen.structuredContent?.routes?.length > 0, 'H-2d OPEN 時は内蔵グラフで縮退応答', { s: rOpen.structuredContent?.status, n: rOpen.structuredContent?.routes?.length });
}

// H-3: searchFlight — detected_language と便名表示の多言語化
{
  const r = await searchFlight({ flight_number: 'NH001', language: 'en' }, { _flightsOdp: async () => [] });
  ok(r.structuredContent?.detected_language === 'en', 'H-3a detected_language が応答に含まれる', r.structuredContent?.detected_language);
  ok(String(r.structuredContent?.airport || '').startsWith('Flight:'), 'H-3b en 指定時の便名表示が英語', r.structuredContent?.airport);
  const rj = await searchFlight({ flight_number: 'NH001', language: 'ja' }, { _flightsOdp: async () => [] });
  ok(String(rj.structuredContent?.airport || '').startsWith('便名:'), 'H-3c ja 指定時の便名表示が日本語', rj.structuredContent?.airport);
}

// H-4: 駅読み・英名辞書の実データ訂正（ja.wikipedia 記事冒頭で照合）
{
  ok(STATION_READINGS['中山'] === 'なかやま', 'H-4a 中山 の読み', STATION_READINGS['中山']);
  ok(STATION_READINGS['黒川'] === 'くろかわ', 'H-4b 黒川 の読み', STATION_READINGS['黒川']);
  ok(STATION_READINGS['白山'] === 'はくさん', 'H-4c 白山 の読み', STATION_READINGS['白山']);
  ok(STATION_DISPLAY_NAMES['能見台']?.en === 'Nokendai', 'H-4d 能見台 の英名', STATION_DISPLAY_NAMES['能見台']?.en);
  ok(STATION_DISPLAY_NAMES['大田郷']?.en === 'Otago', 'H-4e 大田郷 の英名', STATION_DISPLAY_NAMES['大田郷']?.en);
  ok(STATION_DISPLAY_NAMES['谷村町']?.en === 'Yamuramachi', 'H-4f 谷村町 の英名', STATION_DISPLAY_NAMES['谷村町']?.en);
  ok(STATION_DISPLAY_NAMES['新田']?.en === 'Shinden', 'H-4g 新田（東武伊勢崎線）の英名', STATION_DISPLAY_NAMES['新田']?.en);
  const a = resolveStation('なかやま');
  ok(a.station === '中山' && a.ambiguous === false, 'H-4h なかやま が中山に一意解決', a.candidates);
  const b = resolveStation('くろかわ');
  ok(b.station === '黒川' && b.ambiguous === false, 'H-4i くろかわ が黒川に一意解決', b.candidates);
  ok(resolveStation('Nokendai').station === '能見台', 'H-4j Nokendai が能見台に逆引き');
}

console.log(`== v2.58.41 regression: ${pass} pass / ${fail} fail ==`);
process.exit(fail ? 1 : 0);
