// テスト実行一覧の突合テスト（🔴 v2.58.38 / #126）
// 実行: node tests/ci-test-parity.test.mjs
//
// 目的: package.json の `test` と CI の offline ジョブが別々にテストを列挙しているため、
//       片方だけに追加されて CI で実行されないテストが生まれる（実例: tests/json-api-hardening.test.mjs）。
//       tests/*.mjs の一覧を両方向で突き合わせ、乖離したら失敗させる。
//       ライブ API を叩く scripts/probe-all-lang.mjs などは対象外（CI には入れない）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const ci = fs.readFileSync(path.join(root, '.github/workflows/ci.yml'), 'utf8');

let failures = 0;
const ok = (m) => console.log(`  ✓ ${m}`);
const fail = (m) => { failures++; console.error(`  ✗ ${m}`); };
const eq = (cond, m, extra) => { if (cond) ok(m); else fail(extra ? `${m} — ${extra}` : m); };

const filesIn = (text) => [...new Set([...text.matchAll(/node (tests\/[\w.-]+\.mjs)/g)].map((m) => m[1]))].sort();

const inPackage = filesIn(pkg.scripts?.test || '');
const inCi = filesIn(ci);

console.log('=== テスト一覧の突合（#126） ===');
eq(inPackage.length > 0, `package.json の test に ${inPackage.length} 本のテスト`, String(inPackage.length));
eq(inCi.length > 0, `CI に ${inCi.length} 本のテスト`, String(inCi.length));

const missingInCi = inPackage.filter((f) => !inCi.includes(f));
eq(missingInCi.length === 0, 'package.json の全テストが CI で実行される', missingInCi.join(', '));

const missingInPackage = inCi.filter((f) => !inPackage.includes(f));
eq(missingInPackage.length === 0, 'CI の全テストが npm test に含まれる', missingInPackage.join(', '));

eq(inCi.includes('tests/json-api-hardening.test.mjs'), 'json-api-hardening が CI に入っている（#126 の再発防止）');

// 列挙されているファイルが実在すること（名前の取り違え・削除漏れの検出）
const missingFiles = [...new Set([...inPackage, ...inCi])].filter((f) => !fs.existsSync(path.join(root, f)));
eq(missingFiles.length === 0, '列挙されたテストファイルが実在する', missingFiles.join(', '));

// tests/ 配下の実ファイルがすべて package.json と CI に登録されていること（新規追加時の登録漏れ防止）
const onDisk = fs.readdirSync(path.join(root, 'tests'))
  .filter((f) => f.endsWith('.test.mjs'))
  .map((f) => `tests/${f}`)
  .sort();
const unregisteredInPackage = onDisk.filter((f) => !inPackage.includes(f));
const unregisteredInCi = onDisk.filter((f) => !inCi.includes(f));
eq(unregisteredInPackage.length === 0, 'tests/ 配下の全テストが package.json に登録されている', unregisteredInPackage.join(', '));
eq(unregisteredInCi.length === 0, 'tests/ 配下の全テストが CI に登録されている', unregisteredInCi.join(', '));

// このテスト自身が両方に載っていること（自分が実行されない状態を検出）
eq(inPackage.includes('tests/ci-test-parity.test.mjs') && inCi.includes('tests/ci-test-parity.test.mjs'),
  'この突合テスト自身が両方に登録されている');

console.log('');
if (failures === 0) {
  console.log('✅ テスト一覧の突合テスト: すべて成功');
  process.exit(0);
} else {
  console.log(`❌ テスト一覧の突合テスト: ${failures} 件の失敗`);
  process.exit(1);
}
