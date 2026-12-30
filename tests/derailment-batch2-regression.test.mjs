/**
 * 回帰テスト（バッチ2）: 区間運休・折り返し運転パーサ＋駅間エッジ封鎖＋折り返し終端駅乗換アナウンス、
 * 脱線単体分類、preferredStartLine 封鎖時の他路線迂回、-test 路線指定迂回、無関係路線運休切り分け。
 * 外部通信ゼロで決定的に検証する。
 */
import assert from 'node:assert/strict';
import axios from 'axios';
import { cache, jmaBreaker, odptBreaker } from '../src/config.mjs';
import { RAILWAY_LINES } from '../src/data/railway-lines.mjs';
import { parseLineDisruption } from '../src/lib/train-status.mjs';
import { classifyStatus } from '../src/handlers/running-status.mjs';
import { alertsToRunningLines } from '../src/lib/gtfs-realtime.mjs';
import { searchRoute, computeRoutes } from '../src/handlers/search-route.mjs';

// --- #2 単体: parseLineDisruption ---
{
  const marunouchi = RAILWAY_LINES['東京メトロ丸ノ内線'];
  const p1 = parseLineDisruption(
    '東京メトロ丸ノ内線',
    '10時05分頃、新宿駅で発生した列車脱線事故のため、池袋〜新宿駅間で運転を見合わせています。新宿〜荻窪駅間で折り返し運転を行っています。',
    marunouchi
  );
  assert.equal(p1.fullLineSuspended, false, '区間運休は全線封鎖でない');
  assert.equal(p1.suspendedSections.length, 1);
  assert.equal(p1.suspendedSections[0].from, '池袋');
  assert.equal(p1.suspendedSections[0].to, '新宿');
  assert.equal(p1.turnbackSections.length, 1);
  assert.equal(p1.turnbackSections[0].from, '新宿');
  assert.equal(p1.turnbackSections[0].to, '荻窪');
  assert.equal(p1.blockedEdges.has('茗荷谷@東京メトロ丸ノ内線|後楽園@東京メトロ丸ノ内線'), true, '運休区間エッジが封鎖される');
  assert.equal(p1.blockedEdges.has('新中野@東京メトロ丸ノ内線|中野坂上@東京メトロ丸ノ内線'), false, '折り返し区間エッジは通行可能');

  // 折り返し区間のみ記載（運休区間の明記なし）
  const ginza = RAILWAY_LINES['東京メトロ銀座線'];
  const p2 = parseLineDisruption(
    '東京メトロ銀座線',
    '脱線トラブルのため、新橋〜浅草駅間で折り返し運転を行っています。',
    ginza
  );
  assert.equal(p2.fullLineSuspended, false, '折り返し区間明記なら全線封鎖でない');
  assert.equal(p2.turnbackSections.length, 1);
  assert.equal(p2.blockedEdges.has('渋谷@東京メトロ銀座線|表参道@東京メトロ銀座線'), true, '折り返し区間外は封鎖');
  assert.equal(p2.blockedEdges.has('上野@東京メトロ銀座線|稲荷町@東京メトロ銀座線'), false, '折り返し区間内は通行可能');
}

// --- #7: 脱線単体速報の分類 ---
{
  assert.equal(classifyStatus('脱線事故が発生しました。'), 'suspended', 'classifyStatus: 脱線単体 → suspended');
  const g = alertsToRunningLines([{ id: 'd1', alert: { header: '運行情報', description: '脱線事故が発生しました。', routes: ['M'] } }]);
  assert.equal(g[0].status, 'suspended', 'GTFS-RT: 脱線単体 → suspended');
}

// --- #11: preferredStartLine 封鎖時の他路線フォールバック迂回 ---
{
  const r = computeRoutes('山手線 東京', '渋谷', { blockedLines: ['JR山手線'] });
  assert.ok(r.routes && r.routes.length > 0, '#11: 山手線指定でも封鎖時は他路線で迂回成功');
  assert.ok(r.routes[0].segments.every(s => s.line !== 'JR山手線'), '#11: 封鎖された山手線を使わない');
}

