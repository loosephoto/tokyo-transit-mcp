/**
 * GTFS-RT (protobuf) 軽量ワイヤーデコーダ
 * 依存なしで GTFS-RT フィード（特に Alert / 列車運行情報）をパースする。
 * 汎用の protobuf wire フォーマットデコーダ + GTFS-RT スキーマの抽出ヘルパー。
 *
 * 依存を増やさず（protobufjs 等を追加せず）当MCPで必要なフィールドのみ読み取る方針。
 * スキーマは gtfs-realtime.proto に準拠（フィールド番号は公式定義と一致）。
 */

// ---------- 汎用 protobuf wire デコーダ ----------
function readVarint(buf, offset) {
  let result = 0n, shift = 0n;
  let bytesRead = 0;
  while (true) {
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
    const key = readVarint(buf, offset);
    offset = key.offset;
    const fieldNum = Number(key.value >> 3n);
    const wireType = Number(key.value & 7n);
    let value;
    if (wireType === 0) {
      const v = readVarint(buf, offset); value = v.value; offset = v.offset;
    } else if (wireType === 1) {
      // v2.58.42: バッファ終端を越える長さのフィールドは subarray で切り捨てず例外にする。
      if (offset + 8 > end) throw new Error('protobuf: truncated fixed64 field');
      value = buf.subarray(offset, offset + 8); offset += 8;
    } else if (wireType === 2) {
      const len = readVarint(buf, offset); offset = len.offset;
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
// FeedEntity : 1=id(string), 5=alert
// Alert      : 1=active_period, 4=informed_entity, 5=cause, 6=effect,
//              7=url, 8=header_text(TranslatedString), 10=description_text
// EntitySelector: 2=route_id(string)
// TranslatedString: 1=translation(repeated)
// Translation: 1=text(string), 2=language

// TranslatedString の本文（ja優先で text を抽出）
function translatedText(fields) {
  const list = fields[1];
  if (!list || !list.length) return '';
  let firstText = '';
  let jaText = '';
  for (const f of list) {
    if (f.wireType !== 2) continue;
    const t = decodeMessage(f.value);
    const textBytes = firstField(t, 1); // text (string, wire2)
    const text = decodeUtf8(typeof textBytes === 'object' && textBytes ? textBytes : null);
    const langBytes = firstField(t, 2); // language (string, wire2)
    const lang = langBytes ? decodeUtf8(langBytes) : '';
    if (!firstText) firstText = text;
    if (lang === 'ja') { jaText = text; break; }
  }
  return jaText || firstText;
}

// Alert メッセージを人間可読な運行情報へ変換
function parseAlert(alertBytes) {
  const a = decodeMessage(alertBytes);
  // 🔴 v2.58.10: 公式 gtfs-realtime.proto の Alert は
  //   informed_entity=5 / cause=6 / effect=7 / url=8 / header_text=10 / description_text=11。
  //   従来は header=8(url)・desc=10(header_text)・informed_entity=4(存在しない)・
  //   effect=6(cause)・cause=5(informed_entity) と読んでいたため、実フィード
  //   (tokyometro_odpt_train_alert 247B/1alert) で header="" / routes=[] / effect=cause となり、
  //   運行情報が常に「全線」1件になり詳細文(field 11)が一度も表示されなかった。
  const header = translatedText(fieldBytes(a, 10) ? decodeMessage(fieldBytes(a, 10)) : {});
  const desc = translatedText(fieldBytes(a, 11) ? decodeMessage(fieldBytes(a, 11)) : {});
  // informed_entity (repeated, field5) の route_id を収集
  const routes = [];
  for (const ent of a[5] || []) {
    const es = decodeMessage(ent.value);
    const rid = firstField(es, 2); // route_id
    const routeId = decodeUtf8(typeof rid === 'object' && rid ? rid : null);
    if (routeId) routes.push(routeId);
  }
  const effect = firstField(a, 7); // enum (varint)
  const cause = firstField(a, 6);  // enum (varint)
  return { header: header.trim(), description: desc.trim(), routes: [...new Set(routes)], effect: typeof effect === 'bigint' ? Number(effect) : undefined, cause: typeof cause === 'bigint' ? Number(cause) : undefined };
}

/**
 * GTFS-RT フィード全体（FeedMessage）をパースし、Alert エンティティを返す。
 * @param {Uint8Array|Buffer} data
 * @returns {{ entities: Array<{id:string, alert:Object|null}> }}
 */
export function parseGtfsRtFeed(data) {
  const buf = data instanceof Uint8Array ? data : new Uint8Array(data);
  const feed = decodeMessage(buf);
  const entities = [];
  for (const ent of feed[2] || []) { // entity (repeated, field2)
    const e = decodeMessage(ent.value);
    const id = decodeUtf8(typeof firstField(e, 1) === 'object' ? firstField(e, 1) : null);
    const alertBytes = fieldBytes(e, 5);
    entities.push({ id, alert: alertBytes ? parseAlert(alertBytes) : null });
  }
  return { entities };
}

// 列車 alert を運行状況の路線別ステータスへ正規化するヘルパー
export function alertsToRunningLines(entities) {
  const lines = [];
  for (const { alert } of entities) {
    if (!alert) continue;
    const text = alert.header || alert.description;
    const statusText = [alert.header, alert.description].filter(Boolean).join(' ');
    lines.push({
      routeIds: alert.routes,
      text,
      status: /見合わせ|運休/.test(statusText) ? 'suspended'
        : /遅延|遅れ/.test(statusText) ? 'delay'
        : /平常/.test(statusText) ? 'normal' : 'unknown'
    });
  }
  return lines;
}
