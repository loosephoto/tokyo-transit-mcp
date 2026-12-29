/**
 * JSON 安全処理・API 応答正規化・秘匿情報マスク（依存ゼロ）
 *
 * - sanitizeForJson: NaN/Infinity → null、孤立サロゲート → U+FFFD、BigInt 変換、循環参照防御
 * - safeJsonStringify: 例外を投げない JSON シリアライズ
 * - parseJsonResponse: BOM 付き / text/plain で文字列のまま返った JSON 応答の安全復号
 * - redactApiSecrets: URL クエリやエラー文言中の API キー（acl:consumerKey / access_key / Bearer）をマスク
 */

/**
 * 正当なサロゲートペアは保ち、孤立した上位・下位サロゲートだけを U+FFFD へ置換する。
 */
export function sanitizeSurrogates(str) {
  if (typeof str !== 'string' || !str) return str;
  let out = '';
  let changed = false;
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code >= 0xD800 && code <= 0xDBFF) {
      const next = i + 1 < str.length ? str.charCodeAt(i + 1) : 0;
      if (next >= 0xDC00 && next <= 0xDFFF) {
        out += str[i] + str[i + 1];
        i++;
      } else {
        out += '\uFFFD';
        changed = true;
      }
    } else if (code >= 0xDC00 && code <= 0xDFFF) {
      out += '\uFFFD';
      changed = true;
    } else {
      out += str[i];
    }
  }
  return changed ? out : str;
}

/**
 * JSON 互換の安全な値へ再帰的に正規化する（入力オブジェクトは変更しない）。
 */
export function sanitizeForJson(value, _seen = new WeakSet()) {
  if (value === null || value === undefined) return value;
  const t = typeof value;
  if (t === 'number') return Number.isFinite(value) ? value : null;
  if (t === 'string') return sanitizeSurrogates(value);
  if (t === 'boolean') return value;
  if (t === 'bigint') {
    const n = Number(value);
    return Number.isSafeInteger(n) ? n : value.toString();
  }
  if (t === 'function' || t === 'symbol') return undefined;
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value.toISOString() : null;
  }
  if (typeof value === 'object') {
    if (_seen.has(value)) return '[Circular]';
    _seen.add(value);
    try {
      if (Array.isArray(value)) {
        return value.map(item => {
          const clean = sanitizeForJson(item, _seen);
          return clean === undefined ? null : clean;
        });
      }
      const out = {};
      for (const [k, v] of Object.entries(value)) {
        if (v === undefined) continue;
        const clean = sanitizeForJson(v, _seen);
        if (clean === undefined) continue;
        out[sanitizeSurrogates(k)] = clean;
      }
      return out;
    } finally {
      _seen.delete(value);
    }
  }
  return null;
}

/**
 * 例外を投げない JSON.stringify（循環参照・BigInt・NaN・孤立サロゲートに耐える）。
 */
export function safeJsonStringify(value, space = 2) {
  try {
    return JSON.stringify(sanitizeForJson(value), null, space);
  } catch {
    return JSON.stringify({ status: 'ERROR', error_message: 'Failed to serialize response' }, null, space);
  }
}

/**
 * axios 等の応答データから JSON オブジェクト/配列を安全に取り出す。
 * 上流が UTF-8 BOM 付きや Content-Type: text/plain で JSON を返した場合、
 * axios はパースを諦めて生文字列のまま res.data に返すため、ここで確実に復号する。
 */
export function parseJsonResponse(raw, fallback = null) {
  if (raw === null || raw === undefined) return fallback;
  if (typeof Buffer !== 'undefined' && Buffer.isBuffer(raw)) {
    raw = raw.toString('utf8');
  } else if (raw instanceof Uint8Array) {
    raw = new TextDecoder('utf-8').decode(raw);
  }
  if (typeof raw === 'string') {
    const trimmed = raw.replace(/^\uFEFF/, '').trim();
    if (!trimmed) return fallback;
    try {
      return JSON.parse(trimmed);
    } catch {
      return fallback;
    }
  }
  if (typeof raw === 'object') return raw;
  return fallback;
}

/**
 * エラー文言や URL ログに含まれる API キー・Bearer トークンを伏せる。
 */
export function redactApiSecrets(text) {
  if (typeof text !== 'string' || !text) return text || '';
  return text
    .replace(/((?:acl(?::|%3A)consumerKey|access_key|api_key|apikey)=)([^&\s"']+)/gi, '$1[REDACTED]')
    .replace(/("(?:acl:consumerKey|access_key|api_key|apikey)"\s*:\s*")([^"]+)(")/gi, '$1[REDACTED]$3')
    .replace(/(x-api-key\s*:\s*)([^\s,"']+)/gi, '$1[REDACTED]')
    .replace(/([?&](?:origin|saddr)=)-?\d+(?:\.\d+)?(?:,|%2C)-?\d+(?:\.\d+)?/gi, '$1[REDACTED]')
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[REDACTED]');
}
