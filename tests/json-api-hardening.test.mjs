// JSON 処理の堅牢化と API 呼び出し障壁解消の回帰テスト
// 実行: node tests/json-api-hardening.test.mjs
import {
  sanitizeForJson,
  safeJsonStringify,
  parseJsonResponse,
  redactApiSecrets,
} from '../src/lib/json-safe.mjs';
import { jsonResponse, handleApiError } from '../src/lib/common.mjs';
import { withOdptSlot, retryOnRateLimit, DEFAULT_HTTP_HEADERS } from '../src/config.mjs';

let failures = 0;
const fail = (msg) => { failures++; console.error(`  ✗ ${msg}`); };
const ok = (msg) => console.log(`  ✓ ${msg}`);
const assertEq = (got, expected, label) => {
  const g = JSON.stringify(got);
  const e = JSON.stringify(expected);
  if (g === e) ok(label);
  else fail(`${label}: got ${g}, expected ${e}`);
};

console.log('=== JSON・API 呼び出し堅牢化 回帰テスト ===');

// 1. sanitizeForJson / safeJsonStringify / jsonResponse
{
  const cyc = { status: 'SUCCESS', a: NaN, b: Infinity, c: -Infinity, big: 42n, emoji: '🚆', bad: 'x\uD800y' };
  cyc.self = cyc;
  const clean = sanitizeForJson(cyc);
  assertEq(clean.a, null, 'NaN → null');
  assertEq(clean.b, null, 'Infinity → null');
  assertEq(clean.c, null, '-Infinity → null');
  assertEq(clean.big, 42, 'safe BigInt → number');
  assertEq(clean.emoji, '🚆', '正当なサロゲートペア（絵文字）は保持');
  assertEq(clean.bad, 'x\uFFFDy', '孤立サロゲート → U+FFFD');
  assertEq(clean.self, '[Circular]', '循環参照 → [Circular]');

  const text = safeJsonStringify(cyc, 0);
  const parsed = JSON.parse(text);
  assertEq(parsed.self, '[Circular]', 'safeJsonStringify は循環参照でも例外にならない');

  const resp = jsonResponse(cyc, { textFormat: 'json' });
  if (resp.structuredContent?.self === '[Circular]' && resp.content?.[0]?.text) {
    ok('jsonResponse が循環参照・NaN・孤立サロゲートを安全に返す');
  } else {
    fail('jsonResponse が安全にサニタイズできていない');
  }

  const primitiveResp = jsonResponse('raw-text', { textFormat: 'json' });
  assertEq(primitiveResp.structuredContent, { status: 'SUCCESS', value: 'raw-text' }, '非オブジェクト data も structuredContent スキーマ適合');
}

// 2. parseJsonResponse（BOM 付き・text/plain 文字列・Buffer・非 JSON）
{
  assertEq(parseJsonResponse('\uFEFF{"ok":true,"n":1}'), { ok: true, n: 1 }, 'UTF-8 BOM 付き JSON 文字列を復号');
  assertEq(parseJsonResponse(Buffer.from('\uFEFF[1,2,3]', 'utf8')), [1, 2, 3], 'Buffer の BOM 付き JSON 配列を復号');
  assertEq(parseJsonResponse({ already: 1 }), { already: 1 }, 'オブジェクトはそのまま返す');
  assertEq(parseJsonResponse('<html>502 Bad Gateway</html>', []), [], 'HTML 応答は fallback を返す');
  assertEq(parseJsonResponse(null, null), null, 'null は fallback を返す');
}

// 3. redactApiSecrets & handleApiError
{
  const leaked = 'GET https://api.odpt.org/api/v4/odpt:Station?acl:consumerKey=SECRET_KEY_123&access_key=FLIGHT_999 failed';
  const masked = redactApiSecrets(leaked);
  if (!masked.includes('SECRET_KEY_123') && !masked.includes('FLIGHT_999') && masked.includes('[REDACTED]')) {
    ok('redactApiSecrets が consumerKey / access_key をマスク');
  } else {
    fail(`redactApiSecrets マスク漏れ: ${masked}`);
  }

  const encodedLeaked = 'https://api.odpt.org/api/v4/odpt:Bus?acl%3AconsumerKey=ENC_SECRET_456';
  if (!redactApiSecrets(encodedLeaked).includes('ENC_SECRET_456')) {
    ok('redactApiSecrets が URL エンコード済み consumerKey もマスク');
  } else {
    fail('URL エンコード済み consumerKey がマスクされていない');
  }

  const errKey = new Error('Request failed: https://api.aviationstack.com/v1/flights?access_key=MY_SECRET_KEY');
  const errRes = handleApiError(errKey, { userLang: 'ja' });
  if (!errRes.structuredContent.error_message.includes('MY_SECRET_KEY')) {
    ok('handleApiError が error_message から API キーを除去');
  } else {
    fail('handleApiError の error_message に API キーが残存');
  }

  const timeoutErr = Object.assign(new Error('connect ETIMEDOUT'), { code: 'ETIMEDOUT' });
  assertEq(handleApiError(timeoutErr).structuredContent.error_type, 'API_TIMEOUT', 'ETIMEDOUT → API_TIMEOUT');

  const abortErr = Object.assign(new Error('aborted'), { name: 'AbortError' });
  assertEq(handleApiError(abortErr).structuredContent.error_type, 'API_TIMEOUT', 'AbortError → API_TIMEOUT');
}

// 4. DEFAULT_HTTP_HEADERS / withOdptSlot(AbortSignal) / retryOnRateLimit(Retry-After)
{
  if (DEFAULT_HTTP_HEADERS['User-Agent'] && DEFAULT_HTTP_HEADERS.Accept === 'application/json') {
    ok('DEFAULT_HTTP_HEADERS に User-Agent と Accept が設定されている');
  } else {
    fail('DEFAULT_HTTP_HEADERS が不足');
  }

  // 事前 abort で即座に拒否される
  const ac = new AbortController();
  ac.abort();
  let aborted = false;
  try {
    await withOdptSlot(async () => 'should-not-run', { signal: ac.signal });
  } catch (e) {
    aborted = e?.name === 'AbortError';
  }
  if (aborted) ok('withOdptSlot が事前 abort を即座に検出');
  else fail('withOdptSlot が事前 abort を無視した');

  // 大文字 Retry-After: 0 を尊重して高速リトライする
  let calls = 0;
  const started = Date.now();
  const res = await retryOnRateLimit(async () => {
    calls++;
    if (calls === 1) {
      const e = new Error('429 Too Many Requests');
      e.response = { status: 429, headers: { 'Retry-After': '0' } };
      throw e;
    }
    return 'ok';
  }, { maxRetries: 2, label: 'test-429' });
  const elapsed = Date.now() - started;
  if (res === 'ok' && calls === 2 && elapsed < 700) {
    ok(`retryOnRateLimit が大文字 Retry-After: 0 を尊重 (${elapsed}ms)`);
  } else {
    fail(`retryOnRateLimit Retry-After: 0 不正: res=${res}, calls=${calls}, elapsed=${elapsed}ms`);
  }
}

console.log('');
if (failures === 0) {
  console.log('✅ JSON・API 呼び出し堅牢化回帰テスト: すべて成功');
  process.exit(0);
} else {
  console.log(`❌ JSON・API 呼び出し堅牢化回帰テスト: ${failures} 件の失敗`);
  process.exit(1);
}
