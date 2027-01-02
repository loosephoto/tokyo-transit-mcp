/**
 * 回帰テスト: 地理院タイル CDN（cyberjapandata.gsi.go.jp/xyz/skhb01..08）ライブ取得・重複排除・サーキットブレイカー
 * 外部通信は axios.get モックで完全遮断する（オフライン決定的）。
 */
import assert from 'node:assert/strict';
import axios from 'axios';
import { cache, gsiTileBreaker } from '../src/config.mjs';
import {
  GSI_TILE_HAZARD_LAYERS,
  latLonToGsiTileCoords,
  fetchGsiTileEmergencyShelters,
  extractShelterCandidatesFromFeatures,
  getGroundEmergencyShelters,
} from '../src/advice/earthquake.mjs';

const origGet = axios.get;
const origGetStale = cache.getStale.bind(cache);
let httpCalls = [];

function resetState() {
  cache._store.clear();
  cache.getStale = origGetStale;
  gsiTileBreaker.onSuccess();
  gsiTileBreaker.setState('CLOSED');
  httpCalls = [];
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

console.log('=== gsi tile shelters regression tests ===');

try {
  await test('latLonToGsiTileCoords: タイル中央は1枚、境界付近は隣接タイル含む複数枚', async () => {
    assert.equal(Object.keys(GSI_TILE_HAZARD_LAYERS).length, 8);
    // 渋谷（タイル中央付近）
    const shibuya = latLonToGsiTileCoords(35.658, 139.7016, 10);
    assert.equal(shibuya.length, 1);
    assert.equal(shibuya[0].primary, true);
    assert.equal(shibuya[0].x, 909);
    assert.equal(shibuya[0].y, 403);

    // 駒込（北端付近）
    const komagome = latLonToGsiTileCoords(35.7365, 139.7469, 10);
    assert.ok(komagome.length >= 2, `komagome tiles=${komagome.length}`);
    assert.equal(komagome.filter(t => t.primary).length, 1);
  });

  await test('skhb 形式パース・隣接タイル重複排除・disasterN=0 除外', async () => {
    const dupFeature = {
      type: 'Feature',
      properties: { name: '境界避難所A', address: '東京都北区1-1', remarks: '2階以上', disaster4: 1 },
      geometry: { type: 'Point', coordinates: [139.747, 35.737] },
    };
    const excludedFeature = {
      type: 'Feature',
      properties: { name: '非対応施設B', address: '東京都北区1-2', disaster4: 0 },
      geometry: { type: 'Point', coordinates: [139.7469, 35.7365] },
    };
    const otherFeature = {
      type: 'Feature',
      properties: { name: '避難所C', address: '東京都文京区1-1', remarks: null, disaster4: 1 },
      geometry: { type: 'Point', coordinates: [139.748, 35.735] },
    };
    const cands = extractShelterCandidatesFromFeatures(
      [dupFeature, dupFeature, excludedFeature, otherFeature],
      '地震',
      'earthquake',
      { lat: 35.7365, lon: 139.7469 }
    );
    assert.equal(cands.length, 2, '重複排除と disaster4=0 除外が効く');
    assert.equal(cands[0].name, '境界避難所A');
    assert.equal(cands[0].remarks, '2階以上');
    assert.equal(cands[1].name, '避難所C');
    assert.equal(cands[1].remarks, undefined);
  });

  await test('404 タイル（空タイル）はエラーにせず正常扱い', async () => {
    axios.get = async (url) => {
      httpCalls.push(String(url));
      if (String(url).includes('/909/402.geojson')) {
        const err = new Error('Not Found');
        err.response = { status: 404 };
        throw err;
      }
      return {
        data: {
          type: 'FeatureCollection',
          features: [
            {
              type: 'Feature',
              properties: { name: '駒込避難所', address: '東京都文京区', disaster4: 1 },
              geometry: { type: 'Point', coordinates: [139.747, 35.736] },
            },
          ],
        },
      };
    };
    const res = await fetchGsiTileEmergencyShelters(35.7365, 139.7469, 'earthquake');
    assert.equal(res.available, true);
    assert.equal(res.features.length, 1);
    assert.equal(gsiTileBreaker.state, 'CLOSED', '404 でブレイカーが失敗カウントされない');

    // 2回目はキャッシュ命中（通信なし）
    httpCalls = [];
    const res2 = await fetchGsiTileEmergencyShelters(35.7365, 139.7469, 'earthquake');
    assert.equal(httpCalls.length, 0);
    assert.equal(res2.from_cache, true);
    assert.equal(res2.fetched_at, res.fetched_at);
  });

  await test('サーキットブレイカー: 3回連続失敗で OPEN になり4回目は通信0件で即フォールバック', async () => {
    axios.get = async (url) => {
      httpCalls.push(String(url));
      throw new Error('timeout of 5000ms exceeded');
    };

    // 3 回失敗させて OPEN へ
    for (let i = 0; i < 3; i++) {
      const r = await getGroundEmergencyShelters('渋谷', 'earthquake', 'ja');
      assert.equal(r.data_available, true);
      assert.equal(r.data_freshness, 'snapshot');
      assert.equal(r.snapshot_fallback, true);
    }
    assert.equal(httpCalls.length, 3);
    assert.equal(gsiTileBreaker.state, 'OPEN');

    // 4 回目は通信 0 件で即スナップショットフォールバック
    httpCalls = [];
    const r4 = await getGroundEmergencyShelters('渋谷', 'earthquake', 'ja');
    assert.equal(httpCalls.length, 0, 'OPEN 中は通信しない');
    assert.equal(r4.data_available, true);
    assert.equal(r4.data_freshness, 'snapshot');
    assert.equal(r4.upstream_error, 'Circuit breaker OPEN');

    // disableOfflineFallback 指定時は upstream_fetch_failed
    const r5 = await getGroundEmergencyShelters('渋谷', 'earthquake', 'ja', { disableOfflineFallback: true });
    assert.equal(r5.data_available, false);
    assert.equal(r5.reason, 'upstream_fetch_failed');
  });

  await test('live -> cached -> stale の as_of 維持（地理院タイル URL）', async () => {
    axios.get = async (url) => {
      httpCalls.push(String(url));
      return {
        data: {
          type: 'FeatureCollection',
          features: [
            {
              type: 'Feature',
              properties: { name: 'ライブタイル避難所', address: '東京都渋谷区1-1', disaster4: 1 },
              geometry: { type: 'Point', coordinates: [139.705, 35.66] },
            },
          ],
        },
      };
    };

    const rLive = await getGroundEmergencyShelters('渋谷', 'earthquake', 'ja');
    assert.equal(rLive.data_freshness, 'live');
    assert.ok(rLive.source_url.startsWith('https://cyberjapandata.gsi.go.jp/xyz/skhb04/10/'));
    assert.equal(rLive.candidates[0].name, 'ライブタイル避難所');

    const rCached = await getGroundEmergencyShelters('渋谷', 'earthquake', 'ja');
    assert.equal(rCached.data_freshness, 'cached');
    assert.equal(rCached.as_of, rLive.as_of);
    assert.equal(httpCalls.length, 1);

    const staleIso = '2026-12-25T00:13:55.000Z';
    cache._store.clear();
    axios.get = async () => { throw new Error('network down'); };
    cache.getStale = () => ({
      fetchedAt: Date.parse(staleIso),
      data: { available: true, source_url: rLive.source_url, features: [
        { type: 'Feature', properties: { name: 'stale避難所', address: 'A', disaster4: 1 }, geometry: { type: 'Point', coordinates: [139.705, 35.66] } },
      ] },
    });
    const rStale = await getGroundEmergencyShelters('渋谷', 'earthquake', 'ja');
    assert.equal(rStale.data_freshness, 'stale');
    assert.equal(rStale.as_of, staleIso);
    assert.equal(rStale.candidates[0].name, 'stale避難所');
  });
} finally {
  axios.get = origGet;
  cache.getStale = origGetStale;
  resetState();
}

console.log(`\n=== gsi tile shelters regression tests: ${passed} pass / ${failed} fail ===`);
if (failed > 0) process.exit(1);
