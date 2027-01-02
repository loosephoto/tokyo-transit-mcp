#!/usr/bin/env node
/**
 * 国土地理院「指定緊急避難場所・指定避難所データ」Parquet 2 表を取得・SHA-256 検証し、
 * tokyo-transit-mcp の運行圏（9 都県）向け軽量 gzip 圧縮 JSON 2 表とメタデータ JSON へ変換するスクリプト。
 *
 * 実行方法:
 *   npm run evacuation:build            # 取得・SHA-256 検証・健全性チェック・再ビルド
 *   npm run evacuation:check            # SHA256SUMS.txt のみ確認して更新有無を判定（--check-only）
 *   node scripts/build-evacuation-data.mjs --allow-drop   # 前回比 20% 超減少チェックを緩和
 *
 * 取得元:
 *   https://huggingface.co/datasets/japan-opendata/japan-evacuation-shelters-gsi
 *
 * 出力ファイル:
 *   src/data/evacuation-emergency-sites.json.gz
 *   src/data/evacuation-designated-shelters.json.gz
 *   src/data/evacuation-meta.json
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
const META_OUT = path.join(DATA_DIR, 'evacuation-meta.json');

// 運行圏 9 都県（茨城・栃木・群馬・埼玉・千葉・東京・神奈川・山梨・静岡）
const TARGET_PREFECTURES = new Set(['08', '09', '10', '11', '12', '13', '14', '19', '22']);

// 異常データ防御ゲート（最小件数・最小自治体数・前回比減少率上限）
const MIN_EMERGENCY_ROWS = 15000;
const MIN_DESIGNATED_ROWS = 10000;
const MIN_MUNICIPALITIES = 300;
const MAX_DROP_RATIO = 0.2;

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

const CLI_ARGS = new Set(process.argv.slice(2));
const CHECK_ONLY = CLI_ARGS.has('--check-only');
const ALLOW_DROP = CLI_ARGS.has('--allow-drop');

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

function appendGithubOutput(entries) {
  const outPath = process.env.GITHUB_OUTPUT;
  if (!outPath) return;
  const lines = Object.entries(entries).map(([k, v]) => `${k}=${v ?? ''}`);
  fs.appendFileSync(outPath, `${lines.join('\n')}\n`, 'utf8');
}

function readExistingMeta() {
  if (!fs.existsSync(META_OUT)) return null;
  try {
    return JSON.parse(fs.readFileSync(META_OUT, 'utf8'));
  } catch (err) {
    console.warn(`既存メタデータ読み込みに失敗（再生成します）: ${err?.message || err}`);
    return null;
  }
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
  return {
    sha256: actual,
    arrayBuffer: buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
  };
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
  let retrievedDate = '';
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
    if (retDate && retDate > retrievedDate) retrievedDate = retDate;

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
    municipalityCount: Object.keys(municipalities).length,
    skippedInvalidCoord,
  };
}

function buildDesignatedPayload(allRows) {
  const municipalities = {};
  const rows = [];
  let retrievedDate = '';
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
    if (retDate && retDate > retrievedDate) retrievedDate = retDate;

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
    municipalityCount: Object.keys(municipalities).length,
    skippedInvalidCoord,
  };
}

/**
 * ビルド結果の健全性（基準日形式・最小件数・最小自治体数・前回比急減）を検証する。
 */
