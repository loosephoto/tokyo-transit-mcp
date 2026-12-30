/**
 * 回帰テスト（バッチ1）: 脱線トラブル・一部再開＋折り返し運転の判定・座標モード優先順・
 * フォールバック警告・脱線カテゴリ独立・複数路線詳細統合・避難リンク整合・振替否定ガード。
 * 外部通信ゼロ（axios.get モック＋jmaBreaker OPEN）で決定的に検証する。
 */
import assert from 'node:assert/strict';
import axios from 'axios';
import { cache, jmaBreaker, odptBreaker } from '../src/config.mjs';
import {
  hasActiveSuspensionText,
  hasTurnbackOperationText,
  hasDerailmentText,
  isServiceResumedText,
  isActiveDisruptionForRouting,
  hasSubstituteTransportText,
} from '../src/lib/train-status.mjs';
import { classifyStatus } from '../src/handlers/running-status.mjs';
import { alertsToRunningLines } from '../src/lib/gtfs-realtime.mjs';
import { detectFailureType } from '../src/advice/transit-advice.mjs';
import { searchRoute, buildDisplayText } from '../src/handlers/search-route.mjs';

// --- #1: 一部再開＋折り返し運転を復旧済み・平常運転に誤分類しない ---
{
  const partialResumeTurnback = '脱線事故の影響で全線で運転を見合わせていましたが、新宿〜荻窪駅間で運転を再開し折り返し運転を行っています。池袋〜新宿駅間は引き続き運転を見合わせています。';
  assert.equal(isServiceResumedText(partialResumeTurnback), false, '一部再開＋折り返しは復旧済みでない');
  assert.equal(isActiveDisruptionForRouting(partialResumeTurnback), true, '一部再開＋折り返しは停止対象');
  assert.equal(classifyStatus(partialResumeTurnback), 'partial', 'classifyStatus: 一部再開＋折り返し → partial');
  const gtfs1 = alertsToRunningLines([{ id: '1', alert: { header: '運行情報', description: partialResumeTurnback, routes: ['M'] } }]);
  assert.equal(gtfs1[0].status, 'partial', 'GTFS-RT: 一部再開＋折り返し → partial');

  const partialResumeShort = '脱線事故の影響でA〜B駅間で運転見合わせ、B〜C駅間で運転再開しました。';
  assert.equal(isServiceResumedText(partialResumeShort), false, '見合わせ残存＋別区間再開は復旧済みでない');
  assert.equal(classifyStatus(partialResumeShort), 'suspended', 'classifyStatus: 見合わせ残存＋再開 → suspended（normal でない）');
  const gtfs2 = alertsToRunningLines([{ id: '2', alert: { header: '運行情報', description: partialResumeShort, routes: ['M'] } }]);
  assert.equal(gtfs2[0].status, 'suspended', 'GTFS-RT: 見合わせ残存＋再開 → suspended');

  // 正常な全線復旧・解除は引き続き normal / resumed
  const fullResume = '人身事故の影響で運転を見合わせていましたが、全線で運転を再開しました。';
  assert.equal(isServiceResumedText(fullResume), true, '全線再開は resumed');
  assert.equal(isActiveDisruptionForRouting(fullResume), false, '全線再開は停止対象外');
  assert.equal(classifyStatus(fullResume), 'normal', 'classifyStatus: 全線再開 → normal');
  assert.equal(classifyStatus('運転見合わせを解除し平常通り運転しています'), 'normal', '見合わせ解除 → normal');

  // 折り返し運転単体
  const turnbackOnly = '脱線トラブルのため、上野〜浅草駅間で折り返し運転を行っています。';
  assert.equal(hasTurnbackOperationText(turnbackOnly), true);
  assert.equal(hasDerailmentText(turnbackOnly), true);
  assert.equal(classifyStatus(turnbackOnly), 'partial', '折り返し運転単体 → partial');
  assert.equal(isActiveDisruptionForRouting(turnbackOnly), true, '折り返し運転単体もルーティング障害検知');

  // 将来の保守工事予告は現在運休扱いにしない
  const plannedWork = '保守工事等のため、１月１９日９時３０分頃から１４時３０分頃まで、安中～横川駅間の上下線で運休となります。';
  assert.equal(hasActiveSuspensionText(plannedWork), false, '保守工事予告は現在停止ではない');
  assert.equal(classifyStatus(plannedWork), 'notice', '保守工事予告 → notice');
}

