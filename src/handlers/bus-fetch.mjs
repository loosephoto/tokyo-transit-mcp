/**
 * バスデータ取得・正規化・位置情報モジュール（bus.mjs から分割）
 * ODPT バス・GTFS-JP・コミュニティバス情報の取得・キャッシュ・駅リンク生成。
 * 依存方向: bus-fetch → search-route / data / lib / config
 */
import { cache, odptBreaker, API_BASE_URL, retryOnRateLimit, DEFAULT_HTTP_HEADERS } from '../config.mjs';
import { BUS_OPERATORS, COMMUNITY_BUS_ROUTES, BUS_GTFS_SOURCES, BUSSTOP_ROMAN_TO_JA } from '../data/bus-routes.mjs';
import { getParams, parseJsonResponse, isAbortError } from '../lib/common.mjs';
import { haversineM } from '../lib/geo.mjs';
import { fetchGtfsZipBuffer } from '../lib/gtfs.mjs';
import { getGtfsSqliteIndex, sha256Hex } from '../lib/gtfs-sqlite.mjs';
import { normalizeStationName } from './search-route.mjs';
import axios from 'axios';

export function buildHardCodedBusRecords(src) {
  const recs = [];
  for (const stop of src.stops) {
    recs.push({
      'odpt:note': stop,
      'odpt:busroute': `${src.operatorId}:stop`,
      'odpt:busNumber': '',
      'odpt:frequency': '',
      'odpt:operator': `odpt.Operator:${src.operatorId}`,
      _operatorId: src.operatorId,
      _operatorLabel: { label: src.label, labelEn: src.labelEn, labelZh: src.labelZh, website: src.website },
      _searchKeys: [stop],
      _displayNote: stop,
      _hardCoded: true
    });
  }
  // 系統（route）も検索対象に: "起点 → 終点" の note を合成
  for (const [from, to] of (src.routes || [])) {
    const note = `${from} → ${to}`;
    recs.push({
      'odpt:note': note,
      'odpt:busroute': `${src.operatorId}:route`,
      'odpt:busNumber': '',
      'odpt:frequency': '',
      'odpt:operator': `odpt.Operator:${src.operatorId}`,
      _operatorId: src.operatorId,
      _operatorLabel: { label: src.label, labelEn: src.labelEn, labelZh: src.labelZh, website: src.website },
      _searchKeys: [from, to, note],
      _displayNote: note,
      _hardCoded: true
    });
  }
  // コミュニティバス ディレクトリ（自治体×バス名×公式URL）も検索対象に
  // 出典: tokyobus.or.jp/sp のコミュニティバス検索一覧（名称＋自治体＋公式ページURL）
  for (const cb of (src.communityBuses || [])) {
    const note = `[コミュニティバス] ${cb.name}（${cb.municipality}）`;
    const searchable = `${cb.municipality}${cb.name}`;
    recs.push({
      'odpt:note': note,
      'odpt:busroute': `${src.operatorId}:cb:${cb.name}`,
      'odpt:busNumber': '',
      'odpt:frequency': '',
      'odpt:operator': `odpt.Operator:${src.operatorId}`,
      _operatorId: src.operatorId,
      _operatorLabel: { label: src.label, labelEn: src.labelEn, labelZh: src.labelZh, website: src.website },
      _searchKeys: [cb.name, cb.municipality, searchable, note, 'コミュニティバス'],
      _displayNote: `${cb.name}（${cb.municipality}）`,
      _communityBus: true,
      _communityBusUrl: cb.url,
      _municipality: cb.municipality,
      _hardCoded: true
    });
  }
  return recs;
}

export function poleIdSeg(poleRef) {
  if (!poleRef) return null;
  const last = String(poleRef).split(':').pop(); // YokohamaMunicipal.SakuragichoStation.2014.2
  return last.replace(/^[A-Za-z]+\./, '').replace(/\.\d+\.\d+$/, ''); // SakuragichoStation
}

