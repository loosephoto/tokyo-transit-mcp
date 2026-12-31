/**
 * API 共通ユーティリティ（モノリス分割 Phase 4 準備）
 * getParams / buildErrorResponse / jsonResponse / isRateLimitError / handleApiError。
 * 依存: config.mjs（API_KEY）のみ。
 */

import { API_KEY } from '../config.mjs';
// v2.58.33: content の Markdown 化（JSON は 2 ブロック目と structuredContent に残す）
import { toMarkdown } from './markdown.mjs';
import { sanitizeForJson, safeJsonStringify, parseJsonResponse, redactApiSecrets } from './json-safe.mjs';
import { roundCoord } from './geo.mjs';

export { sanitizeForJson, safeJsonStringify, parseJsonResponse, redactApiSecrets };

export function buildErrorResponse(errorType, errorMessage, details = {}) {
  // 🔴 v2.58.14: CIRCUIT_BREAKER_OPEN は provider と言語から文言を確定する
  if (errorType === 'CIRCUIT_BREAKER_OPEN') {
    const _lang = (details && (details.userLang || details.language)) || 'ja';
    errorMessage = breakerMessage(_lang, (details && (details.breakerName || details.provider)) || 'ODPT');
  }
  const timestamp = new Date().toISOString();
  const ERROR_META = {
    API_TIMEOUT: { httpCode: 408, retryable: true,
      suggestions: {
        ja: ["APIサーバーが混雑しています。数分後にもう一度お試しください。", "Yahoo!路線情報などの代替検索をご利用ください。"],
        en: ["The API server is busy. Please try again in a few minutes.", "Please use alternative services like Yahoo! Transit."],
        zh: ["API服务器繁忙，请几分钟后重试。", "请使用雅虎路线信息等替代搜索。"] },
      suggestionKey: "RETRY_LATER" },
    // 🔴 v2.58.14: 特定事業者名（ODPT）を固定で書かない。JMA 断でも「ODPT API is unavailable」と
    //   出ていた（実測）。上流API名は error_message 側で provider に応じて出し分ける。
    CIRCUIT_BREAKER_OPEN: { httpCode: 503, retryable: true,
      suggestions: {
        ja: ["データ提供元のAPIが現在利用できません。サーキットブレイカーが作動中です。", "しばらく待ってから再度お試しください。"],
        en: ["The upstream data API is currently unavailable. Circuit breaker is active.", "Please wait and try again later."],
        zh: ["上游数据 API 当前不可用。断路器已激活。", "请稍后再试。"] },
      suggestionKey: "CIRCUIT_OPEN" },
    NETWORK_ERROR: { httpCode: 502, retryable: false,
      suggestions: {
        ja: ["ネットワーク接続に問題が発生しました。", "Yahoo!路線情報の直接検索をご利用ください。"],
        en: ["A network connection error occurred.", "Please use Yahoo! Transit for direct search."],
        zh: ["发生网络连接错误。", "请使用雅虎路线信息直接搜索。"] },
      suggestionKey: "NETWORK_ISSUE" },
    PARSE_ERROR: { httpCode: 422, retryable: false,
      suggestions: {
        ja: ["APIからのデータ形式に問題があります。", "サーバー管理者に連絡してください。"],
        en: ["There is an issue with the API data format.", "Please contact the server administrator."],
        zh: ["API数据格式存在问题。", "请联系服务器管理员。"] },
      suggestionKey: "PARSE_ISSUE" },
    INVALID_INPUT: { httpCode: 400, retryable: false,
      suggestions: {
        ja: ["入力された駅名やクエリを確認してください。", "正しい駅名（例: 渋谷、新宿）を入力してください。"],
        en: ["Please check the station name or query entered.", "Enter a valid station name (e.g., Shibuya, Shinjuku)."],
        zh: ["请检查输入的站名或查询内容。", "请输入正确的站名（如：涩谷、新宿）。"] },
      suggestionKey: "CHECK_INPUT" },
    NO_ROUTE: { httpCode: 404, retryable: false,
      suggestions: {
        ja: ["指定された2駅間に接続ルートが見つかりませんでした。", "Yahoo!路線情報などの代替検索をご利用ください。"],
        en: ["No connecting route found between the specified stations.", "Please use alternative services like Yahoo! Transit."],
        zh: ["未找到指定两站之间的连接路线。", "请使用雅虎路线信息等替代搜索。"] },
      suggestionKey: "NO_ROUTE" },
    STATION_NOT_FOUND: { httpCode: 404, retryable: false,
      suggestions: {
        ja: ["指定された駅は経路検索データに含まれていません。", "別の駅名（例: 近隣の主要駅）をお試しください。"],
        en: ["The specified station is not in the routing data.", "Try another station name (e.g., a nearby major station)."],
        zh: ["指定车站不在路径搜索数据中。", "请尝试其他站名（如附近的主要车站）。"] },
      suggestionKey: "STATION_NOT_FOUND" },
    AMBIGUOUS_STATION: { httpCode: 300, retryable: false,
      suggestions: {
        ja: ["一致する駅が複数あるため、検索を中断しました。", "提示された候補から正しい駅を選択して再度お試しください。"],
        en: ["Multiple stations matched, so the search was paused.", "Please pick the correct station from the candidates and retry."],
        zh: ["匹配到多个车站，已暂停搜索。", "请从候补中选择正确的车站后重试。"] },
      suggestionKey: "AMBIGUOUS_STATION" },
    AMBIGUOUS_LINE: { httpCode: 300, retryable: false,
      suggestions: {
        ja: ["一致する路線が複数あるため、検索を中断しました。", "提示された候補から正しい路線を選択して再度お試しください。"],
        en: ["Multiple lines matched, so the search was paused.", "Please pick the correct line from the candidates and retry."],
        zh: ["匹配到多条线路，已暂停搜索。", "请从候补中选择正确的线路后重试。"] },
      suggestionKey: "AMBIGUOUS_LINE" },
    AMBIGUOUS_BUS_STOP: { httpCode: 300, retryable: false,
      suggestions: {
        ja: ["一致するバス停が複数あるため、検索を中断しました。", "提示された候補から正しいバス停を選択して再度お試しください。"],
        en: ["Multiple bus stops matched, so the search was paused.", "Please pick the correct bus stop from the candidates and retry."],
        zh: ["匹配到多个公交站，已暂停搜索。", "请从候补中选择正确的公交站后重试。"] },
      suggestionKey: "AMBIGUOUS_BUS_STOP" },
    API_AUTH_ERROR: { httpCode: 502, retryable: false,
      suggestions: {
        ja: ["交通APIの認証に失敗しました。APIキーを確認してください。"],
        en: ["Transit API authentication failed. Please check the API key."],
        zh: ["交通API认证失败，请检查API密钥。"] },
      suggestionKey: "API_AUTH" },
    API_SERVER_ERROR: { httpCode: 502, retryable: true,
      suggestions: {
        ja: ["交通APIサーバーで障害が発生しています。しばらくして再試行してください。"],
        en: ["The transit API server is unavailable. Please try again later."],
        zh: ["交通API服务器发生故障，请稍后重试。"] },
      suggestionKey: "API_SERVER" },
    // 🔴 v2.58.30 (#121): データソース全体が取得不能（空データと区別する「提供不能」）。
    //   find_nearby_stops のバス停縮退で使用。空の検索結果（NO_DATA）とは意味が異なる。
    DATA_UNAVAILABLE: { httpCode: 503, retryable: true,
      suggestions: {
        ja: ["データ提供元への通信ができず、この種別のデータは現在取得できません。しばらく待ってから再試行してください。"],
        en: ["The upstream data source is unreachable; this data is currently unavailable. Please retry later."],
        zh: ["无法连接上游数据源，该类数据当前无法获取。请稍后重试。"] },
      suggestionKey: "DATA_UNAVAILABLE" },
    UNKNOWN_ERROR: { httpCode: 500, retryable: false,
      suggestions: {
        ja: ["予期しないエラーが発生しました。", "もう一度お試しいただくか、管理者にお問い合わせください。"],
        en: ["An unexpected error occurred.", "Please try again or contact the administrator."],
        zh: ["发生意外错误。", "请重试或联系管理员。"] },
      suggestionKey: "UNKNOWN" }
  };
  const meta = ERROR_META[errorType] || ERROR_META.UNKNOWN_ERROR;
  const userLang = details.userLang || 'ja';
  const msg = details.msgLocale?.[userLang] || errorMessage;
  const suggestions = meta.suggestions[userLang] || meta.suggestions.ja;
  let fallbackUrl = null;
  if (details.from && details.to) {
    fallbackUrl = `https://transit.yahoo.co.jp/search/result?from=${encodeURIComponent(details.from)}&to=${encodeURIComponent(details.to)}`;
  } else if (details.station) {
    fallbackUrl = `https://transit.yahoo.co.jp/station/list?q=${encodeURIComponent(details.station)}`;
  } else if (details.area) {
    fallbackUrl = `https://www.jma.go.jp/bosai/forecast/`;
  }
  const response = { status: "ERROR", error_type: errorType, error_message: msg, error_code: meta.httpCode, timestamp, retryable: meta.retryable, suggestions, suggestion_key: meta.suggestionKey };
  if (fallbackUrl) response.fallback_url = fallbackUrl;
  if (details.from) response.from = details.from;
  if (details.to) response.to = details.to;
  if (details.station) response.station = details.station;
  if (details.api) response.api = details.api;
  if (details.area) response.area = details.area;
  if (details.breakerName) response.breaker_name = details.breakerName;
  if (details.breakerState) response.breaker_state = details.breakerState;
  if (details.http_status !== undefined) response.http_status = details.http_status;
  if (details.internal !== undefined) response.internal = details.internal;
  if (details.disambiguation) response.disambiguation = details.disambiguation;
  return response;
}

