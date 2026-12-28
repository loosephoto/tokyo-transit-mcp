# scripts/ ディレクトリガイド

`scripts/` 直下には、ビルド・CI・データ品質ゲート・辞書メンテナンス・ライブプローブで**現在参照されている**スクリプトだけを配置しています。

## 主要スクリプト

| スクリプト | 用途 | 実行コマンド |
| :--- | :--- | :--- |
| `check-syntax.mjs` | `src/`・`tests/`・主要スクリプトの構文チェック | `npm run build` |
| `run-offline-tests.mjs` | `tests/*.test.mjs` の並列実行ランナー（既定並列度: `min(CPU数, 6)`、`--concurrency=N` 対応） | `npm test` |
| `check-railway-integrity.mjs` | 路線別駅数と `src/data/expected-railway-counts.mjs` の整合チェック（CI ゲート） | `node scripts/check-railway-integrity.mjs` |
| `check-line-geometry.mjs` | 駅順の幾何整合チェック（CI ゲート） | `npm run check:geometry` |
| `check-ghost-transfer.mjs` | 同名別駅による幽霊乗換チェック（CI ゲート） | `node scripts/check-ghost-transfer.mjs` |
| `audit-same-name-stations.mjs` | 同名駅の監査（CI ゲート） | `npm run audit:samename` |
| `test-bus-routes-expansion.mjs` | バス路線拡張データの整合チェック（CI ゲート） | `node scripts/test-bus-routes-expansion.mjs` |
| `probe-all-lang.mjs` | ライブ API 向け日英中プローブ（ネットワーク必須） | `npm run test:probe` |

## `scripts/archive/`

`package.json`・`.github/workflows/ci.yml`・`tests/`・`src/`・`CLAUDE.md`・`.claude/` のいずれからも参照されていない単発調査・移行・履歴用スクリプトは `scripts/archive/` に退避しています。
必要に応じて `node scripts/archive/<name>.mjs` で参照できます（一部は当時の相対パス前提で書かれています）。