// --- #6: 脱線は人身事故ではなく独立した derailment カテゴリ ---
{
  for (const kw of ['脱線', '列車脱線事故', '脱線事故', '脱線トラブル', 'derailment', 'derail', '脱轨']) {
    const r = detectFailureType(kw, 'ja');
    assert.equal(r?.adviceKey, 'derailment', `${kw} → derailment`);
    assert.ok(!String(r?.weatherText).includes('人身事故'), `${kw}: weatherText に人身事故を含めない`);
    assert.ok(!String(r?.delayMessage).includes('人身事故'), `${kw}: delayMessage に人身事故を含めない`);
  }
  const enD = detectFailureType('derailment', 'en');
  assert.equal(enD?.adviceKey, 'derailment');
  assert.match(enD?.delayMessage || '', /derailment/i);
  const zhD = detectFailureType('脱轨', 'zh');
  assert.equal(zhD?.adviceKey, 'derailment');
  assert.ok(String(zhD?.delayMessage).includes('脱轨'));

  // 人身事故自体は引き続き accident のまま
  assert.equal(detectFailureType('人身事故', 'ja')?.adviceKey, 'accident');
}

// --- #12: 振替輸送の否定文ガード ---
{
  assert.equal(hasSubstituteTransportText('脱線事故のため運転を見合わせています。なお、振替輸送は実施していません。'), false);
  assert.equal(hasSubstituteTransportText('代行バスの運行はありません。'), false);
  assert.equal(hasSubstituteTransportText('振替輸送を終了しました。'), false);
  assert.equal(hasSubstituteTransportText('他社線への振替輸送を実施しています。'), true);
  assert.equal(hasSubstituteTransportText('バスによる代行輸送を行っています。'), true);
}

// --- E2E モック検証 (#1, #3, #4, #8, #9, #12) ---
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
    throw new Error(`Unexpected HTTP call in offline test: ${url}`);
  };
  try {
    return await searchRoute(args);
  } finally {
    axios.get = origGet;
  }
}