// 🔴 v2.58.14: サーキットブレーカー由来のエラー文言を要求言語に合わせる。
//   従来は呼び出し側が日本語リテラルを渡しており、language:'en' でも
//   『ODPT API利用不可。』が返っていた（実測）。provider は details.breakerName から推定する。
export function breakerMessage(userLang, provider = 'ODPT') {
  const isJma = /JMA/i.test(String(provider));
  const label = isJma ? '気象庁API' : 'ODPT API';
  const labelEn = isJma ? 'The JMA API' : 'The ODPT API';
  const labelZh = isJma ? '气象厅 API' : 'ODPT API';
  return userLang === 'en'
    ? `${labelEn} is currently unavailable (circuit breaker open). Please try again later.`
    : userLang === 'zh'
      ? `${labelZh} 当前不可用（断路器已开启）。请稍后再试。`
      : `${label}が現在利用できません（サーキットブレイカー作動中）。しばらく待ってから再度お試しください。`;
}

export function jsonResponse(data, options = {}) {
  // 🔴 #101: エラー応答には isError: true を付与する。
  // buildErrorResponse は status: 'ERROR' を返すため、それを検知して MCP クライアントに
  // ツール失敗を伝える。これを付けないと失敗が「成功」として扱われてしまう（致命的）。
  // options.isError で明示上書きも可能。成功応答（status が 'ERROR' 以外・無し）は isError を付けない。
  const isError = options.isError === undefined
    ? (data && typeof data === 'object' && data.status === 'ERROR')
    : options.isError;
  const safeData = sanitizeForJson(data);
  const structured = (safeData && typeof safeData === 'object' && !Array.isArray(safeData))
    ? safeData
    : { status: isError ? 'ERROR' : 'SUCCESS', value: safeData ?? null };
  // ✅ #122: options.displayText 指定時、content は「表示済みマークダウンの単一テキスト」にする。
  // ホストLLMがJSONを再構成して要約・省略するのを防ぎ、運行障害時の安全情報
  // （運転見合わせ・緊急避難・振替輸送など）を原文のまま確実にユーザーへ届ける。
  // 機械向けJSONは structuredContent に維持する。
  if (options.displayText && typeof options.displayText === 'string' && options.displayText) {
    return {
      content: [{ type: 'text', text: options.displayText }],
      structuredContent: structured,
      ...(isError ? { isError: true } : {})
    };
  }
  // ✅ v2.58.33: content を「そのまま読める Markdown」＋「機械向け JSON」の 2 ブロックにする。
  //   従来は 12 ツールが整形なしの JSON 文字列を返しており、LLM・人間が長い JSON を読み直す必要があった。
  //   - 1 ブロック目: Markdown（表・箇条書き）。ai_transit_advice は原文のままここに置く（#94 / #122）。
  //   - 2 ブロック目: JSON（従来どおり ai_transit_advice を除く）。text を JSON として読む既存クライアント・
  //     プローブ（texts.find(t => t.trim().startsWith('{'))）を壊さないための後方互換ブロック。
  //   - structuredContent: 完全な payload（ai_transit_advice を含む）。
  //   TOKYO_TRANSIT_TEXT_FORMAT=markdown|json|both（既定 both）でブロックを絞れる。
  const textFormat = options.textFormat || process.env.TOKYO_TRANSIT_TEXT_FORMAT || 'both';
  const hasAdvice = structured && typeof structured.ai_transit_advice === 'string' && structured.ai_transit_advice;
  let machineData = structured;
  if (hasAdvice) {
    const { ai_transit_advice, ...rest } = structured;
    machineData = rest;
  }
  const content = [];
  if (textFormat !== 'json') {
    const md = toMarkdown(structured);
    if (md && md.trim()) content.push({ type: 'text', text: md });
  }
  if (textFormat !== 'markdown' || content.length === 0) {
    content.push({ type: 'text', text: safeJsonStringify(machineData, 2) });
  }
  return {
    content,
    structuredContent: structured,
    ...(isError ? { isError: true } : {})
  };
}