export async function fetchAllBuses(userLang, signal = undefined) {
  // サーキットブレイカーOPEN時は ODPT を呼ばず、ハードコード（JRバス関東・コミュニティバス）のみ返す。
  // コミュニティバス検索（ちぃばす等）は ODPT 無しでも動作させるためのフォールバック。
  if (!odptBreaker.canExecute()) {
    console.log('[Bus] ODPT breaker OPEN — skip ODPT operators, use hardcoded sources only');
    const merged = [];
    let hcCount = 0;
    for (const src of BUS_GTFS_SOURCES) {
      if (!src.hardCoded) continue;
      for (const r of buildHardCodedBusRecords(src)) merged.push(r);
      hcCount++;
    }
    const gtfsIdx = getGtfsSqliteIndex();
    if (gtfsIdx.enabled) {
      for (const src of BUS_GTFS_SOURCES) {
        if (src.hardCoded) continue;
        const stale = gtfsIdx.getBusFeedRecords(`bus:${src.operatorId}`, { allowStale: true });
        if (stale?.records?.length) {
          for (const r of stale.records) merged.push(r);
          hcCount++;
        }
      }
    }
    return { merged, okCount: 0, failCount: BUS_OPERATORS.length, hcCount, degraded: true };
  }
  const acquiredProbe = true;
  // 全バス事業者を並列取得してマージ（1社でも失敗しても他社は維持）
  const results = await Promise.allSettled(
    BUS_OPERATORS.map(op =>
      retryOnRateLimit(
        () => axios.get(`${API_BASE_URL}/odpt:Bus`, { params: getParams(op.id), timeout: 15000, headers: DEFAULT_HTTP_HEADERS, signal }),
        { label: `bus/odpt:Bus:${op.id}`, signal }
      )
    )
  );
  const merged = [];
  let okCount = 0, failCount = 0;
  results.forEach((res, i) => {
    const parsedRows = res.status === 'fulfilled' ? parseJsonResponse(res.value.data) : null;
    if (res.status === 'fulfilled' && Array.isArray(parsedRows)) {
      okCount++;
      for (const b of parsedRows) {
        const opMeta = BUS_OPERATORS[i];
        // 検索用キーを構築（note が無い事業者も BusstopPole ID から駅名相当を拾う）
        const note = b['odpt:note'] || '';
        const segs = [poleIdSeg(b['odpt:startingBusstopPole']), poleIdSeg(b['odpt:terminalBusstopPole'])].filter(Boolean);
        // ローマ字駅名→日本語を付与（横浜市営等 note=null 事業者の日本語検索用）
        const segJa = segs.map(s => BUSSTOP_ROMAN_TO_JA[s] || null).filter(Boolean);
        const searchKeys = [note, ...segs, ...segJa].filter(Boolean);
        // 表示用 note（note が null の横浜市営等は 起点→終点 を 日本語優先で表示）
        const dispSeg = segs.map(s => BUSSTOP_ROMAN_TO_JA[s] || s);
        const displayNote = note || (dispSeg.length ? `${dispSeg[0]} → ${dispSeg[1] || dispSeg[0]}` : (b['odpt:busroute'] || ''));
        merged.push({ ...b, _operatorId: opMeta.id, _operatorLabel: opMeta, _searchKeys: searchKeys, _displayNote: displayNote });
      }
    } else {
      failCount++;
    }
  });
  // 🔴 odpt:Bus は「リアルタイムのバス位置情報」のみを返し、系統・停留所一覧は持たない
  // （無料キーでも 4件程度の現在位置が返るため merged.length===0 にならない）。
  // そのため odpt:Bus の _searchKeys だけでは「浅草雷門」等の停名検索がヒットしない。
  // 停名検索モード（busstop_name）を実用化するため、ODPT が応答していれば問わず
  // odpt:BusroutePattern の停留所名（busstopPoleOrder[].odpt:note）を検索キーとして合成する。
  // （odpt:Bus リアルタイム便のレコードは merged に残したまま、停名レコードを追加マージする）
  if (okCount > 0) {
    try {
      const { patterns } = await fetchBusGraph(signal, { skipBreakerCheck: true });
      const stopMap = new Map(); // stopName -> { operator, label }
      for (const p of patterns) {
        const opMeta = BUS_OPERATORS.find(o => o.id === p.operator);
        for (const s of p.stops) {
          if (!s.name) continue;
          if (!stopMap.has(s.name)) {
            stopMap.set(s.name, { operator: p.operator, label: opMeta });
          }
        }
      }
      for (const [stopName, meta] of stopMap) {
        const opMeta = meta.label || { label: meta.operator, labelEn: meta.operator, labelZh: meta.operator, website: undefined };
        merged.push({
          'odpt:note': stopName,
          'odpt:busroute': `${meta.operator}:stop-fallback`,
          'odpt:busNumber': '',
          'odpt:frequency': '',
          'odpt:operator': `odpt.Operator:${meta.operator}`,
          _operatorId: meta.operator,
          _operatorLabel: opMeta,
          _searchKeys: [stopName],
          _displayNote: stopName,
          _busstopFallback: true
        });
      }
      console.log(`[Bus] odpt:Bus empty — BusroutePattern fallback added ${stopMap.size} bus stops`);
    } catch (e) {
      if (isAbortError(e, signal)) {
        if (acquiredProbe) odptBreaker.releaseHalfOpenProbe();
        throw e;
      }
      console.log(`[Bus] BusroutePattern fallback failed: ${e.message}`);
    }
  }
  // GTFS-JP 個別取得パス: hardCoded ソース（JRバス関東・コミュニティバス等）をマージ
  // および ODPT 静的 GTFS ソース（川崎市バス・関東バス等・{ url, date } 方式）を展開してマージ
  let hcCount = 0;
  // 🔴 v2.58.7: GTFS ソースの取得・パースを並列化する。
  //   従来は for ループ内で await しており、9事業者ぶんを逐次処理していた。
  //   川崎市バスは zip 7.4MB・stop_times 95万行で 1社だけで数十秒かかり、
  //   search_bus 1回の呼出が 80秒超に達していた（実測: probe-all-lang の search_bus[en] が 81.7秒）。
  //   → Promise.all で全ソースを並列に取得＋ワーカーパースする。
  //   マージ順が安定するよう、operatorId でソートしてから merged に積む。
  const gtfsIdx = getGtfsSqliteIndex();
  const _Worker = (await import('node:worker_threads')).Worker;
  const _parseOneGtfs = async (src) => {
    const feedId = `bus:${src.operatorId}`;
    // Fast path 1: fresh SQLite index hit (zero ZIP download / unzip / Worker spawn)
    if (gtfsIdx.enabled) {
      const hit = gtfsIdx.getBusFeedRecords(feedId);
      if (hit) {
        console.log(`[Bus] ${src.name}: GTFS SQLite cache hit (${hit.records.length} 停名・系統)`);
        return { src, records: hit.records, ok: true };
      }
    }
    try {
      const zipBuf = await fetchGtfsZipBuffer(src, 20000, signal);
      const zipSha256 = gtfsIdx.enabled ? sha256Hex(zipBuf) : null;
      // Fast path 2: TTL expired but ZIP SHA-256 unchanged — extend TTL without re-parsing
      if (gtfsIdx.enabled && zipSha256 && gtfsIdx.touchFeedIfHashMatches(feedId, zipSha256, cache.gtfsZip.ttl)) {
        const refreshed = gtfsIdx.getBusFeedRecords(feedId);
        if (refreshed) {
          console.log(`[Bus] ${src.name}: GTFS unchanged (SHA-256 match, ${refreshed.records.length} 停名・系統)`);
          odptBreaker.onSuccess();
          return { src, records: refreshed.records, ok: true };
        }
      }
      // #93: GTFS ZIP 解凍＋CSV パース＋SQLite 索引化（stop_times.txt は最大95万行）は専用ワーカースレッドで実行し、
      // メインスレッド（イベントループ）のブロックを回避する。
      const workerRecords = await new Promise((resolve, reject) => {
        let settled = false;
        const cleanup = (worker) => {
          clearTimeout(timer);
          if (signal && onAbort) signal.removeEventListener('abort', onAbort);
          worker.terminate().catch(() => {});
        };
        const finish = (worker, fn, val) => {
          if (settled) return;
          settled = true;
          cleanup(worker);
          fn(val);
        };
        const worker = new _Worker(new URL('../lib/gtfs-bus-worker.mjs', import.meta.url), {
          workerData: {
            zipBuf,
            src: {
              operatorId: src.operatorId,
              label: src.label,
              labelEn: src.labelEn,
              labelZh: src.labelZh,
              website: src.website,
              name: src.name,
              url: src.url || '',
            },
            dbPath: gtfsIdx.filePath,
            feedId,
            zipSha256,
            ttlMs: cache.gtfsZip.ttl,
          }
        });
        const onAbort = signal ? () => {
          const err = new Error('aborted');
          err.name = 'AbortError';
          finish(worker, reject, err);
        } : null;
        if (signal && onAbort) {
          if (signal.aborted) { onAbort(); return; }
          signal.addEventListener('abort', onAbort, { once: true });
        }
        const timer = setTimeout(() => {
          finish(worker, reject, new Error(`GTFS worker timeout: ${src.name}`));
        }, 30000);
        worker.once('message', (m) => {
          if (m && m.error) finish(worker, reject, new Error(m.error));
          else finish(worker, resolve, (m && m.records) || []);
        });
        worker.once('error', (e) => finish(worker, reject, e));
        worker.once('exit', (code) => {
          if (!settled) finish(worker, reject, new Error(`GTFS worker exited unexpectedly (code=${code})`));
        });
      });
      console.log(`[Bus] ${src.name}: GTFS loaded (${workerRecords.length} 停名・系統)`);
      odptBreaker.onSuccess();
      return { src, records: workerRecords, ok: true };
    } catch (e) {
      if (isAbortError(e, signal)) throw e;
      const httpStatus = e?.response?.status ?? (e?.code || '');
      odptBreaker.onFailure(e);
      if (gtfsIdx.enabled) {
        const stale = gtfsIdx.getBusFeedRecords(feedId, { allowStale: true });
        if (stale?.records?.length) {
          console.warn(`[Bus] ${src.name}: GTFS fetch failed (${e.message}) — using stale SQLite index (${stale.records.length} 停名・系統)`);
          return { src, records: stale.records, ok: true, stale: true };
        }
      }
      console.log(`[Bus] ${src.name}: GTFS skip (${e.message})${httpStatus ? ` [HTTP ${httpStatus}]` : ''}`);
      return { src, records: [], ok: false };
    }
  };
  const gtfsSources = BUS_GTFS_SOURCES.filter(src => !src.hardCoded);
  for (const src of BUS_GTFS_SOURCES) {
    if (!src.hardCoded) continue;
    const hcRecs = buildHardCodedBusRecords(src);
    for (const r of hcRecs) merged.push(r);
    hcCount++;
  }
  if (gtfsSources.length) {
    const settled = await Promise.all(gtfsSources.map(_parseOneGtfs));
    // operatorId でソートしてマージ順を安定させる（並列化で順序が変わっても結果は同一にする）
    settled.sort((a, b) => String(a.src.operatorId || '').localeCompare(String(b.src.operatorId || '')));
    for (const s of settled) {
      for (const r of s.records) merged.push(r);
      if (s.ok) hcCount++;
    }
  }
  // コミュニティバス（めぐりん・江戸バス等・COMMUNITY_BUS_ROUTES）の停留所も検索プールに追加。
  // 乗り継ぎグラフ（buildTransferGraph）には既に組み込まれているが、busstop_name 検索モードでは
  // ヒットしなかったため、バス停検索でも引けるようにする。
  for (const cb of COMMUNITY_BUS_ROUTES) {
    const cbMeta = { label: cb.bus, labelEn: cb.bus, labelZh: cb.bus, website: cb.url };
    const cbStops = new Set();
    for (const route of cb.routes) for (const stopName of route.stops) cbStops.add(stopName);
    for (const stopName of cbStops) {
      merged.push({
        'odpt:note': stopName, 'odpt:busroute': `${cb.municipality}:${cb.bus}:stop`,
        'odpt:busNumber': '', 'odpt:frequency': '', 'odpt:operator': `odpt.Operator:${cb.municipality}`,
        _operatorId: cb.municipality, _operatorLabel: cbMeta,
        _searchKeys: [stopName, cb.bus, cb.municipality],
        _displayNote: stopName, _communityBus: true, _communityBusUrl: cb.url,
        _municipality: cb.municipality, _hardCoded: true
      });
    }
  }
  return { merged, okCount, failCount, hcCount };
}

