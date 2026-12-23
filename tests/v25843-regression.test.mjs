// v2.58.43 回帰テスト: GTFS ディスクキャッシュの期限切れ掃除（外部 API を叩かない）
// 実行: node tests/v25843-regression.test.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sweepExpiredDiskCache } from '../src/lib/gtfs.mjs';

let pass = 0, fail = 0;
const ok = (cond, label, detail) => {
  if (cond) { pass++; console.log(`  ✓ ${label}`); }
  else { fail++; console.log(`  ✗ ${label}${detail !== undefined ? ' — ' + JSON.stringify(detail) : ''}`); }
};

console.log('== v2.58.43 regression ==');

const TTL = 3600 * 1000;
const now = Date.now();
const oldT = now - 2 * TTL;
const freshT = now - 60 * 1000;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tokyo-gtfs-cache-'));
const put = (name, mtime, body = 'x') => {
  const p = path.join(dir, name);
  fs.writeFileSync(p, body);
  fs.utimesSync(p, new Date(mtime), new Date(mtime));
  return p;
};

try {
  const oldZip = put('old.zip', oldT);
  const freshZip = put('fresh.zip', freshT);
  const oldTmp = put('crash.zip.123.tmp', oldT);
  const freshTmp = put('inflight.zip.456.tmp', freshT);
  const oldOther = put('notes.txt', oldT);
  fs.mkdirSync(path.join(dir, 'sub.zip'), { recursive: true });
  fs.utimesSync(path.join(dir, 'sub.zip'), new Date(oldT), new Date(oldT));

  const removed = sweepExpiredDiskCache(dir, TTL, now);
  ok(removed === 2, 'S-1 期限切れの .zip と .tmp を 2 件削除する', removed);
  ok(!fs.existsSync(oldZip), 'S-2 期限切れ zip は削除される');
  ok(fs.existsSync(freshZip), 'S-3 TTL 内の zip は残る');
  ok(!fs.existsSync(oldTmp), 'S-4 期限切れの書きかけ .tmp は削除される');
  ok(fs.existsSync(freshTmp), 'S-5 TTL 内の .tmp は残る（書き込み中の別プロセスを消さない）');
  ok(fs.existsSync(oldOther), 'S-6 キャッシュ以外のファイルは触らない');
  ok(fs.existsSync(path.join(dir, 'sub.zip')), 'S-7 ディレクトリには触らない');

  const again = sweepExpiredDiskCache(dir, TTL, now);
  ok(again === 0, 'S-8 再実行は 0 件（冪等）', again);

  const missing = sweepExpiredDiskCache(path.join(dir, 'no-such-dir'), TTL, now);
  ok(missing === 0, 'S-9 存在しないディレクトリでも例外を投げず 0 を返す', missing);

  // TTL 直内でも境界ちょうどは FS の mtime 精度（秒・小数部）で older に丸まり得るため 1 秒マージンで確認する
  const edge = put('edge.zip', now - TTL + 1000);
  const removedEdge = sweepExpiredDiskCache(dir, TTL, now);
  ok(removedEdge === 0 && fs.existsSync(edge), 'S-10 TTL 直内（1 秒マージン）のファイルは削除しない', removedEdge);
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log(`== v2.58.43 regression: ${pass} pass / ${fail} fail ==`);
if (fail > 0) process.exit(1);