export const getParams = (operator, additionalParams = {}) => {
  const params = { 'acl:consumerKey': API_KEY, ...additionalParams };
  if (operator) params['odpt:operator'] = `odpt.Operator:${operator}`;
  return params;
};

export function isRateLimitError(error) {
  if (!error || typeof error !== 'object') return false;
  if (error?.response?.status === 429 || error?.code === 'RATE_LIMIT_BUDGET_EXCEEDED') return true;
  const msg = String(error?.message || '');
  return /\b(?:http\s*)?429\b|too many requests|rate.?limit/i.test(msg);
}

// プログラム内部エラー（実装バグ）とネットワーク/API起因の一時障害を区別する。
// 内部エラーは再試行しても治らないため、サーキットブレイカーの失敗カウントに加算すべきではない
// （API障害と誤診断して早く OPEN にすると #91 の再発）。handleApiError と各ハンドラの catch で共用する。
export function isInternalError(error) {
  // 外部 API の不正 JSON 応答に対する SyntaxError は実装バグではなく PARSE_ERROR として扱う
  if (error instanceof SyntaxError) {
    return !/JSON|Unexpected token|Unexpected end|is not valid JSON/i.test(String(error.message || ''));
  }
  return error instanceof ReferenceError || error instanceof TypeError
    || error instanceof RangeError
    || (error instanceof Error && /is not (defined|a function)|undefined is not an object/.test(error.message));
}