export function normalizeBusStop(name) {
  const trimmed = String(name || '').trim();
  if (!trimmed) return trimmed;
  // 末尾の 駅/Station/站 サフィックスを除去してから駅名正規化（バス停名「渋谷駅前」は対象外）
  const stripped = trimmed.replace(/(駅|Station|站|St\.?)\s*$/i, '').trim();
  const normalized = normalizeStationName(stripped);
  // 🔴 サフィックス除去後（stripped）を常に返す。normalizeStationName はローマ字→日本語辞書で、
  // 「川崎站」→「川崎」のように日本語名のままの場合は何もしない（normalized === stripped）が、
  // その場合も「川崎站」ではなく「川崎」を返さないと検索がヒットしない。
  if (normalized && normalized !== stripped) return normalized;
  if (stripped && stripped !== trimmed) return stripped;
  return trimmed;
}

export async function fetchBusGraph(signal, options = {}) {
  const cached = cache.get(cache.busGraph.key);
  if (cached) return cached;
  if (!options?.skipBreakerCheck && !odptBreaker.canExecute()) {
    const stale = cache.getStale(cache.busGraph.key);
    if (stale?.data) return stale.data;
    throw new Error('ODPT API is currently offline (Circuit Breaker is OPEN)');
  }
  const patterns = []; // { operator, patternId, stops: [{name, poleId}] }
  const results = await Promise.allSettled(
    BUS_OPERATORS.map(op =>
      // 🔴 v2.58.7: 429（レート制限）時は指数バックオフでリトライする。
      retryOnRateLimit(
        () => axios.get(`${API_BASE_URL}/odpt:BusroutePattern`, { params: getParams(op.id), timeout: 8000, headers: DEFAULT_HTTP_HEADERS, signal }),
        { label: 'BusroutePattern', signal }
      )
    )
  );
  let okCount = 0;
  results.forEach((res, i) => {
    const parsed = res.status === 'fulfilled' ? parseJsonResponse(res.value.data) : null;
    if (res.status === 'fulfilled' && Array.isArray(parsed)) {
      okCount++;
      const opId = BUS_OPERATORS[i].id;
      for (const p of parsed) {
        const order = p['odpt:busstopPoleOrder'];
        if (!Array.isArray(order) || !order.length) continue;
        const stops = order
          .sort((a, b) => (a['odpt:index'] || 0) - (b['odpt:index'] || 0))
          .map(o => ({ name: o['odpt:note'] || '', poleId: o['odpt:busstopPole'] || '' }))
          .filter(s => s.name);
        if (stops.length >= 2) patterns.push({ operator: opId, patternId: p['owl:sameAs'] || p['@id'], stops });
      }
    }
  });
  // 🔴 全事業者の取得に失敗した場合は空グラフをキャッシュしない（TTL中NOT_FOUND固定化を防ぐ）
  if (okCount === 0) {
    if (signal?.aborted || results.some(r => r.status === 'rejected' && isAbortError(r.reason, signal))) {
      const e = new Error('aborted');
      e.name = 'AbortError';
      throw e;
    }
    const firstErr = results.find(r => r.status === 'rejected')?.reason || new Error('All BusroutePattern requests failed');
    odptBreaker.onFailure(firstErr);
    const stale = cache.getStale(cache.busGraph.key);
    if (stale?.data) return stale.data;
    throw firstErr;
  }
  odptBreaker.onSuccess();
  const data = { patterns };
  cache.set(cache.busGraph.key, data, cache.busGraph.ttl);
  return data;
}

