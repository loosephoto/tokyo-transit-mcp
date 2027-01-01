/**
 * 経路探索の表示整形・案内文生成（search-route.mjs から分割）
 * 特急窓口案内・コミュニティバス接続案内・安全優先の単一テキスト（buildDisplayText）。
 * 依存方向: route-format → route-graph / data / lib
 */
import { COMMUNITY_BUS_STATION_ACCESS } from '../data/bus-routes.mjs';
import { getMunicipalityDisplayName } from '../data/municipality-names.mjs';
import { LIMITED_EXPRESS_STATION_GUIDE } from '../data/misc.mjs';
import { getDisplayStationName, getCommunityBusDisplayName, getCommunityBusStopDisplayName } from '../lib/lang.mjs';
import { normalizeStationName, findLimitedExpressStation, detectPrivateExpressOperator } from './route-graph.mjs';
import { appendShelterSectionLines } from '../advice/earthquake.mjs';

export function buildLimitedExpressGuidance(userLang, fromInput, toInput) {
  const station = findLimitedExpressStation(fromInput, toInput);
  const guide = station ? LIMITED_EXPRESS_STATION_GUIDE[station] : null;
  // 私鉄系特急の事業者判定（例: ロマンスカー・スカイライナー・りょうもう等）
  const privateOp = detectPrivateExpressOperator(fromInput, toInput);
  const notice = userLang === 'en'
    ? '🚄 Limited express / Shinkansen routes are not included in the route search graph (issue #76: not planned). Please use the station guidance below (Midori-no-Madoguchi / designated-seat ticket machines) for tickets and transfers.'
    : userLang === 'zh'
      ? '🚄 路线搜索图不包含特急・新干线（issue #76：不计划实现）。请通过下方的车站指南（绿色窗口・指定席售票机）确认车票与换乘方式。'
      : '🚄 特急・新幹線は経路検索グラフに含めない方針です（issue #76: 実装しない）。チケット購入・乗り換えは下記の駅案内（みどりの窓口・指定席券売機）をご利用ください。';
  const howTo = userLang === 'en'
    ? 'Please check ticket availability and connections at the station\'s JR Midori-no-Madoguchi (green window) or designated-seat ticket machines.'
    : userLang === 'zh'
      ? '请在该站的JR绿色窗口（Midori-no-Madoguchi）或指定席售票机确认余票与换乘方式。'
      : '該当駅の JR みどりの窓口（または指定席券売機）で、乗車券・特急券の購入と乗り換えをご確認ください。';
  let stationBlock;
  if (guide) {
    stationBlock = { station, window_guidance: guide[userLang] };
  } else {
    const fallback = userLang === 'en'
      ? `For station ${station || 'the requested station'}: ask at the Midori-no-Madoguchi or ticket office for limited-express / Shinkansen tickets and transfers.`
      : userLang === 'zh'
        ? `关于${station || '所查询的车站'}：请到该站的绿色窗口或售票处咨询特急・新干线车票与换乘。`
        : `${station || '該当駅'}では、みどりの窓口または駅係員に特急・新幹線のチケットと乗り換えをお問い合わせください。`;
    stationBlock = { station: station || null, window_guidance: fallback };
  }
  const resp = {
    status: 'SUCCESS',
    mode: 'LIMITED_EXPRESS_GUIDANCE',
    detected_language: userLang,
    from: fromInput,
    to: toInput,
    notice,
    how_to_proceed: howTo,
    guidance: stationBlock,
    limited_express_note: userLang === 'en'
      ? 'This server covers local / rapid / express (ordinary-fare) rail. Shinkansen and limited-express fares require seat reservations handled at JR counters.'
      : userLang === 'zh'
        ? '本服务器支持普通列车・快速・普通特急（普通票价）的路线。新干线与特急的座位预约请在JR窗口办理。'
        : '本サーバーは普通・快速・各駅停車（普通運賃）の経路検索に対応しています。新幹線・特急の指定席予約はJR窓口でお取り扱いください。',
    direct_search_url: `https://transit.yahoo.co.jp/search/result?from=${encodeURIComponent(fromInput || '')}&to=${encodeURIComponent(toInput || '')}`
  };
  // 私鉄系特急の場合は事業者別案内を追加
  if (privateOp) {
    const opLabel = privateOp.train || privateOp.operator;
    resp.private_express_guidance = {
      operator: privateOp.operator,
      train: opLabel,
      main_stations: privateOp.mainStations,
      guidance: privateOp.guidance[userLang],
      how_to_proceed: userLang === 'en'
        ? `Purchase limited-express tickets at the operator's ticket counters / windows (${privateOp.mainStations.join(', ')}) or book online.`
        : userLang === 'zh'
          ? `请在该公司的主要车站（${privateOp.mainStations.join('・')}）的特急券售票处・窗口购票，或使用网上预约。`
          : `${privateOp.operator}の主要駅（${privateOp.mainStations.join('・')}）の特急券売り場・窓口でご購入ください。Web予約も利用できます。`
    };
  }
  return resp;
}

