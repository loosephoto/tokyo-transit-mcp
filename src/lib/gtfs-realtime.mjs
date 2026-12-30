/**
 * GTFS-RT (protobuf) 軽量ワイヤーデコーダ
 * 依存なしで GTFS-RT フィード（特に Alert / 列車運行情報）をパースする。
 * 汎用の protobuf wire フォーマットデコーダ + GTFS-RT スキーマの抽出ヘルパー。
 *
 * 依存を増やさず（protobufjs 等を追加せず）当MCPで必要なフィールドのみ読み取る方針。
 * スキーマは gtfs-realtime.proto に準拠（フィールド番号は公式定義と一致）。
 */
import { hasActiveSuspensionText, hasTurnbackOperationText, hasDerailmentText, isServiceResumedText } from './train-status.mjs';

// ---------- 汎用 protobuf wire デコーダ ----------
function readVarint(buf, offset, end = buf.length) {
  let result = 0n, shift = 0n;
  let bytesRead = 0;
  while (true) {
    if (offset >= end) throw new Error('protobuf: unexpected end reading varint');
    const b = buf[offset++];
    if (b === undefined) throw new Error('protobuf: unexpected end reading varint');
    // v2.58.42: 64bit varint は最大 10 バイト。壊れた入力で無限ループしないよう上限を設ける。
    if (++bytesRead > 10) throw new Error('protobuf: varint too long');
    result |= BigInt(b & 0x7f) << shift;
    if ((b & 0x80) === 0) break;
    shift += 7n;
  }
  return { value: result, offset };
}

// メッセージをデコードし、fieldNumber -> [{wireType, value}] の生フィールド表を返す
function decodeMessage(buf, start = 0, end = buf.length) {
  const fields = {};
  let offset = start;
  while (offset < end) {
    const key = readVarint(buf, offset, end);
    offset = key.offset;
    const fieldNum = Number(key.value >> 3n);
    const wireType = Number(key.value & 7n);
    let value;
    if (wireType === 0) {
      const v = readVarint(buf, offset, end); value = v.value; offset = v.offset;
    } else if (wireType === 1) {
      // v2.58.42: バッファ終端を越える長さのフィールドは subarray で切り捨てず例外にする。
      if (offset + 8 > end) throw new Error('protobuf: truncated fixed64 field');
      value = buf.subarray(offset, offset + 8); offset += 8;
    } else if (wireType === 2) {
      const len = readVarint(buf, offset, end); offset = len.offset;
      // v2.58.42: 壊れた長さ（buf 長を超える・負にならない範囲）は例外にする。
      if (len.value < 0n || len.value > BigInt(end - offset)) throw new Error('protobuf: length-delimited field exceeds buffer');
      const n = Number(len.value);
      value = buf.subarray(offset, offset + n); offset += n;
    } else if (wireType === 5) {
      if (offset + 4 > end) throw new Error('protobuf: truncated fixed32 field');
      value = buf.subarray(offset, offset + 4); offset += 4;
    } else {
      throw new Error(`protobuf: unsupported wire type ${wireType}`);
    }
    (fields[fieldNum] = fields[fieldNum] || []).push({ wireType, value });
  }
  return fields;
}

// length-delimited フィールドの先頭バイト列（subarray）を返す。無ければ null
function fieldBytes(fields, fieldNum) {
  const list = fields[fieldNum];
  if (!list || !list.length) return null;
  for (const f of list) if (f.wireType === 2) return f.value;
  return null;
}
function firstField(fields, fieldNum) {
  const list = fields[fieldNum];
  return list && list.length ? list[0].value : undefined;
}

// 文字列フィールド（UTF-8）を復号
function decodeUtf8(bytes) {
  if (!bytes) return '';
  try { return new TextDecoder('utf-8').decode(bytes); } catch (_) { return ''; }
}

// ---------- GTFS-RT スキーマ（gtfs-realtime.proto のフィールド番号） ----------
// FeedMessage: 1=header, 2=entity(repeated)
// FeedEntity : 1=id(string), 2=is_deleted(bool), 5=alert
// Alert      : 1=active_period(repeated TimeRange), 5=informed_entity, 6=cause,
//              7=effect, 8=url, 10=header_text(TranslatedString), 11=description_text
// TimeRange  : 1=start(uint64), 2=end(uint64)
// EntitySelector: 2=route_id(string)
// TranslatedString: 1=translation(repeated)
// Translation: 1=text(string), 2=language

// TranslatedString の本文（ja / ja-JP 優先で text を抽出）
function translatedText(fields) {
  const list = fields[1];
  if (!list || !list.length) return '';
  let firstText = '';
  let jaText = '';
  for (const f of list) {
    if (f.wireType !== 2) continue;
    const t = decodeMessage(f.value);
    const textBytes = fieldBytes(t, 1); // text (string, wire2)
    const text = decodeUtf8(textBytes);
    const langBytes = fieldBytes(t, 2); // language (string, wire2)
    const lang = langBytes ? decodeUtf8(langBytes).trim().toLowerCase() : '';
    if (!firstText) firstText = text;
    if (lang === 'ja' || lang.startsWith('ja-')) { jaText = text; break; }
  }
  return jaText || firstText;
}