export async function fetchBusTimetable(signal, options = {}) {
  const cached = cache.get(cache.busTimetable.key);
  if (cached) return cached;
  if (!options?.skipBreakerCheck && !odptBreaker.canExecute()) {
    const stale = cache.getStale(cache.busTimetable.key);
    if (stale?.data) return stale.data;
    throw new Error('ODPT API is currently offline (Circuit Breaker is OPEN)');
  }
  const nonStepByPattern = {}; // patternId -> { stopName: bool }
  const nonStepByStop = {};     // stopName -> bool（patternId 不一致のフォールバック）
  const results = await Promise.allSettled(
    BUS_OPERATORS.map(op =>
      // 🔴 v2.58.7: 429 は指数バックオフでリトライ（上記 BusroutePattern と同じ理由）
      retryOnRateLimit(
        () => axios.get(`${API_BASE_URL}/odpt:BusTimetable`, { params: getParams(op.id), timeout: 8000, headers: DEFAULT_HTTP_HEADERS, signal }),
        { label: 'BusTimetable', signal }
      )
    )
  );
  let okCount = 0;
  results.forEach((res) => {
    const parsed = res.status === 'fulfilled' ? parseJsonResponse(res.value.data) : null;
    if (res.status === 'fulfilled' && Array.isArray(parsed)) {
      okCount++;
      for (const t of parsed) {
        const pid = t['odpt:busroutePattern'];
        if (!pid) continue;
        const objs = t['odpt:busTimetableObject'] || [];
        if (!nonStepByPattern[pid]) nonStepByPattern[pid] = {};
        for (const o of objs) {
          // odpt:note は "早大正門:839:7" 形式（停留所名:数字:数字）のため、
          // ":" 以降を除去して busstopPoleOrder の停留所名（"早大正門"）と一致させる
          const raw = (o['odpt:note'] || '').split(':')[0].trim();
          const name = normalizeBusStop(raw);
          if (name && typeof o['odpt:isNonStepBus'] === 'boolean') {
            // 一つでもノンステップ便があれば true（系統レベルで「運行あり」とする）
            nonStepByPattern[pid][name] = nonStepByPattern[pid][name] || o['odpt:isNonStepBus'];
            nonStepByStop[name] = nonStepByStop[name] || o['odpt:isNonStepBus'];
          }
        }
      }
    }
  });
  // 🔴 全事業者の取得に失敗した場合は空データをキャッシュしない
  if (okCount === 0) {
    if (signal?.aborted || results.some(r => r.status === 'rejected' && isAbortError(r.reason, signal))) {
      const e = new Error('aborted');
      e.name = 'AbortError';
      throw e;
    }
    const firstErr = results.find(r => r.status === 'rejected')?.reason || new Error('All BusTimetable requests failed');
    odptBreaker.onFailure(firstErr);
    const stale = cache.getStale(cache.busTimetable.key);
    if (stale?.data) return stale.data;
    throw firstErr;
  }
  odptBreaker.onSuccess();
  const data = { nonStepByPattern, nonStepByStop };
  cache.set(cache.busTimetable.key, data, cache.busTimetable.ttl);
  return data;
}


