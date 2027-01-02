/**
 * 共有状態（シングルトン）— tokyo-transit-mcp モノリス分割（Phase 1）
 *
 * 依存: dotenv / node:url のみ。axios・MCP SDK には依存しない。
 * 全モジュールがここから import して共有する:
 *   - envConfig / API 定数
 *   - CircuitBreaker クラス / odptBreaker / jmaBreaker
 *   - cache（統一キャッシュ管理）
 */
import { config as loadDotenv } from 'dotenv';
import { fileURLToPath } from 'node:url';
import { resolveDefaultDbPath } from './lib/sqlite-store.mjs';
import { SqliteKvCache } from './lib/kv-cache-sqlite.mjs';

// MCP stdio プロトコル保護: stdout は JSON-RPC 専用（console.log は stderr へ）
// 他モジュールより先に評価されるよう、index.mjs から最初に import する。
console.log = (...args) => console.error('[log]', ...args);
console.debug = console.info = console.log;

// APIキーはMCPクライアントのenvではなく、プロジェクトルートの.envだけから読み込む。
// MCPクライアントの起動時カレントディレクトリに依存しないよう、src/config.mjs基準で解決する。
const envPath = fileURLToPath(new URL('../.env', import.meta.url));
const { parsed: envConfig, error: envConfigError } = loadDotenv({ path: envPath, quiet: true });

const API_BASE_URL = 'https://api.odpt.org/api/v4';
const API_KEY = envConfig?.ODPT_API_KEY;
const FLIGHT_API_KEY = envConfig?.FLIGHT_API_KEY; // AviationStack (optional)
const FLIGHT_API_BASE = 'https://api.aviationstack.com/v1';
const DEFAULT_HTTP_HEADERS = {
  Accept: 'application/json',
  'User-Agent': 'tokyo-transit-mcp/2.58 (+https://github.com/loosephoto/tokyo-transit-mcp)',
};

if (!API_KEY) {
  console.warn('Warning: ODPT_API_KEY is not set in .env file, proceeding without key');
}
if (!FLIGHT_API_KEY) {
  console.warn('Warning: FLIGHT_API_KEY is not set; flight status will be unavailable (graceful degradation to airport access routes only)');
}

// ==========================================
// 🛡️ サーキットブレイカー（段階的クールダウン）
// ==========================================
class CircuitBreaker {
  constructor(name, failureThreshold = 3, cooldownPeriod = 180000) {
    this.name = name;
    this.failureThreshold = failureThreshold;
    this.baseCooldown = cooldownPeriod;
    this.cooldownPeriod = cooldownPeriod;
    this.state = 'CLOSED';
    this.failureCount = 0;
    this.tripCount = 0; // サーキットを開放した累積エピソード数（#93: 段階的クールダウン用）
    this.lastStateChanged = Date.now();
    this.halfOpenProbeInFlight = false;
  }

  canExecute() {
    if (this.state === 'OPEN') {
      if (Date.now() - this.lastStateChanged > this.cooldownPeriod) {
        this.setState('HALF-OPEN');
        // 🔴 v2.58.10: 遷移させた本人が探査1件目なので、ここでフラグを立てる。
        //   従来は立てずに true を返していたため、クールダウン明けの同時リクエストが
        //   実測 5 回中 2 回通過し（設計は 1 件）、段階的クールダウンが機能しなかった。
        this.halfOpenProbeInFlight = true;
        this._probeStartedAt = Date.now();
        return true;
      }
      return false;
    }
    // 🔴 HALF-OPEN では探査1件のみ通す。並列リクエストが一斉に通り、
    //   失敗が貯まって即座に再 OPEN になるのを防ぐ。
    if (this.state === 'HALF-OPEN') {
      // 🔴 v2.58.10: 探査の自動失効。報告漏れ（onSuccess/onFailure 未呼び出し）が
      //   1 件でも起きると halfOpenProbeInFlight が立ったまま残り、クールダウン経過後も
      //   canExecute() が永久 false になっていた（再起動まで全 ODPT ツールが 503）。
      if (this.halfOpenProbeInFlight && Date.now() - (this._probeStartedAt || this.lastStateChanged) > this.cooldownPeriod) {
        this.halfOpenProbeInFlight = false;
      }
      if (this.halfOpenProbeInFlight) return false;
      this.halfOpenProbeInFlight = true;
      this._probeStartedAt = Date.now();
    }
    return true;
  }