function validateBuildSanity(emgBuilt, shlBuilt, prevMeta) {
  const retrievedDate = emgBuilt.payload.retrieved_date || shlBuilt.payload.retrieved_date;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(retrievedDate)) {
    throw new Error(`基準日（data_retrieved_date）の形式が不正です: ${JSON.stringify(retrievedDate)}`);
  }

  if (emgBuilt.payload.row_count < MIN_EMERGENCY_ROWS) {
    throw new Error(`指定緊急避難場所の件数が最小閾値未満です: ${emgBuilt.payload.row_count} < ${MIN_EMERGENCY_ROWS}`);
  }
  if (shlBuilt.payload.row_count < MIN_DESIGNATED_ROWS) {
    throw new Error(`指定避難所の件数が最小閾値未満です: ${shlBuilt.payload.row_count} < ${MIN_DESIGNATED_ROWS}`);
  }
  if (emgBuilt.municipalityCount < MIN_MUNICIPALITIES) {
    throw new Error(`指定緊急避難場所の自治体数が最小閾値未満です: ${emgBuilt.municipalityCount} < ${MIN_MUNICIPALITIES}`);
  }
  if (shlBuilt.municipalityCount < MIN_MUNICIPALITIES) {
    throw new Error(`指定避難所の自治体数が最小閾値未満です: ${shlBuilt.municipalityCount} < ${MIN_MUNICIPALITIES}`);
  }

  if (!ALLOW_DROP && prevMeta?.files) {
    const prevEmg = Number(prevMeta.files[EMERGENCY_FILE]?.row_count);
    const prevShl = Number(prevMeta.files[DESIGNATED_FILE]?.row_count);
    const minRatio = 1 - MAX_DROP_RATIO;

    if (Number.isFinite(prevEmg) && prevEmg > 0 && emgBuilt.payload.row_count < prevEmg * minRatio) {
      throw new Error(
        `指定緊急避難場所が前回比 20% 超減少しました: prev=${prevEmg}, new=${emgBuilt.payload.row_count}（意図的な更新なら --allow-drop を指定）`
      );
    }
    if (Number.isFinite(prevShl) && prevShl > 0 && shlBuilt.payload.row_count < prevShl * minRatio) {
      throw new Error(
        `指定避難所が前回比 20% 超減少しました: prev=${prevShl}, new=${shlBuilt.payload.row_count}（意図的な更新なら --allow-drop を指定）`
      );
    }
  }

  return retrievedDate;
}

async function runCheckOnly(shaMap, prevMeta) {
  const remoteEmg = shaMap.get(EMERGENCY_FILE);
  const remoteShl = shaMap.get(DESIGNATED_FILE);
  if (!remoteEmg || !remoteShl) {
    throw new Error('SHA256SUMS.txt に対象 Parquet 2 表のハッシュが揃っていません');
  }

  const localEmg = prevMeta?.files?.[EMERGENCY_FILE]?.sha256 || '';
  const localShl = prevMeta?.files?.[DESIGNATED_FILE]?.sha256 || '';
  const updateAvailable = remoteEmg !== localEmg || remoteShl !== localShl;

  appendGithubOutput({
    update_available: updateAvailable ? 'true' : 'false',
    remote_emergency_sha256: remoteEmg,
    remote_designated_sha256: remoteShl,
    local_emergency_sha256: localEmg,
    local_designated_sha256: localShl,
  });

  if (updateAvailable) {
    console.log('更新検知: 上流 Parquet の SHA-256 に差分があります');
    console.log(`  ${EMERGENCY_FILE}: local=${localEmg || '(none)'} -> remote=${remoteEmg}`);
    console.log(`  ${DESIGNATED_FILE}: local=${localShl || '(none)'} -> remote=${remoteShl}`);
  } else {
    console.log('up_to_date: 上流 Parquet 2 表は最新です（SHA-256 一致）');
    console.log(`  基準日: ${prevMeta?.retrieved_date || '(unknown)'}`);
    console.log(`  ${EMERGENCY_FILE}: ${remoteEmg}`);
    console.log(`  ${DESIGNATED_FILE}: ${remoteShl}`);
  }
}