export async function fetchBusstopPoleTimetables(signal) {
  const cached = cache.get(cache.busPoleTimetable.key);
  if (cached) return cached;
  const ops = BUS_OPERATORS.filter((o) => o && o.id);
  const results = await Promise.allSettled(ops.map((o) =>
    retryOnRateLimit(
      () => axios.get(`${API_BASE_URL}/odpt:BusstopPoleTimetable`, { params: getParams(o.id), timeout: 10000, headers: DEFAULT_HTTP_HEADERS, signal }),
      { label: 'BusstopPoleTimetable', signal }
    )
  ));
  const entries = [];
  let okCount = 0;
  results.forEach((res, idx) => {
    const parsed = res.status === 'fulfilled' ? parseJsonResponse(res.value.data) : null;
    if (res.status !== 'fulfilled' || !Array.isArray(parsed)) return;
    okCount++;
    const opId = ops[idx].id;
    for (const e of parsed) {
      const title = String(e['dc:title'] || e['odpt:note'] || '');
      const parts = title.split(':');
      const stop = parts.length >= 2 ? parts[1].trim() : '';
      const direction = parts.length >= 3 ? parts[2].trim() : '';
      if (!stop) continue;
      const objects = Array.isArray(e['odpt:busstopPoleTimetableObject']) ? e['odpt:busstopPoleTimetableObject'] : [];
      const departures = [...new Set(objects.map((o) => o['odpt:departureTime']).filter(Boolean))].sort();
      entries.push({
        operator: opId, stop, direction,
        route: e['odpt:busroute'],
        departures,
        non_step: objects.length > 0 && objects.every((o) => o['odpt:isNonStepBus']),
        non_step_known: objects.length > 0
      });
    }
  });
  if (okCount === 0) {
    if (signal?.aborted || results.some(r => r.status === 'rejected' && isAbortError(r.reason, signal))) {
      const e = new Error('aborted');
      e.name = 'AbortError';
      throw e;
    }
    const firstErr = results.find((r) => r.status === 'rejected')?.reason || new Error('BusstopPoleTimetable fetch failed');
    odptBreaker.onFailure(firstErr);
    const stale = cache.getStale(cache.busPoleTimetable.key);
    if (stale?.data) return stale.data;
    return [];
  }
  odptBreaker.onSuccess();
  cache.set(cache.busPoleTimetable.key, entries, cache.busPoleTimetable.ttl);
  return entries;
}

