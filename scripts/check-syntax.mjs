// src/ 配下の全 .mjs ファイルに対して node --check 構文検査を実行する
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = path.join(root, 'src');

function collectMjs(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collectMjs(full, out);
    else if (entry.isFile() && entry.name.endsWith('.mjs')) out.push(full);
  }
  return out;
}

const files = collectMjs(srcDir).sort();
let failures = 0;
for (const file of files) {
  try {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
  } catch (err) {
    failures++;
    console.error(`✗ ${path.relative(root, file)}`);
    if (err.stderr) console.error(String(err.stderr).trim());
  }
}

if (failures > 0) {
  console.error(`構文チェック失敗: ${failures}/${files.length} ファイル`);
  process.exit(1);
}
console.log(`✓ 構文チェック完了: ${files.length} ファイル OK`);
