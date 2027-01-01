/**
 * オフライン回帰テスト（tests/*.test.mjs）並列実行ランナー
 *
 * 使い方:
 *   node scripts/run-offline-tests.mjs
 *   node scripts/run-offline-tests.mjs --concurrency=4
 *   TOKYO_TRANSIT_TEST_CONCURRENCY=2 node scripts/run-offline-tests.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const testsDir = path.join(root, 'tests');

function resolveConcurrency() {
  const flag = process.argv.find((a) => a.startsWith('--concurrency='));
  const raw = flag ? flag.split('=')[1] : process.env.TOKYO_TRANSIT_TEST_CONCURRENCY;
  if (raw !== undefined && raw !== '') {
    const n = Number(raw);
    if (Number.isInteger(n) && n >= 1) return n;
  }
  const cpus = typeof os.availableParallelism === 'function' ? os.availableParallelism() : (os.cpus()?.length || 2);
  return Math.max(1, Math.min(cpus, 6));
}

function runOne(relPath) {
  return new Promise((resolve) => {
    const started = performance.now();
    const childEnv = { ...process.env };
    // オフライン回帰テストはローカル .env のキーを誤って吸い込んで実 API を叩かないよう、
    // 明示的に TOKYO_TRANSIT_OFFLINE_ALLOW_NET=1 が指定されない限り API キーを空で固定する。
    // あわせて各社公式運行状況ページの直接取得も遮断し、リアルタイム障害でテスト結果が揺れないようにする。
    if (process.env.TOKYO_TRANSIT_OFFLINE_ALLOW_NET !== '1') {
      childEnv.ODPT_API_KEY = '';
      childEnv.FLIGHT_API_KEY = '';
      childEnv.TOKYO_TRANSIT_OFFLINE_NO_NET = '1';
    }
    const child = spawn(process.execPath, [relPath], {
      cwd: root,
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk.toString(); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
    child.on('error', (err) => {
      resolve({
        file: relPath,
        code: 1,
        ms: Math.round(performance.now() - started),
        stdout,
        stderr: `${stderr}\n${err.message}`,
      });
    });
    child.on('close', (code, signal) => {
      resolve({
        file: relPath,
        code: code ?? (signal ? 1 : 0),
        signal: signal || null,
        ms: Math.round(performance.now() - started),
        stdout,
        stderr,
      });
    });
  });
}

async function main() {
  const files = fs.readdirSync(testsDir)
    .filter((f) => f.endsWith('.test.mjs'))
    .sort()
    .map((f) => `tests/${f}`);

  if (files.length === 0) {
    console.error('テストファイルが見つかりませんでした (tests/*.test.mjs)');
    process.exit(1);
  }

  const concurrency = Math.min(resolveConcurrency(), files.length);
  console.log(`=== オフライン回帰テスト実行: ${files.length} ファイル（並列度 ${concurrency}）===`);
  const suiteStart = performance.now();

  const results = new Array(files.length);
  let cursor = 0;

  const workers = Array.from({ length: concurrency }, async () => {
    while (true) {
      const idx = cursor++;
      if (idx >= files.length) break;
      const res = await runOne(files[idx]);
      results[idx] = res;
      if (res.code === 0) {
        console.log(`  ✓ ${res.file} (${res.ms}ms)`);
      } else {
        console.error(`  ✗ ${res.file} (exit=${res.code}${res.signal ? `, signal=${res.signal}` : ''}, ${res.ms}ms)`);
      }
    }
  });

  await Promise.all(workers);

  const totalMs = Math.round(performance.now() - suiteStart);
  const failed = results.filter((r) => r.code !== 0);
  const passed = results.length - failed.length;

  if (failed.length > 0) {
    console.error('\n--- 失敗テストの詳細出力 ---');
    for (const r of failed) {
      console.error(`\n[${r.file}] exit=${r.code} (${r.ms}ms)`);
      if (r.stdout.trim()) console.error(r.stdout.trim());
      if (r.stderr.trim()) console.error(r.stderr.trim());
    }
    console.error(`\n❌ オフライン回帰テスト: ${passed}/${results.length} PASS, ${failed.length} FAIL (${totalMs}ms)`);
    process.exit(1);
  }

  console.log(`\n✅ オフライン回帰テスト: ${passed}/${results.length} PASS (${totalMs}ms, 並列度 ${concurrency})`);
}

main();
