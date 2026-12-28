/**
 * 汎用二分最小ヒープ（MinHeap）
 *
 * ダイクストラ法などの優先度付きキューとして利用する。
 * push / pop とも O(log N)。
 * デフォルト比較関数は `{ cost }` の昇順。
 */
export class MinHeap {
  /**
   * @param {(a: any, b: any) => number} [compareFn]
   */
  constructor(compareFn = (a, b) => a.cost - b.cost) {
    this.compare = compareFn;
    this.heap = [];
  }

  /** @returns {number} 要素数 */
  size() {
    return this.heap.length;
  }

  /** @returns {number} 要素数（search-route.mjs 等の `.length` 参照互換） */
  get length() {
    return this.heap.length;
  }

  /** @param {any} item */
  push(item) {
    const h = this.heap;
    h.push(item);
    let i = h.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.compare(h[p], h[i]) <= 0) break;
      [h[p], h[i]] = [h[i], h[p]];
      i = p;
    }
  }

  /** @returns {any} 最小要素（空の場合は undefined） */
  pop() {
    const h = this.heap;
    if (!h.length) return undefined;
    const top = h[0];
    const last = h.pop();
    if (h.length) {
      h[0] = last;
      let i = 0;
      for (;;) {
        const l = i * 2 + 1;
        const r = l + 1;
        let m = i;
        if (l < h.length && this.compare(h[l], h[m]) < 0) m = l;
        if (r < h.length && this.compare(h[r], h[m]) < 0) m = r;
        if (m === i) break;
        [h[m], h[i]] = [h[i], h[m]];
        i = m;
      }
    }
    return top;
  }
}
