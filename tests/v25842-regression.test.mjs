// v2.58.42 回帰テスト: 依存更新（SDK 1.32.3 / axios 1.23.0 / zod 4.6.7）と低リスク修正
// （zod4 厳格な inputSchema、pickMaxTemp の null 区別、中国語「站」付き地域名、カタカナ「エキ」接尾辞、
//   -test 台風のオフライン決定性、protobuf 破損入力の境界検査、翻訳辞書の再利用、
//   static ツールの annotations）を外部 API を叩かずに固定する。
import { pickMaxTemp, resolveJmaArea } from '../src/advice/weather.mjs';
import { resolveStation } from '../src/handlers/search-route.mjs';
import { searchFerry } from '../src/handlers/ferry.mjs';
import { parseGtfsRtFeed } from '../src/lib/gtfs-realtime.mjs';
import { translateTrainInfoDetail } from '../src/lib/lang.mjs';
import { cache } from '../src/config.mjs';

let pass = 0, fail = 0;
const ok = (cond, label, detail) => {
  if (cond) { pass++; console.log(`  ✓ ${label}`); }
  else { fail++; console.log(`  ✗ ${label}${detail !== undefined ? ' — ' + JSON.stringify(detail) : ''}`); }
};

console.log('== v2.58.42 regression ==');

// H-1: pickMaxTemp は「データ無し」を null、「0℃」を 0 として区別する
{
  const empty = [{ areas: [{ area: { name: '東京' }, temps: ['', ''] }] }];
  const zero = [{ areas: [{ area: { name: '東京' }, temps: ['-3', '0'] }] }];
  const normal = [{ areas: [{ area: { name: '東京' }, temps: ['10', '20'] }] }];
  ok(pickMaxTemp(empty) === null, 'H-1a データ無しは null', pickMaxTemp(empty));
  ok(pickMaxTemp(zero) === 0, 'H-1b 0℃ は 0（null にしない）', pickMaxTemp(zero));
  ok(pickMaxTemp(normal) === 20, 'H-1c 通常の最高気温', pickMaxTemp(normal));
  ok(pickMaxTemp([]) === null, 'H-1d 空 timeSeries は null', pickMaxTemp([]));
}

// H-2: 中国語の「站」付き地域名（涩谷站・横滨站）が解決できる
{
  ok(resolveJmaArea('涩谷站') !== null, 'H-2a 涩谷站 が解決', resolveJmaArea('涩谷站'));
  ok(resolveJmaArea('横滨站') !== null, 'H-2b 横滨站 が解決', resolveJmaArea('横滨站'));
  ok(resolveJmaArea('东京站') !== null, 'H-2c 东京站 が解決', resolveJmaArea('东京站'));
}

// H-3: カタカナ「エキ」接尾辞（シブヤエキ）
{
  ok(resolveStation('シブヤエキ').station === '渋谷', 'H-3a シブヤエキ → 渋谷', resolveStation('シブヤエキ'));
  ok(resolveStation('しぶやえき').station === '渋谷', 'H-3b しぶやえき → 渋谷（回帰）');
}

// H-4: -test 台風 はオフラインでも決定的に SEVERE_WEATHER_ADVISORY を返す（外部 API 非依存）
{
  cache._store.clear();
  const r = await searchFerry(
    { from_port: '竹芝', to_port: '大島', test_mode: '台風', language: 'ja' },
    { _aiAdvice: '【テスト】台風シミュレーション' }
  );
  ok(r.structuredContent?.status === 'SEVERE_WEATHER_ADVISORY', 'H-4a -test 台風 が SEVERE_WEATHER_ADVISORY', r.structuredContent?.status);
  ok(r.structuredContent?.emergency_type === 'severe_weather', 'H-4b emergency_type が severe_weather', r.structuredContent?.emergency_type);
  ok(r.structuredContent?.test_mode === true, 'H-4c test_mode フラグ');
}

// H-5: protobuf 破損入力の境界検査（長さ超過・固定長途中・varint 過長）
{
  const badLen = Uint8Array.from([0x0a, 0x7f, 0x00]); // field1 length=127 が残り1バイトを超過
  let threw = false; try { parseGtfsRtFeed(badLen); } catch { threw = true; }
  ok(threw, 'H-5a 長さ超過フィールドで例外');
  const badFixed = Uint8Array.from([0x09, 0x01, 0x02]); // wireType=1(8byte) が不足
  threw = false; try { parseGtfsRtFeed(badFixed); } catch { threw = true; }
  ok(threw, 'H-5b 固定64フィールド途中で例外');
  const badVarint = Uint8Array.from([0x08, ...Array(12).fill(0x80)]); // varint が 12 バイト継続
  threw = false; try { parseGtfsRtFeed(badVarint); } catch { threw = true; }
  ok(threw, 'H-5c varint 過長で例外');
  // 正常系: 空の FeedMessage（0バイト）は空のエンティティ一覧
  const okFeed = parseGtfsRtFeed(new Uint8Array([]));
  ok(Array.isArray(okFeed.entities) && okFeed.entities.length === 0, 'H-5d 空フィードは例外にしない');
}

// H-6: 翻訳辞書の再利用（2回目以降も同じ結果・高速）
{
  const a = translateTrainInfoDetail('山手線で遅延が発生しています。', 'en');
  const b = translateTrainInfoDetail('山手線で遅延が発生しています。', 'en');
  ok(typeof a === 'string' && a.length > 0, 'H-6a 翻訳結果が空でない', a);
  ok(a === b, 'H-6b 再呼び出しで同じ結果（辞書キャッシュ）');
  ok(translateTrainInfoDetail('テスト', 'ja') === 'テスト', 'H-6c ja はそのまま返す');
}

console.log(`== v2.58.42 regression: ${pass} pass / ${fail} fail ==`);
process.exit(fail ? 1 : 0);