export async function fetchBusStopGeo(signal, options = {}) {
  const cached = cache.get(cache.busStopGeo.key);
  if (cached) return cached;
  if (!options?.skipBreakerCheck && !odptBreaker.canExecute()) {
    const stale = cache.getStale(cache.busStopGeo.key);
    return stale?.data || {};
  }
  const map = {};
  // 🔴 v2.58.30 (#121): find_nearby_stops 用に停留所名ごとの系統数を集計する。
  //   poles（同名ポール数）・titleEn（公式英語名）と併せ、既存消費者は
  //   lat/lon/operator しか読まないため追加フィールドは後方互換。
  const patternsByStop = new Map();
  const results = await Promise.allSettled(
    BUS_OPERATORS.map(op =>
      retryOnRateLimit(
        () => axios.get(`${API_BASE_URL}/odpt:BusstopPole`, { params: getParams(op.id), timeout: 8000, headers: DEFAULT_HTTP_HEADERS, signal }),
        { label: `bus/BusstopPole:${op.id}`, signal }
      )
    )
  );
  let busOkCount = 0;
  results.forEach((res) => {
    const parsedPoles = res.status === 'fulfilled' ? parseJsonResponse(res.value.data) : null;
    if (res.status === 'fulfilled' && Array.isArray(parsedPoles)) {
      busOkCount++;
      for (const p of parsedPoles) {
        const baseName = normalizeBusStop(getDisplayBusstopName(p));
        const lat = p['geo:lat'], lon = p['geo:long'];
        const opId = opIdOf(p);
        if (baseName && typeof lat === 'number' && typeof lon === 'number') {
          let key = baseName;
          // 別事業者の同名バス停が 500m 以上離れている場合は別エリアとして独立エントリで保持する
          if (map[key] && map[key].operator !== opId && haversineM(map[key].lat, map[key].lon, lat, lon) >= 500) {
            const opMeta = BUS_OPERATORS.find(o => o.id === opId);
            const suffix = opMeta?.label || opId;
            if (suffix) key = `${baseName}（${suffix}）`;
          }
          if (!map[key]) map[key] = { lat, lon, operator: opId };
          map[key].poles = (map[key].poles || 0) + 1;
          const pats = patternsByStop.get(key) || new Set();
          for (const r of (p['odpt:busroutePattern'] || [])) {
            if (r) pats.add(String(r));
          }
          patternsByStop.set(key, pats);
          if (map[key].titleEn === undefined) {
            const en = (p['title'] && typeof p['title'] === 'object') ? p['title'].en : '';
            map[key].titleEn = typeof en === 'string' ? en : '';
            const kana = p['odpt:kana'];
            map[key].kana = typeof kana === 'string' ? kana : '';
          }
        }
      }
    }
  });
  // 🔴 v2.58.30 (#121): 集計した系統数を停留所マップへ反映する（0 のままも保持し、未集計と区別）
  for (const [name, pats] of patternsByStop) {
    if (map[name]) map[name].patterns = pats.size;
  }
  // 🔴 全滅時は空mapを返すがキャッシュはしない（TTL中の縮退固定化を防ぐ）
  if (busOkCount > 0) {
    odptBreaker.onSuccess();
    cache.set(cache.busStopGeo.key, map, cache.busStopGeo.ttl);
    return map;
  }
  if (signal?.aborted || results.some(r => r.status === 'rejected' && isAbortError(r.reason, signal))) {
    const e = new Error('aborted');
    e.name = 'AbortError';
    throw e;
  }
  odptBreaker.onFailure(results.find(r => r.status === 'rejected')?.reason || new Error('All BusstopPole requests failed'));
  const stale = cache.getStale(cache.busStopGeo.key);
  return stale?.data || map;
}

