// Linux imports iovec headers before transfer; the pointed data remains live.
export class VectorSnapshot {
  constructor() {this.entries = new Float64Array(2048); this.table = 0; this.count = 0; this.total = 0;}
  import(mem, table, count) {
    this.table = table; this.count = count; this.total = 0;
    for (let index = 0; index < count; index++) {
      const status = mem.vectorShape(table, index, count, mem.scratch);
      if (status < 0) return status;
      this.entries[index * 2] = mem.scratch[0]; this.entries[index * 2 + 1] = mem.scratch[1];
      this.total += mem.scratch[1];
      if (this.total > 2147479552) return -22;
    }
    return 0;
  }
  vectorShape(table, index, count, out) {
    if (table !== this.table || count !== this.count || index < 0 || index >= count) return -14;
    out[0] = this.entries[index * 2]; out[1] = this.entries[index * 2 + 1]; return 0;
  }
}
