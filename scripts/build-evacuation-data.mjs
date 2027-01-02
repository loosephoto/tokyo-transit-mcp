#!/usr/bin/env node
/**
 * 国土地理院「指定緊急避難場所・指定避難所データ」Parquet 2 表を取得・SHA-256 検証し、
 * tokyo-transit-mcp の運行圏（9 都県）向け軽量 gzip 圧縮 JSON へ変換するスクリプト。
 *
 * 実行方法:
 *   npm run evacuation:build
 *
 * 取得元:
 *   https://huggingface.co/datasets/japan-opendata/japan-evacuation-shelters-gsi
 *   （出典: 国土地理院「指定緊急避難場所・指定避難所データ」市町村登録・2026-11-14 取得）
 *
 * 出力ファイル:
 *   src/data/evacuation-emergency-sites.json.gz
 *   src/data/evacuation-designated-shelters.json.gz
 *
 * 依存: hyparquet, hyparquet-compressors（devDependencies のみ。ランタイム依存ゼロ）
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { parquetReadObjects } from 'hyparquet';
import { compressors } from 'hyparquet-compressors';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA_DIR = path.join(ROOT_DIR, 'src', 'data');

const DATASET_ID = 'japan-opendata/japan-evacuation-shelters-gsi';
const DATASET_BASE_URL = `https://huggingface.co/datasets/${DATASET_ID}/resolve/main`;
const DATASET_SOURCE_URL = `https://huggingface.co/datasets/${DATASET_ID}`;
const GSI_PORTAL_URL = 'https://hinanmap.gsi.go.jp/hinanjocp/hinanbasho/koukaidate.html';
const GSI_TERMS_URL = 'https://www.gsi.go.jp/kikakuchousei/kikakuchousei40182.html';

const SHA256SUMS_URL = `${DATASET_BASE_URL}/SHA256SUMS.txt`;
const EMERGENCY_FILE = 'data/emergency_evacuation_sites.parquet';
const DESIGNATED_FILE = 'data/designated_shelters.parquet';

const EMERGENCY_OUT = path.join(DATA_DIR, 'evacuation-emergency-sites.json.gz');
const DESIGNATED_OUT = path.join(DATA_DIR, 'evacuation-designated-shelters.json.gz');

// 運行圏 9 都県（茨城・栃木・群馬・埼玉・千葉・東京・神奈川・山梨・静岡）
const TARGET_PREFECTURES = new Set(['08', '09', '10', '11', '12', '13', '14', '19', '22']);

// 日本領域の妥当な緯度経度範囲（異常値除外用）
const JP_LAT_MIN = 20.0;
const JP_LAT_MAX = 46.5;
const JP_LON_MIN = 122.0;
const JP_LON_MAX = 154.5;

// emergency_evacuation_sites の災害種別ビット割り当て
const HAZARD_BITS = {
  is_earthquake: 1 << 0,    // 1: 地震
  is_tsunami: 1 << 1,       // 2: 津波
  is_flood: 1 << 2,         // 4: 洪水
  is_storm_surge: 1 << 3,   // 8: 高潮
  is_large_fire: 1 << 4,    // 16: 大規模な火事
  is_inland_flood: 1 << 5,  // 32: 内水氾濫
  is_landslide: 1 << 6,     // 64: 崖崩れ、土石流及び地滑り
  is_volcanic: 1 << 7,      // 128: 火山現象
};

function round6(num) {
  return Math.round(num * 1e6) / 1e6;
}

function isValidJapanCoord(lat, lon) {
  return Number.isFinite(lat)
    && Number.isFinite(lon)
    && lat >= JP_LAT_MIN && lat <= JP_LAT_MAX
    && lon >= JP_LON_MIN && lon <= JP_LON_MAX;
}

function sha256Hex(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function toStr(v) {
  if (v === null || v === undefined) return '';
  return String(v).trim();
}

function parseSha256Sums(text) {
  const map = new Map();
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    // "<hash>  <path>" または "<hash> *<path>" 形式を解析
    const m = line.match(/^([0-9a-fA-F]{64})\s+\*?(.+)$/);
    if (!m) continue;
    const hash = m[1].toLowerCase();
    const filePath = m[2].trim().replace(/^\.\//, '');
    map.set(filePath, hash);
  }
  return map;
}

async function fetchBuffer(url) {
  const res = await fetch(url, {
    headers: { 'User-Agent': 'tokyo-transit-mcp-evacuation-builder/1.0' },
  });
  if (!res.ok) {
    throw new Error(`ダウンロード失敗: HTTP ${res.status} ${res.statusText} (${url})`);
  }
  const ab = await res.arrayBuffer();
  return Buffer.from(ab);
}

async function fetchAndVerifyParquet(relPath, shaMap) {
  const url = `${DATASET_BASE_URL}/${relPath}`;
  console.log(`ダウンロード中: ${url}`);
  const buf = await fetchBuffer(url);
  const expected = shaMap.get(relPath);
  if (!expected) {
    throw new Error(`SHA256SUMS.txt に ${relPath} のハッシュが見つかりません`);
  }
  const actual = sha256Hex(buf);
  if (actual !== expected) {
    throw new Error(`SHA-256 不一致 (${relPath}): expected=${expected}, actual=${actual}`);
  }
  console.log(`  SHA-256 検証OK: ${actual} (${(buf.byteLength / 1024 / 1024).toFixed(2)} MB)`);
  // hyparquet が要求する独立した ArrayBuffer へ切り出す
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
}

async function readParquetRows(arrayBuffer) {
  return parquetReadObjects({
    file: arrayBuffer,
    compressors,
  });
}

function writeGzipJson(outPath, payload) {
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const jsonBuf = Buffer.from(JSON.stringify(payload), 'utf8');
  const gzBuf = zlib.gzipSync(jsonBuf, { level: 9 });
  fs.writeFileSync(outPath, gzBuf);
  return { rawBytes: jsonBuf.byteLength, gzBytes: gzBuf.byteLength };
}

function buildEmergencyPayload(allRows) {
  const municipalities = {};
  const rows = [];
  let retrievedDate = '2026-11-14';
  let skippedInvalidCoord = 0;

  for (const r of allRows) {
    const prefCode = toStr(r.prefecture_code).padStart(2, '0');
    if (!TARGET_PREFECTURES.has(prefCode)) continue;

    const lat = Number(r.latitude);
    const lon = Number(r.longitude);
    if (!isValidJapanCoord(lat, lon)) {
      skippedInvalidCoord++;
      continue;
    }

    const muniCode = toStr(r.municipality_code).padStart(5, '0');
    const prefName = toStr(r.prefecture);
    const muniName = toStr(r.municipality_name);
    if (muniCode && !municipalities[muniCode]) {
      municipalities[muniCode] = `${prefName}${muniName}`;
    }

    const retDate = toStr(r.data_retrieved_date);
    if (retDate) retrievedDate = retDate;

    let hazardMask = 0;
    for (const [col, bit] of Object.entries(HAZARD_BITS)) {
      if (r[col] === true || r[col] === 1 || r[col] === 'true') {
        hazardMask |= bit;
      }
    }

    // タプル形式: [common_id, muni_code, facility_name, address, lat, lon, hazard_mask, same_as_shelter, remarks]
    rows.push([
      toStr(r.gsi_common_id),
      muniCode,
      toStr(r.facility_name),
      toStr(r.address),
      round6(lat),
      round6(lon),
      hazardMask,
      r.same_address_as_shelter ? 1 : 0,
      toStr(r.remarks),
    ]);
  }

  return {
    payload: {
      dataset_id: DATASET_ID,
      retrieved_date: retrievedDate,
      source_agency: '国土地理院',
      source_url: DATASET_SOURCE_URL,
      gsi_portal_url: GSI_PORTAL_URL,
      gsi_terms_url: GSI_TERMS_URL,
      prefecture_codes: [...TARGET_PREFECTURES].sort(),
      municipalities: Object.fromEntries(Object.entries(municipalities).sort(([a], [b]) => a.localeCompare(b))),
      row_count: rows.length,
      rows,
    },
    skippedInvalidCoord,
  };
}

function buildDesignatedPayload(allRows) {
  const municipalities = {};
  const rows = [];
  let retrievedDate = '2026-11-14';
  let skippedInvalidCoord = 0;

  for (const r of allRows) {
    const prefCode = toStr(r.prefecture_code).padStart(2, '0');
    if (!TARGET_PREFECTURES.has(prefCode)) continue;

    const lat = Number(r.latitude);
    const lon = Number(r.longitude);
    if (!isValidJapanCoord(lat, lon)) {
      skippedInvalidCoord++;
      continue;
    }

    const muniCode = toStr(r.municipality_code).padStart(5, '0');
    const prefName = toStr(r.prefecture);
    const muniName = toStr(r.municipality_name);
    if (muniCode && !municipalities[muniCode]) {
      municipalities[muniCode] = `${prefName}${muniName}`;
    }

    const retDate = toStr(r.data_retrieved_date);
    if (retDate) retrievedDate = retDate;

    const designationBit = (r.is_general_shelter ? 1 : 0) | (r.is_welfare_shelter ? 2 : 0);

    // タプル形式: [common_id, muni_code, facility_name, address, lat, lon, designation_bit, same_as_emergency, target_recipients, remarks]
    rows.push([
      toStr(r.gsi_common_id),
      muniCode,
      toStr(r.facility_name),
      toStr(r.address),
      round6(lat),
      round6(lon),
      designationBit,
      r.same_address_as_emergency ? 1 : 0,
      toStr(r.target_recipients),
      toStr(r.remarks),
    ]);
  }

  return {
    payload: {
      dataset_id: DATASET_ID,
      retrieved_date: retrievedDate,
      source_agency: '国土地理院',
      source_url: DATASET_SOURCE_URL,
      gsi_portal_url: GSI_PORTAL_URL,
      gsi_terms_url: GSI_TERMS_URL,
      prefecture_codes: [...TARGET_PREFECTURES].sort(),
      municipalities: Object.fromEntries(Object.entries(municipalities).sort(([a], [b]) => a.localeCompare(b))),
      row_count: rows.length,
      rows,
    },
    skippedInvalidCoord,
  };
}

async function main() {
  console.log('=== 国土地理院 避難場所・指定避難所データ ビルド開始 ===');
  console.log(`対象都県コード: ${[...TARGET_PREFECTURES].sort().join(', ')}`);

  // 1. SHA256SUMS.txt 取得
  console.log(`ダウンロード中: ${SHA256SUMS_URL}`);
  const sumsBuf = await fetchBuffer(SHA256SUMS_URL);
  const shaMap = parseSha256Sums(sumsBuf.toString('utf8'));
  if (shaMap.size === 0) {
    throw new Error('SHA256SUMS.txt の解析結果が空です');
  }

  // 2. Parquet 2 表のダウンロード・SHA-256 検証
  const [emgBuf, shlBuf] = await Promise.all([
    fetchAndVerifyParquet(EMERGENCY_FILE, shaMap),
    fetchAndVerifyParquet(DESIGNATED_FILE, shaMap),
  ]);

  // 3. Parquet 読み込み & 9 都県抽出
  console.log('Parquet 解析中...');
  const [emgAll, shlAll] = await Promise.all([
    readParquetRows(emgBuf),
    readParquetRows(shlBuf),
  ]);
  console.log(`  全国件数: 指定緊急避難場所=${emgAll.length.toLocaleString()}, 指定避難所=${shlAll.length.toLocaleString()}`);

  const emgBuilt = buildEmergencyPayload(emgAll);
  const shlBuilt = buildDesignatedPayload(shlAll);

  // 4. gzip JSON 出力
  const emgSize = writeGzipJson(EMERGENCY_OUT, emgBuilt.payload);
  const shlSize = writeGzipJson(DESIGNATED_OUT, shlBuilt.payload);

  const totalGzMB = ((emgSize.gzBytes + shlSize.gzBytes) / 1024 / 1024).toFixed(2);
  console.log('\n=== ビルド結果 ===');
  console.log(`指定緊急避難場所: ${emgBuilt.payload.row_count.toLocaleString()} 件 (${Object.keys(emgBuilt.payload.municipalities).length} 自治体, 異常座標除外=${emgBuilt.skippedInvalidCoord})`);
  console.log(`  -> ${path.relative(ROOT_DIR, EMERGENCY_OUT)}: ${(emgSize.rawBytes / 1024 / 1024).toFixed(2)} MB (raw) / ${(emgSize.gzBytes / 1024 / 1024).toFixed(2)} MB (gzip)`);
  console.log(`指定避難所: ${shlBuilt.payload.row_count.toLocaleString()} 件 (${Object.keys(shlBuilt.payload.municipalities).length} 自治体, 異常座標除外=${shlBuilt.skippedInvalidCoord})`);
  console.log(`  -> ${path.relative(ROOT_DIR, DESIGNATED_OUT)}: ${(shlSize.rawBytes / 1024 / 1024).toFixed(2)} MB (raw) / ${(shlSize.gzBytes / 1024 / 1024).toFixed(2)} MB (gzip)`);
  console.log(`合計 gzip サイズ: ${totalGzMB} MB`);
  console.log(`基準日 (data_retrieved_date): ${emgBuilt.payload.retrieved_date}`);
}

main().catch((err) => {
  console.error('ビルドエラー:', err?.stack || err?.message || err);
  process.exit(1);
});
