/** Binary priority queue shared by the renderer and A*. */
export class MinHeap<T> {
  private readonly data: T[] = [];

  constructor(private readonly compare: (a: T, b: T) => number) {}

  push(value: T) {
    let i = this.data.length;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      const item = this.data[parent]!;
      if (this.compare(item, value) <= 0) break;
      this.data[i] = item;
      i = parent;
    }
    this.data[i] = value;
  }

  pop(): T | undefined {
    const first = this.data[0];
    const last = this.data.pop();
    if (!this.data.length) return first;
    let i = 0;
    while (2 * i + 1 < this.data.length) {
      let child = 2 * i + 1;
      if (child + 1 < this.data.length && this.compare(this.data[child + 1]!, this.data[child]!) < 0) child++;
      if (this.compare(last!, this.data[child]!) <= 0) break;
      this.data[i] = this.data[child]!;
      i = child;
    }
    this.data[i] = last!;
    return first;
  }
}