export async function fetchStationGeo(signal, options = {}) {
  const cached = cache.get(cache.stationGeo.key);
  if (cached) return cached;
  if (!options?.skipBreakerCheck && !odptBreaker.canExecute()) {
    const stale = cache.getStale(cache.stationGeo.key);
    return stale?.data || {};
  }
  const map = {};
  const ops = ['TokyoMetro', 'Toei', 'JR-East', 'YokohamaMunicipal', 'Keio', 'Keikyu', 'Odakyu', 'Seibu', 'Tobu', 'TWR', 'MIR', 'Minatomirai'];
  const results = await Promise.allSettled(
    ops.map(op =>
      retryOnRateLimit(
        () => axios.get(`${API_BASE_URL}/odpt:Station`, { params: getParams(op), timeout: 8000, headers: DEFAULT_HTTP_HEADERS, signal }),
        { label: `bus/StationGeo:${op}`, signal }
      )
    )
  );
  let stOkCount = 0;
  results.forEach((res) => {
    const parsedStations = res.status === 'fulfilled' ? parseJsonResponse(res.value.data) : null;
    if (res.status === 'fulfilled' && Array.isArray(parsedStations)) {
      stOkCount++;
      for (const s of parsedStations) {
        const name = normalizeStationName(s['dc:title'] || s['odpt:stationTitle'] || '');
        const lat = s['geo:lat'], lon = s['geo:long'];
        if (name && typeof lat === 'number' && typeof lon === 'number') {
          if (!map[name]) map[name] = { lat, lon };
        }
      }
    }
  });
  // 🔴 全滅時は空mapを返すがキャッシュはしない（TTL中の縮退固定化を防ぐ）
  if (stOkCount > 0) {
    odptBreaker.onSuccess();
    cache.set(cache.stationGeo.key, map, cache.stationGeo.ttl);
    return map;
  }
  if (signal?.aborted || results.some(r => r.status === 'rejected' && isAbortError(r.reason, signal))) {
    const e = new Error('aborted');
    e.name = 'AbortError';
    throw e;
  }
  odptBreaker.onFailure(results.find(r => r.status === 'rejected')?.reason || new Error('All StationGeo requests failed'));
  const stale = cache.getStale(cache.stationGeo.key);
  return stale?.data || map;
}

