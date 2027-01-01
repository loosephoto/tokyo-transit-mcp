/**
 * 運行状況ハンドラ（リアルタイム運行情報）
 * 各事業者の公式運行状況ページを取得し、路線別ステータスへ正規化して返す。
 * サイトがボット保護・JS描画等で直接取得できない事業者は「未取得＋公式リンク」へ
 * グレースフルに縮退する（全体の応答は失敗させない）。レジストリ方式で事業者を追加しやすい。
 * 依存: config / lib / lang
 */
import axios from 'axios';
import { jsonResponse, buildErrorResponse, parseJsonResponse, isAbortError, cancelledResponse } from '../lib/common.mjs';
import { getDisplayLineName, getDisplayStationName, translateTrainInfoDetail, resolveLang } from '../lib/lang.mjs';
import { API_KEY, API_BASE_URL, cache, odptBreaker, retryOnRateLimit, DEFAULT_HTTP_HEADERS } from '../config.mjs';
import { OPERATOR_MAP, NON_RAIL_OPERATORS, lineToOperatorId } from '../data/misc.mjs';
import { parseGtfsRtFeed } from '../lib/gtfs-realtime.mjs';
import { hasActiveSuspensionText, hasTurnbackOperationText, hasDerailmentText, isServiceResumedText } from '../lib/train-status.mjs';
import { parseUserLocation, evaluateLocationQuality, formatLocationPrivacyNote } from '../lib/geo.mjs';
import { STATION_TO_LINES } from './route-graph.mjs';
import { buildStationGeoMap, rankNearby, walkMinutes } from './nearby-format.mjs';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36';

// ステータス分類（英語・中国語翻訳付き）
const STATUS_MAP = {
  normal:    { ja: '平常運転', en: 'Normal operation', zh: '正常运行' },
  notice:    { ja: 'お知らせ', en: 'Notice / Information', zh: '公告' },
  delay:     { ja: '遅延', en: 'Delayed', zh: '晚点' },
  partial:   { ja: '一部運休・一部列車遅延', en: 'Partial suspension / delayed', zh: '部分停运/晚点' },
  suspended: { ja: '運転見合わせ', en: 'Suspended', zh: '停运' },
  transfer:  { ja: '振替輸送', en: 'Alternative transport', zh: '振替运输' },
  unknown:   { ja: '状況確認中', en: 'Status unknown', zh: '确认中' },
};

export function classifyStatus(text) {
  const s = String(text || '');
  // 解除・再開・否定表現を優先判定する（「運転見合わせを解除し平常通り」「運休はありません」等の誤報防止）。
  // ただし一部区間の運転再開＋折り返し運転・別区間見合わせ継続は normal に落とさない。
  if (/(見合わせ|運休|停止|遅延|遅れ).{0,8}(解除|解消|終了|ありません|なし)/.test(s) && !hasActiveSuspensionText(s) && !hasTurnbackOperationText(s)) {
    return 'normal';
  }
  if (isServiceResumedText(s) && !/一部.*(見合わせ|運休|遅延|遅れ)/.test(s) && !/(遅延|遅れ|ダイヤ乱れ|乱れ)/.test(s)) {
    return 'normal';
  }
  if (hasTurnbackOperationText(s)) return 'partial';
  if (/一部運休|一部.*見合わせ|一部.*(運転取りやめ|運休)/.test(s)) return 'partial';
  if (hasActiveSuspensionText(s)) return 'suspended';
  if (hasDerailmentText(s) && !/(平常|通常通り|通常どおり|復旧|解除|解消)/.test(s)) return 'suspended';
  if (/一部.*(遅延|遅れ|ダイヤ乱れ)|(遅延|遅れ|ダイヤ乱れ).*一部/.test(s)) return 'partial';
  if (/遅延|遅れ|ダイヤ乱れ|乱れ/.test(s)) return 'delay';
  if (/平常|通常通り|通常どおり/.test(s)) return 'normal';
  if (/振替/.test(s)) return 'transfer';
  if (/お知らせ|案内|告知|保守工事|工事等?のため|計画運休|代行輸送を行います|運休となります/.test(s)) return 'notice';
  return 'unknown';
}

