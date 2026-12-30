// O Buffer da biblioteca, com a codificação base64url que ela não traz.
import { Buffer } from 'buffer/';
const from = Buffer.from, text = Buffer.prototype.toString;
Buffer.from = (v, e, n) => (e === 'base64url' ? from(String(v).replace(/-/g, '+').replace(/_/g, '/'), 'base64') : from(v, e, n));
Buffer.prototype.toString = function toString(e, a, b) { return e === 'base64url' ? text.call(this, 'base64', a, b).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') : text.call(this, e, a, b); };
export { Buffer };
