/**
 * 回帰テスト: #146（部分運休の表示ラベル・全線/一部の区別）と
 * #147（-test の発生路線・発生区間の指定仕様）を検証する。
 * 外部通信ゼロ（axios.get を遮断し jmaBreaker を OPEN）で決定的に実行する。
 */
import assert from 'node:assert/strict';
import axios from 'axios';
import { cache, jmaBreaker } from '../src/config.mjs';
import { searchRoute } from '../src/handlers/search-route.mjs';
import {
  parseSimulatedFailureSpec, resolveLineByHint, findLinesMentionedInText,
  resolveSectionOnLine, buildSectionDisruption,
} from '../src/lib/simulated-incident.mjs';

// --- 単体: 指定記法の分解 ---
{
  assert.deepEqual(parseSimulatedFailureSpec('脱線事故@銀座線:銀座-赤坂見附'), {
    raw: '脱線事故@銀座線:銀座-赤坂見附', failureSpec: '脱線事故', lineHint: '銀座線', sectionSpec: '銀座-赤坂見附'
  });
  assert.deepEqual(parseSimulatedFailureSpec('脱線事故@銀座線'), {
    raw: '脱線事故@銀座線', failureSpec: '脱線事故', lineHint: '銀座線', sectionSpec: null
  });
  assert.equal(parseSimulatedFailureSpec('脱線事故').lineHint, null);

  // 略称の路線解決（正式名・略称・英語表示名）
  assert.equal(resolveLineByHint('銀座線').line, '東京メトロ銀座線');
  assert.equal(resolveLineByHint('山手線').line, 'JR山手線');
  assert.equal(resolveLineByHint('東京メトロ銀座線').line, '東京メトロ銀座線');
  assert.equal(resolveLineByHint('Ginza').line, '東京メトロ銀座線');
  const amb = resolveLineByHint('中央線');
  assert.equal(amb.ambiguous, true, '中央線は快速/各停で曖昧');
  assert.ok(amb.candidates.includes('JR中央線快速') && amb.candidates.includes('JR中央線各停'));

  // 本文中の略称検出
  assert.equal(findLinesMentionedInText('銀座線で脱線事故').line, '東京メトロ銀座線');
  assert.equal(findLinesMentionedInText('山手線で人身事故').line, 'JR山手線');
  assert.equal(findLinesMentionedInText('謎の障害').line, null);

  // 区間解決と障害オブジェクト
  const sec = resolveSectionOnLine('東京メトロ銀座線', '銀座-赤坂見附');
  assert.equal(sec.ok, true);
  const dis = buildSectionDisruption('東京メトロ銀座線', sec.fromIdx, sec.toIdx);
  assert.equal(dis.fullLineSuspended, false);
  assert.equal(dis.suspendedSections.length, 1);
  assert.equal(dis.suspendedSections[0].from, '銀座');
  assert.equal(dis.suspendedSections[0].to, '赤坂見附');
  assert.ok(dis.turnbackSections.length >= 1, '残区間は折り返し運転');
  assert.equal(dis.blockedEdges.has('銀座@東京メトロ銀座線|新橋@東京メトロ銀座線'), true);
  assert.equal(resolveSectionOnLine('東京メトロ銀座線', '新宿-池袋').ok, false);
}

// --- E2E（オフライン） ---
const origGet = axios.get;
axios.get = async () => { throw new Error('offline in test'); };
jmaBreaker.state = 'OPEN';
jmaBreaker.cooldownPeriod = 300000;
jmaBreaker.lastStateChanged = Date.now();

async function run(args) {
  cache._store.clear();
  return searchRoute(args, { _directOperatorDisruptions: [] });
}

