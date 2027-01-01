/**
 * 運賃検索ハンドラ（モノリス分割 Phase 4b-3）
 * 依存: config / data/misc / lib / advice / handlers/search-route（getStationRomanToJa）
 */
import { cache, odptBreaker, API_BASE_URL, API_KEY, retryOnRateLimit, DEFAULT_HTTP_HEADERS } from '../config.mjs';
import { OPERATOR_MAP, NON_RAIL_OPERATORS, FARE_OPERATORS } from '../data/misc.mjs';
import { groupRouteByOperator, estimateOperatorLegFare, computeTransferDiscounts } from '../data/fare-tables.mjs';
import { getParams, jsonResponse, buildErrorResponse, handleApiError, isInternalError, parseJsonResponse, isAbortError, cancelledResponse } from '../lib/common.mjs';
import { parseUserLocation, evaluateLocationQuality, formatLocationPrivacyNote, roundCoord, directionsUrl } from '../lib/geo.mjs';
import { resolveLang, detectLanguage, getDisplayStationName } from '../lib/lang.mjs';
import { getStationRomanToJa, normalizeStationName } from './search-route.mjs';
import { resolveStationQueryName, computeRoutes } from './route-graph.mjs';
import { buildStationGeoMap, rankNearby, walkMinutes } from './nearby-format.mjs';
import axios from 'axios';

export const FARE_STATION_NEGATIVE_TTL = 5 * 60 * 1000; // 取得成功・0件のみ 5分

export async function resolveFareStations(rawName, signal = null, options = {}) {
  const name = (resolveStationQueryName(rawName).stationName || rawName || '').trim();
  if (!name) return [];
  const cacheKey = `${cache.railwayFare.key}:station:${name}`;
  const cached = cache.get(cacheKey);
  if (cached) return cached;
  if (!options?.skipBreakerCheck && !odptBreaker.canExecute()) return [];
  const candidates = [];
  // ケ/ヶ・ノ/の 等の表記ゆれバリアントも検索対象にする。
  // ODPT 側は事業者ごとに表記が異なる（例: 都営「市ヶ谷」/ 東京メトロ「市ケ谷」）ため、
  // 1クエリで片方しかヒットしないケースを防ぐ。全クエリを実行して結果をマージする。
  const baseQueries = [name, name.replace(/(駅|站)$/, ''), name.replace(/駅前$/, '')]
    .filter((v, i, a) => v && a.indexOf(v) === i);
  const queries = [];
  for (const q of baseQueries) {
    queries.push(q);
    if (q.includes('ヶ')) queries.push(q.replace(/ヶ/g, 'ケ'));
    else if (q.includes('ケ')) queries.push(q.replace(/ケ/g, 'ヶ'));
  }
  const seenQ = new Set();
  const uniqueQueries = queries.filter(q => (seenQ.has(q) ? false : (seenQ.add(q), true)));
  let anySuccess = false;
  let lastError = null;
  for (const q of uniqueQueries) {
    try {
      const res = await retryOnRateLimit(
        () => axios.get(`${API_BASE_URL}/odpt:Station`, { params: { 'acl:consumerKey': API_KEY, 'dc:title': q }, timeout: 15000, headers: DEFAULT_HTTP_HEADERS, signal }),
        { label: 'fare/odpt:Station', signal }
      );
      const rows = parseJsonResponse(res.data);
      odptBreaker.onSuccess();
      anySuccess = true;
      if (Array.isArray(rows)) {
        for (const st of rows) {
          const id = st['owl:sameAs'];
          if (id && !candidates.some(c => c.id === id)) {
            candidates.push({ id, operator: (st['odpt:operator'] || '').replace('odpt.Operator:', ''), title: st['dc:title'] || q });
          }
        }
      }
      // 表記ゆれバリアントは別事業者の別表記を拾うために最後まで実行する
    } catch (e) {
      if (isAbortError(e, signal)) throw e;
      lastError = e;
    }
  }
  if (candidates.length === 0 && !anySuccess && lastError) {
    // 全クエリ通信失敗 → データ非対応と区別せず、通信障害として上位に伝播
    throw lastError;
  }
  const ttl = candidates.length ? cache.railwayFare.ttl : FARE_STATION_NEGATIVE_TTL;
  cache.set(cacheKey, candidates, ttl);
  return candidates;
}

export { FARE_OPERATORS };
// 路線図（OPERATOR_MAP / NON_RAIL_OPERATORS）にはあるが ODPT に運賃データがない事業者（JR・私鉄等）
const NON_FARE_OPERATORS = Object.values(OPERATOR_MAP)
  .concat(Object.values(NON_RAIL_OPERATORS).map(o => o.id))
  .filter((id, i, a) => a.indexOf(id) === i)
  .filter(id => !FARE_OPERATORS.includes(id));