  onSuccess() {
    this.halfOpenProbeInFlight = false;
    this.failureCount = 0;
    this.tripCount = 0; // 完全回復で段階クールダウンをリセット
    this.cooldownPeriod = this.baseCooldown;
    this.setState('CLOSED');
  }

  // #132: HALF-OPEN 探査枠を取得したがキャッシュ命中等で通信を行わずに終了した場合、確認中フラグを解放する
  releaseHalfOpenProbe() {
    if (this.state === 'HALF-OPEN') {
      this.halfOpenProbeInFlight = false;
    }
  }

  onFailure(error) {
    this.halfOpenProbeInFlight = false;
    // キャンセル（クライアント中断）は API 障害ではない。探査枠だけ解放して失敗計上しない。
    if (error && (error.name === 'AbortError' || error.name === 'CanceledError' || error.code === 'ERR_CANCELED' || error.code === 'ABORT_ERR')) {
      return;
    }
    // 429 リトライの総予算超過もレート制限由来の一時事象であり、ブレーカー OPEN の原因にしない。
    if (error?.code === 'RATE_LIMIT_BUDGET_EXCEEDED') return;
    // 401/403 は一時障害ではなくAPIキー・権限設定の問題。設定不備で
    // 全ODPT機能をCircuit Breaker OPENにしない（cause 経由のラップも含めて判定）。
    const status = error?.response?.status ?? error?.cause?.response?.status;
    if (status === 401 || status === 403) return;
    // 🔴 v2.58.3: 404/410 は「そのリソースが存在しない」= 恒久的な不在であり、
    // 回復不能。GTFS ファイル（旧 date の期限切れなど）が 404 になるたびに
    // カウントすると、failureThreshold(3) に達してブレーカーが OPEN になり、
    // 鉄道の時刻表・運賃検索（JSON API）まで巻き込んで全面停止していた（実測）。
    // 恒久不在は失敗カウントに含めない（回路上の別リソース取得は影響されない）。
    if (status === 404 || status === 410) return;
    // 🔴 v2.58.7: 429（レート制限）も失敗カウントに含めない。
    //   429 は一時的なレート制限であり、リトライ（retryOnRateLimit）で回復する。
    //   含めると、並列取得の瞬間に 429 が数件発生してブレーカーが OPEN になり、
    //   検索系ツールが一斉に失敗した（実測: probe 19/29 PASS）。
    if (status === 429) return;
    this.failureCount++;
    if (this.state === 'HALF-OPEN' || this.failureCount >= this.failureThreshold) {
      // #93 修正: 段階的クールダウンは「サーキットを開放したエピソード回数」に応じて
      // 60秒→120秒→180秒と単調に延長する。従来は failureCount ベースだったため、
      // threshold>1 ではオープン直前に 60/120秒の値が上書きされ一度も参照されなかった。
      // エピソード方式にすることで全段階の値が実際に利用される。
      // 🔴 v2.58.3: OPEN 中の追加失敗では段階を進めずクールダウンを据え置く
      // （従来は OPEN 中の失敗でも tripCount が増えて 180秒固定に張り付いた）。
      if (this.state !== 'OPEN') {
        this.tripCount++;
        if (this.tripCount === 1) this.cooldownPeriod = 60000;
        else if (this.tripCount === 2) this.cooldownPeriod = 120000;
        else this.cooldownPeriod = 180000;
      }
      this.setState('OPEN');
    }
  }

