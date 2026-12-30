/**
 * 回帰テスト（バッチ3）: YokohamaMunicipal ODPT 追加・JR東日本/東武/京急の運行情報連携、
 * および英語・中国語での脱線・折り返し区間・振替輸送否定の詳細保持。
 * 外部通信ゼロで決定的に検証する。
 */
import assert from 'node:assert/strict';
import axios from 'axios';
import { cache, jmaBreaker, odptBreaker } from '../src/config.mjs';
import { resolveDirectOperatorLineNames } from '../src/handlers/running-status.mjs';
import { translateTrainInfoDetail } from '../src/lib/lang.mjs';
import { searchRoute } from '../src/handlers/search-route.mjs';

// --- #5a: resolveDirectOperatorLineNames マッピング検証 ---
{
  assert.deepEqual(resolveDirectOperatorLineNames('jreast', '山手線'), ['JR山手線']);
  assert.deepEqual(resolveDirectOperatorLineNames('jreast', '中央線快速電車'), ['JR中央線快速']);
  assert.deepEqual(resolveDirectOperatorLineNames('jreast', '京浜東北線'), ['京浜東北線']);
  assert.deepEqual(resolveDirectOperatorLineNames('jreast', '東京モノレール線'), ['東京モノレール']);
  assert.deepEqual(resolveDirectOperatorLineNames('tobu', '東武スカイツリーライン〜久喜・南栗橋'), ['東武伊勢崎線']);
  assert.deepEqual(resolveDirectOperatorLineNames('tobu', '東武アーバンパークライン'), ['東武野田線']);
  assert.deepEqual(resolveDirectOperatorLineNames('tobu', '東上本線'), ['東武東上線']);
  assert.deepEqual(resolveDirectOperatorLineNames('tobu', '日光線特急'), [], '特急専用枠は普通グラフ封鎖しない');
  assert.deepEqual(resolveDirectOperatorLineNames('keikyu', '京急線', '空港線で運転見合わせ'), ['京急空港線']);
  assert.deepEqual(resolveDirectOperatorLineNames('keikyu', '京急線', '全線で運転見合わせ').length, 5);
}

// --- #10: 英語・中国語での脱線・折り返し区間・振替輸送否定の詳細保持 ---
{
  const s1 = '9時10分頃、新橋駅で発生した列車脱線事故の影響で、渋谷〜新橋駅間で運転を見合わせています。新橋〜浅草駅間で折り返し運転を行っています。';
  const en1 = translateTrainInfoDetail(s1, 'en');
  const zh1 = translateTrainInfoDetail(s1, 'zh');
  assert.doesNotMatch(en1, /[\u3040-\u30ff\u4e00-\u9fff]/, '#10 EN: 日本語文字残留なし');
  assert.match(en1, /derailment/i, '#10 EN: derailment を保持');
  assert.match(en1, /Shibuya/i, '#10 EN: Shibuya を保持');
  assert.match(en1, /Shimbashi/i, '#10 EN: Shimbashi を保持');
  assert.match(en1, /Asakusa/i, '#10 EN: Asakusa を保持');
  assert.match(en1, /turn-back/i, '#10 EN: turn-back を保持');

  assert.doesNotMatch(zh1, /[\u3040-\u30ff]/, '#10 ZH: かな残留なし');
  assert.ok(zh1.includes('脱轨'), '#10 ZH: 脱轨 を保持');
  assert.ok(zh1.includes('涩谷') && zh1.includes('新桥') && zh1.includes('浅草'), '#10 ZH: 駅名区間を保持');
  assert.ok(zh1.includes('折返'), '#10 ZH: 折返 を保持');

  const s2 = '脱線事故のため、上野〜浅草駅間で折り返し運転を行っています。振替輸送は実施していません。';
  const en2 = translateTrainInfoDetail(s2, 'en');
  const zh2 = translateTrainInfoDetail(s2, 'zh');
  assert.doesNotMatch(en2, /[\u3040-\u30ff\u4e00-\u9fff]/, '#10 EN 否定文: 日本語残留なし');
  assert.match(en2, /not in operation/i, '#10 EN: 振替未実施を正しく伝達');
  assert.doesNotMatch(en2, /may be in operation/i, '#10 EN: 振替実施中と誤訳しない');
  assert.match(en2, /Ueno/i);
  assert.match(en2, /Asakusa/i);

  assert.doesNotMatch(zh2, /[\u3040-\u30ff]/, '#10 ZH 否定文: かな残留なし');
  assert.ok(zh2.includes('未实施'), '#10 ZH: 振替未実施を正しく伝達');
  assert.ok(!zh2.includes('可能正在实施'), '#10 ZH: 振替実施中と誤訳しない');
  assert.ok(zh2.includes('上野') && zh2.includes('浅草'));

  // 未知語が混じりフォールバックした場合でも区間・脱線・折り返し・振替否定を保持
  const s3 = '架線支柱損傷および脱線により渋谷〜新橋駅間で運転見合わせ、新橋〜浅草駅間で折り返し運転。振替輸送は実施していません。';
  const en3 = translateTrainInfoDetail(s3, 'en');
  assert.doesNotMatch(en3, /[\u3040-\u30ff\u4e00-\u9fff]/);
  assert.match(en3, /derailment/i);
  assert.match(en3, /Shibuya/i);
  assert.match(en3, /Asakusa/i);
  assert.match(en3, /not in operation/i);
}