export async function fetchFaresByFromStation(stationId, signal = null, options = {}) {
  const cacheKey = `${cache.railwayFare.key}:byfrom:${stationId}`;
  const cached = cache.get(cacheKey);
  if (cached) return cached;
  if (!options?.skipBreakerCheck && !odptBreaker.canExecute()) return [];
  try {
    const res = await retryOnRateLimit(
      () => axios.get(`${API_BASE_URL}/odpt:RailwayFare`, { params: { 'acl:consumerKey': API_KEY, 'odpt:fromStation': stationId }, timeout: 15000, headers: DEFAULT_HTTP_HEADERS, signal }),
      { label: 'fare/odpt:RailwayFare', signal }
    );
    const parsed = parseJsonResponse(res.data);
    const fares = Array.isArray(parsed) ? parsed : [];
    odptBreaker.onSuccess();
    cache.set(cacheKey, fares, cache.railwayFare.ttl);
    return fares;
  } catch (e) {
    // 🔴 通信失敗は空結果として握りつぶさず、searchFare の handleApiError に伝播させる（#84）。
    // 🔴 #95: onFailure は searchFare の単一の catch（L171）で1回だけ数える（二重カウント防止）。
    throw e;
  }
}

async function lookupDirectOdptFare(fromStationName, toStationName, signal, options = {}) {
  const [fromStations, toStations] = await Promise.all([
    resolveFareStations(fromStationName, signal, options),
    resolveFareStations(toStationName, signal, options),
  ]);
  const toIds = new Set(toStations.map((st) => st.id));
  const fareGroups = await Promise.all(fromStations.map((fs) => fetchFaresByFromStation(fs.id, signal, options)));
  const results = [];
  for (let i = 0; i < fromStations.length; i++) {
    for (const f of fareGroups[i]) {
      const tsId = f['odpt:toStation'] || '';
      if (tsId && toIds.has(tsId)) results.push(f);
    }
  }
  return { fromStations, toStations, results };
}

function pickCheapestFare(results) {
  const cheapest = results.reduce((best, f) => {
    const ticket = f['odpt:ticketFare'] ?? f['odpt:childTicketFare'] ?? Infinity;
    return ticket < best.ticket ? { ticket, f } : best;
  }, { ticket: Infinity, f: null });
  if (!cheapest.f) return null;
  const f = cheapest.f;
  return {
    operator: f['odpt:operator']?.replace('odpt.Operator:', '') || 'Unknown',
    ticket: f['odpt:ticketFare'] || f['odpt:childTicketFare'] || null,
    ic: f['odpt:icCardFare'] || f['odpt:childIcCardFare'] || null,
    child_ticket: f['odpt:childTicketFare'] || null,
    child_ic: f['odpt:childIcCardFare'] || null,
  };
}