  setState(newState) {
    if (this.state !== newState) {
      this.state = newState;
      this.lastStateChanged = Date.now();
      if (newState === 'CLOSED') {
        this.failureCount = 0;
        this.cooldownPeriod = this.baseCooldown;
      }
    }
  }
}

const odptBreaker = new CircuitBreaker('ODPT_API_BREAKER', 3, 180000);
const jmaBreaker = new CircuitBreaker('JMA_API_BREAKER', 2, 120000);
const gsiTileBreaker = new CircuitBreaker('GSI_TILE_BREAKER', 3, 60000);
const openMeteoBreaker = new CircuitBreaker('OPEN_METEO_BREAKER', 3, 120000);
const p2pTsunamiBreaker = new CircuitBreaker('P2P_TSUNAMI_BREAKER', 3, 120000);

// ==========================================
// 🐢 ODPT API 並列制御とレート制限（429）対策
// ==========================================
// 🔴 v2.58.7: ODPT API は同一キーの同時リクエストが多いと HTTP 429 を返す。
//   GTFS ソースを並列化した際（v2.58.7）、同時リクエスト数の増加で 429 が頻発し、
//   odptBreaker が OPEN になって検索系ツールが一斉に失敗した（実測: probe 19/29 PASS）。
//   → 429 は「一時的なレート制限」であり回復可能なので、ブレーカーの失敗カウントには含めない。
//   → 代わりに指数バックオフでリトライする。

// ODPT API への同時接続数の上限（429 を避けるためのグローバルなセマフォ）
const ODPT_MAX_CONCURRENCY = 3;
let _odptActive = 0;
const _odptQueue = [];
// 🔴 v2.58.7: ODPT のレート制限は「同時接続数」だけでなく短時間の累計リクエスト数でも生じる。
//   probe-all-lang は 29 ケースを逐次実行し、その間に ODPT へ数百リクエストが飛ぶため、
//   累積で 429 が発生し、search_flight まで巻き込まれた（実測: 29件中4〜10件が FAIL）。
//   → 同時接続数に加えて「最小リクエスト間隔」を設けて確実に上限内に収める。
const ODPT_MIN_INTERVAL_MS = 120;

// 直近のリクエスト時刻（全体で共有）
let _odptLastRequestAt = 0;

/** ODPT API 呼び出しを同時 ODPT_MAX_CONCURRENCY 件・最小間隔 ODPT_MIN_INTERVAL_MS に制限する */
export async function withOdptSlot(fn, { signal = null } = {}) {
  if (signal?.aborted) {
    const e = new Error('aborted');
    e.name = 'AbortError';
    throw e;
  }
  if (_odptActive >= ODPT_MAX_CONCURRENCY) {
    await new Promise((resolve, reject) => {
      const entry = { resolve };
      const onAbort = () => {
        const idx = _odptQueue.indexOf(entry);
        if (idx !== -1) _odptQueue.splice(idx, 1);
        const e = new Error('aborted');
        e.name = 'AbortError';
        reject(e);
      };
      entry.cleanup = () => {
        if (signal) signal.removeEventListener('abort', onAbort);
      };
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
      _odptQueue.push(entry);
    });
  }
  _odptActive++;
  try {
    // 最小間隔を保証する（スロット予約時刻を同期的に先取りし、並列呼び出し間のレースを防ぐ）
    const now = Date.now();
    const scheduledAt = Math.max(now, _odptLastRequestAt + ODPT_MIN_INTERVAL_MS);
    _odptLastRequestAt = scheduledAt;
    const waitMs = scheduledAt - now;
    if (waitMs > 0) await abortableSleep(waitMs, signal);
    return await fn();
  } finally {
    _odptActive--;
    const next = _odptQueue.shift();
    if (next) {
      if (typeof next === 'function') next();
      else {
        next.cleanup?.();
        next.resolve();
      }
    }
  }
}

