/**
 * 回帰テスト: #154
 * - get_timetable で直通先の他社駅名（行先）がローマ字末尾の小文字のままにならず、
 *   日本語・英語・中国語の各言語表示名へ正しく変換されること
 * - 未登録の行先末尾でも小文字の羅列のままにならず先頭大文字化されること
 * 外部通信は axios.get モックで完全遮断する（オフライン決定的）。
 */
import assert from 'node:assert/strict';
import axios from 'axios';
import { cache, odptBreaker } from '../src/config.mjs';
import { isSqliteAvailable } from '../src/lib/sqlite-store.mjs';
import { GtfsSqliteIndex } from '../src/lib/gtfs-sqlite.mjs';
import { buildStaticStationRomanToJa } from '../src/handlers/search-route.mjs';
import { getTimetable } from '../src/handlers/timetable.mjs';

const origGet = axios.get;

function blockNetwork() {
  axios.get = async (url) => {
    throw new Error(`OFFLINE: ${url}`);
  };
}

function resetState() {
  cache._store.clear();
  odptBreaker.onSuccess();
  blockNetwork();
}

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    resetState();
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed++;
    console.error(`  ✗ ${name} — ${err?.stack || err?.message || err}`);
  }
}

console.log('=== issue #154 regression tests ===');

