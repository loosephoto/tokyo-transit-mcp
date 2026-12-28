// テスト実行一覧・ランナー統一の突合テスト（🔴 v2.58.38 / #126、並列ランナー化対応）
// 実行: node tests/ci-test-parity.test.mjs
//
// 目的: package.json の `test` と CI の offline ジョブが共通の並列ランナー
//       (`scripts/run-offline-tests.mjs`) を経由して `tests/*.test.mjs` を自動実行すること、
//       および主要回帰テストファイルが実在することを保証する。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const ci = fs.readFileSync(path.join(root, '.github/workflows/ci.yml'), 'utf8');
const runnerPath = path.join(root, 'scripts/run-offline-tests.mjs');

let failures = 0;
const ok = (m) => console.log(`  ✓ ${m}`);
const fail = (m) => { failures++; console.error(`  ✗ ${m}`); };
const eq = (cond, m, extra) => { if (cond) ok(m); else fail(extra ? `${m} — ${extra}` : m); };

const pkgTest = pkg.scripts?.test || '';
const ciUsesNpmTest = /run:\s*npm test\b/.test(ci);
const ciUsesRunner = ci.includes('scripts/run-offline-tests.mjs');
const pkgUsesRunner = pkgTest.includes('scripts/run-offline-tests.mjs');

console.log('=== テスト実行経路の突合（#126） ===');
eq(fs.existsSync(runnerPath), 'scripts/run-offline-tests.mjs が実在する');
eq(pkgUsesRunner, 'package.json の test が scripts/run-offline-tests.mjs を使用する', pkgTest);
eq(ciUsesNpmTest || ciUsesRunner, 'CI の offline regression tests が npm test または run-offline-tests.mjs を使用する');

const onDisk = fs.readdirSync(path.join(root, 'tests'))
  .filter((f) => f.endsWith('.test.mjs'))
  .map((f) => `tests/${f}`)
  .sort();

eq(onDisk.length > 0, `tests/ 配下に ${onDisk.length} 本の .test.mjs がある`, String(onDisk.length));

for (const required of [
  'tests/json-api-hardening.test.mjs',
  'tests/audit-fixes.test.mjs',
  'tests/remaining-tasks.test.mjs',
  'tests/ci-test-parity.test.mjs',
]) {
  eq(onDisk.includes(required), `${required} が tests/ に存在する`);
}

if (fs.existsSync(runnerPath)) {
  const runnerSrc = fs.readFileSync(runnerPath, 'utf8');
  eq(runnerSrc.includes(".endsWith('.test.mjs')"), 'run-offline-tests.mjs が tests/*.test.mjs を自動収集する');
}

console.log('');
if (failures === 0) {
  console.log('✅ テスト一覧の突合テスト: すべて成功');
  process.exit(0);
} else {
  console.log(`❌ テスト一覧の突合テスト: ${failures} 件の失敗`);
  process.exit(1);
}