try {
  // #1 E2E: 一部区間再開＋折り返し運転でも、運休中の茗荷谷→後楽園を平常扱いしない
  const res1 = await runMockRoute({
    TokyoMetro: [{
      'odpt:railway': 'odpt.Railway:TokyoMetro.Marunouchi',
      'odpt:trainInformationStatus': { ja: '運転見合わせ' },
      'odpt:trainInformationText': { ja: '脱線事故の影響で全線で運転を見合わせていましたが、新宿〜荻窪駅間で運転を再開し折り返し運転を行っています。池袋〜新宿駅間は引き続き運転を見合わせています。' }
    }]
  }, { from: '茗荷谷', to: '後楽園', language: 'ja' });
  const sc1 = res1.structuredContent;
  const txt1 = res1.content?.[0]?.text || '';
  assert.equal(sc1.status, 'EMERGENCY_MODE_ACTIVE', '#1 E2E: EMERGENCY_MODE_ACTIVE');
  assert.equal(sc1.route_operational, false, '#1 E2E: 運休路線フォールバックで route_operational=false');
  assert.ok(sc1.suspended_lines?.includes('東京メトロ丸ノ内線'), '#1 E2E: 丸ノ内線が suspended_lines に入る');
  // #4 E2E: emergency_alert があっても route_operational=false 警告＋運休セグメント注記が出る
  assert.equal(sc1.routes?.[0]?.segments?.[0]?.suspended, true, '#4 E2E: セグメントに suspended: true');
  assert.ok(txt1.includes('⛔ [運転見合わせ中]'), '#4 E2E: 本文セグメント行に運休注記');
  assert.ok(txt1.includes('⚠️ 注意：この経路には運転見合わせ・障害路線が含まれる可能性があります。'), '#4 E2E: emergency_alert 併用時も警告を表示');
  // #8 E2E: 生の odpt.Railway: が露出せず日本語路線名になる
  assert.ok(!sc1.emergency_alert?.detail?.includes('odpt.Railway:'), '#8 E2E: 生 URI 非露出');
  assert.ok(sc1.emergency_alert?.detail?.includes('東京メトロ丸ノ内線'), '#8 E2E: 路線表示名を使用');
  // #9 E2E: ライブ脱線障害では derailment 留意を使い、存在しない避難場所リンクを案内しない
  assert.ok(sc1.ai_transit_advice.includes('脱線トラブル'), '#9 E2E: 脱線留意メモ');
  assert.ok(!sc1.ai_transit_advice.includes('避難場所リンク'), '#9 E2E: 避難場所リンク矛盾なし');
  assert.equal(sc1.emergency_alert?.evacuation_search, undefined);

  // #9 E2E（非脱線の通常運転見合わせ）: service_suspension 留意を使い、避難場所リンク矛盾なし
  const resNonDerail = await runMockRoute({
    TokyoMetro: [{
      'odpt:railway': 'odpt.Railway:TokyoMetro.Ginza',
      'odpt:trainInformationStatus': { ja: '運転見合わせ' },
      'odpt:trainInformationText': { ja: '車両点検のため運転を見合わせています。' }
    }]
  }, { from: '渋谷', to: '新橋', language: 'ja' });
  assert.ok(!resNonDerail.structuredContent.ai_transit_advice.includes('避難場所リンク'), '#9 E2E 非脱線: 避難場所リンク矛盾なし');
  assert.ok(resNonDerail.structuredContent.ai_transit_advice.includes('運転見合わせ中'), '#9 E2E 非脱線: service_suspension 留意');

  // #8 E2E: 複数路線同時運休で 2 路線目以降の詳細が欠落しない
  const resMulti = await runMockRoute({
    TokyoMetro: [
      {
        'odpt:railway': 'odpt.Railway:TokyoMetro.Ginza',
        'odpt:trainInformationStatus': { ja: '運転見合わせ' },
        'odpt:trainInformationText': { ja: '渋谷駅での脱線事故のため運転を見合わせています。' }
      },
      {
        'odpt:railway': 'odpt.Railway:TokyoMetro.Hanzomon',
        'odpt:trainInformationStatus': { ja: '運転見合わせ' },
        'odpt:trainInformationText': { ja: '直通先での脱線事故のため押上〜永田町駅間で折り返し運転を行っています。' }
      }
    ]
  }, { from: '表参道', to: '大手町', language: 'ja' });
  const detailMulti = resMulti.structuredContent.emergency_alert?.detail || '';
  assert.ok(detailMulti.includes('東京メトロ銀座線') && detailMulti.includes('東京メトロ半蔵門線'), '#8 E2E: 複数路線すべての詳細を保持');
  assert.ok(detailMulti.includes('押上〜永田町'), '#8 E2E: 2路線目の折り返し区間詳細を保持');

  // #12 E2E: 「振替輸送は実施していません」で bus_transfer_alternative を出さない
  const resNoBus = await runMockRoute({
    TokyoMetro: [{
      'odpt:railway': 'odpt.Railway:TokyoMetro.Ginza',
      'odpt:trainInformationStatus': { ja: '運転見合わせ' },
      'odpt:trainInformationText': { ja: '脱線事故のため運転を見合わせています。なお、振替輸送は実施していません。' }
    }]
  }, { from: '渋谷', to: '新橋', language: 'ja' });
  assert.equal(resNoBus.structuredContent.bus_transfer_alternative, undefined, '#12 E2E: 否定文で振替案内を出さない');

  // #3 E2E: 座標モードで運行中の迂回候補（中野・JR中央線12分）が運休フォールバック（新中野・丸ノ内線11分）に勝つ
  const resCoord = await runMockRoute({
    TokyoMetro: [{
      'odpt:railway': 'odpt.Railway:TokyoMetro.Marunouchi',
      'odpt:trainInformationStatus': { ja: '運転見合わせ' },
      'odpt:trainInformationText': { ja: '脱線事故のため全線で運転を見合わせています。' }
    }]
  }, { from_location: { lat: 35.6995, lon: 139.6680 }, to: '新宿', language: 'ja' });
  const scCoord = resCoord.structuredContent;
  const txtCoord = resCoord.content?.[0]?.text || '';
  assert.equal(scCoord.from, '中野', '#3 E2E: 運行中の駅（中野）が1位採用');
  assert.equal(scCoord.route_operational, true, '#3 E2E: 採用ルートは運行中');
  assert.equal(scCoord.candidate_routes?.[0]?.route_operational, true, '#3 E2E: 候補1は route_operational=true');
  assert.equal(scCoord.candidate_routes?.[1]?.route_operational, false, '#3 E2E: 候補2は route_operational=false');
  assert.ok(txtCoord.includes('⚠️ 運休路線含む'), '#3 E2E: 候補比較テキストに運休路線注記');

  // #4 多言語表示チェック (en / zh)
  const txtEn = buildDisplayText({
    routes: [{ summary: { from: 'Shin-Nakano', to: 'Ogikubo', transfers: 0, estimated_minutes: 10 }, segments: [{ line: 'Tokyo Metro Marunouchi Line', from: 'Shin-Nakano', to: 'Ogikubo', stops: 4, suspended: true }] }],
    route_operational: false,
    emergency_alert: { reason: 'Train line suspension detected', detail: 'derailment' }
  }, 'en');
  assert.ok(txtEn.includes('⛔ [Suspended]') && txtEn.includes('⚠️ Notice: this route may include suspended or disrupted lines.'));
} finally {
  axios.get = origGet;
  jmaBreaker.onSuccess();
  odptBreaker.onSuccess();
}

console.log('✅ derailment-batch1-regression tests: all passed');