try {
  // #146: 区間運休＋折り返し運転（上野→渋谷・銀座線）
  {
    const r = await run({
      from: '上野 -test 東京メトロ銀座線は脱線事故の影響で銀座駅から赤坂見附駅間の上下線で運転を見合わせています。浅草駅から銀座駅間と赤坂見附駅から渋谷駅間で折り返し運転を行っています',
      to: '渋谷', language: 'ja'
    });
    const sc = r.structuredContent;
    const txt = r.content?.[0]?.text || '';
    assert.equal(sc.status, 'EMERGENCY_MODE_ACTIVE');
    assert.deepEqual(sc.suspended_lines, ['東京メトロ銀座線'], '互換フィールドは全障害路線を維持');
    assert.deepEqual(sc.full_suspended_lines, [], '#146: 全線運休ではない');
    assert.deepEqual(sc.partially_suspended_lines, ['東京メトロ銀座線'], '#146: 一部区間運休');
    assert.deepEqual(sc.suspended_sections?.[0]?.sections?.[0], { from: '銀座', to: '赤坂見附' });
    assert.equal(sc.turnback_operations?.[0]?.sections?.length, 2);
    assert.ok(txt.includes('⛔ 一部区間運転見合わせ路線：東京メトロ銀座線（銀座〜赤坂見附）'), '#146: 一部区間ラベル');
    assert.ok(!txt.includes('⛔ 運転見合わせ路線：'), '#146: 全線運休と誤読できるラベルを出さない');
    assert.ok(txt.includes('🔄 折り返し運転区間：'), '#146: 折り返し区間は維持');
  }

  // #146: 全線運休は従来どおり
  {
    const r = await run({ from: '上野 -test 東京メトロ銀座線で脱線事故', to: '渋谷', language: 'ja' });
    const sc = r.structuredContent;
    const txt = r.content?.[0]?.text || '';
    assert.deepEqual(sc.full_suspended_lines, ['東京メトロ銀座線']);
    assert.deepEqual(sc.partially_suspended_lines, []);
    assert.ok(txt.includes('⛔ 運転見合わせ路線：東京メトロ銀座線'));
  }

  // #146: 折り返し運転のみ明記 → 全線運休として表示しない
  {
    const r = await run({
      from: '上野 -test 東京メトロ銀座線は脱線事故の影響で上野駅から浅草駅間で折り返し運転を行っています',
      to: '浅草', language: 'ja'
    });
    const sc = r.structuredContent;
    const txt = r.content?.[0]?.text || '';
    assert.deepEqual(sc.full_suspended_lines, []);
    assert.deepEqual(sc.partially_suspended_lines, ['東京メトロ銀座線']);
    assert.ok(!txt.includes('⛔ 運転見合わせ路線：'), '折り返しのみを全線運休として表示しない');
    assert.ok(txt.includes('🔄 折り返し運転区間：東京メトロ銀座線'));
  }

  // #146: ja/en/zh の表示ラベルがそろう（区間指定 @ 記法で部分運休を作る）
  {
    const ja = await run({ from: '上野 -test 脱線事故@銀座線:銀座-赤坂見附', to: '渋谷', language: 'ja' });
    assert.ok((ja.content?.[0]?.text || '').includes('一部区間運転見合わせ路線'));
    const en = await run({ from: 'Ueno -test derailment@Ginza:Ginza~Akasaka-mitsuke', to: 'Shibuya', language: 'en' });
    assert.ok((en.content?.[0]?.text || '').includes('Partially suspended lines'));
    assert.ok((en.content?.[0]?.text || '').includes('Suspended sections'));
    const zh = await run({ from: '上野 -test 脱轨@银座线:银座-赤坂见附', to: '涩谷', language: 'zh' });
    assert.ok((zh.content?.[0]?.text || '').includes('部分区间停运线路'), 'zh: 部分区间停运线路');
  }

  // #147: 種別のみ → 区間未指定の明示と代替経路を出さない理由
  {
    const r = await run({ from: '上野 -test 脱線事故', to: '渋谷', language: 'ja' });
    const sc = r.structuredContent;
    const txt = r.content?.[0]?.text || '';
    assert.equal(sc.routes, undefined);
    assert.equal(sc.simulated_incident?.assumption, 'no_route_calculated');
    assert.equal(sc.simulated_incident?.line_specified, false);
    assert.ok(txt.includes('発生路線・区間が未指定のため'), '#147: 未指定の明示');
    assert.ok(!txt.includes('この経路には運転見合わせ・障害路線が含まれる可能性があります'), '存在しない経路への注意書きを出さない');
    assert.ok(txt.startsWith('🧪'), '#148: 本文冒頭にシミュレーション明示');
  }

  // #147: 略称「銀座線で脱線事故」でも路線が特定され、区間未指定なら全線仮定を明示
  {
    const r = await run({ from: '上野 -test 銀座線で脱線事故', to: '渋谷', language: 'ja' });
    const sc = r.structuredContent;
    const txt = r.content?.[0]?.text || '';
    assert.equal(sc.simulated_incident?.line_raw, '東京メトロ銀座線');
    assert.equal(sc.simulated_incident?.assumption, 'full_line_suspended');
    assert.deepEqual(sc.full_suspended_lines, ['東京メトロ銀座線']);
    assert.ok(txt.includes('全線運休と仮定しています'), '#147: 全線仮定の明示');
    assert.ok(Array.isArray(sc.routes) && sc.routes.length > 0, '代替経路を算出');
  }

  // #147: @路線:区間 指定で運休区間・折り返し・代替経路が返る
  {
    const r = await run({ from: '上野 -test 脱線事故@銀座線:銀座-赤坂見附', to: '渋谷', language: 'ja' });
    const sc = r.structuredContent;
    assert.equal(sc.simulated_incident?.line_raw, '東京メトロ銀座線');
    assert.equal(sc.simulated_incident?.section_specified, true);
    assert.deepEqual(sc.simulated_incident?.section, { from: '銀座', to: '赤坂見附' });
    assert.equal(sc.simulated_incident?.assumption, 'location_specified');
    assert.ok(sc.routes?.[0]?.segments?.every(s => s.line !== '東京メトロ銀座線'), '銀座線を回避');
    assert.deepEqual(sc.partially_suspended_lines, ['東京メトロ銀座線']);
  }

  // #147: 曖昧な路線ヒントは候補提示
  {
    const r = await run({ from: '上野 -test 脱線事故@中央線:東京-新宿', to: '渋谷', language: 'ja' });
    const sc = r.structuredContent;
    assert.equal(sc.status, 'ERROR');
    assert.equal(sc.error_type, 'AMBIGUOUS_LINE');
    assert.ok(sc.disambiguation?.candidates?.includes('JR中央線快速'));
  }

  // #147: 路線に無い駅の区間指定は INVALID_INPUT
  {
    const r = await run({ from: '上野 -test 脱線事故@銀座線:新宿-池袋', to: '渋谷', language: 'ja' });
    assert.equal(r.structuredContent.error_type, 'INVALID_INPUT');
  }

  // #147/#148: 運転継続が前提の種別（遅延）は経路を返し、継続前提である旨を明示
  {
    const r = await run({ from: '上野 -test 遅延', to: '渋谷', language: 'ja' });
    const sc = r.structuredContent;
    assert.equal(sc.status, 'TEST_MODE');
    assert.ok(Array.isArray(sc.routes) && sc.routes.length > 0, '遅延では経路が返る');
    assert.equal(sc.simulated_incident?.assumption, 'service_continues');
    assert.ok((r.content?.[0]?.text || '').includes('運転継続が前提の種別'));
  }
} finally {
  axios.get = origGet;
  jmaBreaker.onSuccess();
}

console.log('✅ issue-146-147-regression tests: all passed');