export function isAbortError(error, signal = null) {
  return Boolean(
    signal?.aborted
    || error?.name === 'AbortError'
    || error?.name === 'CanceledError'
    || error?.code === 'ERR_CANCELED'
  );
}

export function cancelledResponse(userLang = 'ja') {
  const message = userLang === 'en'
    ? 'Request cancelled.'
    : userLang === 'zh'
      ? '请求已取消。'
      : 'リクエストがキャンセルされました。';
  return jsonResponse({ status: 'CANCELLED', cancelled: true, message }, { isError: true });
}

export function handleApiError(error, details = {}) {
  const err = (error && typeof error === 'object') ? error : { message: error != null ? String(error) : '' };
  const userLang = details?.userLang || 'ja';
  if (isRateLimitError(err)) {
    const rateMsg = userLang === 'en'
      ? 'API rate limit exceeded. Please wait a moment and try again.'
      : userLang === 'zh'
        ? '已达到 API 速率限制。请稍候再试。'
        : 'APIレート制限に達しました。しばらく待ってから再試行してください。';
    return jsonResponse(buildErrorResponse('API_TIMEOUT', rateMsg, { ...details, userLang, retryable: true }));
  }
  // プログラム内部エラー（ReferenceError/TypeError/RangeError/SyntaxError 等）は、ネットワーク起因の
  // 一時障害ではなく実装バグの可能性が高いため、NETWORK_ERROR に化けさせず UNKNOWN_ERROR
  // （retryable:false）として分類する。再試行を促す誤診断（#91）を防ぐ。
  const isInternal = isInternalError(err);
  const status = err?.response?.status;
  // 🔴 v2.58.3: 4xx の誤分類を修正。
  //   従来は 401/403 と 5xx 以外はすべて NETWORK_ERROR（HTTP 502 / retryable:false）へ落ちていた。
  //   400系（不正リクエスト）・404（リソース不在）・422（処理不能）を
  //   「ネットワーク障害（502）」と誤表示していた（実測）。
  //   → 400系は入力起因、404は不在、422はパース不能として適切な型へ分類する。
  let errType;
  if (isInternal) {
    errType = 'UNKNOWN_ERROR';
  } else if (err.code === 'ECONNABORTED' || err.code === 'ETIMEDOUT' || err.code === 'ERR_CANCELED' || err.name === 'AbortError') {
    errType = 'API_TIMEOUT';
  } else if (status === 401 || status === 403) {
    errType = 'API_AUTH_ERROR';
  } else if (status >= 500) {
    errType = 'API_SERVER_ERROR';
  } else if (status === 404) {
    // リソースが存在しない（該当データなし）。ネットワーク障害ではない。
    errType = 'NO_ROUTE';
  } else if (status === 400 || status === 422) {
    // リクエスト不正 / 処理不能。入力値の確認を促す。
    errType = status === 400 ? 'INVALID_INPUT' : 'PARSE_ERROR';
  } else if (status === 429) {
    errType = 'API_TIMEOUT';
  } else if (status >= 400) {
    // その他の 4xx はクライアント起因だが種別を判別できないため、入力起因として扱う。
    errType = 'INVALID_INPUT';
  } else {
    errType = 'NETWORK_ERROR';
  }
  const fallbackMsg = userLang === 'en' ? 'API error' : userLang === 'zh' ? 'API 错误' : 'APIエラー';
  const safeMsg = redactApiSecrets(err.message || fallbackMsg);
  return jsonResponse(buildErrorResponse(errType, safeMsg, { ...details, userLang, internal: isInternal, http_status: status }));
}