// Alert メッセージを人間可読な運行情報へ変換
function parseAlert(alertBytes) {
  const a = decodeMessage(alertBytes);
  // active_period (repeated TimeRange, field 1)
  const activePeriods = [];
  for (const tr of a[1] || []) {
    if (tr.wireType !== 2) continue;
    const m = decodeMessage(tr.value);
    const startRaw = firstField(m, 1);
    const endRaw = firstField(m, 2);
    activePeriods.push({
      start: typeof startRaw === 'bigint' ? Number(startRaw) : undefined,
      end: typeof endRaw === 'bigint' ? Number(endRaw) : undefined,
    });
  }
  // 🔴 v2.58.10: 公式 gtfs-realtime.proto の Alert は
  //   informed_entity=5 / cause=6 / effect=7 / url=8 / header_text=10 / description_text=11。
  const headerBytes = fieldBytes(a, 10);
  const descBytes = fieldBytes(a, 11);
  const header = translatedText(headerBytes ? decodeMessage(headerBytes) : {});
  const desc = translatedText(descBytes ? decodeMessage(descBytes) : {});
  // informed_entity (repeated, field5) の route_id を収集
  const routes = [];
  for (const ent of a[5] || []) {
    if (ent.wireType !== 2) continue;
    const es = decodeMessage(ent.value);
    const routeId = decodeUtf8(fieldBytes(es, 2)); // route_id
    if (routeId) routes.push(routeId);
  }
  const effect = firstField(a, 7); // enum (varint)
  const cause = firstField(a, 6);  // enum (varint)
  return {
    header: header.trim(),
    description: desc.trim(),
    routes: [...new Set(routes)],
    effect: typeof effect === 'bigint' ? Number(effect) : undefined,
    cause: typeof cause === 'bigint' ? Number(cause) : undefined,
    ...(activePeriods.length ? { activePeriods } : {}),
  };
}

/**
 * GTFS-RT フィード全体（FeedMessage）をパースし、Alert エンティティを返す。
 * @param {Uint8Array|Buffer} data
 * @returns {{ entities: Array<{id:string, isDeleted?:boolean, alert:Object|null}> }}
 */
export function parseGtfsRtFeed(data) {
  const buf = data instanceof Uint8Array ? data : new Uint8Array(data);
  const feed = decodeMessage(buf);
  const entities = [];
  for (const ent of feed[2] || []) { // entity (repeated, field2)
    if (ent.wireType !== 2) continue;
    const e = decodeMessage(ent.value);
    const id = decodeUtf8(fieldBytes(e, 1));
    const isDeletedRaw = firstField(e, 2);
    const isDeleted = typeof isDeletedRaw === 'bigint' ? isDeletedRaw !== 0n : false;
    const alertBytes = fieldBytes(e, 5);
    entities.push({ id, ...(isDeleted ? { isDeleted: true } : {}), alert: alertBytes ? parseAlert(alertBytes) : null });
  }
  return { entities };
}

function classifyAlertStatus(alert, statusText) {
  // 解消・再開・否定表現を優先判定し、「運転見合わせを解除し平常通り運転」を誤報しない。
  // ただし一部区間の運転再開＋折り返し運転・別区間見合わせ継続は normal に落とさない。
  if (/(見合わせ|運休|停止|遅延|遅れ).{0,8}(解除|解消|終了|ありません|なし)/.test(statusText) && !hasActiveSuspensionText(statusText) && !hasTurnbackOperationText(statusText)) {
    return 'normal';
  }
  if (isServiceResumedText(statusText) && !/遅延|遅れ|ダイヤ乱れ/.test(statusText)) {
    return 'normal';
  }
  if (hasTurnbackOperationText(statusText)) return 'partial';
  if (/一部運休|一部.*見合わせ|一部.*運転取りやめ/.test(statusText)) return 'partial';
  if (hasActiveSuspensionText(statusText)) return 'suspended';
  if (hasDerailmentText(statusText) && !/(平常|通常通り|通常どおり|復旧|解除|解消)/.test(statusText)) return 'suspended';
  if (/平常(通り|どおり|運転)/.test(statusText) && !/遅延|遅れ/.test(statusText)) return 'normal';
  if (/遅延|遅れ/.test(statusText)) return 'delay';
  // テキストで判定できない場合（英語のみフィード等）は GTFS-RT 標準 effect enum を参照
  if (alert.effect === 1) return 'suspended'; // NO_SERVICE
  if (alert.effect === 2 || alert.effect === 3) return 'delay'; // REDUCED_SERVICE / SIGNIFICANT_DELAYS
  return 'unknown';
}

// 列車 alert を運行状況の路線別ステータスへ正規化するヘルパー
export function alertsToRunningLines(entities, nowSec = Math.floor(Date.now() / 1000)) {
  const lines = [];
  for (const ent of entities) {
    if (!ent || ent.isDeleted || !ent.alert) continue;
    const { alert } = ent;
    // active_period が指定されており、全期間が終了済み（end < nowSec）または未開始（start > nowSec）のアラートは除外する
    if (Array.isArray(alert.activePeriods) && alert.activePeriods.length > 0) {
      const hasCurrentOrOpen = alert.activePeriods.some((p) => {
        if (typeof p.start === 'number' && p.start > 0 && p.start > nowSec) return false;
        if (typeof p.end === 'number' && p.end > 0 && p.end < nowSec) return false;
        return true;
      });
      if (!hasCurrentOrOpen) continue;
    }
    const text = alert.header || alert.description;
    const statusText = [alert.header, alert.description].filter(Boolean).join(' ');
    lines.push({
      routeIds: alert.routes,
      text,
      status: classifyAlertStatus(alert, statusText)
    });
  }
  return lines;
}