export async function fetchBusStopStationLinks(thresholdM = 500, signal = undefined, stationGeoOverride = null) {
  const cacheKey = `${cache.busStopStationLinks.key}:${thresholdM}`;
  if (!stationGeoOverride) {
    const cached = cache.get(cacheKey);
    if (cached) return cached;
  }
  const busGeo = await fetchBusStopGeo(signal);
  const stGeo = stationGeoOverride || await fetchStationGeo(signal);
  const links = {}; // バス停名 -> 駅名
  const stEntries = Object.entries(stGeo);
  if (!stEntries.length) return links;

  // 空間グリッド索引で近隣 3x3 セル内の駅のみ haversineM を計算し、O(B*S) 全探索を回避する
  const cellDeg = Math.max(0.005, thresholdM / 111_320);
  const grid = new Map();
  for (const [sName, s] of stEntries) {
    const gx = Math.floor(s.lat / cellDeg);
    const gy = Math.floor(s.lon / cellDeg);
    const key = `${gx}:${gy}`;
    let bucket = grid.get(key);
    if (!bucket) {
      bucket = [];
      grid.set(key, bucket);
    }
    bucket.push([sName, s]);
  }

  for (const [bName, b] of Object.entries(busGeo)) {
    const gx = Math.floor(b.lat / cellDeg);
    const gy = Math.floor(b.lon / cellDeg);
    let best = null, bestD = Infinity;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const bucket = grid.get(`${gx + dx}:${gy + dy}`);
        if (!bucket) continue;
        for (const [sName, s] of bucket) {
          const d = haversineM(b.lat, b.lon, s.lat, s.lon);
          if (d < bestD) { bestD = d; best = sName; }
        }
      }
    }
    if (best && bestD <= thresholdM) links[bName] = best;
  }
  if (!stationGeoOverride && Object.keys(busGeo).length > 0 && stEntries.length > 0) {
    cache.set(cacheKey, links, cache.busStopStationLinks.ttl);
  }
  return links;
}

export function getDisplayBusstopName(p) {
  if (p['dc:title']) return p['dc:title'];
  if (p['title'] && typeof p['title'] === 'string') return p['title'];
  if (p['odpt:note']) return p['odpt:note'];
  if (p['owl:sameAs']) {
    const seg = String(p['owl:sameAs']).split('.');
    return seg[seg.length - 1];
  }
  return '';
}

export function opIdOf(p) {
  const op = Array.isArray(p['odpt:operator']) ? p['odpt:operator'][0] : p['odpt:operator'];
  if (!op) return '';
  const seg = String(op).split(':');
  return seg[seg.length - 1];
}