// ---------- アダプタ: JR東日本（関東エリア） ----------
async function fetchJREast(signal = null) {
  const url = 'https://traininfo.jreast.co.jp/train_info/kanto.aspx';
  const html = (await axios.get(url, { timeout: 15000, headers: { 'User-Agent': UA }, signal })).data;
  if (typeof html !== 'string') throw new Error('JR East: invalid response');
  const re = /traininfo-routes__name">([^<]+)<\/span>.*?traininfo-routes__status\s+[a-z]+">\s*<span>([^<]*)<\/span>(.*?)(?=traininfo-routes__name">|$)/gs;
  const lines = [];
  for (const m of html.matchAll(re)) {
    const statusText = m[2].trim();
    const detailMatch = m[3].match(/traininfo-routes__note">(.*?)<\/p>/s) || (m[3].includes('traininfo-routes__note') ? [null, m[3].split('traininfo-routes__note">')[1]] : null);
    const rawDetail = detailMatch ? detailMatch[1] : null;
    const cleanedDetail = rawDetail ? rawDetail.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim() : undefined;
    lines.push({
      line: m[1].trim(),
      status: classifyStatus(statusText),
      status_text: statusText || undefined,
      detail: cleanedDetail || undefined
    });
  }
  const updated = (html.match(/(\d{4})年(\d{1,2})月(\d{1,2})日\s*(\d{1,2})時(\d{1,2})分/) || []);
  // 同一路線が区間別に複数行掲載されるため、line+status+detail でユニーク化する。
  // 平常運転の重複は先頭1件のみ残し、障害情報は detail 単位で保持。
  const seen = new Set();
  const deduped = [];
  for (const l of lines) {
    const key = `${l.line}|${l.status}|${l.detail || ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(l);
  }
  // 同一路線で平常運転と障害が混在する場合、障害側を優先して平常の重複を落とす
  const disrupted = new Set(deduped.filter(l => l.status !== 'normal').map(l => l.line));
  const merged = [];
  const normalSeen = new Set();
  for (const l of deduped) {
    if (l.status === 'normal' && disrupted.has(l.line)) continue;
    if (l.status === 'normal') {
      if (normalSeen.has(l.line)) continue;
      normalSeen.add(l.line);
    }
    merged.push(l);
  }
  if (merged.length === 0) throw new Error('JR East: no lines parsed');
  const pad2 = (v) => String(v).padStart(2, '0');
  return { lines: merged, updated: updated.length ? `${updated[1]}-${pad2(updated[2])}-${pad2(updated[3])} ${pad2(updated[4])}:${pad2(updated[5])}` : undefined };
}

// ---------- アダプタ: 東武鉄道（trainop.xml） ----------
async function fetchTobu(signal = null) {
  const url = 'https://www.tobu.co.jp/file/trainop/trainop.xml';
  const xml = String((await axios.get(url, { timeout: 15000, headers: { 'User-Agent': UA }, signal })).data || '');
  // <line>X</line><description>Y</description> の交互ペアを抽出
  const pairRe = /<line>([\s\S]*?)<\/line>\s*<description>([\s\S]*?)<\/description>/g;
  const lines = [];
  for (const m of xml.matchAll(pairRe)) {
    const statusText = m[2].trim();
    lines.push({
      line: m[1].trim(),
      status: classifyStatus(statusText),
      status_text: statusText || undefined,
      detail: undefined
    });
  }
  if (lines.length === 0) throw new Error('Tobu: no lines parsed');
  return { lines, updated: undefined };
}

// ---------- アダプタ: 京浜急行（京急線全体の単一ステータス） ----------
async function fetchKeikyu(signal = null) {
  const url = 'https://unkou.keikyu.co.jp/';
  const html = String((await axios.get(url, { timeout: 15000, headers: { 'User-Agent': UA }, signal })).data || '');
  // <dt>2026/08/18 00:29更新</dt> <dd>京急線は平常通り運転しています。</dd>
  const m = html.match(/<dt>([^<]*)更新<\/dt>\s*<dd>(.*?)<\/dd>/s);
  if (!m) throw new Error('Keikyu: status block not parsed');
  const statusText = m[2].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
  return {
    lines: [{ line: '京急線', status: classifyStatus(statusText), status_text: statusText || undefined, detail: undefined }],
    updated: m[1].trim()
  };
}

// ---------- アダプタ: 東急電鉄（unten2.json） ----------
const TOKYU_LINES_META = [
  ['ty', '東横線'],
  ['mg', '目黒線'],
  ['sh', '東急新横浜線'],
  ['dt', '田園都市線'],
  ['om', '大井町線'],
  ['ik', '池上線'],
  ['tm', '東急多摩川線'],
  ['sg', '世田谷線'],
  ['kd', 'こどもの国線'],
];

export function parseTokyuStatus(data) {
  if (!data || typeof data !== 'object') throw new Error('Tokyu: invalid JSON response');
  const lines = [];
  for (const [code, lineName] of TOKYU_LINES_META) {
    const rawText = data[`unten_${code}`];
    if (typeof rawText !== 'string' || !rawText.trim()) continue;
    const statusText = rawText.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
    const furikae = data[`furikae_${code}`];
    const furikaeText = typeof furikae === 'string' ? furikae.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim() : '';
    lines.push({
      line: lineName,
      status: classifyStatus(statusText),
      status_text: statusText,
      detail: furikaeText || undefined,
    });
  }
  if (lines.length === 0) throw new Error('Tokyu: no lines parsed');
  const updated = typeof data.kousin_jikoku === 'string'
    ? data.kousin_jikoku.replace(/\s+/g, ' ').trim()
    : undefined;
  return { lines, updated: updated || undefined };
}

async function fetchTokyu(signal = null) {
  const url = 'https://www.tokyu.co.jp/unten/unten2.json';
  const res = await axios.get(url, { timeout: 15000, headers: { 'User-Agent': UA }, signal });
  return parseTokyuStatus(parseJsonResponse(res.data));
}

// ---------- アダプタ: 京王電鉄（unkou_pc.html） ----------
export function parseKeioStatus(html) {
  const s = String(html || '');
  const boxMatch = s.match(/class="[^"]*unko_txt[^"]*"[\s\S]*?<p[^>]*class="[^"]*status[^"]*"[^>]*>([\s\S]*?)<\/p>/i);
  if (!boxMatch) throw new Error('Keio: status block not parsed');
  const statusText = boxMatch[1].replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
  if (!statusText) throw new Error('Keio: empty status text');
  return {
    lines: [{ line: '京王線・井の頭線', status: classifyStatus(statusText), status_text: statusText, detail: undefined }],
    updated: undefined,
  };
}

async function fetchKeio(signal = null) {
  const url = 'https://www.keio.co.jp/unkou/unkou_pc.html';
  const html = String((await axios.get(url, { timeout: 15000, headers: { 'User-Agent': UA }, signal })).data || '');
  return parseKeioStatus(html);
}

// ---------- アダプタ: 京成電鉄（traininfo/index.php） ----------
export function parseKeiseiStatus(html) {
  const s = String(html || '');
  const timeMatch = s.match(/<article[^>]*id=['"]time['"][^>]*>[\s\S]*?<span[^>]*class=['"]ja['"][^>]*>([\s\S]*?)<\/span>/i);
  const updated = timeMatch
    ? timeMatch[1].replace(/<[^>]+>/g, '').replace(/[【】]/g, '').replace(/\s+/g, ' ').trim()
    : undefined;
  const infoMatch = s.match(/<article[^>]*id=['"]info_dif['"][^>]*>[\s\S]*?<div[^>]*class=['"]ja['"][^>]*>([\s\S]*?)<\/div>/i);
  if (!infoMatch) throw new Error('Keisei: status block not parsed');
  const lines = [];
  for (const dm of infoMatch[1].matchAll(/<dl[^>]*>([\s\S]*?)<\/dl>/gi)) {
    const dtM = dm[1].match(/<dt[^>]*>([\s\S]*?)<\/dt>/i);
    const ddM = dm[1].match(/<dd[^>]*>([\s\S]*?)<\/dd>/i);
    const dtText = dtM ? dtM[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim() : '';
    const ddText = ddM ? ddM[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim() : '';
    const combined = [dtText, ddText].filter(Boolean).join(' ');
    if (!combined) continue;
    lines.push({
      line: '京成線',
      status: classifyStatus(combined),
      status_text: dtText || combined,
      detail: ddText && ddText !== dtText ? ddText : undefined,
    });
  }
  if (lines.length === 0) throw new Error('Keisei: no lines parsed');
  return { lines, updated: updated || undefined };
}

async function fetchKeisei(signal = null) {
  const url = 'https://www.keisei.co.jp/traininfo/index.php?lang=ja';
  const html = String((await axios.get(url, { timeout: 15000, headers: { 'User-Agent': UA }, signal })).data || '');
  return parseKeiseiStatus(html);
}

// ---------- アダプタ: 東京モノレール（diainfo.xml / Shift_JIS） ----------
export function parseTokyoMonorailStatus(xml) {
  const s = String(xml || '');
  const infoM = s.match(/<INFO\b[^>]*>/i);
  if (!infoM) throw new Error('TokyoMonorail: INFO tag not found');
  const timeM = infoM[0].match(/TIME="(\d{12})"/i);
  const updated = timeM
    ? `${timeM[1].slice(0, 4)}-${timeM[1].slice(4, 6)}-${timeM[1].slice(6, 8)} ${timeM[1].slice(8, 10)}:${timeM[1].slice(10, 12)}`
    : undefined;
  const tagText = (tag) => {
    const m = s.match(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i'));
    return m ? m[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim() : '';
  };
  const ntext = tagText('NTEXT');
  const overtime = tagText('OVERTIME');
  const statusTag = tagText('STATUS');
  const bodyText = tagText('TEXT');
  const mainText = ntext || overtime || statusTag || bodyText;
  if (!mainText) throw new Error('TokyoMonorail: empty status text');
  return {
    lines: [{
      line: '東京モノレール',
      status: classifyStatus([statusTag, mainText, bodyText].filter(Boolean).join(' ')),
      status_text: mainText,
      detail: bodyText && bodyText !== mainText ? bodyText : undefined,
    }],
    updated,
  };
}

async function fetchTokyoMonorail(signal = null) {
  const url = 'https://www.tokyo-monorail.co.jp/cgi-bin/xml/diainfo.xml';
  const res = await axios.get(url, { timeout: 15000, responseType: 'arraybuffer', headers: { 'User-Agent': UA }, signal });
  const xml = new TextDecoder('shift_jis').decode(res.data);
  return parseTokyoMonorailStatus(xml);
}

// ---------- アダプタ: ゆりかもめ（cms-2.yurikamome.co.jp/api/operation/） ----------
export function parseYurikamomeStatus(html) {
  const s = String(html || '');
  const titleM = s.match(/class="[^"]*info_title[^"]*"[^>]*>([\s\S]*?)<\/h2>/i);
  const updateM = s.match(/class="[^"]*info_update[^"]*"[^>]*>([\s\S]*?)<\/p>/i);
  const textM = s.match(/class="[^"]*info_text[^"]*"[^>]*>([\s\S]*?)<\/p>/i);
  const title = titleM ? titleM[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim() : '';
  const updated = updateM ? updateM[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim() : undefined;
  const body = textM ? textM[1].replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim() : '';
  if (!title && !body) throw new Error('Yurikamome: status block not parsed');
  const combined = [title, body].filter(Boolean).join(' ');
  return {
    lines: [{
      line: 'ゆりかもめ',
      status: classifyStatus(combined),
      status_text: body || title,
      detail: title && body && title !== body ? title : undefined,
    }],
    updated: updated || undefined,
  };
}

async function fetchYurikamome(signal = null) {
  const url = 'https://cms-2.yurikamome.co.jp/api/operation/';
  const html = String((await axios.get(url, { timeout: 15000, headers: { 'User-Agent': UA }, signal })).data || '');
  return parseYurikamomeStatus(html);
}

// ---------- アダプタ: みなとみらい線（mm21railway.co.jp） ----------
export function parseMinatomiraiStatus(html) {
  const s = String(html || '');
  const ddM = s.match(/<dd[^>]*id="nowService"[^>]*>([\s\S]*?)<\/dd>/i);
  if (!ddM) throw new Error('Minatomirai: nowService block not parsed');
  const infoM = ddM[1].match(/class="[^"]*info[^"]*"[^>]*>([\s\S]*?)<\/div>\s*<\/div>/i) || ddM[1].match(/class="[^"]*info[^"]*"[^>]*>([\s\S]*?)<\/div>/i);
  const statusText = (infoM ? infoM[1] : ddM[1]).replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
  if (!statusText) throw new Error('Minatomirai: empty status text');
  return {
    lines: [{ line: 'みなとみらい線', status: classifyStatus(statusText), status_text: statusText, detail: undefined }],
    updated: undefined,
  };
}

async function fetchMinatomirai(signal = null) {
  const url = 'https://www.mm21railway.co.jp/';
  const html = String((await axios.get(url, { timeout: 15000, headers: { 'User-Agent': UA }, signal })).data || '');
  return parseMinatomiraiStatus(html);
}

// ---------- アダプタ: ODPT TrainStatus（標準ライセンス事業者向け） ----------
// 🔴 v2.58.14: モジュール変数の無期限保持をやめ、TTL 付き cache に載せる（#94 の方針に合わせる）。
const RAILWAY_NAME_CACHE_KEY = 'running-status:railwayNameMap';
const RAILWAY_NAME_TTL_MS = 6 * 60 * 60 * 1000; // 6 時間
let _railwayNameInFlight = null;
async function getRailwayNameMap(signal = null) {
  const cached = cache.get(RAILWAY_NAME_CACHE_KEY);
  if (cached) return cached;
  if (_railwayNameInFlight) return _railwayNameInFlight;
  _railwayNameInFlight = (async () => {
    const map = {};
    try {
      const res = await retryOnRateLimit(
        () => axios.get(`${API_BASE_URL}/odpt:Railway`, {
          params: { 'acl:consumerKey': API_KEY }, timeout: 15000, headers: DEFAULT_HTTP_HEADERS, signal
        }),
        { label: 'running-status/odpt:Railway', signal }
      );
      const parsed = parseJsonResponse(res.data);
      for (const r of Array.isArray(parsed) ? parsed : []) {
        const id = String(r['owl:sameAs'] || '').split('.').pop();
        const title = r['odpt:railwayTitle'];
        const ja = typeof title === 'object' ? (title.ja || title.en) : (title ? String(title) : '');
        if (id && ja) map[id] = ja;
      }
    } catch (_) {
      /* 路線名辞書が取れなくても trainStatusText があれば動く。失敗はキャッシュしない */
      return map;
    }
    // 中身が空のまま固定化しない（次回の呼び出しで再取得できるようにする）
    if (Object.keys(map).length > 0) cache.set(RAILWAY_NAME_CACHE_KEY, map, RAILWAY_NAME_TTL_MS);
    return map;
  })().finally(() => { _railwayNameInFlight = null; });
  return _railwayNameInFlight;
}

// 指定事業者の ODPT TrainStatus を取得し路線別ステータスへ正規化。
// ライセンス未付与（"There is no rdf:type"）やデータ無しは throw → 呼び出し元で unavailable に縮退。
async function fetchODPTStatus(odptOperator, signal = null) {
  if (odptBreaker.state === 'OPEN' && !odptBreaker.canExecute()) {
    throw new Error('ODPT_BREAKER_OPEN');
  }
  const res = await retryOnRateLimit(
    () => axios.get(`${API_BASE_URL}/odpt:TrainStatus`, {
      params: { 'acl:consumerKey': API_KEY, 'odpt:operator': `odpt.Operator:${odptOperator}` }, timeout: 15000, headers: DEFAULT_HTTP_HEADERS, signal
    }),
    { label: `running-status/odpt:TrainStatus:${odptOperator}`, signal }
  );
  odptBreaker.onSuccess();
  const data = parseJsonResponse(res.data);
  if (!Array.isArray(data)) throw new Error('NO_TRAIN_STATUS'); // ライセンス未付与等
  if (data.length === 0) {
    // 平常時はエントリなし（全線平常運転）とみなす
    return { lines: [{ line: '全線', status: 'normal', status_text: '平常運転', detail: undefined }], updated: undefined };
  }
  const railMap = await getRailwayNameMap(signal);
  const lines = data.map((s) => {
    const railwayId = String(s['odpt:railway'] || '').split('.').pop();
    const txt = s['odpt:trainStatusText'];
    const statusText = typeof txt === 'object' ? (txt.ja || txt.en || '') : (txt ? String(txt) : '');
    const info = s['odpt:trainInformation'];
    const detail = typeof info === 'object' ? (info.ja || info.en || '') : (info ? String(info) : undefined);
    return {
      line: railMap[railwayId] || railwayId,
      status: classifyStatus(statusText),
      status_text: statusText || undefined,
      detail: detail || undefined
    };
  });
  return { lines, updated: undefined };
}

// ---------- アダプタ: ODPT GTFS-RT 列車alert（標準ライセンス事業者向け） ----------
// odpt:TrainStatus がキー未付与でも、GTFS-RT alert は取得可能（メトロ・TX・りんかい・多摩モノレール）。
// 依存なしの protobuf デコーダ（src/lib/gtfs-realtime.mjs）でパースする。
async function fetchGtfsRtAlerts(feedName, signal = null) {
  if (odptBreaker.state === 'OPEN' && !odptBreaker.canExecute()) {
    throw new Error('ODPT_BREAKER_OPEN');
  }
  const res = await retryOnRateLimit(
    () => axios.get(`${API_BASE_URL}/gtfs/realtime/${feedName}`, {
      params: { 'acl:consumerKey': API_KEY }, responseType: 'arraybuffer', timeout: 15000, headers: { 'User-Agent': DEFAULT_HTTP_HEADERS['User-Agent'] }, signal
    }),
    { label: `running-status/gtfs-rt:${feedName}`, signal }
  );
  odptBreaker.onSuccess();
  const ct = String(res.headers?.['content-type'] || '').toLowerCase();
  if (ct.includes('text/html') || ct.includes('application/json')) {
    throw new Error(`GTFS-RT unexpected content-type: ${ct}`);
  }
  const feed = parseGtfsRtFeed(new Uint8Array(res.data));
  const alerts = (feed.entities || []).filter((e) => e.alert).map((e) => e.alert);
  if (!alerts.length) {
    // alert が無い = 平常時
    return { lines: [{ line: '全線', status: 'normal', status_text: '平常運転', detail: undefined }], updated: undefined };
  }
  const railMap = await getRailwayNameMap(signal);
  const lines = alerts.map((a) => {
    const text = (a.header || a.description || '運行情報').trim();
    // 🔴 v2.58.10: route_id が内蔵の路線名に解決できない場合（ODPT の GTFS-RT は "4" のような
    //   数値 route_id を返すことがある）は「全線」にフォールバックする。解決できない ID を
    //   そのまま路線名として出すと "4・5・9" のような意味不明な表示になる。
    const routeNames = (a.routes || []).map((r) => {
      const last = String(r).split('.').pop();
      return railMap[last] || railMap[r] || null;
    }).filter(Boolean);
    return {
      line: routeNames.length ? routeNames.join('・') : '全線',
      status: classifyStatus(text),
      status_text: text,
      detail: a.description && a.description !== text ? a.description.trim() : undefined
    };
  });
  return { lines, updated: undefined };
}

// ---------- 事業者レジストリ（追加はここに並べる） ----------
const REGISTRY = {
  jreast: {
    key: 'jreast',
    name: { ja: 'JR東日本', en: 'JR East', zh: 'JR东日本' },
    url: 'https://traininfo.jreast.co.jp/train_info/kanto.aspx',
    fetch: fetchJREast
  },
  tokyometro: {
    key: 'tokyometro',
    name: { ja: '東京メトロ', en: 'Tokyo Metro', zh: '东京地铁' },
    url: 'https://www.tokyometro.jp/unkou/index.html',
    fetch: (sig) => fetchGtfsRtAlerts('tokyometro_odpt_train_alert', sig)
  },
  tobu: {
    key: 'tobu',
    name: { ja: '東武鉄道', en: 'Tobu Railway', zh: '东武铁道' },
    url: 'https://www.tobu.co.jp/service_status/',
    fetch: fetchTobu
  },
  toei: {
    key: 'toei',
    name: { ja: '都営交通', en: 'Toei', zh: '都营交通' },
    url: 'https://www.kotsu.metro.tokyo.jp/train/topics.html',
    fetch: (sig) => fetchGtfsRtAlerts('toei_odpt_train_alert', sig)
  },
  mir: {
    key: 'mir',
    name: { ja: 'つくばエクスプレス', en: 'Tsukuba Express', zh: '筑波快线' },
    url: 'https://www.mir.co.jp/route/unten/',
    fetch: (sig) => fetchGtfsRtAlerts('mir_odpt_train_alert', sig)
  },
  twr: {
    key: 'twr',
    name: { ja: 'りんかい線', en: 'TWR Rinkai Line', zh: '临海线' },
    url: 'https://www.twr.co.jp/unkou/',
    fetch: (sig) => fetchGtfsRtAlerts('twr_odpt_train_alert', sig)
  },
  yokohamamunicipal: {
    key: 'yokohamamunicipal',
    name: { ja: '横浜市営地下鉄', en: 'Yokohama Municipal Subway', zh: '横滨市营地铁' },
    url: 'https://www.city.yokohama.lg.jp/kotsu/subway/unkou/',
    fetch: (sig) => fetchODPTStatus('YokohamaMunicipal', sig)
  },
  tamamonorail: {
    key: 'tamamonorail',
    name: { ja: '多摩モノレール', en: 'Tama Toshi Monorail', zh: '多摩单轨' },
    url: 'https://www.tama-monorail.co.jp/unkou/',
    fetch: (sig) => fetchGtfsRtAlerts('tamamonorail_odpt_train_alert', sig)
  },
  seibu: {
    key: 'seibu',
    name: { ja: '西武鉄道', en: 'Seibu Railway', zh: '西武铁道' },
    url: 'https://www.seiburailway.jp/railway/railwayinfo/',
    fetch: null
  },
  sotetsu: {
    key: 'sotetsu',
    name: { ja: '相模鉄道', en: 'Sotetsu', zh: '相模铁道' },
    url: 'https://www.sotetsu.co.jp/train/status/',
    fetch: null
  },
  keikyu: {
    key: 'keikyu',
    name: { ja: '京浜急行', en: 'Keikyu', zh: '京滨急行' },
    url: 'https://unkou.keikyu.co.jp/',
    fetch: fetchKeikyu
  },
  odakyu: {
    key: 'odakyu',
    name: { ja: '小田急', en: 'Odakyu', zh: '小田急' },
    url: 'https://traininfo.odakyu-rt.jp/train_status',
    fetch: null
  },
  keio: {
    key: 'keio',
    name: { ja: '京王電鉄', en: 'Keio', zh: '京王电铁' },
    url: 'https://www.keio.co.jp/unkou/unkou_pc.html',
    fetch: fetchKeio
  },
  tokyu: {
    key: 'tokyu',
    name: { ja: '東急', en: 'Tokyu', zh: '东急' },
    url: 'https://www.tokyu.co.jp/unten2/unten.html',
    fetch: fetchTokyu
  },
  keisei: {
    key: 'keisei',
    name: { ja: '京成電鉄', en: 'Keisei', zh: '京成电铁' },
    url: 'https://www.keisei.co.jp/traininfo/index.php?lang=ja',
    fetch: fetchKeisei
  },
  tokyomonorail: {
    key: 'tokyomonorail',
    name: { ja: '東京モノレール', en: 'Tokyo Monorail', zh: '东京单轨' },
    url: 'https://www.tokyo-monorail.co.jp/guidance/index.html',
    fetch: fetchTokyoMonorail
  },
  yurikamome: {
    key: 'yurikamome',
    name: { ja: 'ゆりかもめ', en: 'Yurikamome', zh: '百合海鸥号' },
    url: 'https://www.yurikamome.co.jp/ride-guidance/operation.html',
    fetch: fetchYurikamome
  },
  minatomirai: {
    key: 'minatomirai',
    name: { ja: 'みなとみらい線', en: 'Minatomirai Line', zh: '港未来线' },
    url: 'https://www.mm21railway.co.jp/',
    fetch: fetchMinatomirai
  }
};

// 事業者名エイリアス（日本語・英語・中国語 → 正式キーへ正規化。get_running_status の operator 指定用）
const OPERATOR_ALIASES = {
  'jr東日本': 'jreast', 'jr east': 'jreast', 'jr': 'jreast', 'jreast': 'jreast',
  '東京メトロ': 'tokyometro', 'tokyo metro': 'tokyometro', 'メトロ': 'tokyometro', 'metro': 'tokyometro',
  '東武鉄道': 'tobu', '東武': 'tobu', 'tobu railway': 'tobu',
  '都営交通': 'toei', '都営': 'toei', '都営地下鉄': 'toei', '都営三田線': 'toei', 'toei': 'toei',
  'つくばエクスプレス': 'mir', 'tsukuba express': 'mir', 'tx': 'mir',
  'りんかい線': 'twr', 'りんかい': 'twr', 'rinkai line': 'twr', 'rinkai': 'twr',
  '横浜市営地下鉄': 'yokohamamunicipal', '横浜市営': 'yokohamamunicipal', 'yokohama municipal subway': 'yokohamamunicipal', 'yokohama subway': 'yokohamamunicipal',
  '多摩モノレール': 'tamamonorail', '多摩都市モノレール': 'tamamonorail', 'tama monorail': 'tamamonorail', 'tama toshi monorail': 'tamamonorail',
  '西武鉄道': 'seibu', '西武': 'seibu', 'seibu railway': 'seibu',
  '相模鉄道': 'sotetsu', '相鉄': 'sotetsu', 'sotetsu': 'sotetsu',
  '京浜急行': 'keikyu', '京急': 'keikyu', 'keikyu': 'keikyu', 'keihin kyuko': 'keikyu',
  '小田急': 'odakyu', 'odakyu': 'odakyu', 'odakyu railway': 'odakyu',
  '東急': 'tokyu', 'tokyu': 'tokyu', 'tokyu railway': 'tokyu',
  '京成電鉄': 'keisei', '京成': 'keisei', 'keisei': 'keisei', 'keisei railway': 'keisei',
  '京王電鉄': 'keio', '京王': 'keio', 'keio': 'keio', 'keio corporation': 'keio',
  '東京モノレール': 'tokyomonorail', 'tokyo monorail': 'tokyomonorail', 'tokyomonorail': 'tokyomonorail',
  'ゆりかもめ': 'yurikamome', 'yurikamome': 'yurikamome',
  'みなとみらい線': 'minatomirai', '横浜高速鉄道': 'minatomirai', 'minatomirai': 'minatomirai', 'minatomirai line': 'minatomirai',
  // 中国語エイリアス
  'jr东日本': 'jreast',
  '东京地铁': 'tokyometro',
  '东武铁道': 'tobu', '东武': 'tobu',
  '都营交通': 'toei', '都营': 'toei', '都营地铁': 'toei',
  '筑波快线': 'mir',
  '临海线': 'twr',
  '横滨市营地铁': 'yokohamamunicipal', '横滨市营': 'yokohamamunicipal',
  '多摩单轨': 'tamamonorail', '多摩单轨电车': 'tamamonorail',
  '西武铁道': 'seibu',
  '相模铁道': 'sotetsu', '相铁': 'sotetsu',
  '京滨急行': 'keikyu',
  '东急': 'tokyu',
  '京成电铁': 'keisei',
  '京王电铁': 'keio',
  '东京单轨': 'tokyomonorail', '东京单轨电车': 'tokyomonorail',
  '百合海鸥号': 'yurikamome', '百合鸥': 'yurikamome',
  '港未来线': 'minatomirai'
};

const ORDER = ['jreast', 'tokyometro', 'tobu', 'toei', 'seibu', 'sotetsu', 'keikyu', 'odakyu', 'keio', 'tokyu', 'keisei', 'mir', 'twr', 'yurikamome', 'tokyomonorail', 'minatomirai', 'yokohamamunicipal', 'tamamonorail'];

export function localizeStatusLine(line, userLang) {
  const status = STATUS_MAP[line.status]?.[userLang] || line.status;
  const localizedLine = line.line === '全線' ? (userLang === 'en' ? 'All lines' : userLang === 'zh' ? '全线' : '全線') : getDisplayLineName(line.line, userLang);
  const localizedStatusText = line.status === 'normal' && userLang === 'en'
    ? 'Normal operation.'
    : line.status === 'normal' && userLang === 'zh'
      ? '正常运行。'
      : translateTrainInfoDetail(line.status_text, userLang);
  const localizedDetail = line.status === 'normal' && userLang === 'en'
    ? 'No delays reported.'
    : line.status === 'normal' && userLang === 'zh'
      ? '目前没有延误。'
      : translateTrainInfoDetail(line.detail, userLang);
  return {
    line: localizedLine,
    status,
    status_text: localizedStatusText,
    detail: localizedDetail
  };
}

const RUNNING_STATUS_CACHE_TTL_MS = 60000;
const RUNNING_STATUS_CACHE_PREFIX = 'running_status_op:';

const OPERATOR_ID_TO_REGISTRY_KEY = {
  'JR-East': 'jreast',
  TokyoMetro: 'tokyometro',
  Tobu: 'tobu',
  Toei: 'toei',
  Seibu: 'seibu',
  Sotetsu: 'sotetsu',
  Keikyu: 'keikyu',
  Odakyu: 'odakyu',
  Keio: 'keio',
  Tokyu: 'tokyu',
  Keisei: 'keisei',
  MIR: 'mir',
  TWR: 'twr',
  Yurikamome: 'yurikamome',
  TokyoMonorail: 'tokyomonorail',
  Minatomirai: 'minatomirai',
  YokohamaMunicipal: 'yokohamamunicipal',
  TamaMonorail: 'tamamonorail',
};

export async function getRunningStatus(args, ctx = {}) {
  // 🔴 v2.58.21: キャンセルを HTTP まで貫通させる（extra.signal）
  const signal = ctx?.signal || null;
  // 🔴 operator キー（all / jreast / tokyometro）は言語判定に使わない（キーは英字のため
  //   detectLanguage が en を返し、日本語ユーザーが英語応答になっていた）。
  const userLang = resolveLang(args) || 'ja';
  if (isAbortError(null, signal)) return cancelledResponse(userLang);
  const rawOp = String(args?.operator || 'all').trim().toLowerCase();
  const opKey = OPERATOR_ALIASES[rawOp] || rawOp;
  const userLocation = parseUserLocation(args?.user_location);
  const isAllMode = opKey === 'all' || opKey === '';

  let wanted = isAllMode ? ORDER : [opKey];
  let nearbyContext = undefined;
  let nearbyLinesSet = null;
  let locationQuality = undefined;
  let privacyNote = undefined;

  // 携帯利用時の位置情報指定（かつ operator 未指定 / all）なら近隣駅の所属事業者だけを取得する
  if (userLocation && isAllMode) {
    const reqRadius = Number(args?.radius_m);
    const baseRadius = Number.isFinite(reqRadius) ? Math.min(10000, Math.max(100, Math.round(reqRadius))) : 1500;
    const stationGeo = buildStationGeoMap(null);
    let effectiveRadius = baseRadius;
    let nearStations = rankNearby(userLocation.lat, userLocation.lon, stationGeo, baseRadius, 5);
    if (nearStations.length === 0 && baseRadius < 3000) {
      effectiveRadius = 3000;
      nearStations = rankNearby(userLocation.lat, userLocation.lon, stationGeo, 3000, 5);
    }
    const opSet = new Set();
    const lineSet = new Set();
    const stationsOut = nearStations.map((st) => {
      const lines = (STATION_TO_LINES[st.name] || []).map((e) => e.line);
      for (const ln of lines) {
        lineSet.add(ln);
        const opId = lineToOperatorId(ln);
        const regKey = opId ? OPERATOR_ID_TO_REGISTRY_KEY[opId] : null;
        if (regKey && REGISTRY[regKey]) opSet.add(regKey);
      }
      return {
        name: getDisplayStationName(st.name, userLang),
        distance_m: st.distance_m,
        walk_minutes: walkMinutes(st.distance_m),
        lines: lines.map((l) => getDisplayLineName(l, userLang)),
      };
    });
    wanted = [...opSet];
    nearbyLinesSet = lineSet;
    locationQuality = evaluateLocationQuality(userLocation, { lang: userLang }) || undefined;
    privacyNote = formatLocationPrivacyNote(userLang);
    nearbyContext = {
      radius_m: effectiveRadius,
      stations: stationsOut,
      operators: wanted,
      ...(wanted.length === 0 ? {
        note: userLang === 'en'
          ? 'No supported railway operators were found near your location.'
          : userLang === 'zh'
            ? '您所在位置附近未找到支持运行状况查询的铁路运营商。'
            : '現在地周辺に対応事業者の駅が見つかりませんでした。'
      } : {}),
    };
  }

  // 単一事業者指定で REGISTRY 外の場合:
  // - OPERATOR_MAP / NON_RAIL_OPERATORS に実在する事業者（yurikamome 等）は「リアルタイム非対応＋公式URL」として案内
  // - 完全に未知の文字列は INVALID_INPUT (isError: true) を返す
  if (wanted.length === 1 && !REGISTRY[wanted[0]]) {
    const k = wanted[0];
    const knownNonRail = NON_RAIL_OPERATORS[k];
    const knownRail = OPERATOR_MAP[k];
    if (!knownNonRail && !knownRail) {
      const msg = userLang === 'en'
        ? `Unknown operator "${rawOp}". Specify "all" or a valid operator key (e.g. jreast, tokyometro, toei, tobu).`
        : userLang === 'zh'
          ? `未知的运营商「${rawOp}」。请指定 "all" 或有效的运营商键名（如 jreast, tokyometro, toei, tobu）。`
          : `不明な事業者「${rawOp}」です。all または対応事業者キー（jreast / tokyometro / toei / tobu 等）を指定してください。`;
      return jsonResponse(buildErrorResponse('INVALID_INPUT', msg, { userLang, operator: rawOp }));
    }
    const opName = knownNonRail
      ? (userLang === 'en' ? knownNonRail.labelEn : userLang === 'zh' ? knownNonRail.labelZh : knownNonRail.label)
      : knownRail;
    const unsupportedMsg = userLang === 'en'
      ? 'Live running status is not directly available for this operator. Please check the official page.'
      : userLang === 'zh'
        ? '暂不支持直接获取该运营商的实时运行状况，请查看官网。'
        : 'この事業者はリアルタイム運行状況の直接取得に非対応です。公式ページをご確認ください。';
    return jsonResponse({
      status: 'SUCCESS',
      detected_language: userLang,
      timestamp: new Date().toISOString(),
      operators: [{
        operator: k,
        name: opName,
        available: false,
        error: 'unsupported_operator',
        url: knownNonRail?.website || undefined,
        message: unsupportedMsg
      }]
    });
  }

  const result = {
    status: 'SUCCESS',
    detected_language: userLang,
    timestamp: new Date().toISOString(),
    operators: [],
    ...(nearbyContext ? { nearby_context: nearbyContext } : {}),
    ...(locationQuality ? { location_quality: locationQuality } : {}),
    ...(privacyNote ? { privacy_note: privacyNote } : {}),
  };
  const operatorResults = new Map();
  const nearbyLinesStatus = [];

  // 並行フェッチ（一部失敗しても全体は成功を返す）
  let cancelled = false;
  await Promise.all(wanted.map(async (key) => {
    const def = REGISTRY[key];
    if (!def) {
      operatorResults.set(key, { operator: key, name: key, available: false, error: 'unknown_operator', message: userLang === 'en' ? 'Unknown operator.' : userLang === 'zh' ? '未知的事业者。' : '不明な事業者です。' });
      return;
    }
    try {
      if (!def.fetch) throw new Error('NO_ADAPTER');
      const opCacheKey = `${RUNNING_STATUS_CACHE_PREFIX}${key}`;
      let data = cache.get(opCacheKey);
      if (!data) {
        data = await def.fetch(signal);
        // L1 メモリのみに 60 秒保持（PERSISTABLE_PREFIXES 外のため SQLite 永続化対象外）
        cache.set(opCacheKey, data, RUNNING_STATUS_CACHE_TTL_MS);
      }
      const lines = (data.lines || []).map((l) => {
        const localized = localizeStatusLine(l, userLang);
        if (nearbyLinesSet && l.status !== 'normal') {
          const resolved = resolveDirectOperatorLineNames(key, l.line, `${l.status_text || ''} ${l.detail || ''}`);
          const hitsNearby = l.line === '全線' || resolved.some((rn) => nearbyLinesSet.has(rn));
          if (hitsNearby) {
            nearbyLinesStatus.push({ operator: key, ...localized });
          }
        }
        return localized;
      });
      operatorResults.set(key, {
        operator: def.key, name: def.name[userLang] || def.name.ja, available: true, updated: data.updated,
        url: def.url, lines
      });
    } catch (error) {
      // 🔴 v2.58.21: キャンセルは「未取得」に縮退させず、全体を CANCELLED にする
      if (isAbortError(error, signal)) {
        cancelled = true;
        return;
      }
      // ボット保護・JS描画・未実装アダプタ等は未取得として公式リンクへ縮退
      operatorResults.set(key, {
        operator: def.key, name: def.name[userLang] || def.name.ja, available: false, url: def.url,
        message: userLang === 'en'
          ? 'Live status could not be retrieved from the operator. Please check the official page.'
          : userLang === 'zh' ? '无法从该事业者获取实时运行状况，请查看官网。' : 'この事業者のリアルタイム運行状況を直接取得できませんでした。公式ページをご確認ください。'
      });
    }
  }));
  result.operators = wanted.map((key) => operatorResults.get(key)).filter(Boolean);
  if (nearbyContext) result.nearby_lines_status = nearbyLinesStatus;

  // 🔴 v2.58.21: キャンセル（AbortSignal）で中断された場合は CANCELLED を返す
  if (cancelled || signal?.aborted) {
    return cancelledResponse(userLang);
  }
  return jsonResponse(result);
}

// ---------- search_route 連携用: 公式ページ直接取得事業者（JR東日本・東武・京急） ----------
const DIRECT_LINE_MAP = {
  jreast: {
    '山手線': ['JR山手線'],
    '京浜東北線': ['京浜東北線'],
    '上野東京ライン': ['JR上野東京ライン（宇都宮線直通）', 'JR上野東京ライン（高崎線直通）'],
    '湘南新宿ライン': ['JR湘南新宿ライン', 'JR湘南新宿ライン（宇都宮線直通）', 'JR湘南新宿ライン（高崎線直通）'],
    '相鉄線直通列車': ['相鉄・JR直通線'],
    '東海道線': ['JR東海道線'],
    '横須賀線': ['JR横須賀線'],
    '南武線': ['JR南武線'],
    '横浜線': ['JR横浜線'],
    '相模線': ['JR相模線'],
    '鶴見線': ['JR鶴見線'],
    '宇都宮線': ['JR宇都宮線'],
    '高崎線': ['JR高崎線'],
    '埼京線': ['JR埼京線'],
    '川越線': ['JR川越線'],
    '武蔵野線': ['JR武蔵野線'],
    '八高線': ['JR八高線'],
    '中央線快速電車': ['JR中央線快速'],
    '中央本線': ['JR中央本線'],
    '中央・総武各駅停車': ['JR中央総武線各停', 'JR中央線各停', 'JR総武線各停'],
    '五日市線': ['JR五日市線'],
    '青梅線': ['JR青梅線'],
    '常磐線快速電車': ['JR常磐線快速'],
    '常磐線各駅停車': ['JR常磐線各停'],
    '常磐線': ['JR常磐線快速', 'JR常磐線各停'],
    '総武快速線': ['JR総武線快速'],
    '京葉線': ['JR京葉線'],
    '内房線': ['JR内房線'],
    '外房線': ['JR外房線'],
    '総武本線': ['JR総武本線'],
    '東金線': ['JR東金線'],
    '伊東線': ['JR伊東線'],
    '成田線': ['JR成田線', 'JR成田線（我孫子支線）', 'JR成田線（銚子方面）'],
    '東京モノレール線': ['東京モノレール'],
  }
};

export function resolveDirectOperatorLineNames(operatorKey, rawLineName, detailText = '') {
  const line = String(rawLineName || '').trim();
  if (!line) return [];
  if (operatorKey === 'jreast') {
    return DIRECT_LINE_MAP.jreast[line] || [];
  }
  if (operatorKey === 'tobu') {
    // 特急・ライナー専用枠は普通列車グラフに封鎖を波及させない
    if (/特急|ＳＬ|ＤＬ|ライナー/.test(line)) return [];
    if (/スカイツリーライン|伊勢崎線/.test(line)) return ['東武伊勢崎線'];
    if (/日光線/.test(line)) return ['東武日光線'];
    if (/亀戸線/.test(line) && /大師線/.test(line)) return ['東武亀戸線', '東武大師線'];
    if (/亀戸線/.test(line)) return ['東武亀戸線'];
    if (/大師線/.test(line)) return ['東武大師線'];
    if (/アーバンパークライン|野田線/.test(line)) return ['東武野田線'];
    if (/東上/.test(line)) return ['東武東上線'];
    if (/越生線/.test(line)) return ['東武越生線'];
    return [];
  }
  if (operatorKey === 'keikyu') {
    const combined = `${line} ${detailText || ''}`;
    const specific = [];
    if (/空港線/.test(combined)) specific.push('京急空港線');
    if (/大師線/.test(combined)) specific.push('京急大師線');
    if (/逗子線/.test(combined)) specific.push('京急逗子線');
    if (/久里浜線/.test(combined)) specific.push('京急久里浜線');
    if (/本線/.test(combined)) specific.push('京急本線');
    if (specific.length) return specific;
    if (/全線/.test(combined)) return ['京急本線', '京急空港線', '京急大師線', '京急逗子線', '京急久里浜線'];
    return ['京急本線'];
  }
  if (operatorKey === 'tokyu') {
    if (line === '東横線') return ['東急東横線'];
    if (line === '目黒線') return ['東急目黒線'];
    if (line === '東急新横浜線' || line === '新横浜線') return ['東急新横浜線'];
    if (line === '田園都市線') return ['東急田園都市線'];
    if (line === '大井町線') return ['東急大井町線'];
    if (line === '池上線') return ['東急池上線'];
    if (line === '東急多摩川線' || line === '多摩川線') return ['東急多摩川線'];
    if (line === '世田谷線') return ['東急世田谷線'];
    return [];
  }
  if (operatorKey === 'keio') {
    // detailText（実際の障害本文）に路線名があればそれを優先（line が "京王線・井の頭線" の固定ラベルのため）
    const detail = String(detailText || '');
    const matchTarget = detail || String(line || '');
    const specific = [];
    if (/井の頭線/.test(matchTarget)) specific.push('京王井の頭線');
    if (/相模原線/.test(matchTarget)) specific.push('京王相模原線');
    if (/高尾線/.test(matchTarget)) specific.push('京王高尾線');
    if (/動物園線/.test(matchTarget)) specific.push('京王動物園線');
    if (/京王線/.test(matchTarget)) specific.push('京王線');
    if (specific.length) return specific;
    return ['京王線', '京王井の頭線'];
  }
  if (operatorKey === 'keisei') {
    const detail = String(detailText || '');
    const matchTarget = detail || String(line || '');
    const specific = [];
    if (/押上線/.test(matchTarget)) specific.push('京成押上線');
    if (/金町線/.test(matchTarget)) specific.push('京成金町線');
    if (/千葉線/.test(matchTarget)) specific.push('京成千葉線');
    if (/千原線/.test(matchTarget)) specific.push('京成千原線');
    if (/松戸線/.test(matchTarget)) specific.push('京成松戸線');
    if (/スカイアクセス|成田空港線/.test(matchTarget)) specific.push('京成成田空港線');
    if (/東成田線/.test(matchTarget)) specific.push('東成田線');
    if (/本線/.test(matchTarget)) specific.push('京成本線');
    if (specific.length) return specific;
    return ['京成本線', '京成押上線', '京成成田空港線'];
  }
  if (operatorKey === 'tokyomonorail') return ['東京モノレール'];
  if (operatorKey === 'yurikamome') return ['ゆりかもめ'];
  if (operatorKey === 'minatomirai') return ['みなとみらい線'];
  return [];
}

const DIRECT_DISRUPTION_OPERATORS = ['jreast', 'tobu', 'keikyu', 'tokyu', 'keio', 'keisei', 'tokyomonorail', 'yurikamome', 'minatomirai'];

/**
 * JR東日本・東武・京急の公式運行状況ページから、現在進行中の障害（運転見合わせ・一部運休・折り返し・脱線）を
 * 取得して返す。get_running_status と 60 秒 L1 キャッシュを共有し、個社失敗時は例外を投げず空として縮退する。
 */
export async function fetchDirectOperatorDisruptions(signal = null) {
  if (signal?.aborted || process.env.TOKYO_TRANSIT_OFFLINE_NO_NET === '1') return [];
  const results = await Promise.allSettled(DIRECT_DISRUPTION_OPERATORS.map(async (key) => {
    const def = REGISTRY[key];
    if (!def?.fetch) return [];
    const opCacheKey = `${RUNNING_STATUS_CACHE_PREFIX}${key}`;
    let data = cache.get(opCacheKey);
    if (!data) {
      data = await def.fetch(signal);
      cache.set(opCacheKey, data, RUNNING_STATUS_CACHE_TTL_MS);
    }
    const items = [];
    for (const l of (data?.lines || [])) {
      const combinedText = [l.status_text, l.detail].filter(Boolean).join(' ').trim();
      if (!combinedText) continue;
      if (l.status !== 'suspended' && l.status !== 'partial') continue;
      const lineNames = resolveDirectOperatorLineNames(key, l.line, combinedText);
      items.push({
        operator: key,
        rawLine: l.line,
        lineNames,
        status: l.status,
        text: combinedText,
      });
    }
    return items;
  }));
  const merged = [];
  for (const r of results) {
    if (r.status === 'fulfilled' && Array.isArray(r.value)) {
      merged.push(...r.value);
    }
  }
  return merged;
}
