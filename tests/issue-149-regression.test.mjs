/**
 * 回帰テスト: #149 — 運休路線しか経路がない短距離区間で、運休区間を通常の経路見出しで出さず、
 * 近距離の徒歩代替（距離・所要時間・注意書き・重災害時は抑止）または代替なしの明示を返す。
 * オフライン決定的（axios.get 遮断＋jmaBreaker OPEN）。
 */
import assert from 'node:assert/strict';
import axios from 'axios';
import { cache, jmaBreaker } from '../src/config.mjs';
import { searchRoute } from '../src/handlers/search-route.mjs';

const origGet = axios.get;
let httpCalls = 0;
axios.get = async () => { httpCalls++; throw new Error('offline in test'); };
jmaBreaker.state = 'OPEN';
jmaBreaker.cooldownPeriod = 300000;
jmaBreaker.lastStateChanged = Date.now();

async function run(from, to, language = 'ja') {
  cache._store.clear();
  httpCalls = 0;
  return searchRoute({ from, to, language }, { _directOperatorDisruptions: [] });
}

try {
  // --- 再現手順: 上野→上野広小路（銀座線全線運休のフォールバック） ---
  {
    const r = await run('上野 -test 東京メトロ銀座線で人身事故', '上野広小路', 'ja');
    const sc = r.structuredContent;
    const txt = r.content?.[0]?.text || '';
    assert.equal(sc.status, 'EMERGENCY_MODE_ACTIVE');
    assert.equal(sc.route_operational, false);
    assert.equal(sc.routes_are_reference_only, true, '参考表示であることを明示');
    // 構造化出力: 代替経路の有無と理由
    assert.equal(sc.alternative_route?.available, true, '徒歩代替が利用可能');
    assert.equal(sc.alternative_route?.type, 'walk');
    assert.ok(sc.alternative_route.straight_line_distance_m > 0 && sc.alternative_route.straight_line_distance_m <= 1500);
    assert.ok(Number.isInteger(sc.alternative_route.walk_minutes) && sc.alternative_route.walk_minutes >= 1);
    assert.ok(String(sc.alternative_route.directions_url).includes('travelmode=walking'));
    assert.ok(sc.alternative_route.caution.length > 10, '安全上の注意が付く');
    // 本文: 徒歩代替が先頭側に出て、運休区間は参考表示
    assert.ok(txt.includes('🚶 代替案：上野から上野広小路まで徒歩'), '本文に徒歩代替');
    assert.ok(txt.includes('直線約824m・約10分'));
    assert.ok(txt.includes('徒歩距離・時間は直線距離ベースの概算です'));
    assert.ok(txt.includes('⚠️ 参考：運休区間を含む経路（現在利用できません）：上野 から 上野広小路'));
    assert.ok(txt.includes('⛔ [運転見合わせ中]'), '参考区間には運休マーク');
    assert.ok(!txt.includes('上野 から 上野広小路 までの経路'), '運休区間を通常の経路見出しで出さない');
    // 既存互換: routes に suspended セグメントは残る
    assert.equal(sc.routes?.[0]?.segments?.[0]?.suspended, true);
    assert.equal(httpCalls, 0, '-test は外部APIを呼ばない');
  }

  // --- 御徒町→上野広小路（JR山手線＋運休の銀座線が接続されるケース） ---
  {
    const r = await run('御徒町 -test 東京メトロ銀座線で人身事故', '上野広小路', 'ja');
    const sc = r.structuredContent;
    const txt = r.content?.[0]?.text || '';
    assert.equal(sc.route_operational, false);
    assert.equal(sc.alternative_route?.available, true);
    assert.ok(sc.alternative_route.straight_line_distance_m <= 1500);
    assert.ok(txt.includes('🚶 代替案：御徒町から上野広小路まで徒歩'));
    assert.ok(txt.includes('⚠️ 参考：運休区間を含む経路（現在利用できません）：御徒町 から 上野広小路'));
    assert.ok(!txt.includes('御徒町 から 上野広小路 までの経路'));
  }

  // --- 重災害（severity_level: emergency）は徒歩代替を抑止し、代替なしを明示 ---
  {
    const r = await run('上野 -test 台風@東京メトロ銀座線', '上野広小路', 'ja');
    const sc = r.structuredContent;
    const txt = r.content?.[0]?.text || '';
    assert.equal(sc.severity_level, 'emergency');
    assert.equal(sc.route_operational, false);
    assert.equal(sc.alternative_route?.available, false);
    assert.equal(sc.alternative_route?.reason, 'severe_disaster_suppression');
    assert.ok(sc.alternative_route.note.includes('現在利用できる経路はありません'));
    assert.ok(txt.includes('重災害時のため徒歩代替は案内しません'));
    assert.ok(!txt.includes('🚶 代替案'));
    assert.ok(txt.includes('⚠️ 参考：運休区間を含む経路（現在利用できません）'));
  }

  // --- 徒歩圏外（1.5km 超）は徒歩代替を出さず理由を明示 ---
  {
    const r = await run('浅草 -test 東京メトロ銀座線で人身事故', '上野広小路', 'ja');
    const sc = r.structuredContent;
    const txt = r.content?.[0]?.text || '';
    assert.equal(sc.route_operational, false);
    assert.equal(sc.alternative_route?.available, false);
    assert.equal(sc.alternative_route?.reason, 'walking_distance_too_far');
    assert.ok(sc.alternative_route.note.includes('現在利用できる経路はありません'));
    assert.ok(txt.includes('現在利用できる経路はありません'));
    assert.ok(!txt.includes('🚶 代替案'));
    assert.ok(!txt.includes('浅草 から 上野広小路 までの経路'));
  }

  // --- ja / en / zh の表示 ---
  {
    const en = await run('Ueno -test derailment@Ginza', 'Ueno-hirokoji', 'en');
    const enTxt = en.content?.[0]?.text || '';
    assert.ok(enTxt.includes('🚶 Alternative: walk from Ueno to Ueno-Hirokoji'));
    assert.ok(enTxt.includes('⚠️ Reference route (includes suspended sections; currently not usable)'));
    assert.ok(enTxt.includes('Walking distance/time are straight-line estimates'));

    const zh = await run('上野 -test 脱轨@银座线', '上野广小路', 'zh');
    const zhTxt = zh.content?.[0]?.text || '';
    assert.ok(zhTxt.includes('🚶 替代方案：'), 'zh: 徒歩代替');
    assert.ok(zhTxt.includes('⚠️ 参考路线（包含停运区间，当前不可用）'), 'zh: 参考路线见出し');
  }

  // --- 運行可能な通常経路には影響しない ---
  {
    const r = await run('上野 -test 遅延', '渋谷', 'ja');
    const sc = r.structuredContent;
    const txt = r.content?.[0]?.text || '';
    assert.equal(sc.route_operational, true);
    assert.equal(sc.alternative_route, undefined);
    assert.equal(sc.routes_are_reference_only, undefined);
    assert.ok(txt.includes('上野 から 渋谷 までの経路'), '通常の経路見出し');
    assert.ok(!txt.includes('参考：運休区間を含む経路'));
  }
} finally {
  axios.get = origGet;
  jmaBreaker.onSuccess();
}

console.log('✅ issue-149-regression tests: all passed');
