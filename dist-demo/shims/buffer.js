// Buffer mínimo (só o que o servidor usa) para rodar no navegador.
const enc = new TextEncoder(), dec = new TextDecoder();
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
export class Buffer extends Uint8Array {
  static from(v, encoding) {
    if (typeof v === 'string') {
      if (encoding === 'base64url' || encoding === 'base64') {
        const s = v.replace(/-/g, '+').replace(/_/g, '/');
        const bin = atob(s + '==='.slice((s.length + 3) % 4));
        return new Buffer(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
      }
      if (encoding === 'hex') return new Buffer(Uint8Array.from(v.match(/../g) || [], (h) => parseInt(h, 16)));
      return new Buffer(enc.encode(v));
    }
    return new Buffer(Uint8Array.from(v));
  }
  static alloc(n) { return new Buffer(n); }
  static concat(list) {
    const out = new Buffer(list.reduce((s, x) => s + x.length, 0));
    let o = 0;
    for (const x of list) { out.set(x, o); o += x.length; }
    return out;
  }
  static isBuffer(x) { return x instanceof Uint8Array; }
  toString(encoding = 'utf8') {
    if (encoding === 'hex') return [...this].map((b) => b.toString(16).padStart(2, '0')).join('');
    if (encoding === 'base64' || encoding === 'base64url') {
      let s = '';
      for (let i = 0; i < this.length; i += 3) {
        const n = (this[i] << 16) | ((this[i + 1] ?? 0) << 8) | (this[i + 2] ?? 0);
        s += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + (i + 1 < this.length ? B64[(n >> 6) & 63] : '=') + (i + 2 < this.length ? B64[n & 63] : '=');
      }
      return encoding === 'base64url' ? s.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') : s;
    }
    return dec.decode(this);
  }
  writeBigUInt64BE(v, off = 0) { new DataView(this.buffer, this.byteOffset).setBigUint64(off, BigInt(v)); return off + 8; }
}