try {
  await test('#154: buildStaticStationRomanToJa が報告 9 駅と代表直通先をすべて日本語化できる', () => {
    const map = buildStaticStationRomanToJa();
    const expected = {
      kitakoshigaya: '北越谷',
      seijogakuenmae: '成城学園前',
      chuorinkan: '中央林間',
      shinyokohama: '新横浜',
      minamikurihashi: '南栗橋',
      urawamisono: '浦和美園',
      motomachichukagai: '元町・中華街',
      shinrinkoen: '森林公園',
      mukogaokayuen: '向ヶ丘遊園',
      tobudobutsukoen: '東武動物公園',
      shakujikoen: '石神井公園',
      hanedaairportdomesticterminal: '羽田空港第1・第2ターミナル',
      naritaairportterminal1: '成田空港',
      wakoshi: '和光市',
      kotesashi: '小手指',
      honatsugi: '本厚木',
      karakida: '唐木田',
    };
    for (const [k, ja] of Object.entries(expected)) {
      assert.equal(map[k], ja, `romanToJa[${k}] expected ${ja}, got ${map[k]}`);
    }
  });

  if (isSqliteAvailable()) {
    await test('#154: SQLite 索引経由・秋葉原の日比谷線「北越谷」行が ja/en/zh で正しく表示される', async () => {
      const idx = new GtfsSqliteIndex({ dbPath: ':memory:' });
      try {
        const now = Date.now();
        idx.indexOdptTimetable(
          'odpt.Railway:TokyoMetro.Hibiya',
          'Weekday',
          [
            {
              'odpt:train': 'odpt.Train:TokyoMetro.Hibiya.H0810',
              'odpt:trainType': 'odpt.TrainType:TokyoMetro.Local',
              'odpt:railDirection': 'odpt.RailDirection:TokyoMetro.KitaSenju',
              'odpt:destinationStation': ['odpt.Station:Tobu.Isesaki.KitaKoshigaya'],
              'odpt:trainTimetableObject': [
                { 'odpt:departureStation': 'odpt.Station:TokyoMetro.Hibiya.Akihabara', 'odpt:departureTime': '08:10' },
              ],
            },
          ],
          { ttlMs: 60_000, now }
        );
        // L1 の stationRomanToJa はあえて未投入とし、静的辞書構築経路を検証する
        cache.set(`${cache.trainTimetable.key}:railways`, ['odpt.Railway:TokyoMetro.Hibiya'], 60_000);
        const jaRes = (await getTimetable(
          { station_name: '秋葉原', railway: '日比谷線', date: '2027-01-04', after: '08:00', language: 'ja' },
          { _gtfsIndex: idx }
        )).structuredContent;
        assert.equal(jaRes.status, 'SUCCESS', JSON.stringify(jaRes));
        assert.equal(jaRes.timetable[0].destination, '北越谷');

        const enRes = (await getTimetable(
          { station_name: '秋葉原', railway: '日比谷線', date: '2027-01-04', after: '08:00', language: 'en' },
          { _gtfsIndex: idx }
        )).structuredContent;
        assert.equal(enRes.status, 'SUCCESS');
        assert.equal(enRes.timetable[0].destination, 'Kita-koshigaya');

        const zhRes = (await getTimetable(
          { station_name: '秋葉原', railway: '日比谷線', date: '2027-01-04', after: '08:00', language: 'zh' },
          { _gtfsIndex: idx }
        )).structuredContent;
        assert.equal(zhRes.status, 'SUCCESS');
        assert.equal(zhRes.timetable[0].destination, '北越谷');
      } finally {
        idx.close();
      }
    });

    await test('#154: SQLite 索引経由・大手町の直通先行先（成城学園前/中央林間/新横浜）が ja/en/zh で正しく表示される', async () => {
      const idx = new GtfsSqliteIndex({ dbPath: ':memory:' });
      try {
        const now = Date.now();
        const cases = [
          { rw: 'odpt.Railway:TokyoMetro.Chiyoda', dest: 'odpt.Station:Odakyu.Odawara.SeijogakuenMae', time: '08:05' },
          { rw: 'odpt.Railway:TokyoMetro.Hanzomon', dest: 'odpt.Station:Tokyu.DenEnToshi.ChuoRinkan', time: '08:12' },
          { rw: 'odpt.Railway:Toei.Mita', dest: 'odpt.Station:Tokyu.ShinYokohama.ShinYokohama', time: '08:18' },
        ];
        for (const c of cases) {
          idx.indexOdptTimetable(
            c.rw,
            'Weekday',
            [
              {
                'odpt:train': `odpt.Train:${c.rw}.${c.time}`,
                'odpt:trainType': 'odpt.TrainType:Local',
                'odpt:railDirection': 'odpt.RailDirection:Outbound',
                'odpt:destinationStation': [c.dest],
                'odpt:trainTimetableObject': [
                  { 'odpt:departureStation': `odpt.Station:${c.rw.replace('odpt.Railway:', '')}.Otemachi`, 'odpt:departureTime': c.time },
                ],
              },
            ],
            { ttlMs: 60_000, now }
          );
        }
        cache.set(`${cache.trainTimetable.key}:railways`, cases.map(c => c.rw), 60_000);

        const langExpect = {
          ja: ['成城学園前', '中央林間', '新横浜'],
          en: ['Seijogakuen-Mae', 'Chuo-Rinkan', 'Shin-Yokohama'],
          zh: ['成城学园前', '中央林间', '新横滨'],
        };
        for (const [lang, expectedDests] of Object.entries(langExpect)) {
          const rwArgs = ['千代田線', '半蔵門線', '都営三田線'];
          for (let i = 0; i < rwArgs.length; i++) {
            const sc = (await getTimetable(
              { station_name: '大手町', railway: rwArgs[i], date: '2027-01-04', after: '08:00', language: lang },
              { _gtfsIndex: idx }
            )).structuredContent;
            assert.equal(sc.status, 'SUCCESS', `${lang}/${rwArgs[i]}: ${JSON.stringify(sc)}`);
            assert.equal(sc.timetable[0].destination, expectedDests[i], `${lang}/${rwArgs[i]}`);
          }
        }
      } finally {
        idx.close();
      }
    });

    await test('#154: 未登録の行先末尾は小文字のままにせず先頭大文字化して返す', async () => {
      const idx = new GtfsSqliteIndex({ dbPath: ':memory:' });
      try {
        const now = Date.now();
        idx.indexOdptTimetable(
          'odpt.Railway:TokyoMetro.Hibiya',
          'Weekday',
          [
            {
              'odpt:train': 'odpt.Train:TokyoMetro.Hibiya.H0899',
              'odpt:trainType': 'odpt.TrainType:TokyoMetro.Local',
              'odpt:railDirection': 'odpt.RailDirection:TokyoMetro.KitaSenju',
              'odpt:destinationStation': ['odpt.Station:TestOp.TestLine.Futureunknown'],
              'odpt:trainTimetableObject': [
                { 'odpt:departureStation': 'odpt.Station:TokyoMetro.Hibiya.Akihabara', 'odpt:departureTime': '08:55' },
              ],
            },
          ],
          { ttlMs: 60_000, now }
        );
        cache.set(`${cache.trainTimetable.key}:railways`, ['odpt.Railway:TokyoMetro.Hibiya'], 60_000);
        const sc = (await getTimetable(
          { station_name: '秋葉原', railway: '日比谷線', date: '2027-01-04', after: '08:00', language: 'ja' },
          { _gtfsIndex: idx }
        )).structuredContent;
        assert.equal(sc.status, 'SUCCESS');
        assert.equal(sc.timetable[0].destination, 'Futureunknown');
      } finally {
        idx.close();
      }
    });
  }
} finally {
  axios.get = origGet;
  cache._store.clear();
  odptBreaker.onSuccess();
}

console.log(`\n=== issue #154 regression tests: ${passed} pass / ${failed} fail ===`);
if (failed > 0) process.exit(1);