/**
 * キャンセル（extra.signal）を統一する薄いラッパー。
 * 🔴 v2.58.24: 内部の取得は Promise.allSettled のため中断が例外にならず、
 *   「縮退した SUCCESS」を返していた（bus / running-status と挙動が不揃い）。
 *   本体の戻り値に関わらず、signal が中断されていれば CANCELLED に揃える。
 */

export function findCommunityBusAccess(stationInput) {
  if (!stationInput) return null;
  const candidates = [stationInput, normalizeStationName(stationInput), stationInput.replace(/駅$/, '')]
    .filter((v, i, a) => a.indexOf(v) === i);
  for (const c of candidates) {
    if (COMMUNITY_BUS_STATION_ACCESS[c]) return { station: c, entries: COMMUNITY_BUS_STATION_ACCESS[c] };
  }
  return null;
}

export function buildCommunityBusAccessBlock(stationInput, userLang) {
  const hit = findCommunityBusAccess(stationInput);
  if (!hit) return null;
  return {
    note: userLang === 'en' ? "🚌 [Community Bus Access (first/last mile)]" :
          userLang === 'zh' ? "🚌 【社区公交接驳（首末段）】" :
          "🚌 【コミュニティバス接続（駅までの足・駅からの足）】",
    station: getDisplayStationName(hit.station, userLang),
    buses: hit.entries.map(e => ({
      bus: getCommunityBusDisplayName(e.bus, userLang),
      municipality: getMunicipalityDisplayName(e.municipality, userLang),
      stop: getCommunityBusStopDisplayName(e.stop, userLang),
      url: e.url,
      barrier_free_note: userLang === 'en'
        ? "Wheelchair / low-floor availability varies by service — check the official municipal page."
        : userLang === 'zh'
        ? "轮椅 / 低地板车辆的可用性因线路而异 — 请查看各自治体官网。"
        : "車椅子・低床バスの有無は系統により異なります。自治体公式サイトでご確認ください。"
    })),
    timetable_note: userLang === 'en' ? "Timetables & full routes: official municipal site."
      : userLang === 'zh' ? "时刻表与完整路线请参见各自治体官网。"
      : "時刻表・全ルートは各自治体公式サイトでご確認ください。"
  };
}