// --- #5b: searchRoute E2E（YokohamaMunicipal ODPT + JR東日本公式連携） ---
const origGet = axios.get;
jmaBreaker.state = 'OPEN';
jmaBreaker.cooldownPeriod = 300000;
jmaBreaker.lastStateChanged = Date.now();

try {
  // 1. YokohamaMunicipal が ODPT 取得対象に含まれ、ブルーライン脱線時に迂回する
  cache._store.clear();
  odptBreaker.onSuccess();
  const seenOdptOps = new Set();
  axios.get = async (url, opts) => {
    if (String(url).includes('odpt:TrainInformation')) {
      const op = opts?.params?.['odpt:operator']?.replace('odpt.Operator:', '') || '';
      seenOdptOps.add(op);
      if (op === 'YokohamaMunicipal') {
        return { data: [{
          'odpt:railway': 'odpt.Railway:YokohamaMunicipal.Blue',
          'odpt:trainInformationStatus': { ja: '運転見合わせ' },
          'odpt:trainInformationText': { ja: '脱線事故のため全線で運転を見合わせています。' }
        }] };
      }
      return { data: [] };
    }
    if (String(url).includes('gbfs')) return { data: { data: { stations: [] } } };
    throw new Error('blocked in mock');
  };
  const rYoko = await searchRoute({ from: '横浜', to: '新横浜', language: 'ja' }, { _directOperatorDisruptions: [] });
  assert.ok(seenOdptOps.has('YokohamaMunicipal'), '#5b: YokohamaMunicipal が ODPT 取得対象に含まれる');
  assert.equal(rYoko.structuredContent.status, 'EMERGENCY_MODE_ACTIVE');
  assert.ok(rYoko.structuredContent.suspended_lines?.includes('横浜市営地下鉄ブルーライン'));
  assert.ok(rYoko.structuredContent.routes?.[0]?.segments?.every(s => s.line !== '横浜市営地下鉄ブルーライン'), '#5b: ブルーライン回避');

  // 2. JR東日本（中央線快速: 東京〜新宿脱線運休・新宿〜高尾折り返し運転）の連携 E2E
  cache._store.clear();
  odptBreaker.onSuccess();
  axios.get = async (url) => {
    if (String(url).includes('odpt:TrainInformation')) return { data: [] };
    if (String(url).includes('gbfs')) return { data: { data: { stations: [] } } };
    throw new Error('blocked in mock');
  };
  const jrDirect = [{
    operator: 'jreast',
    rawLine: '中央線快速電車',
    lineNames: ['JR中央線快速'],
    status: 'partial',
    text: '脱線事故の影響で、東京〜新宿駅間で運転を見合わせています。新宿〜高尾駅間で折り返し運転を行っています。'
  }];
  // 国分寺 → 東京: 新宿まで中央線快速（折り返し区間）→ 新宿から丸ノ内線等へ終端乗換！
  const rJr = await searchRoute({ from: '国分寺', to: '東京', language: 'en' }, { _directOperatorDisruptions: jrDirect });
  const scJr = rJr.structuredContent;
  assert.equal(scJr.status, 'EMERGENCY_MODE_ACTIVE', '#5b JR: EMERGENCY_MODE_ACTIVE');
  assert.equal(scJr.route_operational, true, '#5b JR: 折り返し＋終端乗換で運行可能');
  assert.ok(scJr.emergency_alert?.detail?.includes('JR Chuo Line (Rapid)'), '#5b JR EN: 英語路線名表示');
  assert.doesNotMatch(scJr.emergency_alert?.detail || '', /[\u3040-\u30ff\u4e00-\u9fff]/, '#5b JR EN: 詳細文に日本語残留なし');
  assert.ok(scJr.routes?.[0]?.segments?.some(s => s.line === 'JR Chuo Line (Rapid)' && s.turnback === true), '#5b JR: 折り返し区間利用');
  assert.ok(Array.isArray(scJr.turnback_transfer_notes) && scJr.turnback_transfer_notes.length > 0, '#5b JR EN: 折り返し乗換案内');
} finally {
  axios.get = origGet;
  jmaBreaker.onSuccess();
  odptBreaker.onSuccess();
}

console.log('✅ derailment-batch3-regression tests: all passed');