async function main() {
  console.log(CHECK_ONLY
    ? '=== 国土地理院 避難場所データ 更新チェック（--check-only）==='
    : '=== 国土地理院 避難場所・指定避難所データ ビルド開始 ===');

  const prevMeta = readExistingMeta();

  // 1. SHA256SUMS.txt 取得
  console.log(`ダウンロード中: ${SHA256SUMS_URL}`);
  const sumsBuf = await fetchBuffer(SHA256SUMS_URL);
  const shaMap = parseSha256Sums(sumsBuf.toString('utf8'));
  if (shaMap.size === 0) {
    throw new Error('SHA256SUMS.txt の解析結果が空です');
  }

  // 更新チェックのみならここで終了（Parquet 本体はダウンロードしない）
  if (CHECK_ONLY) {
    await runCheckOnly(shaMap, prevMeta);
    return;
  }

  console.log(`対象都県コード: ${[...TARGET_PREFECTURES].sort().join(', ')}`);

  // 2. Parquet 2 表のダウンロード・SHA-256 検証
  const [emgData, shlData] = await Promise.all([
    fetchAndVerifyParquet(EMERGENCY_FILE, shaMap),
    fetchAndVerifyParquet(DESIGNATED_FILE, shaMap),
  ]);

  // 3. Parquet 読み込み & 9 都県抽出
  console.log('Parquet 解析中...');
  const [emgAll, shlAll] = await Promise.all([
    readParquetRows(emgData.arrayBuffer),
    readParquetRows(shlData.arrayBuffer),
  ]);
  console.log(`  全国件数: 指定緊急避難場所=${emgAll.length.toLocaleString()}, 指定避難所=${shlAll.length.toLocaleString()}`);

  const emgBuilt = buildEmergencyPayload(emgAll);
  const shlBuilt = buildDesignatedPayload(shlAll);

  // 4. 健全性防御ゲート
  const retrievedDate = validateBuildSanity(emgBuilt, shlBuilt, prevMeta);
  emgBuilt.payload.retrieved_date = retrievedDate;
  shlBuilt.payload.retrieved_date = retrievedDate;

  // 5. gzip JSON 2 表およびメタデータ JSON 出力
  const emgSize = writeGzipJson(EMERGENCY_OUT, emgBuilt.payload);
  const shlSize = writeGzipJson(DESIGNATED_OUT, shlBuilt.payload);

  const meta = {
    dataset_id: DATASET_ID,
    retrieved_date: retrievedDate,
    source_agency: '国土地理院',
    source_url: DATASET_SOURCE_URL,
    gsi_portal_url: GSI_PORTAL_URL,
    gsi_terms_url: GSI_TERMS_URL,
    prefecture_codes: [...TARGET_PREFECTURES].sort(),
    files: {
      [EMERGENCY_FILE]: {
        sha256: emgData.sha256,
        row_count: emgBuilt.payload.row_count,
        municipality_count: emgBuilt.municipalityCount,
      },
      [DESIGNATED_FILE]: {
        sha256: shlData.sha256,
        row_count: shlBuilt.payload.row_count,
        municipality_count: shlBuilt.municipalityCount,
      },
    },
  };
  fs.mkdirSync(path.dirname(META_OUT), { recursive: true });
  fs.writeFileSync(META_OUT, `${JSON.stringify(meta, null, 2)}\n`, 'utf8');

  appendGithubOutput({
    retrieved_date: retrievedDate,
    prev_retrieved_date: prevMeta?.retrieved_date || '',
    emergency_count: emgBuilt.payload.row_count,
    prev_emergency_count: prevMeta?.files?.[EMERGENCY_FILE]?.row_count ?? '',
    designated_count: shlBuilt.payload.row_count,
    prev_designated_count: prevMeta?.files?.[DESIGNATED_FILE]?.row_count ?? '',
    emergency_sha256: emgData.sha256,
    designated_sha256: shlData.sha256,
  });

  const totalGzMB = ((emgSize.gzBytes + shlSize.gzBytes) / 1024 / 1024).toFixed(2);
  console.log('\n=== ビルド結果 ===');
  console.log(`指定緊急避難場所: ${emgBuilt.payload.row_count.toLocaleString()} 件 (${emgBuilt.municipalityCount} 自治体, 異常座標除外=${emgBuilt.skippedInvalidCoord})`);
  console.log(`  -> ${path.relative(ROOT_DIR, EMERGENCY_OUT)}: ${(emgSize.rawBytes / 1024 / 1024).toFixed(2)} MB (raw) / ${(emgSize.gzBytes / 1024 / 1024).toFixed(2)} MB (gzip)`);
  console.log(`指定避難所: ${shlBuilt.payload.row_count.toLocaleString()} 件 (${shlBuilt.municipalityCount} 自治体, 異常座標除外=${shlBuilt.skippedInvalidCoord})`);
  console.log(`  -> ${path.relative(ROOT_DIR, DESIGNATED_OUT)}: ${(shlSize.rawBytes / 1024 / 1024).toFixed(2)} MB (raw) / ${(shlSize.gzBytes / 1024 / 1024).toFixed(2)} MB (gzip)`);
  console.log(`メタデータ: -> ${path.relative(ROOT_DIR, META_OUT)}`);
  console.log(`合計 gzip サイズ: ${totalGzMB} MB`);
  console.log(`基準日 (data_retrieved_date): ${retrievedDate}`);
}

main().catch((err) => {
  console.error('ビルドエラー:', err?.stack || err?.message || err);
  process.exit(1);
});