// ✅ #122: ホストLLMがJSONを要約・省略して安全情報を失うのを防ぐため、
// 「表示済みマークダウンの単一テキスト」を組み立てる。安全優先の順序で各ブロックを
// 既存の note/label/hint をそのまま用いて並べる。見出しはサーバー定義のものを流用し、
// LLMに再構成させない。①実ルート→②留意メモ→③緊急アラート→④代替手段→…の順。
export function buildDisplayText(payload, lang) {
  const L = lang || 'ja';
  const lines = [];
  const add = (s) => { if (s !== undefined && s !== null && String(s).trim() !== '') lines.push(String(s).trim()); };

  // 0. 模擬結果であることの明示（#148: 本文冒頭。実在しない緊急事態を本物として伝えない）
  if (payload.test_mode) {
    add(L === 'en' ? '🧪 [Simulation] This is a -test simulation result. It is not real service information.'
      : L === 'zh' ? '🧪 【模拟】这是 -test 模拟结果，并非实际运行信息。'
      : '🧪 シミュレーション（-test）による模擬結果です。実際の運行情報ではありません。');
    lines.push('');
    if (payload.simulated_incident?.assumption_note) {
      add(`⚠️ ${payload.simulated_incident.assumption_note}`);
      lines.push('');
    }
  }

  // 0-b. #149: 運行可能な経路がない場合の代替（徒歩）または代替なしの明示
  if (payload.route_operational === false && payload.alternative_route) {
    const alt = payload.alternative_route;
    if (alt.available && alt.type === 'walk') {
      const waText = L === 'en'
        ? `🚶 Alternative: walk from ${alt.from} to ${alt.to}: approx. ${alt.straight_line_distance_m} m straight-line (~${alt.walk_minutes} min) — [${alt.link_label || 'Walking directions'}](${alt.directions_url})`
        : L === 'zh'
          ? `🚶 替代方案：从${alt.from}步行至${alt.to}（直线约${alt.straight_line_distance_m}米，约${alt.walk_minutes}分钟）— [${alt.link_label || '步行路线'}](${alt.directions_url})`
          : `🚶 代替案：${alt.from}から${alt.to}まで徒歩（直線約${alt.straight_line_distance_m}m・約${alt.walk_minutes}分）— [${alt.link_label || '徒歩経路'}](${alt.directions_url})`;
      add(waText);
      if (alt.caution) add(alt.caution);
      lines.push('');
    } else if (alt.available === false && alt.note) {
      add(`⚠️ ${alt.note}`);
      lines.push('');
    }
  }

  // ① 経路本体（実ルートを最優先表示）
  const jaSta = (n) => (/[（(]/.test(String(n || '')) || String(n || '').endsWith('駅')) ? String(n) : `${n}駅`;
  if (payload.origin_walk?.directions_url) {
    const ow = payload.origin_walk;
    const owText = L === 'en'
      ? `🚶 Walk to ${ow.station}: approx. ${ow.distance_m} m (straight-line, ~${ow.walk_minutes} min) — [${ow.link_label || 'Walking directions'}](${ow.directions_url})`
      : L === 'zh'
        ? `🚶 步行前往${ow.station}：约${ow.distance_m}米（直线距离，步行约${ow.walk_minutes}分钟）— [${ow.link_label || '步行路线'}](${ow.directions_url})`
        : `🚶 ${jaSta(ow.station)}まで徒歩: 直線約${ow.distance_m}m（約${ow.walk_minutes}分）— [${ow.link_label || '徒歩経路'}](${ow.directions_url})`;
    add(owText);
    lines.push('');
  }
  if (payload.routes && payload.routes.length) {
    const r = payload.routes[0];
    if (r.summary) {
      const s_ = r.summary;
      const isRefOnly = payload.route_operational === false;
      const label = isRefOnly
        ? (L === 'en' ? `⚠️ Reference route (includes suspended sections; currently not usable): ${s_.from} → ${s_.to}`
          : L === 'zh' ? `⚠️ 参考路线（包含停运区间，当前不可用）：${s_.from} → ${s_.to}`
          : `⚠️ 参考：運休区間を含む経路（現在利用できません）：${s_.from} から ${s_.to}`)
        : (L === 'en' ? `Route: ${s_.from} → ${s_.to}`
          : L === 'zh' ? `路线：${s_.from} → ${s_.to}`
          : `${s_.from} から ${s_.to} までの経路`);
      const meta = [];
      // 🔴 v2.58.14: zh でも日本語の単位（約10分 / 乗換0回）が残っていた。
      if (typeof s_.estimated_minutes === 'number') {
        meta.push(L === 'en' ? `${s_.estimated_minutes} min` : L === 'zh' ? `约${s_.estimated_minutes}分钟` : `約${s_.estimated_minutes}分`);
      }
      if (typeof s_.transfers === 'number') {
        meta.push(L === 'en' ? `${s_.transfers} transfers` : L === 'zh' ? `换乘${s_.transfers}次` : `乗換${s_.transfers}回`);
      }
      add(`${label}${meta.length ? `（${meta.join(' / ')}）` : ''}`);
    }
    for (const seg of r.segments || []) {
      const walk = seg.walk_minutes !== undefined;
      if (walk) {
        const walkText = L === 'en' ? ` (${seg.walk_minutes} min walk)` : L === 'zh' ? `（步行约${seg.walk_minutes}分钟）` : `（約${seg.walk_minutes}分徒歩）`;
        add(`${seg.line}: ${seg.from} → ${seg.to}${seg.walk_minutes ? walkText : ''}`);
      } else {
        const stopsText = L === 'en' ? ` (${seg.stops} stops)` : L === 'zh' ? `（${seg.stops}站）` : `（${seg.stops}駅）`;
        const suspTag = seg.suspended
          ? (L === 'en' ? ' ⛔ [Suspended]' : L === 'zh' ? ' ⛔ [停运中]' : ' ⛔ [運転見合わせ中]')
          : seg.turnback
            ? (L === 'en' ? ' 🔄 [Turn-back operation]' : L === 'zh' ? ' 🔄 [折返运行区间]' : ' 🔄 [折り返し運転区間]')
            : '';
        add(`${seg.line}: ${seg.from} → ${seg.to}${seg.stops ? stopsText : ''}${suspTag}`);
      }
    }
    lines.push('');
  }
  if (payload.destination_place?.directions_url) {
    const dp = payload.destination_place;
    const targetName = dp.name || (L === 'en' ? 'Destination' : L === 'zh' ? '目的地' : '目的地');
    const dpText = L === 'en'
      ? `🚶 Walk from ${dp.nearest_station} to ${targetName}: approx. ${dp.walk_distance_m} m (straight-line, ~${dp.walk_minutes} min) — [${dp.link_label || 'Walking directions'}](${dp.directions_url})`
      : L === 'zh'
        ? `🚶 从${dp.nearest_station}步行至${targetName}：约${dp.walk_distance_m}米（直线距离，步行约${dp.walk_minutes}分钟）— [${dp.link_label || '步行路线'}](${dp.directions_url})`
        : `🚶 ${jaSta(dp.nearest_station)}から${targetName}まで徒歩: 直線約${dp.walk_distance_m}m（約${dp.walk_minutes}分）— [${dp.link_label || '徒歩経路'}](${dp.directions_url})`;
    add(dpText);
    if (dp.direct_directions_url) {
      add(L === 'en'
        ? `[Direct walking route to ${targetName}](${dp.direct_directions_url})`
        : L === 'zh'
          ? `[直达${targetName}的步行路线](${dp.direct_directions_url})`
          : `[現在地から${targetName}への徒歩経路](${dp.direct_directions_url})`);
    }
    lines.push('');
  }
  if (Array.isArray(payload.candidate_routes) && payload.candidate_routes.length > 1) {
    add(L === 'en' ? '📊 Candidate comparison (ranked by total time incl. walking)'
      : L === 'zh' ? '📊 候选路线比较（按含步行的总时间排序）'
      : '📊 候補比較（徒歩込み総時間順）');
    for (const c of payload.candidate_routes) {
      const walkParts = [];
      if (c.origin_walk_minutes > 0) {
        walkParts.push(L === 'en' ? `walk ${c.origin_walk_minutes}m` : L === 'zh' ? `出发步行${c.origin_walk_minutes}分` : `発徒歩${c.origin_walk_minutes}分`);
      }
      walkParts.push(L === 'en' ? `ride ${c.transit_minutes}m` : L === 'zh' ? `乘车${c.transit_minutes}分` : `乗車${c.transit_minutes}分`);
      if (c.dest_walk_minutes > 0) {
        walkParts.push(L === 'en' ? `walk ${c.dest_walk_minutes}m` : L === 'zh' ? `到达步行${c.dest_walk_minutes}分` : `着徒歩${c.dest_walk_minutes}分`);
      }
      const opTag = c.route_operational === false
        ? (L === 'en' ? ' ⚠️ includes suspended line' : L === 'zh' ? ' ⚠️ 包含停运线路' : ' ⚠️ 運休路線含む')
        : '';
      const line = L === 'en'
        ? `${c.rank}. ${c.from} → ${c.to}: total ~${c.total_minutes} min (${walkParts.join(' + ')} / ${c.transfers} transfers)${opTag}`
        : L === 'zh'
          ? `${c.rank}. ${c.from} → ${c.to}：总计约${c.total_minutes}分钟（${walkParts.join(' + ')} / 换乘${c.transfers}次）${opTag}`
          : `${c.rank}. ${c.from} → ${c.to}: 計約${c.total_minutes}分（${walkParts.join(' + ')} / 乗換${c.transfers}回）${opTag}`;
      add(line);
    }
    add(L === 'en' ? '※ Walking distances/times are straight-line estimates; check directions links for actual walking distance.'
      : L === 'zh' ? '※ 步行距离与时间为直线距离估算，实际步行距离请以步行路线链接为准。'
      : '※ 徒歩距離・時間は直線距離ベースの概算です。実際の道のりは徒歩経路リンクをご確認ください。');
    lines.push('');
  }
  if (payload.location_quality?.warnings?.length) {
    for (const w of payload.location_quality.warnings) add(`⚠️ ${w}`);
    lines.push('');
  }
  if (payload.fare_available === false && payload.fare_note) {
    add(`💴 ${payload.fare_note}${payload.fare_fallback_url ? ` [Yahoo! Transit](${payload.fare_fallback_url})` : ''}`);
    lines.push('');
  }
  // ①-b ランドマーク最寄り駅変換案内・縮退/運休注意
  if (payload.landmark_info) {
    const li = payload.landmark_info;
    if (li.from?.note) add(`📍 ${li.from.note}`);
    if (li.to?.note) add(`📍 ${li.to.note}`);
    lines.push('');
  }
  if (payload.degraded_mode) {
    add(L === 'en' ? '⚠️ Degraded mode: live API information could not be fully retrieved.'
      : L === 'zh' ? '⚠️ 降级模式：部分实时 API 信息未能获取。'
      : '⚠️ 縮退モード：一部のリアルタイムAPI情報を取得できませんでした。');
    lines.push('');
  }
  if (payload.route_operational === false && Array.isArray(payload.routes) && payload.routes.length) {
    add(L === 'en' ? '⚠️ Notice: this route may include suspended or disrupted lines.'
      : L === 'zh' ? '⚠️ 注意：此路线可能包含停运或受影响的线路。'
      : '⚠️ 注意：この経路には運転見合わせ・障害路線が含まれる可能性があります。');
    lines.push('');
  }

  // ② 留意メモ（LLM向け。ja/zh は【留意】、en は [Note] で始まる。回答に織り込ませる）
  if (typeof payload.ai_transit_advice === 'string' && payload.ai_transit_advice) {
    add(payload.ai_transit_advice);
    lines.push('');
  }

  // ③ 緊急アラート（運転見合わせ・特別警報・緊急避難）
  if (payload.emergency_alert) {
    const e = payload.emergency_alert;
    add(`🚨 ${e.reason}`);
    if (e.detail) add(e.detail);
    // v2.58.34: note は留意メモと同一文面になり得る（同じ adviceKey を使う）。重複表示しない。
    if (e.note && e.note !== payload.ai_transit_advice) add(e.note);
    // Issue #155: 災害時は 3 段階行動指示（immediate → next → verify）と公式リンクを明示する
    if (Array.isArray(e.structured_guidance) && e.structured_guidance.length) {
      const phaseLabels = L === 'en'
        ? { immediate: '1. Immediate actions', next: '2. Next steps', verify: '3. Official verification' }
        : L === 'zh'
          ? { immediate: '1. 立即行动', next: '2. 下一步', verify: '3. 核实官方信息' }
          : { immediate: '1. 今すぐすること', next: '2. 次にすること', verify: '3. 公式確認' };
      const phaseOrder = { immediate: 1, next: 2, verify: 3 };
      const sorted = [...e.structured_guidance].sort(
        (a, b) => (phaseOrder[a.phase] || 99) - (phaseOrder[b.phase] || 99) || (a.priority || 99) - (b.priority || 99)
      );
      let currentPhase = null;
      for (const item of sorted) {
        if (item?.phase && item.phase !== currentPhase && phaseLabels[item.phase]) {
          currentPhase = item.phase;
          add(phaseLabels[item.phase]);
        }
        if (item?.text) add(`・${item.text}`);
      }
    }
    if (payload.ground_emergency_shelters) {
      lines.push('');
      appendShelterSectionLines(lines, payload.ground_emergency_shelters, L);
    }
    if (Array.isArray(e.official_links) && e.official_links.length) {
      add(L === 'en' ? 'Official information:' : L === 'zh' ? '官方信息：' : '公式情報:');
      for (const link of e.official_links.slice(0, 4)) {
        if (link?.label && link?.url) add(`・[${link.label}](${link.url})`);
      }
    }
    if (e.evacuation_search) {
      add(`[${e.evacuation_search.label}](${e.evacuation_search.link})`);
      if (e.evacuation_search.disclaimer) add(e.evacuation_search.disclaimer);
    }
    lines.push('');
  }

  // ④ 運転見合わせ中の代替手段（シェアサイクル・振替輸送）・見合わせ路線
  if (payload.cycling_alternative_suppressed?.note) {
    add(`🚲 ${payload.cycling_alternative_suppressed.note}`);
    lines.push('');
  }
  if (payload.cycling_alternative) {
    const c = payload.cycling_alternative;
    if (c.note) add(c.note);
    if (c.recommendation) add(c.recommendation);
    if (c.stations && c.stations.length) {
      for (const st of c.stations.slice(0, 8)) {
        const nm = (st.name || st.port || st.station || '');
        const rawD = st.distance_m ?? st.distance;
        const d = typeof rawD === 'number' ? `${rawD}m` : (rawD || '');
        const bikes = typeof st.bikes_available === 'number'
          ? (L === 'en' ? `, ${st.bikes_available} bikes` : L === 'zh' ? `、可借${st.bikes_available}辆` : `・貸出可能${st.bikes_available}台`)
          : '';
        add(`・${nm}${d ? ` (${d}${bikes})` : (bikes ? ` (${bikes.replace(/^[、・,\s]+/, '')})` : '')}`);
      }
    }
    if (c.caution) add(c.caution);
    lines.push('');
  }
  if (payload.bus_transfer_alternative) {
    const b = payload.bus_transfer_alternative;
    if (b.note) add(b.note);
    if (b.detail) add(b.detail);
    if (b.suggestion) add(b.suggestion);
    lines.push('');
  }
  if (Array.isArray(payload.turnback_transfer_notes) && payload.turnback_transfer_notes.length) {
    for (const note of payload.turnback_transfer_notes) add(`🔄 ${note}`);
    lines.push('');
  }
  if (Array.isArray(payload.turnback_operations) && payload.turnback_operations.length) {
    const items = payload.turnback_operations.map(tb =>
      `${tb.line}（${(tb.sections || []).map(s => `${s.from}〜${s.to}`).join(' / ')}）`
    );
    add(L === 'en' ? `🔄 Turn-back operation sections: ${items.join(', ')}`
      : L === 'zh' ? `🔄 折返运行区间：${items.join('、')}`
      : `🔄 折り返し運転区間：${items.join('、')}`);
    lines.push('');
  }
  if (Array.isArray(payload.suspended_sections) && payload.suspended_sections.length) {
    const items = payload.suspended_sections.map(ss =>
      `${ss.line}（${(ss.sections || []).map(s => `${s.from}〜${s.to}`).join(' / ')}）`
    );
    add(L === 'en' ? `⛔ Suspended sections: ${items.join(', ')}`
      : L === 'zh' ? `⛔ 停运区间：${items.join('、')}`
      : `⛔ 運転見合わせ区間：${items.join('、')}`);
    lines.push('');
  }
  // #146: 全線運休と一部区間運休を区別する。旧ペイロード（内訳フィールドなし）は従来どおり suspended_lines を全線として表示。
  const hasSuspendedSplit = Array.isArray(payload.full_suspended_lines) || Array.isArray(payload.partially_suspended_lines);
  const fullSuspendedLines = hasSuspendedSplit ? (payload.full_suspended_lines || []) : (payload.suspended_lines || []);
  if (fullSuspendedLines.length) {
    add(L === 'en' ? `⛔ Suspended lines: ${fullSuspendedLines.join(', ')}`
      : L === 'zh' ? `⛔ 停运线路：${fullSuspendedLines.join('、')}`
      : `⛔ 運転見合わせ路線：${fullSuspendedLines.join('、')}`);
    lines.push('');
  }
  if (Array.isArray(payload.partially_suspended_lines) && payload.partially_suspended_lines.length) {
    const rangeByLine = new Map();
    for (const ss of (payload.suspended_sections || [])) {
      if (ss && ss.line) {
        rangeByLine.set(ss.line, (ss.sections || []).map(s => `${s.from}〜${s.to}`).join(' / '));
      }
    }
    // 区間運休のある路線だけ「一部区間」として表示（折り返し運転のみの路線は下の折り返し区間行で示す）
    const partialItems = payload.partially_suspended_lines
      .filter(nm => rangeByLine.has(nm))
      .map(nm => `${nm}（${rangeByLine.get(nm)}）`);
    if (partialItems.length) {
      add(L === 'en' ? `⛔ Partially suspended lines (section-limited): ${partialItems.join(', ')}`
        : L === 'zh' ? `⛔ 部分区间停运线路：${partialItems.join('、')}`
        : `⛔ 一部区間運転見合わせ路線：${partialItems.join('、')}`);
      lines.push('');
    }
  }
  if (Array.isArray(payload.other_disrupted_lines) && payload.other_disrupted_lines.length) {
    add(L === 'en' ? `ℹ️ Other disrupted lines (not affecting this route): ${payload.other_disrupted_lines.join(', ')}`
      : L === 'zh' ? `ℹ️ 其他受影响线路（不影响本路线）：${payload.other_disrupted_lines.join('、')}`
      : `ℹ️ 他路線運行情報（この経路への影響なし）：${payload.other_disrupted_lines.join('、')}`);
    lines.push('');
  }

  // ⑤ 天気
  if (payload.weather_text) {
    add(payload.weather_text);
    lines.push('');
  }

  // ⑥ コミュニティバス接続（駅までの足）— payload は buildCommunityBusAccessBlock の配列
  // 🔴 v2.58.40: 従来は配列を単一オブジェクト (cb.note / cb.buses) として読んでいたため、
  //   structuredContent には存在するのに本文（displayText）から全件欠落していた（実測）。
  if (Array.isArray(payload.community_bus_access) && payload.community_bus_access.length) {
    for (const cb of payload.community_bus_access) {
      if (!cb) continue;
      if (cb.note) add(cb.note);
      if (cb.station) add(cb.station);
      for (const b of cb.buses || []) {
        const parts = [b.bus, b.municipality, b.stop].filter(Boolean).join(' / ');
        const link = b.url ? ` (${b.url})` : '';
        if (parts) add(`・${parts}${link}`);
      }
      if (cb.timetable_note) add(cb.timetable_note);
    }
    lines.push('');
  }

  // ⑦ 目的地駅周辺バス停
  if (payload.station_bus_stops) {
    const sb = payload.station_bus_stops;
    if (sb.note) add(sb.note);
    if (sb.hint) add(sb.hint);
    if (sb.link_label && sb.link) add(`[${sb.link_label}](${sb.link})`);
    lines.push('');
  }

  // ⑧ 公的機関（実リンク必須）
  if (payload.gov_facility_search_support) {
    const g = payload.gov_facility_search_support;
    if (g.note) add(g.note);
    if (g.link_label && g.link) add(`[${g.link_label}](${g.link})`);
    if (g.disclaimer) add(g.disclaimer);
    lines.push('');
  }

  // ⑨ 到着地周辺の文化施設
  if (payload.destination_cultural_facilities && payload.destination_cultural_facilities.length) {
    add(L === 'en' ? '🏛️ [Culture / Landmarks near destination]'
      : L === 'zh' ? '🏛️ 【目的地附近的文化・地标】'
      : '🏛️ 【目的地周辺の文化・ランドマーク】');
    for (const f of payload.destination_cultural_facilities.slice(0, 10)) {
      const nm = f.name || f.facility || '';
      const m = f.walk_min ?? f.walk_minutes;
      const walk = m !== undefined
        ? (L === 'en' ? ` (approx. ${m} min walk)` : L === 'zh' ? ` (步行约${m}分钟)` : `（徒歩約${m}分）`)
        : '';
      if (nm) add(`・${nm}${walk}`);
    }
    lines.push('');
  }

  // ⑩ フェリー
  if (payload.ferry_alternative) {
    if (payload.ferry_alternative.note) add(payload.ferry_alternative.note);
    if (payload.ferry_alternative.suggestion) add(payload.ferry_alternative.suggestion);
    lines.push('');
  }

  // ⑪ 到着地レンタサイクル（荒天時は非表示のはず）
  if (payload.destination_bike_share) {
    const db = payload.destination_bike_share;
    if (db.note) add(db.note);
    if (db.recommendation) add(db.recommendation);
    if (Array.isArray(db.stations) && db.stations.length) {
      for (const st of db.stations.slice(0, 8)) {
        const nm = st.name || st.port || st.station || '';
        const rawD = st.distance_m ?? st.distance;
        const d = typeof rawD === 'number' ? `${rawD}m` : (rawD || '');
        const bikes = typeof st.bikes_available === 'number'
          ? (L === 'en' ? `${st.bikes_available} bikes` : L === 'zh' ? `${st.bikes_available}辆` : `${st.bikes_available}台`)
          : '';
        const meta = [d, bikes].filter(Boolean).join(' / ');
        if (nm) add(`・${nm}${meta ? ` (${meta})` : ''}`);
      }
    }
    if (db.caution) add(db.caution);
    lines.push('');
  }

  // 重災害時の補助情報抑止の明示（#148）
  if (payload.auxiliary_info_suppressed?.note) {
    add(`⚠️ ${payload.auxiliary_info_suppressed.note}`);
    lines.push('');
  }

  // ⑫ 外部検索URL（フォールバック）
  if (payload.direct_search_url) {
    add(L === 'en' ? `[Open route search in Yahoo Transit](${payload.direct_search_url})`
      : L === 'zh' ? `[在雅虎乘换案内中查看详情](${payload.direct_search_url})`
      : `[Yahoo!乗換案内で詳細を確認](${payload.direct_search_url})`);
  }
  if (payload.privacy_note) {
    add(`🔒 ${payload.privacy_note}`);
  }

  return lines.join('\n');
}