// 🔴 v2.58.16: キャンセル（AbortSignal）で待機を中断できる sleep。
//   MCP の notifications/cancelled で signal が中断されたら、429 のバックオフ待ちも即座に抜ける。
export function abortableSleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      const e = new Error('aborted');
      e.name = 'AbortError';
      return reject(e);
    }
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      const e = new Error('aborted');
      e.name = 'AbortError';
      reject(e);
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * 429（レート制限）に対応するリトライ。
 * - 429 はサーキットブレーカーに失敗を通知しない（回復可能な一時障害のため）
 * - Retry-After ヘッダがあればそれを、なければ指数バックオフ（1s→2s→4s）を使う
 */
export async function retryOnRateLimit(fn, { maxRetries = 5, label = 'ODPT', totalBudgetMs = 20000, maxWaitMs = 6000, signal = null } = {}) {
  const startedAt = Date.now();
  let delay = 1000;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (signal?.aborted) {
      const e = new Error('aborted');
      e.name = 'AbortError';
      throw e;
    }
    try {
      return await withOdptSlot(fn, { signal });
    } catch (e) {
      const status = e?.response?.status;
      if (status !== 429 || attempt === maxRetries) throw e;
      // 🔴 v2.58.10: 待ち時間の上限を入れる。
      //   従来は Retry-After をそのまま使い、指数バックオフも 1+2+4+8+16 秒で
      //   1 呼び出しが実測 31,136ms ブロックした（search_bus は 34,224ms）。
      //   → Retry-After は数値/HTTP-date の両方を解釈し maxWaitMs にクランプ、
      //     総予算 totalBudgetMs を超える待機はせず即座に呼び出し側へ返して縮退させる。
      //   予算 20 秒は「1+2+4+6+6 秒」まで粘れる幅。ODPT のレート制限ウィンドウは
      //   数十秒続くことがあり、短すぎると回復可能な 429 を即エラーにしてしまう。
      const hdrs = e?.response?.headers || {};
      const raw = hdrs['retry-after'] ?? hdrs['Retry-After'];
      let retryAfterMs = NaN;
      if (raw != null) {
        const num = Number(raw);
        if (Number.isFinite(num) && num >= 0) {
          retryAfterMs = num * 1000;
        } else {
          const at = Date.parse(String(raw));
          if (Number.isFinite(at)) retryAfterMs = Math.max(0, at - Date.now());
        }
      }
      const base = Number.isFinite(retryAfterMs) && retryAfterMs >= 0 ? Math.max(50, retryAfterMs) : delay;
      const clamped = Math.min(base, maxWaitMs);
      const jittered = Math.round(clamped * (0.8 + Math.random() * 0.4));
      const elapsed = Date.now() - startedAt;
      if (elapsed + jittered > totalBudgetMs) {
        const err = new Error(`${label}: 429 リトライの総予算 ${totalBudgetMs}ms を超過（経過 ${elapsed}ms、次の待機 ${jittered}ms）`);
        err.code = 'RATE_LIMIT_BUDGET_EXCEEDED';
        err.cause = e;
        err.retryAfterMs = Number.isFinite(retryAfterMs) ? retryAfterMs : undefined;
        throw err;
      }
      console.warn(`[${label}] HTTP 429 レート制限のため ${jittered}ms 待機してリトライ (${attempt + 1}/${maxRetries})`);
      await abortableSleep(jittered, signal);
      delay *= 2;
    }
  }
}

// ==========================================
// 📦 統一キャッシュ管理
// ==========================================
const CACHE_MAX_ENTRIES = 2000; // メモリリーク防止: 上限を超えたら最も古いエントリを削除
const _sqliteKv = new SqliteKvCache({
  dbPath: resolveDefaultDbPath('transit-cache.sqlite', 'TOKYO_TRANSIT_CACHE_DB'),
});
let _shutdownRegistered = false;
function registerCacheShutdown() {
  if (_shutdownRegistered) return;
  _shutdownRegistered = true;
  const closeOnce = () => {
    try { _sqliteKv.close(); } catch { /* ignore */ }
  };
  process.once('exit', closeOnce);
  process.once('SIGINT', () => { closeOnce(); process.exit(130); });
  process.once('SIGTERM', () => { closeOnce(); process.exit(143); });
}
registerCacheShutdown();