export function buildGovFacilitySearchSupport(userLocation, userLang = 'ja', placeName = '') {
  const disclaimer = userLang === 'en' ? "Location-based map search only; verify opening hours and services with each authority."
    : userLang === 'zh' ? "仅为基于位置的地图搜索；请向各机构确认开放时间和服务内容。"
    : "位置情報に基づく地図検索です。開庁時間・取扱業務は各機関にご確認ください。";
  // 1) GPS共有がある場合は現在地を基準にする（従来動作。座標は5桁丸め）
  if (userLocation && Number.isFinite(userLocation.lat) && Number.isFinite(userLocation.lon)) {
    const rLat = roundCoord(userLocation.lat, 5);
    const rLon = roundCoord(userLocation.lon, 5);
    const query = `役所 出張所 公民館 市民センター @${rLat},${rLon}`;
    return {
      note: userLang === 'en' ? "🏛️ [Public Facilities Near Your Shared Location]"
            : userLang === 'zh' ? "🏛️ 【您共享位置周边的公共设施】"
            : "🏛️ 【共有いただいた現在地周辺の公的機関】",
      based_on: 'user_location',
      location: { lat: rLat, lon: rLon },
      link: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`,
      link_label: userLang === 'en' ? "📍 Show public facilities near your shared location on Google Maps"
                  : userLang === 'zh' ? "📍 在地图上查看您共享位置周边的公共设施"
                  : "📍 共有いただいた現在地周辺の公的機関を地図で確認",
      disclaimer
    };
  }
  // 2) 駅名・バス停名が指定されている場合は、その場所を基準に案内する
  //   （ご老人等が「駅名・バス停名」で公的機関を探すケースに対応。v2.36.3）
  if (placeName && String(placeName).trim()) {
    const name = String(placeName).trim();
    const query = `役所 出張所 公民館 市民センター ${name} 周辺`;
    return {
      note: userLang === 'en' ? `🏛️ [Public Facilities Near ${name}]`
            : userLang === 'zh' ? `🏛️ 【${name} 周边的公共设施】`
            : `🏛️ 【${name} 周辺の公的機関】`,
      based_on: 'place_name',
      place_name: name,
      link: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`,
      link_label: userLang === 'en' ? `📍 Show public facilities near ${name} on Google Maps`
                  : userLang === 'zh' ? `📍 在地图上查看 ${name} 周边的公共设施`
                  : `📍 ${name} 周辺の公的機関を地図で確認`,
      disclaimer
    };
  }
  return undefined;
}