export async function searchFare(args, ctx = {}) {
  const signal = ctx?.signal || null;
  const userLocation = parseUserLocation(args?.user_location);
  let rawFrom = args.from || '';
  const rawTo = args.to || '';
  const initialLang = resolveLang(args) || (rawFrom ? detectLanguage(rawFrom) : (rawTo ? detectLanguage(rawTo) : 'ja')) || 'ja';
  if (isAbortError(null, signal)) return cancelledResponse(initialLang);

  let resolvedFromLocation = undefined;
  let locationQuality = undefined;
  let privacyNote = undefined;

  if (!String(rawFrom).trim() && userLocation) {
    const nearest = rankNearby(userLocation.lat, userLocation.lon, buildStationGeoMap(null), 5000, 1)[0] || null;
    if (!nearest) {
      const msg = initialLang === 'en'
        ? 'No railway stations found within 5 km of your location.'
        : initialLang === 'zh'
          ? '您所在位置半径5公里内未找到铁路车站。'
          : '現在地から半径5km以内に鉄道駅が見つかりませんでした。';
      return jsonResponse({ status: 'NO_DATA', detected_language: initialLang, message: msg, privacy_note: formatLocationPrivacyNote(initialLang) });
    }
    rawFrom = nearest.name;
    locationQuality = evaluateLocationQuality(userLocation, { lang: initialLang }) || undefined;
    privacyNote = formatLocationPrivacyNote(initialLang);
    resolvedFromLocation = {
      station: getDisplayStationName(nearest.name, initialLang),
      distance_m: nearest.distance_m,
      walk_minutes: walkMinutes(nearest.distance_m),
      directions_url: directionsUrl({ lat: roundCoord(userLocation.lat, 5), lon: roundCoord(userLocation.lon, 5) }, { lat: roundCoord(nearest.lat, 5), lon: roundCoord(nearest.lon, 5) }),
    };
  }
  const locFields = resolvedFromLocation ? { resolved_from_location: resolvedFromLocation, location_quality: locationQuality, privacy_note: privacyNote } : {};

  const from = resolveStationQueryName(rawFrom).stationName;
  const to = resolveStationQueryName(rawTo).stationName;
  const fromLang = detectLanguage(rawFrom);
  const toLang = detectLanguage(rawTo);
  const userLang = resolveLang(args) || (fromLang !== 'ja' ? fromLang : (toLang !== 'ja' ? toLang : 'ja'));
  if (isAbortError(null, signal)) return cancelledResponse(userLang);

  if (!from || !to) {
    const msg = userLang === 'en' ? 'Please specify both origin (from or user_location) and destination stations.' :
                userLang === 'zh' ? '请同时指定出发站（from 或 user_location）和到达车站。' :
                '出発駅（from または user_location）と到着駅の両方を指定してください。';
    return jsonResponse(buildErrorResponse('INVALID_INPUT', msg, { userLang }));
  }
  // 🔴 同一駅は運賃が存在しないため INVALID_INPUT にする
  if (from === to) {
    const msg = userLang === 'en' ? `Origin and destination are the same station (${from}).` :
                userLang === 'zh' ? `出发站和到达站是同一个站（${from}）。` : `出発駅と到着駅が同じです（${from}）。`;
    return jsonResponse(buildErrorResponse('INVALID_INPUT', msg, { userLang }));
  }
  if (!odptBreaker.canExecute()) return jsonResponse(buildErrorResponse('CIRCUIT_BREAKER_OPEN', 'ODPT API利用不可。', { userLang, from, to }));
  // #132: すでに searchFare 入口で HALF-OPEN 探査枠を取得済み。内部ヘルパーで二重に canExecute() を
  // 呼ばないよう skipBreakerCheck: true を渡し、全キャッシュ命中等で通信0回だった場合は finally で解放する。
  const acquiredProbe = odptBreaker.state === 'HALF-OPEN' && odptBreaker.halfOpenProbeInFlight;
  try {
    // 両駅を odpt:Station 候補へ解決し、出発駅ごとに運賃を分割取得
    const { fromStations, toStations, results } = await lookupDirectOdptFare(from, to, signal, { skipBreakerCheck: true });

    const displayFrom = getDisplayStationName(from, userLang);
    const displayTo = getDisplayStationName(to, userLang);

    if (results.length === 0) {
      // 乗り換え経路を事業者別に分割し、ODPT実運賃の合算＋乗継割引 or 公表距離制運賃表の概算を算出
      const routeInfo = computeRoutes(from, to);
      const rawSegments = routeInfo?.routes?.[0]?.segments || [];
      const legs = groupRouteByOperator(rawSegments);
      let transferLegsOut = [];
      let allOdptExact = legs.length >= 2;
      let allEstimatedOrExact = legs.length > 0;

      for (const leg of legs) {
        if (FARE_OPERATORS.includes(leg.operator)) {
          try {
            const sub = await lookupDirectOdptFare(leg.from, leg.to, signal, { skipBreakerCheck: true });
            const best = pickCheapestFare(sub.results);
            if (best && (best.ticket !== null || best.ic !== null)) {
              transferLegsOut.push({
                operator: leg.operator,
                from: getDisplayStationName(leg.from, userLang),
                to: getDisplayStationName(leg.to, userLang),
                lines: leg.lines,
                ticket: best.ticket,
                ic: best.ic,
                child_ticket: best.child_ticket,
                child_ic: best.child_ic,
                source: 'odpt',
                is_estimate: false,
              });
              continue;
            }
          } catch (subErr) {
            if (isAbortError(subErr, signal)) throw subErr;
            // 区間単体の取得失敗は全体エラーにせず、後続フォールバック判定へ回す
          }
          allOdptExact = false;
          allEstimatedOrExact = false;
          break;
        }
        allOdptExact = false;
        const est = estimateOperatorLegFare(leg.operator, leg.lines[0], leg.stations);
        if (est) {
          transferLegsOut.push({
            operator: leg.operator,
            from: getDisplayStationName(leg.from, userLang),
            to: getDisplayStationName(leg.to, userLang),
            lines: leg.lines,
            ticket: est.ticket,
            ic: est.ic,
            child_ticket: est.child_ticket,
            child_ic: est.child_ic,
            estimated_km: est.estimated_km,
            source: 'distance_table_estimate',
            is_estimate: true,
          });
        } else {
          allEstimatedOrExact = false;
          break;
        }
      }

      // 全区間が ODPT 実運賃で解決できた場合（例: 東京メトロ＋都営地下鉄）: 乗継割引適用の上で SUCCESS 返却
      if (allOdptExact && transferLegsOut.length >= 2) {
        const discount = computeTransferDiscounts(legs);
        const sumTicket = Math.max(0, transferLegsOut.reduce((s, l) => s + (l.ticket ?? 0), 0) - discount.adult);
        const sumIc = Math.max(0, transferLegsOut.reduce((s, l) => s + (l.ic ?? l.ticket ?? 0), 0) - discount.adult);
        const sumChildTicket = Math.max(0, transferLegsOut.reduce((s, l) => s + (l.child_ticket ?? 0), 0) - discount.child);
        const sumChildIc = Math.max(0, transferLegsOut.reduce((s, l) => s + (l.child_ic ?? l.child_ticket ?? 0), 0) - discount.child);
        const noteText = userLang === 'en'
          ? 'ODPT RailwayFare combined transfer fare (with official Metro-Toei transfer discount where applicable)'
          : userLang === 'zh'
            ? 'ODPT RailwayFare 换乘合计票价（适用时已扣除东京地铁-都营换乘优惠）'
            : 'ODPT RailwayFare 乗り継ぎ合算運賃（メトロ・都営乗継割引適用）';
        return jsonResponse({
          status: 'SUCCESS',
          detected_language: userLang,
          from: displayFrom,
          to: displayTo,
          transfer_route: true,
          fare: {
            ticket: sumTicket,
            ic: sumIc,
            child_ticket: sumChildTicket,
            child_ic: sumChildIc,
          },
          legs: transferLegsOut,
          transfer_discount: discount.adult > 0 ? discount : undefined,
          data_source: noteText,
          ...locFields,
        });
      }

      // 非ODPT事業者を含む経路: 既存の NO_DATA + fare:null 契約を維持しつつ estimated_fare を付与
      let estimatedFare = undefined;
      if (allEstimatedOrExact && transferLegsOut.length > 0) {
        const discount = computeTransferDiscounts(legs);
        const estTicket = Math.max(0, transferLegsOut.reduce((s, l) => s + (l.ticket ?? 0), 0) - discount.adult);
        const estIc = Math.max(0, transferLegsOut.reduce((s, l) => s + (l.ic ?? l.ticket ?? 0), 0) - discount.adult);
        const estChildTicket = Math.max(0, transferLegsOut.reduce((s, l) => s + (l.child_ticket ?? 0), 0) - discount.child);
        const estChildIc = Math.max(0, transferLegsOut.reduce((s, l) => s + (l.child_ic ?? l.child_ticket ?? 0), 0) - discount.child);
        const disclaimer = userLang === 'en'
          ? 'Estimated from published distance-based fare tables (and ODPT exact fares where available) using straight-line station distance × 1.15. Special surcharges, specific-section exceptions, and IC rounding may differ; verify the exact fare via fallback_url.'
          : userLang === 'zh'
            ? '基于公布的里程票价表（及可用的 ODPT 实际票价）与车站直线距离×1.15估算。特定区间、加算票价或IC取整可能导致差异，请通过 fallback_url 核实准确票价。'
            : '公表された距離制運賃表（対応区間はODPT実運賃）と駅間直線距離×1.15に基づく概算です。特定区間・加算運賃・IC端数等で実際の運賃と異なる場合があるため、正確な運賃は fallback_url でご確認ください。';
        estimatedFare = {
          ticket: estTicket,
          ic: estIc,
          child_ticket: estChildTicket,
          child_ic: estChildIc,
          is_estimate: true,
          basis: transferLegsOut.some((l) => l.source === 'odpt') ? 'odpt_and_distance_table' : 'distance_table',
          legs: transferLegsOut,
          transfer_discount: discount.adult > 0 ? discount : undefined,
          disclaimer,
        };
      }

      // ODPT に運賃データがない事業者（JR・私鉄等）か、ペア未登録かの案内を分ける
      // 両駅とも運賃データ提供事業者なら「ペア未登録」、片方でも対象外なら「対象外」と案内
      const odptCovered = fromStations.some(st => FARE_OPERATORS.includes(st.operator)) &&
                          toStations.some(st => FARE_OPERATORS.includes(st.operator));
      const notFoundMsg = userLang === 'en'
        ? (odptCovered
          ? 'Fare data not found for this pair in ODPT.'
          : 'This route is not covered by ODPT fare data (JR East / JR Central / private railways / Tokyo Monorail etc.). Fares are available only for Tokyo Metro, Toei, Yokohama Municipal Subway, Tsukuba Express, Rinkai Line, Yurikamome, and Tama Monorail. Please check Yahoo! Transit.')
        : userLang === 'zh'
        ? (odptCovered
          ? 'ODPT 中未找到该区间的票价。'
          : '此路线不在 ODPT 票价数据覆盖范围内（JR东日本 / JR东海 / 私营铁路 / 东京单轨电车等）。仅东京地下铁、都营、横滨市营地铁、筑波快线、临海线、百合海鸥号、多摩单轨电车支持票价计算。请查看雅虎路线情报。')
        : (odptCovered
          ? 'この区間の運賃データがODPTに見つかりませんでした。'
          : 'この路線はODPTの運賃計算対象外です（JR東日本・JR東海・私鉄・東京モノレール等。対応は東京メトロ・都営・横浜市営地下鉄・つくばエクスプレス・りんかい線・ゆりかもめ・多摩モノレールのみ）。Yahoo!路線情報をご利用ください。');
      // 🔴 v2.58.11: 「データ無し」を SUCCESS + fare:null で返すとクライアントから空応答と
      //   区別できない（NO_DATA / NOT_FOUND / SUCCESS+null / SUCCESS+available:false の 4 語彙分裂）。
      //   空結果は NO_DATA に統一する（isError は付けない＝失敗ではなく「該当なし」）。
      return jsonResponse({ status: "NO_DATA", detected_language: userLang, from: displayFrom, to: displayTo, fare: null, ...(estimatedFare ? { estimated_fare: estimatedFare } : {}), message: notFoundMsg, fare_coverage: { supported: FARE_OPERATORS, unsupported: NON_FARE_OPERATORS }, fallback_url: `https://transit.yahoo.co.jp/search/result?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`, ...locFields });
    }

    const noteText = userLang === 'en' ? "ODPT RailwayFare (per-station, 24h Cache)" :
                     userLang === 'zh' ? "ODPT RailwayFare (按车站缓存: 24小时)" :
                     "ODPT RailwayFare (駅単位取得・キャッシュ: 24h)";

    // 最安値を single fare フィールドにも設定（後方互換・親切表示）
    const cheapest = results.reduce((best, f) => {
      const ticket = f['odpt:ticketFare'] ?? f['odpt:childTicketFare'] ?? Infinity;
      return ticket < best.ticket ? { ticket, f } : best;
    }, { ticket: Infinity, f: null });

    // 同一事業者・同一運賃の重複を排除
    const seenFares = new Set();
    const uniqueFares = [];
    for (const f of results) {
      const op = f['odpt:operator']?.replace('odpt.Operator:', '') || 'Unknown';
      const ticket = f['odpt:ticketFare'] || f['odpt:childTicketFare'] || null;
      const ic = f['odpt:icCardFare'] || f['odpt:childIcCardFare'] || null;
      const key = `${op}:${ticket}:${ic}`;
      if (!seenFares.has(key)) {
        seenFares.add(key);
        uniqueFares.push({
          operator: op,
          ticket,
          ic,
          child_ticket: f['odpt:childTicketFare'] || null,
          child_ic: f['odpt:childIcCardFare'] || null
        });
      }
    }

    return jsonResponse({
      status: "SUCCESS", detected_language: userLang, from: displayFrom, to: displayTo,
      fare: cheapest.f ? {
        ticket: cheapest.f['odpt:ticketFare'] || cheapest.f['odpt:childTicketFare'] || null,
        ic: cheapest.f['odpt:icCardFare'] || cheapest.f['odpt:childIcCardFare'] || null,
        child_ticket: cheapest.f['odpt:childTicketFare'] || null,
        child_ic: cheapest.f['odpt:childIcCardFare'] || null
      } : null,
      fares: uniqueFares.slice(0, 5),
      data_source: noteText,
      ...locFields
    });
  } catch (error) {
    if (isAbortError(error, signal)) return cancelledResponse(userLang);
    // 🔴 #95: 内部エラー（実装バグ）はブレーカー失敗として数えない（#91 方針との整合）。
    // ヘルパー（resolveFareStations / fetchFaresByFromStation）側では onFailure を呼ばないため、
    // ここで1回だけカウントされる（二重カウント防止）。
    if (!isInternalError(error)) odptBreaker.onFailure(error);
    return handleApiError(error, { userLang, from, to });
  } finally {
    if (acquiredProbe && odptBreaker.state === 'HALF-OPEN' && odptBreaker.halfOpenProbeInFlight) {
      odptBreaker.releaseHalfOpenProbe();
    }
  }
}