// --- E2E モック検証 (#2, #13) ---
const origGet = axios.get;
jmaBreaker.state = 'OPEN';
jmaBreaker.cooldownPeriod = 300000;
jmaBreaker.lastStateChanged = Date.now();

async function runMockRoute(mockByOp, args) {
  cache._store.clear();
  odptBreaker.onSuccess();
  axios.get = async (url, opts) => {
    if (String(url).includes('odpt:TrainInformation')) {
      const op = opts?.params?.['odpt:operator']?.replace('odpt.Operator:', '') || '';
      return { data: mockByOp[op] || [] };
    }
    if (String(url).includes('gbfs')) return { data: { data: { stations: [] } } };
    throw new Error(`Unexpected HTTP call: ${url}`);
  };
  try {
    return await searchRoute(args);
  } finally {
    axios.get = origGet;
  }
}

try {
  const marunouchiPartialMock = {
    TokyoMetro: [{
      'odpt:railway': 'odpt.Railway:TokyoMetro.Marunouchi',
      'odpt:trainInformationStatus': { ja: '運転見合わせ' },
      'odpt:trainInformationText': { ja: '10時05分頃、新宿駅で発生した列車脱線事故のため、池袋〜新宿駅間で運転を見合わせています。新宿〜荻窪駅間で折り返し運転を行っています。' }
    }]
  };

  // #2 E2E-A: 折り返し運転区間内（新中野→荻窪）は丸ノ内線で直通可能＋折り返し注記
  const rInner = await runMockRoute(marunouchiPartialMock, { from: '新中野', to: '荻窪', language: 'ja' });
  const scInner = rInner.structuredContent;
  const txtInner = rInner.content?.[0]?.text || '';
  assert.equal(scInner.route_operational, true, '#2A: 折り返し区間内は運行可能');
  assert.equal(scInner.routes?.[0]?.segments?.length, 1);
  assert.equal(scInner.routes?.[0]?.segments?.[0]?.line, '東京メトロ丸ノ内線');
  assert.equal(scInner.routes?.[0]?.segments?.[0]?.turnback, true, '#2A: セグメントに turnback=true');
  assert.equal(scInner.routes?.[0]?.segments?.[0]?.suspended, undefined, '#2A: 動いている区間に suspended を付けない');
  assert.ok(txtInner.includes('🔄 [折り返し運転区間]'), '#2A: 本文に折り返し注記');
  assert.ok(txtInner.includes('🔄 折り返し運転区間：東京メトロ丸ノ内線（新宿〜荻窪）'), '#2A: 折り返し区間一覧');
  assert.ok(txtInner.includes('⛔ 運転見合わせ区間：東京メトロ丸ノ内線（池袋〜新宿）'), '#2A: 運休区間一覧');

  // #2 E2E-B: 折り返し区間から運休方面へ（新中野→池袋）→ 新宿で折り返し終端乗換して JR へ迂回！
  const rTransfer = await runMockRoute(marunouchiPartialMock, { from: '新中野', to: '池袋', language: 'ja' });
  const scTransfer = rTransfer.structuredContent;
  const txtTransfer = rTransfer.content?.[0]?.text || '';
  assert.equal(scTransfer.route_operational, true, '#2B: 折り返し区間＋終端乗換で迂回運行可能');
  assert.ok(scTransfer.routes?.[0]?.segments?.length >= 2, '#2B: 乗り換えあり');
  assert.equal(scTransfer.routes[0].segments[0].line, '東京メトロ丸ノ内線', '#2B: 第1区間は丸ノ内線折り返し');
  assert.equal(scTransfer.routes[0].segments[0].to, '新宿', '#2B: 折り返し終端駅の新宿で降車乗換');
  assert.equal(scTransfer.routes[0].segments[0].turnback, true, '#2B: 第1区間は turnback=true');
  assert.ok(scTransfer.routes[0].segments[1].line !== '東京メトロ丸ノ内線', '#2B: 新宿から他路線へ乗換');
  assert.ok(Array.isArray(scTransfer.turnback_transfer_notes) && scTransfer.turnback_transfer_notes.length > 0, '#2B: 折り返し乗換案内を生成');
  assert.ok(txtTransfer.includes('乗換案内（折り返し運転）') && txtTransfer.includes('新宿駅'), '#2B: 本文に折り返し終端乗換アナウンス');

  // #2 E2E-C: 運休区間内の単独駅（茗荷谷→後楽園）はフォールバック＋運休マーク
  const rBlocked = await runMockRoute(marunouchiPartialMock, { from: '茗荷谷', to: '後楽園', language: 'ja' });
  const scBlocked = rBlocked.structuredContent;
  assert.equal(scBlocked.route_operational, false, '#2C: 運休区間内フォールバックは route_operational=false');
  assert.equal(scBlocked.routes?.[0]?.segments?.[0]?.suspended, true, '#2C: 運休区間通過セグメントに suspended=true');

  // #2 E2E-D: 折り返し区間のみ明記（銀座線 新橋〜浅草）→ 上野→浅草は不要迂回せず銀座線直通
  const rGinza = await runMockRoute({
    TokyoMetro: [{
      'odpt:railway': 'odpt.Railway:TokyoMetro.Ginza',
      'odpt:trainInformationStatus': { ja: '運転見合わせ' },
      'odpt:trainInformationText': { ja: '脱線トラブルのため、新橋〜浅草駅間で折り返し運転を行っています。' }
    }]
  }, { from: '上野', to: '浅草', language: 'ja' });
  assert.equal(rGinza.structuredContent.route_operational, true, '#2D: 銀座線折り返し区間内は直通可能');
  assert.equal(rGinza.structuredContent.routes?.[0]?.segments?.length, 1);
  assert.equal(rGinza.structuredContent.routes?.[0]?.segments?.[0]?.line, '東京メトロ銀座線');
  assert.equal(rGinza.structuredContent.routes?.[0]?.segments?.[0]?.turnback, true);

  // #13a: -test 路線指定シミュレーションで迂回ルートが算出される
  const rTestLine = await searchRoute({ from: '渋谷 -test 東京メトロ銀座線脱線', to: '浅草', language: 'ja' });
  const scTest = rTestLine.structuredContent;
  assert.equal(scTest.status, 'EMERGENCY_MODE_ACTIVE', '#13a: EMERGENCY_MODE_ACTIVE');
  assert.ok(Array.isArray(scTest.routes) && scTest.routes.length > 0, '#13a: 路線指定 -test で迂回ルートを算出');
  assert.ok(scTest.routes[0].segments.every(s => s.line !== '東京メトロ銀座線'), '#13a: 封鎖した銀座線を回避');
  assert.ok(scTest.ai_transit_advice.includes('脱線トラブル'), '#13a: 脱線専用留意');

  // #13b: 無関係路線運休（多摩モノレール脱線中に 渋谷→東京 を検索）は SUCCESS + other_disrupted_lines
  const rUnrelated = await runMockRoute({
    TamaMonorail: [{
      'odpt:railway': 'odpt.Railway:TamaMonorail.TamaMonorail',
      'odpt:trainInformationStatus': { ja: '運転見合わせ' },
      'odpt:trainInformationText': { ja: '脱線事故のため全線で運転を見合わせています。' }
    }]
  }, { from: '渋谷', to: '東京', language: 'ja' });
  const scUnrel = rUnrelated.structuredContent;
  const txtUnrel = rUnrelated.content?.[0]?.text || '';
  assert.equal(scUnrel.status, 'SUCCESS', '#13b: 無関係路線運休では EMERGENCY にしない');
  assert.equal(scUnrel.route_operational, true);
  assert.equal(scUnrel.emergency_alert, undefined, '#13b: emergency_alert を誤発火しない');
  assert.deepEqual(scUnrel.other_disrupted_lines, ['多摩モノレール'], '#13b: other_disrupted_lines に記録');
  assert.ok(txtUnrel.includes('他路線運行情報（この経路への影響なし）：多摩モノレール'), '#13b: 本文に参考注記');
} finally {
  axios.get = origGet;
  jmaBreaker.onSuccess();
  odptBreaker.onSuccess();
}

console.log('✅ derailment-batch2-regression tests: all passed');