const L1_STALE_MAX_ENTRIES = 500;
const L1_STALE_TTL_MS = 24 * 60 * 60 * 1000;
const _l1StaleStore = new Map();

class SyncedCacheMap extends Map {
  deleteMemoryOnly(key) {
    return super.delete(key);
  }
  delete(key) {
    _sqliteKv.delete(key);
    _l1StaleStore.delete(key);
    return super.delete(key);
  }
  clear() {
    _sqliteKv.clear();
    _l1StaleStore.clear();
    gsiTileBreaker.onSuccess();
    openMeteoBreaker.onSuccess();
    p2pTsunamiBreaker.onSuccess();
    super.clear();
  }
}

const cache = {
  _store: new SyncedCacheMap(),
  _sqlite: _sqliteKv,
  get(key) {
    const now = Date.now();
    const c = this._store.get(key);
    if (c !== undefined) {
      if (now - c.ts < c.ttl) {
        // 参照されたエントリを末尾へ移動し、容量超過時に真のLRUとして扱う。
        this._store.deleteMemoryOnly(key);
        this._store.set(key, c);
        return c.data;
      }
      // SQLite 無効環境（Node 20 / TOKYO_TRANSIT_SQLITE_CACHE=off）でも障害時 stale フォールバックできるよう L1 stale に退避する。
      if (!this._sqlite.enabled) {
        if (_l1StaleStore.has(key)) _l1StaleStore.delete(key);
        else if (_l1StaleStore.size >= L1_STALE_MAX_ENTRIES) {
          const oldest = _l1StaleStore.keys().next().value;
          if (oldest !== undefined) _l1StaleStore.delete(oldest);
        }
        _l1StaleStore.set(key, { data: c.data, fetchedAt: c.ts, expiresAt: c.ts + c.ttl });
      }
      // L1 のみ削除し、L2 の stale フォールバック用スナップショットは保持する。
      this._store.deleteMemoryOnly(key);
    }
    const l2 = this._sqlite.get(key, now);
    if (l2) {
      if (!this._store.has(key) && this._store.size >= CACHE_MAX_ENTRIES) {
        const oldestKey = this._store.keys().next().value;
        if (oldestKey !== undefined) this._store.deleteMemoryOnly(oldestKey);
      }
      this._store.set(key, { data: l2.data, ts: l2.fetchedAt, ttl: l2.expiresAt - l2.fetchedAt });
      return l2.data;
    }
    return null;
  },
  getStale(key) {
    const l2 = this._sqlite.getStale(key);
    if (l2) return l2;
    const now = Date.now();
    const c = this._store.get(key);
    if (c !== undefined) {
      return { data: c.data, fetchedAt: c.ts, expiresAt: c.ts + c.ttl, stale: now >= c.ts + c.ttl };
    }
    const s = _l1StaleStore.get(key);
    if (s !== undefined) {
      if (now - s.fetchedAt < L1_STALE_TTL_MS) {
        return { data: s.data, fetchedAt: s.fetchedAt, expiresAt: s.expiresAt, stale: true };
      }
      _l1StaleStore.delete(key);
    }
    return null;
  },
  set(key, data, ttlMs) {
    // #93: 上限超過時は最古エントリ（挿入順の先頭）を O(1) で逐出（LRU近似）。
    // 従来は Object.entries の O(N) 全走査で最古を探していた。
    if (this._store.has(key)) {
      // 既存キー更新時も末尾へ移動し、真の LRU 順を保つ。
      this._store.deleteMemoryOnly(key);
    } else if (this._store.size >= CACHE_MAX_ENTRIES) {
      const oldestKey = this._store.keys().next().value;
      if (oldestKey !== undefined) this._store.deleteMemoryOnly(oldestKey);
    }
    const now = Date.now();
    this._store.set(key, { data, ts: now, ttl: ttlMs });
    this._sqlite.set(key, data, ttlMs, { now });
  },
  clear() {
    this._store.clear();
  },
  stats() {
    return {
      memoryEntries: this._store.size,
      ...this._sqlite.stats(),
    };
  },
  // 個別キャッシュ定義
  bikeShare: { key: 'bike_share', ttl: 30000 },
  ferryGtfs: { key: 'ferry_gtfs', ttl: 3600000 },
  jmaWeather: { key: 'jma_weather', ttl: 600000 },
  // 津波警報は即時性を優先。5分間だけキャッシュし、フェリー検索の安全判定に用いる。
  jmaTsunami: { key: 'jma_tsunami', ttl: 300000 },
  // 国土地理院の自治体別指定緊急避難場所データ（後方互換）。更新頻度を考慮して6時間キャッシュ。
  gsiEmergencyShelters: { key: 'gsi_emergency_shelters', ttl: 21600000 },
  // 地理院タイル（cyberjapandata.gsi.go.jp/xyz/skhb01..08）のタイル単位キャッシュ（6時間）。
  gsiTileShelters: { key: 'gsi_tile_shelters', ttl: 21600000 },
  railwayFare: { key: 'railway_fare', ttl: 86400000 },
  stationRomanToJa: { key: 'station_roman_to_ja', ttl: 86400000 },
  trainTimetable: { key: 'train_timetable', ttl: 3600000 },
  busData: { key: 'bus_data', ttl: 600000 },
  // 🔴 v2.58.7: バス時刻表（ノンステップ情報）のキャッシュを 10分→1時間へ延長。
  //   odpt:BusTimetable は 1社あたり 7.5MB と ODPT への要求バイト数が大きく、
  //   短時間に再取得するとレート制限（429）で breaker が OPEN になる（実測）。
  //   ノンステップ車両情報の変化は緩やかなため 1時間 TTL で問題ない。
  busTimetable: { key: 'bus_timetable', ttl: 3600000 },
  busPoleTimetable: { key: 'bus_pole_timetable', ttl: 600000 },
  busGraph: { key: 'bus_graph', ttl: 600000 },
  busStopGeo: { key: 'bus_stop_geo', ttl: 600000 },
  busStopStationLinks: { key: 'bus_stop_station_links', ttl: 600000 },
  stationGeo: { key: 'station_geo', ttl: 600000 },
  // 🔴 v2.58.7: GTFS 静的 ZIP バッファのキャッシュ。
  //   GTFS zip は1事業者あたり数MB〜10MB超（川崎市バスは7.4MB）で、
  //   `date=current` ごとに再取得・再解凍・再パースしていた。
  //   search_bus 1回の呼出で 7事業者ぶんの zip を落とすため、
  //   初回の probe-all-lang では search_bus だけで 156秒（最悪80秒）を要していた（実測）。
  //   → zip バッファをメモリ＋ディスク（.cache/gtfs）へ二重キャッシュし、
  //     プロセス再起動をまたいでも再ダウンロードを避ける。
  //   TTL は1時間（事業者はダイヤ改正のたびに更新するため日単位では長すぎる）。
  gtfsZip: { key: 'gtfs_zip', ttl: 3600000 },
  flightData: { key: 'flight_data', ttl: 60000 } // リアルタイム性重視（60s）
};

export {
  envConfig,
  envConfigError,
  API_BASE_URL,
  API_KEY,
  FLIGHT_API_KEY,
  FLIGHT_API_BASE,
  DEFAULT_HTTP_HEADERS,
  CircuitBreaker,
  odptBreaker,
  jmaBreaker,
  gsiTileBreaker,
  openMeteoBreaker,
  p2pTsunamiBreaker,
  cache,
};
