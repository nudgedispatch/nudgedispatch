var __defProp = Object.defineProperty;
var __name = (target, value) => __defProp(target, "name", { value, configurable: true });

// node_modules/@noble/hashes/utils.js
function isBytes(a) {
  return a instanceof Uint8Array || ArrayBuffer.isView(a) && a.constructor.name === "Uint8Array" && "BYTES_PER_ELEMENT" in a && a.BYTES_PER_ELEMENT === 1;
}
__name(isBytes, "isBytes");
var atitle = /* @__PURE__ */ __name((title) => title ? `"${title}" ` : "", "atitle");
function anumber(n, title = "") {
  if (typeof n !== "number")
    throw new TypeError(atitle(title) + "expected number, got " + typeof n);
  if (!Number.isSafeInteger(n) || n < 0)
    throw new RangeError(atitle(title) + "expected integer >= 0, got " + n);
  return n;
}
__name(anumber, "anumber");
function abytes(value, length, title = "") {
  if (isBytes(value) && (length === void 0 || value.length === length))
    return value;
  if (length !== void 0)
    anumber(length, "length");
  const bytes = isBytes(value);
  const ofLen = length !== void 0 ? ` of length ${length}` : "";
  const got = bytes ? `length=${value.length}` : `type=${typeof value}`;
  const message = atitle(title) + "expected Uint8Array" + ofLen + ", got " + got;
  if (!bytes)
    throw new TypeError(message);
  throw new RangeError(message);
}
__name(abytes, "abytes");
function ahash(h) {
  if (typeof h !== "function" || typeof h.create !== "function")
    throw new TypeError("expected hash wrapped by utils.createHasher");
  anumber(h.outputLen);
  anumber(h.blockLen);
  if (h.outputLen < 1 || h.blockLen < 1)
    throw new Error("hash blockLen / outputLen must be >= 1");
}
__name(ahash, "ahash");
var aobject = /* @__PURE__ */ __name((value, label) => {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError((label === "object" ? "" : `"${label}" `) + "expected object, got type=" + typeof value);
}, "aobject");
var aopts = /* @__PURE__ */ __name((value, label) => {
  aobject(value, label);
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null)
    throw new TypeError(`"${label}" expected plain object`);
  if (Object.hasOwn(value, "__proto__"))
    throw new TypeError(`"${label}.__proto__" is not allowed`);
}, "aopts");
function aexists(instance, checkFinished = true) {
  if (instance.destroyed)
    throw new Error("hash was destroyed");
  if (checkFinished && instance.finished)
    throw new Error("digest() was already called");
}
__name(aexists, "aexists");
function aoutput(out, instance) {
  abytes(out, void 0, "output");
  const min = instance.outputLen;
  if (!(out.length >= min)) {
    throw new RangeError('"output" expected length >= ' + min);
  }
}
__name(aoutput, "aoutput");
function clean(...arrays) {
  for (let i = 0; i < arrays.length; i++) {
    arrays[i].fill(0);
  }
}
__name(clean, "clean");
function createView(arr) {
  return new DataView(arr.buffer, arr.byteOffset, arr.byteLength);
}
__name(createView, "createView");
function rotr(word, shift) {
  return word << 32 - shift | word >>> shift;
}
__name(rotr, "rotr");
function utf8ToBytes(str2) {
  if (typeof str2 !== "string")
    throw new TypeError("string expected");
  const encoded = new TextEncoder().encode(str2);
  try {
    return new Uint8Array(encoded);
  } finally {
    clean(encoded);
  }
}
__name(utf8ToBytes, "utf8ToBytes");
function kdfInputToBytes(data, errorTitle = "") {
  if (typeof data === "string")
    return utf8ToBytes(data);
  return abytes(data, void 0, errorTitle);
}
__name(kdfInputToBytes, "kdfInputToBytes");
function checkOpts(defaults, opts, title = "opts") {
  aopts(defaults, "defaults");
  if (opts !== void 0)
    aopts(opts, title);
  const merged = Object.assign(/* @__PURE__ */ Object.create(null), defaults, opts);
  return merged;
}
__name(checkOpts, "checkOpts");
function createHasher(hashCons, info = {}) {
  if (typeof hashCons !== "function")
    throw new TypeError('"hashCons" expected function, got type=' + typeof hashCons);
  info = checkOpts({}, info, "info");
  const hashC = /* @__PURE__ */ __name((msg, opts) => hashCons(opts).update(msg).digest(), "hashC");
  const tmp = hashCons(void 0);
  hashC.outputLen = tmp.outputLen;
  hashC.blockLen = tmp.blockLen;
  hashC.canXOF = tmp.canXOF;
  hashC.create = (opts) => hashCons(opts);
  Object.assign(hashC, info);
  return Object.freeze(hashC);
}
__name(createHasher, "createHasher");
var oidNist = /* @__PURE__ */ __name((suffix) => ({
  // Current NIST hashAlgs suffixes used here fit in one DER subidentifier octet.
  // Larger suffix values would need base-128 OID encoding and a different length byte.
  oid: Uint8Array.from([6, 9, 96, 134, 72, 1, 101, 3, 4, 2, suffix])
}), "oidNist");

// node_modules/@noble/hashes/hmac.js
var _HMAC = class {
  static {
    __name(this, "_HMAC");
  }
  oHash;
  iHash;
  blockLen;
  outputLen;
  canXOF = false;
  finished = false;
  destroyed = false;
  constructor(hash, key) {
    ahash(hash);
    abytes(key, void 0, "key");
    this.iHash = hash.create();
    if (typeof this.iHash.update !== "function")
      throw new Error("expected Hash instance");
    this.blockLen = this.iHash.blockLen;
    this.outputLen = this.iHash.outputLen;
    const blockLen = this.blockLen;
    const pad = new Uint8Array(blockLen);
    pad.set(key.length > blockLen ? hash.create().update(key).digest() : key);
    for (let i = 0; i < pad.length; i++)
      pad[i] ^= 54;
    this.iHash.update(pad);
    this.oHash = hash.create();
    for (let i = 0; i < pad.length; i++)
      pad[i] ^= 54 ^ 92;
    this.oHash.update(pad);
    clean(pad);
  }
  update(buf) {
    aexists(this);
    this.iHash.update(buf);
    return this;
  }
  digestInto(out) {
    aexists(this);
    aoutput(out, this);
    this.finished = true;
    const buf = out.subarray(0, this.outputLen);
    this.iHash.digestInto(buf);
    this.oHash.update(buf);
    this.oHash.digestInto(buf);
    this.destroy();
  }
  digest() {
    const out = new Uint8Array(this.oHash.outputLen);
    this.digestInto(out);
    return out;
  }
  _cloneInto(to) {
    to ||= Object.create(Object.getPrototypeOf(this), {});
    const { oHash, iHash, finished, destroyed, blockLen, outputLen, canXOF } = this;
    to = to;
    to.finished = finished;
    to.destroyed = destroyed;
    to.blockLen = blockLen;
    to.outputLen = outputLen;
    to.canXOF = canXOF;
    to.oHash = oHash._cloneInto(to.oHash);
    to.iHash = iHash._cloneInto(to.iHash);
    return to;
  }
  clone() {
    return this._cloneInto();
  }
  destroy() {
    this.destroyed = true;
    this.oHash.destroy();
    this.iHash.destroy();
  }
};
var hmac = /* @__PURE__ */ (() => {
  const hmac_ = /* @__PURE__ */ __name(((hash, key, message) => new _HMAC(hash, key).update(message).digest()), "hmac_");
  hmac_.create = (hash, key) => new _HMAC(hash, key);
  return hmac_;
})();

// node_modules/@noble/hashes/pbkdf2.js
function pbkdf2Init(hash, _password, _salt, _opts) {
  ahash(hash);
  const opts = checkOpts({ dkLen: 32, asyncTick: 10 }, _opts);
  const { c, dkLen, asyncTick } = opts;
  anumber(c, "c");
  anumber(dkLen, "dkLen");
  anumber(asyncTick, "asyncTick");
  if (c < 1)
    throw new Error('"c" (iterations) must be >= 1');
  if (dkLen < 1)
    throw new Error('"dkLen" must be >= 1');
  if (dkLen > (2 ** 32 - 1) * hash.outputLen)
    throw new Error("derived key too long");
  const p = kdfInputToBytes(_password, "password");
  try {
    const s = kdfInputToBytes(_salt, "salt");
    try {
      const DK = new Uint8Array(dkLen);
      const { iHash, oHash, outputLen } = hmac.create(hash, p);
      const u = new Uint8Array(outputLen);
      const eng = pbkdf2Engine(iHash, oHash, s, u);
      return { c, dkLen, asyncTick, DK, outputLen, eng };
    } finally {
      if (typeof _salt === "string")
        clean(s);
    }
  } finally {
    if (typeof _password === "string")
      clean(p);
  }
}
__name(pbkdf2Init, "pbkdf2Init");
function pbkdf2Engine(iHash, oHash, salt, u) {
  const counter = new Uint8Array(4);
  const view = createView(counter);
  const salted = iHash._cloneInto().update(salt);
  const work = oHash._cloneInto();
  const iClone = iHash._cloneInto;
  const oClone = oHash._cloneInto;
  return {
    u1: /* @__PURE__ */ __name((ti, Ti) => {
      view.setInt32(0, ti, false);
      salted._cloneInto(work).update(counter).digestInto(u);
      oHash._cloneInto(work).update(u).digestInto(u);
      Ti.set(u.subarray(0, Ti.length));
    }, "u1"),
    // Whole `F` inner loop for the sync variant: one optimized function owns the hot loop.
    rounds: /* @__PURE__ */ __name((c, Ti) => {
      for (let ui = 1; ui < c; ui++) {
        iClone.call(iHash, work).update(u).digestInto(u);
        oClone.call(oHash, work).update(u).digestInto(u);
        for (let i = 0; i < Ti.length; i++)
          Ti[i] ^= u[i];
      }
    }, "rounds"),
    output: /* @__PURE__ */ __name((DK) => {
      iHash.destroy();
      oHash.destroy();
      salted.destroy();
      work.destroy();
      clean(u);
      return DK;
    }, "output")
  };
}
__name(pbkdf2Engine, "pbkdf2Engine");
function pbkdf2(hash, password, salt, opts) {
  const { c, dkLen, DK, outputLen, eng } = pbkdf2Init(hash, password, salt, opts);
  for (let ti = 1, pos = 0; pos < dkLen; ti++, pos += outputLen) {
    const Ti = DK.subarray(pos, pos + outputLen);
    eng.u1(ti, Ti);
    eng.rounds(c, Ti);
  }
  return eng.output(DK);
}
__name(pbkdf2, "pbkdf2");

// node_modules/@noble/hashes/_u64.js
var fromNumH = /* @__PURE__ */ __name((n) => n / 2 ** 32 | 0, "fromNumH");
var fromNumL = /* @__PURE__ */ __name((n) => n >>> 0, "fromNumL");
function setU64FromNum(view, byteOffset, n, isLE) {
  const h = fromNumH(n);
  const l = fromNumL(n);
  view.setUint32(byteOffset, isLE ? l : h, isLE);
  view.setUint32(byteOffset + 4, isLE ? h : l, isLE);
}
__name(setU64FromNum, "setU64FromNum");

// node_modules/@noble/hashes/_md.js
function Chi(a, b, c) {
  return a & b ^ ~a & c;
}
__name(Chi, "Chi");
function Maj(a, b, c) {
  return a & b ^ a & c ^ b & c;
}
__name(Maj, "Maj");
var HashMD = class {
  static {
    __name(this, "HashMD");
  }
  blockLen;
  outputLen;
  canXOF = false;
  padOffset;
  isLE;
  // For partial updates less than block size
  buffer;
  view;
  finished = false;
  length = 0;
  pos = 0;
  destroyed = false;
  constructor(blockLen, outputLen, padOffset, isLE) {
    this.blockLen = blockLen;
    this.outputLen = outputLen;
    this.padOffset = padOffset;
    this.isLE = isLE;
    this.buffer = new Uint8Array(blockLen);
    this.view = createView(this.buffer);
  }
  update(data) {
    aexists(this);
    abytes(data);
    const { view, buffer, blockLen } = this;
    const len = data.length;
    let processed = false;
    for (let pos = 0; pos < len; ) {
      const take = Math.min(blockLen - this.pos, len - pos);
      if (take === blockLen) {
        const dataView = createView(data);
        for (; blockLen <= len - pos; pos += blockLen)
          this.process(dataView, pos);
        processed = true;
        continue;
      }
      buffer.set(pos === 0 && take === len ? data : data.subarray(pos, pos + take), this.pos);
      this.pos += take;
      pos += take;
      if (this.pos === blockLen) {
        this.process(view, 0);
        this.pos = 0;
        processed = true;
      }
    }
    this.length += data.length;
    if (processed)
      this.roundClean();
    return this;
  }
  digestInto(out) {
    aexists(this);
    aoutput(out, this);
    this.finished = true;
    const { buffer, view, blockLen, isLE } = this;
    let { pos } = this;
    buffer[pos++] = 128;
    buffer.fill(0, pos);
    if (this.padOffset > blockLen - pos) {
      this.process(view, 0);
      buffer.fill(0);
    }
    setU64FromNum(view, blockLen - 8, this.length * 8, isLE);
    this.process(view, 0);
    this.roundClean();
    const oview = out === buffer ? view : createView(out);
    const len = this.outputLen;
    const outLen = len / 4;
    const state = this.get();
    if (len % 4 || outLen > state.length)
      throw new Error("invalid outputLen");
    for (let i = 0; i < outLen; i++)
      oview.setUint32(4 * i, state[i], isLE);
  }
  digest() {
    const { buffer, outputLen } = this;
    this.digestInto(buffer);
    const res = buffer.slice(0, outputLen);
    this.destroy();
    return res;
  }
  _cloneIntoMeta(to) {
    const { buffer, length, finished, destroyed, pos } = this;
    to.destroyed = destroyed;
    to.finished = finished;
    to.length = length;
    to.pos = pos;
    if (pos)
      to.buffer.set(buffer);
    return to;
  }
  clone() {
    return this._cloneInto();
  }
};
var SHA256_IV = /* @__PURE__ */ Uint32Array.from([
  1779033703,
  3144134277,
  1013904242,
  2773480762,
  1359893119,
  2600822924,
  528734635,
  1541459225
]);

// node_modules/@noble/hashes/sha2.js
var SHA256_K = /* @__PURE__ */ Uint32Array.from([
  1116352408,
  1899447441,
  3049323471,
  3921009573,
  961987163,
  1508970993,
  2453635748,
  2870763221,
  3624381080,
  310598401,
  607225278,
  1426881987,
  1925078388,
  2162078206,
  2614888103,
  3248222580,
  3835390401,
  4022224774,
  264347078,
  604807628,
  770255983,
  1249150122,
  1555081692,
  1996064986,
  2554220882,
  2821834349,
  2952996808,
  3210313671,
  3336571891,
  3584528711,
  113926993,
  338241895,
  666307205,
  773529912,
  1294757372,
  1396182291,
  1695183700,
  1986661051,
  2177026350,
  2456956037,
  2730485921,
  2820302411,
  3259730800,
  3345764771,
  3516065817,
  3600352804,
  4094571909,
  275423344,
  430227734,
  506948616,
  659060556,
  883997877,
  958139571,
  1322822218,
  1537002063,
  1747873779,
  1955562222,
  2024104815,
  2227730452,
  2361852424,
  2428436474,
  2756734187,
  3204031479,
  3329325298
]);
var SHA256_W = /* @__PURE__ */ new Uint32Array(64);
var SHA2_32B = class extends HashMD {
  static {
    __name(this, "SHA2_32B");
  }
  // We cannot use array here since array allows indexing by variable
  // which means optimizer/compiler cannot use registers.
  // Numeric initializers matter: starting the fields as `undefined` changes
  // V8's field representation and makes sha256 3x slower (measured).
  A = 0;
  B = 0;
  C = 0;
  D = 0;
  E = 0;
  F = 0;
  G = 0;
  H = 0;
  constructor(outputLen, IV) {
    super(64, outputLen, 8, false);
    this.A = IV[0] | 0;
    this.B = IV[1] | 0;
    this.C = IV[2] | 0;
    this.D = IV[3] | 0;
    this.E = IV[4] | 0;
    this.F = IV[5] | 0;
    this.G = IV[6] | 0;
    this.H = IV[7] | 0;
  }
  get() {
    const { A, B, C, D, E, F, G, H } = this;
    return [A, B, C, D, E, F, G, H];
  }
  // prettier-ignore
  set(A, B, C, D, E, F, G, H) {
    this.A = A | 0;
    this.B = B | 0;
    this.C = C | 0;
    this.D = D | 0;
    this.E = E | 0;
    this.F = F | 0;
    this.G = G | 0;
    this.H = H | 0;
  }
  _cloneInto(to) {
    (to ||= new this.constructor()).set(...this.get());
    return this._cloneIntoMeta(to);
  }
  process(view, offset) {
    for (let i = 0; i < 16; i++, offset += 4)
      SHA256_W[i] = view.getUint32(offset, false);
    for (let i = 16; i < 64; i++) {
      const W15 = SHA256_W[i - 15];
      const W2 = SHA256_W[i - 2];
      const s0 = rotr(W15, 7) ^ rotr(W15, 18) ^ W15 >>> 3;
      const s1 = rotr(W2, 17) ^ rotr(W2, 19) ^ W2 >>> 10;
      SHA256_W[i] = s1 + SHA256_W[i - 7] + s0 + SHA256_W[i - 16] | 0;
    }
    let { A, B, C, D, E, F, G, H } = this;
    for (let i = 0; i < 64; i++) {
      const sigma1 = rotr(E, 6) ^ rotr(E, 11) ^ rotr(E, 25);
      const T1 = H + sigma1 + Chi(E, F, G) + SHA256_K[i] + SHA256_W[i] | 0;
      const sigma0 = rotr(A, 2) ^ rotr(A, 13) ^ rotr(A, 22);
      const T2 = sigma0 + Maj(A, B, C) | 0;
      H = G;
      G = F;
      F = E;
      E = D + T1 | 0;
      D = C;
      C = B;
      B = A;
      A = T1 + T2 | 0;
    }
    A = A + this.A | 0;
    B = B + this.B | 0;
    C = C + this.C | 0;
    D = D + this.D | 0;
    E = E + this.E | 0;
    F = F + this.F | 0;
    G = G + this.G | 0;
    H = H + this.H | 0;
    this.set(A, B, C, D, E, F, G, H);
  }
  roundClean() {
    clean(SHA256_W);
  }
  destroy() {
    this.destroyed = true;
    this.set(0, 0, 0, 0, 0, 0, 0, 0);
    clean(this.buffer);
  }
};
var _SHA256 = class extends SHA2_32B {
  static {
    __name(this, "_SHA256");
  }
  constructor() {
    super(32, SHA256_IV);
  }
};
var sha256 = /* @__PURE__ */ createHasher(
  () => new _SHA256(),
  /* @__PURE__ */ oidNist(1)
);

// src/util.ts
function json(data, status = 200, extra) {
  const headers = new Headers(extra);
  headers.set("content-type", "application/json; charset=utf-8");
  headers.set("cache-control", "no-store");
  headers.set("x-content-type-options", "nosniff");
  return new Response(JSON.stringify(data), { status, headers });
}
__name(json, "json");
function fail(status, error) {
  return json({ ok: false, error }, status);
}
__name(fail, "fail");
function isResponse(v) {
  return v instanceof Response;
}
__name(isResponse, "isResponse");
async function readJson(request) {
  const type = request.headers.get("content-type") || "";
  if (!type.toLowerCase().includes("application/json")) return fail(415, "Expected JSON.");
  const len = Number(request.headers.get("content-length") || "0");
  if (Number.isFinite(len) && len > 25e4) return fail(413, "That upload is too large.");
  const text = await request.text();
  if (text.length > 25e4) return fail(413, "That upload is too large.");
  try {
    const value = JSON.parse(text);
    if (!value || typeof value !== "object" || Array.isArray(value)) return fail(400, "Expected an object.");
    return value;
  } catch {
    return fail(400, "Expected JSON.");
  }
}
__name(readJson, "readJson");
// Like readJson, but a request with no body at all is an empty object (older callers post nothing).
async function readOptionalJson(request) {
  const type = request.headers.get("content-type") || "";
  const len = request.headers.get("content-length");
  if (!type && (len === null || len === "0")) return {};
  return readJson(request);
}
__name(readOptionalJson, "readOptionalJson");
function str(v, max) {
  if (typeof v !== "string") return "";
  return v.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, max);
}
__name(str, "str");
function normEmail(v) {
  const email = str(v, 120).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return "";
  return email;
}
__name(normEmail, "normEmail");
function todayIso(now = /* @__PURE__ */ new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(now);
  return parts;
}
__name(todayIso, "todayIso");
function money(cents) {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  return sign + "$" + (abs / 100).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}
__name(money, "money");
function parseFare(v) {
  if (typeof v === "number" && Number.isFinite(v)) {
    if (v < 0 || v > 1e5) return null;
    return Math.round(v * 100);
  }
  if (typeof v !== "string") return null;
  const t = v.trim().replace(/^\$/, "").replace(/,/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return null;
  const n = Number(t);
  if (n > 1e5) return null;
  return Math.round(n * 100);
}
__name(parseFare, "parseFare");
// Tip and driver-only notes on a ride (migration 0026). Returns { tip?, notes?, error? }; a key is left out when the request did not send it.
// Tip: dollars, $0 to $1,000. Driver notes: plain text up to 1,000 characters, shown to the office and the driver only.
function readLifecycleExtras(body) {
  const out = {};
  if (body.tip !== void 0 && body.tip !== null) {
    const tip = body.tip === "" ? 0 : parseFare(typeof body.tip === "number" ? body.tip : String(body.tip));
    if (tip === null || tip > 1e5) return { error: "Enter the tip in dollars, such as 10 or 12.50." };
    out.tip = tip;
  }
  if (body.driverNotes !== void 0 && body.driverNotes !== null) {
    if (typeof body.driverNotes !== "string") return { error: "Driver notes must be text." };
    out.notes = body.driverNotes.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim();
    if (out.notes.length > 1e3) return { error: "Driver notes can be up to 1,000 characters." };
  }
  return out;
}
__name(readLifecycleExtras, "readLifecycleExtras");
function validDate(v) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const [y, m, d] = v.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}
__name(validDate, "validDate");
function validTime(v) {
  const match = /^(\d{2}):(\d{2})$/.exec(v);
  if (!match) return false;
  const h = Number(match[1]);
  const min = Number(match[2]);
  return h >= 0 && h <= 23 && min >= 0 && min <= 59;
}
__name(validTime, "validTime");
function readCookie(header, name) {
  if (!header) return "";
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return "";
}
__name(readCookie, "readCookie");
function longDate(iso) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) return iso;
  const dt = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  const dow = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][dt.getUTCDay()];
  const mon = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][Number(match[2]) - 1];
  return `${dow}, ${mon} ${Number(match[3])}, ${match[1]}`;
}
__name(longDate, "longDate");
function time12(t) {
  const match = /^(\d{2}):(\d{2})$/.exec(t);
  if (!match) return t;
  let h = Number(match[1]);
  const ap = h >= 12 ? "PM" : "AM";
  h = h % 12 || 12;
  return `${h}:${match[2]} ${ap}`;
}
__name(time12, "time12");

// src/auth.ts
var PASSWORD_KDF = "pbkdf2-sha256";
var PASSWORD_ITERATIONS = 1e5;
var WORKERS_PBKDF2_CALL_LIMIT = 1e5;
var SESSION_MS = 14 * 24 * 60 * 60 * 1e3;
var INVITE_MS = 72 * 60 * 60 * 1e3;
var LOCK_WINDOW_MS = 15 * 60 * 1e3;
var LOCK_MAX = 8;
var DUMMY_SALT = new Uint8Array(new ArrayBuffer(16));
function inviteTtl() {
  return INVITE_MS;
}
__name(inviteTtl, "inviteTtl");
function bytesToB64(bytes) {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}
__name(bytesToB64, "bytesToB64");
function b64ToBytes(value) {
  const bin = atob(value);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
__name(b64ToBytes, "b64ToBytes");
function randomToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return bytesToB64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
__name(randomToken, "randomToken");
async function sha256Hex(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
__name(sha256Hex, "sha256Hex");
async function safeEqual(a, b) {
  const enc = new TextEncoder();
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(a)),
    crypto.subtle.digest("SHA-256", enc.encode(b))
  ]);
  return crypto.subtle.timingSafeEqual(new Uint8Array(ha), new Uint8Array(hb));
}
__name(safeEqual, "safeEqual");
async function hashPassword(password, salt = crypto.getRandomValues(new Uint8Array(16)), iterations = PASSWORD_ITERATIONS) {
  const bits = iterations > WORKERS_PBKDF2_CALL_LIMIT ? pbkdf2(sha256, new TextEncoder().encode(password), salt, { c: iterations, dkLen: 32 }) : new Uint8Array(await deriveBits(password, salt, iterations));
  return { salt: bytesToB64(salt), hash: bytesToB64(bits), iterations, kdf: PASSWORD_KDF };
}
__name(hashPassword, "hashPassword");
async function deriveBits(password, salt, iterations) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  return crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, 256);
}
__name(deriveBits, "deriveBits");
async function verifyPassword(password, saltB64, hashB64, iterations) {
  const next = await hashPassword(password, b64ToBytes(saltB64), iterations);
  return safeEqual(next.hash, hashB64);
}
__name(verifyPassword, "verifyPassword");
async function dummyVerify(password) {
  const hashed = await hashPassword(password, DUMMY_SALT);
  await safeEqual(hashed.hash, "not-a-real-password-hash");
}
__name(dummyVerify, "dummyVerify");
function passwordProblem(password, email) {
  if (typeof password !== "string" || password.length < 12 || password.length > 200) {
    return "Use a password between 12 and 200 characters.";
  }
  if (password.toLowerCase() === email.toLowerCase()) return "Use a password that is not your email.";
  return "";
}
__name(passwordProblem, "passwordProblem");
function sessionCookie(token, request, maxAge) {
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  return `nudge_session=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}
__name(sessionCookie, "sessionCookie");
function clearCookie(request) {
  return sessionCookie("", request, 0);
}
__name(clearCookie, "clearCookie");
function profileFromRow(userId, row, env) {
  if (row.platform_admin === 1 && isListedPlatformAdmin(env, row.email)) {
    return {
      userId,
      email: row.email,
      companyId: "",
      companyName: "",
      role: "platform_admin",
      accountKind: "",
      platformAdmin: true,
      conciergeAdmin: true,
      suspended: false
    };
  }
  if (!row.company_id || !row.company_name) return null;
  return {
    userId,
    email: row.email,
    companyId: row.company_id,
    companyName: row.company_name,
    role: row.member_role === "driver" ? "driver" : "owner",
    accountKind: row.company_kind === "fleet" ? "fleet" : "individual",
    platformAdmin: false,
    conciergeAdmin: row.member_role !== "driver" && isListedPlatformAdmin(env, row.email),
    suspended: row.company_status !== "active"
  };
}
__name(profileFromRow, "profileFromRow");
async function accountProfile(env, userId) {
  const row = await env.DB.prepare(
    `SELECT u.email, u.company_id, u.platform_admin, c.name AS company_name, c.kind AS company_kind,
            c.status AS company_status, m.role AS member_role, d.deleted_at AS driver_deleted_at
     FROM users u
     LEFT JOIN companies c ON c.id = u.company_id
     LEFT JOIN memberships m ON m.user_id = u.id AND m.company_id = u.company_id
     LEFT JOIN drivers d ON d.user_id = u.id AND d.company_id = u.company_id
     WHERE u.id = ?`
  ).bind(userId).first();
  if (!row || row.driver_deleted_at) return null;
  return profileFromRow(userId, row, env);
}
__name(accountProfile, "accountProfile");
// Free account switch (migration 0024). Until that column exists every company reads as not exempt and nothing changes.
var exemptColumnState = { ok: false, checkedAt: 0 };
async function hasExemptColumn(env) {
  if (exemptColumnState.ok) return true;
  const now = Date.now();
  if (exemptColumnState.checkedAt && now - exemptColumnState.checkedAt < 30000) return false;
  exemptColumnState.checkedAt = now;
  try {
    await env.DB.prepare("SELECT billing_exempt, billing_exempt_at FROM companies LIMIT 1").first();
    exemptColumnState.ok = true;
    return true;
  } catch (error) {
    if (!String(error && error.message).includes("billing_exempt")) throw error;
    return false;
  }
}
__name(hasExemptColumn, "hasExemptColumn");
// ", c.billing_exempt, c.billing_exempt_at" when the column exists, else "". alias "" for unaliased queries.
async function exemptCols(env, alias = "c.") {
  return (await hasExemptColumn(env)) ? `, ${alias}billing_exempt, ${alias}billing_exempt_at` : "";
}
__name(exemptCols, "exemptCols");
// Ride lifecycle columns (migration 0026: tip, driver-only notes, stage times for round-trip return stages).
// Until that migration is applied the Worker reads and writes rides exactly as before: no tip, no driver notes,
// no return stages. The check is cached once it passes and retried every 30 seconds while it fails.
var rideColsState = { ok: false, checkedAt: 0 };
async function hasRideLifecycleCols(env) {
  if (rideColsState.ok) return true;
  const now = Date.now();
  if (rideColsState.checkedAt && now - rideColsState.checkedAt < 30000) return false;
  rideColsState.checkedAt = now;
  try {
    await env.DB.prepare("SELECT tip_cents, driver_notes, stage_times_json FROM rides LIMIT 1").first();
    rideColsState.ok = true;
    return true;
  } catch (error) {
    if (!/tip_cents|driver_notes|stage_times_json/.test(String(error && error.message))) throw error;
    return false;
  }
}
__name(hasRideLifecycleCols, "hasRideLifecycleCols");
const NEEDS_DB_UPDATE = "This needs a database update first. Ask support to apply the latest update, then try again.";
async function currentUser(request, env) {
  const token = readCookie(request.headers.get("cookie"), "nudge_session");
  if (!token) return null;
  const tokenHash = await sha256Hex(token);
  const exemptSel = await exemptCols(env);
  const row = await env.DB.prepare(
    `SELECT s.id AS session_id, s.csrf_token, s.expires_at, u.id AS user_id, u.email,
            u.company_id, u.platform_admin, c.name AS company_name, c.kind AS company_kind,
            c.status AS company_status, m.role AS member_role, d.deleted_at AS driver_deleted_at, c.stripe_customer_id, c.stripe_subscription_id, c.billing_status, c.billing_past_due_at, c.billing_paid_through, c.billing_last_paid_at, c.billing_event_at, c.billing_updated_at${exemptSel}
     FROM sessions s
     JOIN users u ON u.id = s.user_id
     LEFT JOIN companies c ON c.id = u.company_id
     LEFT JOIN memberships m ON m.user_id = u.id AND m.company_id = u.company_id
     LEFT JOIN drivers d ON d.user_id = u.id AND d.company_id = u.company_id
     WHERE s.token_hash = ?`
  ).bind(tokenHash).first();
  if (!row) return null;
  if (row.expires_at < Date.now() || row.driver_deleted_at) {
    await env.DB.prepare("DELETE FROM sessions WHERE id = ?").bind(row.session_id).run();
    return null;
  }
  const profile = profileFromRow(row.user_id, row, env);
  if (!profile || profile.suspended) return null;
  return {
    sessionId: row.session_id,
    csrf: row.csrf_token,
    userId: profile.userId,
    email: profile.email,
    companyId: profile.companyId,
    companyName: profile.companyName,
    role: profile.role,
    accountKind: profile.accountKind,
    platformAdmin: profile.platformAdmin,
    conciergeAdmin: profile.conciergeAdmin === true,
    // Billing access for the company (never applies to the platform admin, who has no company).
    access: profile.platformAdmin ? billingAccess(null) : withCustomer(billingAccess(row, Date.now()), row)
  };
}
__name(currentUser, "currentUser");
async function companyAccess(env, profile) {
  if (!profile || profile.platformAdmin || !profile.companyId) return billingAccess(null);
  const row = await env.DB.prepare(`SELECT c.stripe_customer_id, c.stripe_subscription_id, c.billing_status, c.billing_past_due_at, c.billing_paid_through, c.billing_last_paid_at, c.billing_event_at, c.billing_updated_at${await exemptCols(env)} FROM companies c WHERE c.id = ?`).bind(profile.companyId).first();
  return withCustomer(billingAccess(row, Date.now()), row);
}
__name(companyAccess, "companyAccess");
function withCustomer(access, row) {
  return { ...access, hasCustomer: !!(row && row.stripe_customer_id) };
}
__name(withCustomer, "withCustomer");
async function requireUser(request, env) {
  const user = await currentUser(request, env);
  if (!user) return fail(401, "Sign in required.");
  return user;
}
__name(requireUser, "requireUser");
async function requireCsrf(request, user) {
  const sent = request.headers.get("x-csrf-token") || "";
  if (!sent || !await safeEqual(sent, user.csrf)) return fail(403, "The form expired. Reload and try again.");
  return null;
}
__name(requireCsrf, "requireCsrf");
async function requireAdmin(request, env) {
  const configured = env.ADMIN_TOKEN || "";
  const header = request.headers.get("authorization") || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!configured || !token || !await safeEqual(token, configured)) return fail(404, "Not found.");
  return null;
}
__name(requireAdmin, "requireAdmin");
async function loginLocked(env, email) {
  const row = await env.DB.prepare("SELECT failures, window_started FROM login_attempts WHERE email = ?").bind(email).first();
  if (!row) return false;
  if (Date.now() - row.window_started > LOCK_WINDOW_MS) return false;
  return row.failures >= LOCK_MAX;
}
__name(loginLocked, "loginLocked");
async function noteFailure(env, email) {
  const now = Date.now();
  const row = await env.DB.prepare("SELECT failures, window_started FROM login_attempts WHERE email = ?").bind(email).first();
  if (!row || now - row.window_started > LOCK_WINDOW_MS) {
    await env.DB.prepare(
      `INSERT INTO login_attempts (email, failures, window_started) VALUES (?, 1, ?)
       ON CONFLICT(email) DO UPDATE SET failures = 1, window_started = excluded.window_started`
    ).bind(email, now).run();
    return;
  }
  await env.DB.prepare("UPDATE login_attempts SET failures = failures + 1 WHERE email = ?").bind(email).run();
}
__name(noteFailure, "noteFailure");
async function clearFailures(env, email) {
  await env.DB.prepare("DELETE FROM login_attempts WHERE email = ?").bind(email).run();
}
__name(clearFailures, "clearFailures");
async function checkPassword(env, email, password) {
  if (isRosterEmail(email)) {
    await dummyVerify(password);
    return null;
  }
  const user = await env.DB.prepare(
    "SELECT id, company_id, password_hash, password_salt, password_iterations, password_kdf FROM users WHERE email = ?"
  ).bind(email).first();
  if (!user) {
    await dummyVerify(password);
    return null;
  }
  if (user.password_kdf !== PASSWORD_KDF) {
    await dummyVerify(password);
    return null;
  }
  const iterations = user.password_iterations || 1e5;
  const ok = await verifyPassword(password, user.password_salt, user.password_hash, iterations);
  if (!ok) return null;
  if (iterations < PASSWORD_ITERATIONS) {
    const hashed = await hashPassword(password);
    await env.DB.prepare(
      "UPDATE users SET password_hash = ?, password_salt = ?, password_iterations = ?, password_kdf = ? WHERE id = ?"
    ).bind(hashed.hash, hashed.salt, hashed.iterations, hashed.kdf, user.id).run();
  }
  return { id: user.id, company_id: user.company_id };
}
__name(checkPassword, "checkPassword");
async function startSession(env, request, userId) {
  const token = randomToken();
  const csrf = randomToken();
  const now = Date.now();
  await env.DB.prepare(
    "INSERT INTO sessions (id, user_id, token_hash, csrf_token, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)"
  ).bind(crypto.randomUUID(), userId, await sha256Hex(token), csrf, now + SESSION_MS, now).run();
  return { cookie: sessionCookie(token, request, Math.floor(SESSION_MS / 1e3)), csrf };
}
__name(startSession, "startSession");
async function revokeSession(env, sessionId) {
  await env.DB.prepare("DELETE FROM sessions WHERE id = ?").bind(sessionId).run();
}
__name(revokeSession, "revokeSession");
async function revokeAll(env, userId) {
  await env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(userId).run();
}
__name(revokeAll, "revokeAll");

// src/trip.ts
var TRIP_ZONE = "America/New_York";
var PROGRESS_STEPS = ["", "En route", "Arrived", "Picked up", "Completed"];
// Same-day round trips (one ride with a return date) run the return as extra steps (Dec 9, 2026). Needs migration 0026
// for the step times; until then every ride keeps the one-way steps above.
var ROUND_STEPS = ["", "En route", "Arrived", "Picked up", "Dropped off", "Return on my way", "Return arrived", "Return picked up", "Completed"];
var STAGE_ONLY = ["Dropped off", "Return on my way", "Return arrived", "Return picked up"];
var STEP_BUTTON = {
  "En route": "On my way",
  Arrived: "Arrived",
  "Picked up": "Picked up",
  Completed: "Dropped off \xB7 complete ride",
  "Dropped off": "Dropped off",
  "Return on my way": "Return on my way",
  "Return arrived": "Return arrived",
  "Return picked up": "Return picked up"
};
var STEP_NOW = {
  "": "Not started",
  "En route": "On the way to pickup",
  Arrived: "Driver arrived",
  "Picked up": "Rider on board",
  Completed: "Ride complete",
  "Dropped off": "Dropped off, return not started",
  "Return on my way": "On the way to the return pickup",
  "Return arrived": "Driver arrived for the return",
  "Return picked up": "Rider on board for the return"
};
var LOC_TTL_MS = 15 * 60 * 1e3;
var LOC_STALE_MS = 5 * 60 * 1e3;
var LOC_MIN_WRITE_MS = 90 * 1e3;
var LOC_MIN_MOVE_M = 150;
var LOC_HEARTBEAT_MS = 180 * 1e3;
var LOC_MAX_FIX_AGE_MS = 10 * 60 * 1e3;
var LOCATION_LINK_MS = 2 * 60 * 60 * 1e3;
function isProgressStep(value) {
  return PROGRESS_STEPS.includes(value) || STAGE_ONLY.includes(value);
}
// A same-day round trip is one ride with a return date. A different-day round trip is two linked rides, which keep the one-way steps.
function isRoundRide(ride) {
  return ride.trip_type === "round-trip" && !!ride.return_date && !ride.group_id;
}
function stepsForRide(ride, hasCols) {
  const progress = ride.progress || "";
  if (STAGE_ONLY.includes(progress)) return ROUND_STEPS;
  return hasCols && isRoundRide(ride) ? ROUND_STEPS : PROGRESS_STEPS;
}
function stageRound(row) {
  return row.stage_times_json !== undefined && (isRoundRide(row) || STAGE_ONLY.includes(row.progress || ""));
}
function parseStageTimes(text) {
  try {
    const value = JSON.parse(String(text || "{}"));
    const out = {};
    if (value && typeof value === "object") {
      for (const name of STAGE_ONLY) if (Number.isFinite(value[name])) out[name] = value[name];
    }
    return out;
  } catch {
    return {};
  }
}
__name(isProgressStep, "isProgressStep");
function stepIndex(step) {
  return ROUND_STEPS.indexOf(step);
}
__name(stepIndex, "stepIndex");
function zonedWallToUnix(date, time, timeZone = TRIP_ZONE) {
  if (!validDate(date) || !validTime(time)) return null;
  const [year, month, day] = date.split("-").map(Number);
  const [hour, minute] = time.split(":").map(Number);
  const want = Date.UTC(year, month - 1, day, hour, minute, 0);
  let utc = want;
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit"
  });
  for (let attempt = 0; attempt < 4; attempt++) {
    const parts = Object.fromEntries(fmt.formatToParts(new Date(utc)).map((part) => [part.type, part.value]));
    let h = Number(parts.hour);
    let d = Number(parts.day);
    let m = Number(parts.month);
    let y = Number(parts.year);
    if (h === 24) h = 0;
    const shown = Date.UTC(y, m - 1, d, h, Number(parts.minute), Number(parts.second));
    const diff = want - shown;
    if (diff === 0) return utc;
    utc += diff;
  }
  return utc;
}
__name(zonedWallToUnix, "zonedWallToUnix");
function formatEt(ms) {
  const text = new Intl.DateTimeFormat("en-US", {
    timeZone: TRIP_ZONE,
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit"
  }).format(new Date(ms));
  return text.replace(",", "");
}
__name(formatEt, "formatEt");
function minutesBetween(start, end) {
  if (start === null || end === null || end < start) return null;
  return Math.round((end - start) / 6e4);
}
__name(minutesBetween, "minutesBetween");
function mapsDirectionsUrl(address, waypoints) {
  const via = Array.isArray(waypoints) && waypoints.length ? "&waypoints=" + encodeURIComponent(waypoints.join("|")) : "";
  return "https://www.google.com/maps/dir/?api=1&destination=" + encodeURIComponent(address) + via;
}
__name(mapsDirectionsUrl, "mapsDirectionsUrl");
function rideSchedule(ride) {
  const progress = isProgressStep(ride.progress) ? ride.progress : "";
  const round = ride.round === true || STAGE_ONLY.includes(progress);
  const steps = round ? ROUND_STEPS : PROGRESS_STEPS;
  const times = ride.stageTimes && typeof ride.stageTimes === "object" ? ride.stageTimes : {};
  const index = steps.indexOf(progress);
  const next = index >= 0 && index < steps.length - 1 ? steps[index + 1] : null;
  const previous = index > 0 ? steps[index - 1] : null;
  const plannedPickupAt = zonedWallToUnix(ride.pickupDate, ride.pickupTime);
  const onReturn = round && (progress === "Dropped off" || progress === "Return on my way" || progress === "Return arrived" || progress === "Return picked up" || progress === "Completed");
  const toDropoff = round ? progress === "Picked up" || progress === "Return picked up" || progress === "Completed" : progress === "Picked up" || progress === "Completed";
  // The return starts where the first leg ended and ends where it began.
  const navAddress = round && onReturn ? (toDropoff ? ride.pickup : ride.dropoff) : toDropoff ? ride.dropoff : ride.pickup;
  const stops = toDropoff && !onReturn && Array.isArray(ride.stops) ? ride.stops : [];
  const navLabel = round && onReturn ? (toDropoff ? "Navigate to return drop-off" : "Navigate to return pickup") : toDropoff ? (stops.length ? "Navigate to drop-off via " + stops.length + " stop" + (stops.length === 1 ? "" : "s") : "Navigate to drop-off") : "Navigate to pickup";
  const arrivedAt = ride.arrivedAt == null ? null : ride.arrivedAt;
  const outDropAt = round ? (times["Dropped off"] ?? null) : ride.completedAt;
  const label = (ms) => ms === null || ms === undefined ? null : formatEt(ms);
  const retEnRoute = round ? (times["Return on my way"] ?? null) : null;
  const retArrived = round ? (times["Return arrived"] ?? null) : null;
  const retPicked = round ? (times["Return picked up"] ?? null) : null;
  const retDropped = round ? (ride.completedAt ?? null) : null;
  return {
    progress,
    round,
    // Cancelled rides used to show "Not started" here, which hid that they were cancelled (Dec 9, 2026).
    now: ride.status === "requested" ? "Requested" : ride.status === "declined" ? "Declined" : ride.status === "cancelled" ? "Cancelled" : STEP_NOW[progress],
    nextStep: ride.status === "scheduled" ? next : null,
    nextLabel: next && ride.status === "scheduled" ? STEP_BUTTON[next] : null,
    undoStep: ride.status === "cancelled" || ride.status === "requested" || ride.status === "declined" ? null : previous,
    plannedPickupAt,
    plannedDropoffAt: null,
    enRouteAt: ride.enRouteAt,
    arrivedAt,
    pickedUpAt: ride.pickedUpAt,
    droppedOffAt: outDropAt,
    enRouteLabel: ride.enRouteAt === null ? null : formatEt(ride.enRouteAt),
    arrivedLabel: arrivedAt === null ? null : formatEt(arrivedAt),
    pickedUpLabel: ride.pickedUpAt === null ? null : formatEt(ride.pickedUpAt),
    droppedOffLabel: label(outDropAt),
    toPickupMinutes: minutesBetween(ride.enRouteAt, arrivedAt == null ? ride.pickedUpAt : arrivedAt),
    waitingMinutes: minutesBetween(arrivedAt, ride.pickedUpAt),
    tripMinutes: minutesBetween(ride.pickedUpAt, outDropAt),
    ...round ? {
      returnEnRouteLabel: label(retEnRoute),
      returnArrivedLabel: label(retArrived),
      returnPickedUpLabel: label(retPicked),
      returnDroppedOffLabel: label(retDropped),
      returnToPickupMinutes: minutesBetween(retEnRoute, retArrived == null ? retPicked : retArrived),
      returnWaitingMinutes: minutesBetween(retArrived, retPicked),
      returnTripMinutes: minutesBetween(retPicked, retDropped)
    } : {},
    nav: navAddress ? { label: navLabel, url: mapsDirectionsUrl(navAddress, stops) } : null
  };
}
__name(rideSchedule, "rideSchedule");
function haversineM(a, b) {
  const rad = /* @__PURE__ */ __name((deg) => deg * Math.PI / 180, "rad");
  const earth = 63710088e-1;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * earth * Math.asin(Math.min(1, Math.sqrt(h)));
}
__name(haversineM, "haversineM");
function cleanFix(body, now) {
  if (typeof body.lat !== "number" || typeof body.lng !== "number") return null;
  const lat = body.lat;
  const lng = body.lng;
  const acc = typeof body.acc === "number" ? body.acc : Number.NaN;
  const ts = typeof body.ts === "number" ? body.ts : Number.NaN;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  if (lat === 0 && lng === 0) return null;
  if (!Number.isFinite(ts) || ts < now - LOC_MAX_FIX_AGE_MS || ts > now + 6e4) return null;
  return {
    lat: Math.round(lat * 1e5) / 1e5,
    lng: Math.round(lng * 1e5) / 1e5,
    acc: Number.isFinite(acc) && acc >= 0 ? Math.min(Math.round(acc), 1e5) : null,
    fixAt: Math.min(ts, now)
  };
}
__name(cleanFix, "cleanFix");
function shouldWriteLocation(prev, next, now) {
  if (!prev || !Number.isFinite(prev.savedAt) || now - prev.fixAt > LOC_TTL_MS) return true;
  const since = now - prev.savedAt;
  if (since >= LOC_HEARTBEAT_MS) return true;
  return since >= LOC_MIN_WRITE_MS && haversineM(prev, next) >= LOC_MIN_MOVE_M;
}
__name(shouldWriteLocation, "shouldWriteLocation");

// src/promote-admin.ts
var PLACEHOLDER_COMPANY_NAME = "Iron Gate Executive Transport LLC";
async function promotePlatformAdmin(env, email) {
  const empty = {
    found: false,
    email,
    platformAdmin: false,
    companyId: null,
    companyName: null,
    clients: 0,
    rides: 0,
    invoices: 0,
    otherLogins: 0,
    companyRemoved: false,
    sessionsBefore: 0,
    sessionsAfter: 0,
    passwordUnchanged: true
  };
  const user = await env.DB.prepare(
    `SELECT id, company_id, password_hash, password_salt, password_iterations, password_kdf, password_changed_at
     FROM users WHERE email = ?`
  ).bind(email).first();
  if (!user) return empty;
  const sessionsBefore = await count(env, "SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?", user.id);
  let companyName = null;
  let clients = 0;
  let rides = 0;
  let invoices = 0;
  let otherLogins = 0;
  if (user.company_id) {
    const company = await env.DB.prepare("SELECT name FROM companies WHERE id = ?").bind(user.company_id).first();
    companyName = company?.name || null;
    clients = await count(env, "SELECT COUNT(*) AS n FROM clients WHERE company_id = ?", user.company_id);
    rides = await count(env, "SELECT COUNT(*) AS n FROM rides WHERE company_id = ?", user.company_id);
    invoices = await count(env, "SELECT COUNT(*) AS n FROM invoices WHERE company_id = ?", user.company_id);
    otherLogins = await count(env, "SELECT COUNT(*) AS n FROM users WHERE company_id = ? AND id != ?", user.company_id, user.id);
  }
  const remove = !!user.company_id && companyName === PLACEHOLDER_COMPANY_NAME && clients === 0 && rides === 0 && invoices === 0 && otherLogins === 0;
  const statements = [
    env.DB.prepare("UPDATE users SET platform_admin = 1, company_id = NULL WHERE id = ?").bind(user.id),
    env.DB.prepare("DELETE FROM memberships WHERE user_id = ?").bind(user.id)
  ];
  if (remove && user.company_id) {
    const companyId = user.company_id;
    statements.push(
      env.DB.prepare("DELETE FROM invoice_settings WHERE company_id = ?").bind(companyId),
      env.DB.prepare("DELETE FROM driver_locations WHERE company_id = ?").bind(companyId),
      env.DB.prepare("DELETE FROM location_links WHERE company_id = ?").bind(companyId),
      env.DB.prepare("DELETE FROM memberships WHERE company_id = ?").bind(companyId),
      env.DB.prepare("DELETE FROM companies WHERE id = ?").bind(companyId)
    );
  }
  await env.DB.batch(statements);
  const after = await env.DB.prepare(
    `SELECT password_hash, password_salt, password_iterations, password_kdf, password_changed_at, platform_admin, company_id
     FROM users WHERE id = ?`
  ).bind(user.id).first();
  const sessionsAfter = await count(env, "SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?", user.id);
  const passwordUnchanged = !!after && after.password_hash === user.password_hash && after.password_salt === user.password_salt && after.password_iterations === user.password_iterations && after.password_kdf === user.password_kdf && after.password_changed_at === user.password_changed_at;
  if (!after || after.platform_admin !== 1 || after.company_id || !passwordUnchanged || sessionsAfter !== sessionsBefore) {
    throw new Error("Platform admin promotion changed a password or a session.");
  }
  return {
    found: true,
    email,
    platformAdmin: true,
    companyId: user.company_id,
    companyName,
    clients,
    rides,
    invoices,
    otherLogins,
    companyRemoved: remove,
    sessionsBefore,
    sessionsAfter,
    passwordUnchanged: true
  };
}
__name(promotePlatformAdmin, "promotePlatformAdmin");
async function count(env, sql, a, b) {
  const query = env.DB.prepare(sql);
  const row = await (b === void 0 ? query.bind(a) : query.bind(a, b)).first();
  return row?.n || 0;
}
__name(count, "count");

// src/api.ts
function clientHeader(request) {
  return request.headers.get("x-nudge-client") === "1";
}
__name(clientHeader, "clientHeader");
function publicUser(user) {
  return {
    email: isRosterEmail(user.email) ? "" : user.email,
    companyName: user.companyName,
    csrf: user.csrf,
    role: user.role,
    accountKind: user.accountKind,
    platformAdmin: user.role === "platform_admin",
    conciergeAdmin: user.conciergeAdmin === true,
    access: accessJson(user)
  };
}
__name(publicUser, "publicUser");
function accessJson(user) {
  const a = user && user.access;
  if (!a || user.role === "platform_admin") return { state: "none", locked: false, until: null, banner: null, lockedView: null, canManageBilling: false };
  return {
    state: a.state,
    locked: a.locked,
    until: a.until,
    banner: user.role === "owner" ? billingBanner(a) : null,
    lockedView: lockedView(a, user.role),
    // Owner-only self-serve card update (Stripe customer portal). Only when the company has a Stripe customer.
    canManageBilling: user.role === "owner" && !!a.hasCustomer
  };
}
__name(accessJson, "accessJson");
// While billing has paused a company, these still work so the app can show the locked page and the owner can take their data.
var LOCKED_ALLOWED = new Set(["/api/trial", "/api/billing", "/api/billing/payment-method", "/api/export/rides.csv", "/api/export/clients.csv"]);
// A paused owner can still fix billing: open the portal, add/update a card, and pay the open invoice.
var LOCKED_POST_ALLOWED = new Set(["/api/billing/portal", "/api/billing/payment-method/session", "/api/billing/payment-method/confirm", "/api/billing/pay-invoice"]);
function billingLockedResponse(user) {
  return json({ ok: false, error: lockedMessage(user.access, user.role), billingLocked: true, lockedView: lockedView(user.access, user.role) }, 403);
}
__name(billingLockedResponse, "billingLockedResponse");
function ownerOnly(user) {
  if (user.role !== "owner") return fail(403, "Only the account owner can do that.");
  return null;
}
__name(ownerOnly, "ownerOnly");
function clientJson(row) {
  return {
    id: row.id,
    name: row.name,
    phone: row.phone,
    email: row.email,
    notes: row.notes,
    updatedAt: row.updated_at,
    // Nov 20, 2026 (migration 0018): archived clients keep their history but are hidden by default.
    archived: !!row.archived_at,
    archivedAt: row.archived_at || null,
    // Dec 3, 2026 (migration 0021): the driver auto-assigned to this client's rides, or null.
    preferredDriverUserId: row.preferred_driver_user_id || null
  };
}
__name(clientJson, "clientJson");
function isMissingArchiveCol(err) {
  return /no such column: archived_at|has no column named archived_at/i.test(String(err && err.message || err));
}
__name(isMissingArchiveCol, "isMissingArchiveCol");
// Auto-restore (Nov 20, 2026, Jesse): any NEW ride attached to an archived client (public booking page, owner
// New ride, schedule confirm) un-archives that client. Schedules stay paused. Before migration 0018: no-op.
async function autoRestoreClient(env, companyId, clientId, rideId, actorId, source) {
  try {
    const now = Date.now();
    const res = await env.DB.batch([
      env.DB.prepare("UPDATE clients SET archived_at = NULL, updated_at = ? WHERE company_id = ? AND id = ? AND archived_at IS NOT NULL").bind(now, companyId, clientId),
      env.DB.prepare("INSERT INTO admin_audit (id, actor_user_id, action, target_type, target_id, detail, created_at) SELECT ?, ?, 'client.auto_restore', 'client', ?, ?, ? WHERE changes() > 0").bind(crypto.randomUUID(), actorId || "", clientId, JSON.stringify({ companyId, rideId, source }), now)
    ]);
    return !!res[0].meta.changes;
  } catch (err) {
    if (isMissingArchiveCol(err)) return false;
    throw err;
  }
}
__name(autoRestoreClient, "autoRestoreClient");
function displayRideStatus(row) {
  if (row.approval === "requested") return "requested";
  if (row.approval === "declined") return "declined";
  return row.status;
}
__name(displayRideStatus, "displayRideStatus");
function rideQuoteJson(row) {
  if (row.quote_cents === null || row.quote_cents === void 0) return null;
  const q = parseQuoteJson(row.quote_json) || {};
  return {
    totalCents: row.quote_cents,
    total: money(row.quote_cents),
    basis: q.basis || "",
    label: q.label || "",
    lines: Array.isArray(q.lines) ? q.lines.map((line) => ({ label: String(line.label || ""), amount: money(Number(line.cents) || 0) })) : [],
    notes: Array.isArray(q.notes) ? q.notes.map(String) : [],
    miles: q.miles ?? null
  };
}
__name(rideQuoteJson, "rideQuoteJson");
function rideJson(row, role = "owner") {
  const owner = role === "owner";
  const status = displayRideStatus(row);
  return {
    id: row.id,
    clientName: row.client_name,
    date: row.pickup_date,
    time: row.pickup_time,
    pickup: row.pickup,
    dropoff: row.dropoff,
    stops: parseStoredStops(row.stops_json),
    passengers: row.passengers,
    flight: row.flight,
    driverUserId: row.driver_user_id,
    driverName: row.assigned_driver_name || "",
    status,
    approval: row.approval || "none",
    tripType: row.trip_type || "",
    tripTypeLabel: TRIP_LABELS[row.trip_type] || "",
    returnDate: row.return_date || "",
    returnTime: row.return_time || "",
    groupId: row.group_id || "",
    leg: row.leg ?? null,
    isSplitLeg: isSplitLeg(row),
    ...bookingLegJson(row, owner),
    vehicleName: row.vehicle_name || "",
    hours: row.hours ?? null,
    airport: parseStoredAirport(row.airport_json),
    airportLine: airportSummary(parseStoredAirport(row.airport_json)),
    luggage: row.luggage ?? null,
    // Tip counts toward the invoice total. Driver notes are for the office and the driver only; no public page reads them.
    tipCents: Number(row.tip_cents) || 0,
    driverNotes: row.driver_notes || "",
    ...owner && row.confirmation ? { confirmation: row.confirmation } : {},
    flightAlert: row.flight_alert ? { kind: row.flight_alert_kind, message: row.flight_alert, at: row.flight_alert_at } : null,
    updatedAt: row.updated_at,
    ...owner ? { driverVehicle: row.assigned_driver_vehicle || "", driverPlate: row.assigned_driver_plate || "", clientId: row.client_id, clientPhone: row.client_phone || "", clientEmail: row.client_email || "", fareCents: row.fare_cents, fare: money(row.fare_cents), notes: row.notes, payment: row.payment, source: row.source || "", quote: rideQuoteJson(row) } : {},
    schedule: rideSchedule({
      pickupDate: row.pickup_date,
      pickupTime: row.pickup_time,
      pickup: row.pickup,
      dropoff: row.dropoff,
      stops: parseStoredStops(row.stops_json),
      progress: row.progress || "",
      status,
      enRouteAt: row.en_route_at,
      arrivedAt: row.arrived_at,
      pickedUpAt: row.picked_up_at,
      completedAt: row.completed_at,
      round: stageRound(row),
      stageTimes: parseStageTimes(row.stage_times_json)
    })
  };
}
__name(rideJson, "rideJson");
function settingsJson(row) {
  return {
    businessName: row.business_name,
    address: row.address,
    phone: row.phone,
    email: row.email,
    website: row.website,
    paymentInstructions: row.payment_instructions,
    gratuityNote: row.gratuity_note,
    terms: row.terms,
    prefix: row.prefix,
    nextNumber: row.next_number,
    logoDataUrl: row.logo_data_url,
    themeColor: row.theme_color || "",
    paymentMethods: parseStoredPaymentMethods(row.payment_methods_json),
    reviewUrl: typeof row.review_url === "string" ? row.review_url : "",
    reviewReady: "review_url" in row,
    updatedAt: row.updated_at
  };
}
__name(settingsJson, "settingsJson");
var LOGO_RE = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;
async function createInvite(env, email, purpose, companyName, userId, extras = {}) {
  const token = randomToken();
  const now = Date.now();
  const expiresAt = now + inviteTtl();
  const accountKind = extras.accountKind === "fleet" ? "fleet" : "individual";
  const joinRole = extras.joinRole === "driver" ? "driver" : "owner";
  const billingPlan = normPlan(extras.billingPlan) || null;
  const smsAddon = extras.smsAddon && billingPlan && smsAllowed(billingPlan) ? 1 : 0;
  await env.DB.prepare(
    `INSERT INTO invites (id, email, company_name, user_id, purpose, token_hash, expires_at, used_at, created_at, account_kind, join_company_id, join_role, billing_plan, sms_addon)
     VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?)`
  ).bind(crypto.randomUUID(), email, companyName || null, userId, purpose, await sha256Hex(token), expiresAt, now, accountKind, extras.joinCompanyId || null, joinRole, billingPlan, smsAddon).run();
  return { token, expiresAt };
}
__name(createInvite, "createInvite");
async function claimInvite(env, token) {
  const now = Date.now();
  const row = await env.DB.prepare(
    `SELECT id, email, company_name, user_id, purpose, account_kind, join_company_id, join_role, billing_plan, sms_addon FROM invites
     WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?`
  ).bind(await sha256Hex(token), now).first();
  if (!row) return null;
  const claim = await env.DB.prepare(
    "UPDATE invites SET used_at = ? WHERE id = ? AND used_at IS NULL"
  ).bind(now, row.id).run();
  if (!claim.meta.changes) return null;
  return row;
}
__name(claimInvite, "claimInvite");
async function releaseInvite(env, id) {
  await env.DB.prepare("UPDATE invites SET used_at = NULL WHERE id = ?").bind(id).run();
}
__name(releaseInvite, "releaseInvite");

function slugBase(name) {
  return slugBaseFromName(str(name, 80));
}
__name(slugBase, "slugBase");
async function allocateSlug(env, name) {
  let base = slugBase(name);
  if (BOOKING_RESERVED.has(base)) base = base + "-rides";
  for (let i = 0; i < 30; i++) {
    const slug = i === 0 ? base : i < 20 ? `${base}-${i + 1}` : `${base}-${crypto.randomUUID().replace(/-/g, "").slice(0, 6)}`;
    if (!BOOKING_SLUG_RE.test(slug) || BOOKING_RESERVED.has(slug)) continue;
    const taken = await env.DB.prepare("SELECT id FROM companies WHERE booking_slug = ?").bind(slug).first();
    if (!taken) return slug;
  }
  return "c-" + crypto.randomUUID().replace(/-/g, "").slice(0, 10);
}
__name(allocateSlug, "allocateSlug");
async function ensureBookingSlug(env, companyId) {
  const company = await env.DB.prepare("SELECT id, name, booking_slug FROM companies WHERE id = ?").bind(companyId).first();
  if (!company) return "";
  if (company.booking_slug) return company.booking_slug;
  const settings = await loadSettings(env, companyId);
  const source = settings && str(settings.business_name, 80) || company.name || "book";
  for (let attempt = 0; attempt < 8; attempt++) {
    const slug = await allocateSlug(env, attempt === 0 ? source : source + "-" + (attempt + 1));
    try {
      const result = await env.DB.prepare("UPDATE companies SET booking_slug = ? WHERE id = ? AND booking_slug IS NULL").bind(slug, companyId).run();
      if (result.meta.changes) return slug;
      const again = await env.DB.prepare("SELECT booking_slug FROM companies WHERE id = ?").bind(companyId).first();
      if (again && again.booking_slug) return again.booking_slug;
    } catch {
    }
  }
  const again = await env.DB.prepare("SELECT booking_slug FROM companies WHERE id = ?").bind(companyId).first();
  return again && again.booking_slug || "";
}
__name(ensureBookingSlug, "ensureBookingSlug");
function phoneDigits(value) {
  return str(value, 40).replace(/\D/g, "");
}
__name(phoneDigits, "phoneDigits");
function phonesMatch(a, b) {
  const da = phoneDigits(a);
  const db = phoneDigits(b);
  if (!da || !db) return false;
  if (da === db) return true;
  if (da.length >= 10 && db.length >= 10) return da.slice(-10) === db.slice(-10);
  return false;
}
__name(phonesMatch, "phonesMatch");
function clientIp(request) {
  const forwarded = request.headers.get("x-forwarded-for") || "";
  return request.headers.get("cf-connecting-ip") || forwarded.split(",")[0].trim() || request.headers.get("x-real-ip") || "local";
}
__name(clientIp, "clientIp");
async function bookingAllowed(env, request, slug) {
  const ipHash = await sha256Hex("book-ip:" + clientIp(request));
  const now = Date.now();
  const windowMs = 15 * 60 * 1e3;
  const maxHits = 30;
  async function hit(bucket) {
    const row = await env.DB.prepare("SELECT hits, window_started FROM booking_limits WHERE bucket = ?").bind(bucket).first();
    if (!row || now - row.window_started > windowMs) {
      await env.DB.prepare(
        `INSERT INTO booking_limits (bucket, hits, window_started) VALUES (?, 1, ?)
         ON CONFLICT(bucket) DO UPDATE SET hits = 1, window_started = excluded.window_started`
      ).bind(bucket, now).run();
      return true;
    }
    if (row.hits >= maxHits) return false;
    await env.DB.prepare("UPDATE booking_limits SET hits = hits + 1 WHERE bucket = ?").bind(bucket).run();
    return true;
  }
  __name(hit, "hit");
  if (!await hit("ip:" + ipHash)) return false;
  if (!await hit("slug:" + slug)) return false;
  return true;
}
__name(bookingAllowed, "bookingAllowed");
async function publicBookingCompany(env, slug) {
  if (typeof slug !== "string" || !BOOKING_SLUG_RE.test(slug)) return null;
  const exemptExtra = (await hasExemptColumn(env)) ? " c.billing_exempt, c.billing_exempt_at," : "";
  const sql = (extra) => `SELECT c.id, c.status, c.name, c.booking_slug, c.created_at, c.trial_status, c.trial_started_at, c.trial_ride_limit,
            c.trial_days, c.trial_ended_at, c.trial_end_reason, c.stripe_customer_id, c.stripe_subscription_id, c.billing_status, c.billing_past_due_at, c.billing_paid_through, c.billing_last_paid_at, c.billing_event_at, c.billing_updated_at,${extra} s.business_name, s.logo_data_url, s.theme_color, s.brand_json, s.website, s.phone AS contact_phone, s.email AS contact_email
     FROM companies c
     LEFT JOIN invoice_settings s ON s.company_id = c.id
     WHERE c.booking_slug = ?`;
  let row;
  try {
    row = await env.DB.prepare(sql(exemptExtra + " c.assisted_booking_enabled, c.assisted_booking_grant, c.assisted_booking_paid_through,")).bind(slug).first();
  } catch (error) {
    // Migration 0022 not applied yet: the booking page keeps working, assisted booking just stays off.
    if (!String(error && error.message).includes("assisted_booking")) throw error;
    row = await env.DB.prepare(sql(exemptExtra)).bind(slug).first();
  }
  if (!row || row.status !== "active") return null;
  return row;
}
__name(publicBookingCompany, "publicBookingCompany");
function publicCompanyName(row) {
  return str(row.business_name, 80) || str(row.name, 80) || "the operator";
}
__name(publicCompanyName, "publicCompanyName");

// ---- Free trial: 15 completed rides, no time expiry (Jesse, Nov 17, 2026) ----
// Self-serve signups (trial_billing = 'auto') convert to paid Solo automatically at the 15th completed ride.
var TRIAL_COLS_BASE = "c.id, c.created_at, c.trial_status, c.trial_started_at, c.trial_ride_limit, c.trial_days, c.trial_ended_at, c.trial_end_reason, c.trial_billing, c.trial_converted_at, c.trial_canceled_at, c.trial_notice_dismissed_at, c.stripe_subscription_id, c.billing_plan, c.billing_status, c.billing_paid_through";
async function trialCols(env) {
  return TRIAL_COLS_BASE + await exemptCols(env);
}
__name(trialCols, "trialCols");
var TRIAL_CONVERT_RETRY_MS = 5 * 60 * 1000;
async function completedRides(env, companyId) {
  // A "ride" = status 'completed'. Requests, drafts, declined and cancelled rides never count.
  // Split different-date round trips count once unless TRIAL_SPLIT_ROUND_TRIP_COUNTS_AS is 2.
  return count(env, trialCompletedRideSql(), companyId);
}
__name(completedRides, "completedRides");
async function companyTrial(env, companyId, row) {
  const company = row && row.trial_billing !== void 0 ? row : await env.DB.prepare(`SELECT ${await trialCols(env)} FROM companies c WHERE c.id = ?`).bind(companyId).first();
  if (!company) return null;
  const completed = await completedRides(env, companyId);
  const now = Date.now();
  let t = trialState(company, completed, now);
  if (t.newlyEnded) {
    // Record the end once, so undoing a drop-off later does not quietly reopen the trial.
    await env.DB.prepare("UPDATE companies SET trial_status = 'ended', trial_ended_at = ?, trial_end_reason = ? WHERE id = ? AND trial_status = 'trial'").bind(now, t.endedReason, companyId).run();
  }
  if (t.needsConversion) {
    const converted = await convertTrial(env, companyId, now);
    if (converted) {
      const fresh = await env.DB.prepare(`SELECT ${await trialCols(env)} FROM companies c WHERE c.id = ?`).bind(companyId).first();
      if (fresh) t = trialState(fresh, completed, Date.now());
    }
  }
  return t;
}
__name(companyTrial, "companyTrial");
// Ends the Stripe trial (trial_end=now) exactly once: a conditional claim in D1 plus a Stripe idempotency key.
// No prompt, no opt-in. If Stripe is unreachable the claim is released and the next check retries.
// If the card is declined, Stripe marks the subscription past_due and invoice.payment_failed starts the grace period.
async function convertTrial(env, companyId, now = Date.now()) {
  const claim = await env.DB.prepare(
    `UPDATE companies SET trial_convert_claimed_at = ?
     WHERE id = ? AND trial_billing = 'auto' AND trial_status = 'trial' AND trial_converted_at IS NULL AND trial_canceled_at IS NULL
       AND stripe_subscription_id IS NOT NULL AND (trial_convert_claimed_at IS NULL OR trial_convert_claimed_at < ?)`
  ).bind(now, companyId, now - TRIAL_CONVERT_RETRY_MS).run();
  if (!claim.meta.changes) return false;
  const row = await env.DB.prepare("SELECT stripe_subscription_id FROM companies WHERE id = ?").bind(companyId).first();
  let sub;
  try {
    sub = await stripe(env, "POST", "/v1/subscriptions/" + encodeURIComponent(row.stripe_subscription_id), { trial_end: "now", proration_behavior: "none" }, "nudge-trial-convert-" + companyId);
  } catch (error) {
    const message = error instanceof Error ? error.message.slice(0, 300) : "error";
    await env.DB.prepare("UPDATE companies SET trial_convert_claimed_at = NULL, trial_convert_error = ? WHERE id = ? AND trial_converted_at IS NULL").bind(message, companyId).run();
    console.log(JSON.stringify({ level: "warn", msg: "trial conversion failed", companyId, error: message }));
    return false;
  }
  const done = await env.DB.prepare(
    `UPDATE companies SET trial_converted_at = ?, trial_status = 'active', trial_ended_at = NULL, trial_end_reason = '', trial_convert_error = '',
       billing_paid_through = COALESCE(?, billing_paid_through) WHERE id = ? AND trial_converted_at IS NULL`
  ).bind(Date.now(), subPeriodEndMs(sub), companyId).run();
  if (done.meta.changes) await writeAudit(env, "system", "trial.converted", "company", companyId, { rides: TRIAL_RIDE_LIMIT });
  return true;
}
__name(convertTrial, "convertTrial");
// End of the first paid month after conversion. Replaces any paid-through date recorded from the trial period.
function subPeriodEndMs(sub) {
  const item = sub && sub.items && Array.isArray(sub.items.data) ? sub.items.data[0] : null;
  const end = Number(item && item.current_period_end || sub && sub.current_period_end || 0);
  return end > 0 ? end * 1000 : null;
}
__name(subPeriodEndMs, "subPeriodEndMs");
function trialBlocked() {
  return json({ ok: false, error: trialBlockedMessage(), trialEnded: true }, 403);
}
__name(trialBlocked, "trialBlocked");
function publicBillingLocked(company) {
  return billingAccess(company, Date.now()).locked;
}
__name(publicBillingLocked, "publicBillingLocked");
function publicPausedView(company) {
  // Billing pause: polite, and says nothing about billing to the public.
  const name = publicCompanyName(company).replace(/\.+$/, "");
  const phone = str(company.contact_phone, 40);
  const email = str(company.contact_email, 120);
  const how = phone && email ? "Please call or email them to book." : phone ? "Please call them to book." : email ? "Please email them to book." : "Please contact them directly to book.";
  return { message: `${name} is not taking online bookings right now. ${how}`, phone, email };
}
__name(publicPausedView, "publicPausedView");
function publicClosedView(company) {
  const name = publicCompanyName(company).replace(/\.+$/, "");
  const phone = str(company.contact_phone, 40);
  const email = str(company.contact_email, 120);
  const how = phone && email ? "Please call or email to book." : phone ? "Please call to book." : email ? "Please email to book." : "Please contact them directly to book.";
  return { message: `${name} is not taking online requests right now. ${how}`, phone, email };
}
__name(publicClosedView, "publicClosedView");
async function getTrial(request, env) {
  const user = await authed(request, env, false);
  if (isResponse(user)) return user;
  if (user.role !== "owner") return json({ ok: true, trial: null, banner: null });
  const company = await env.DB.prepare(`SELECT ${await trialCols(env)} FROM companies c WHERE c.id = ?`).bind(user.companyId).first();
  if (!company) return fail(404, "Company not found.");
  const t = await companyTrial(env, user.companyId, company);
  const fresh = await env.DB.prepare(`SELECT ${await trialCols(env)} FROM companies c WHERE c.id = ?`).bind(user.companyId).first();
  return json({ ok: true, trial: trialJson(t, fresh || company), banner: trialBanner(t), cancelReasons: CANCEL_REASONS });
}
__name(getTrial, "getTrial");
// Informational ride-15 notice: dismiss only, no choices.
async function dismissTrialNotice(request, env) {
  const user = await authed(request, env, true);
  if (isResponse(user)) return user;
  const denied = ownerOnly(user);
  if (denied) return denied;
  await env.DB.prepare("UPDATE companies SET trial_notice_dismissed_at = COALESCE(trial_notice_dismissed_at, ?) WHERE id = ? AND trial_converted_at IS NOT NULL").bind(Date.now(), user.companyId).run();
  return json({ ok: true });
}
__name(dismissTrialNotice, "dismissTrialNotice");
// Cancel a self-serve trial from More > Your plan (exit survey screen). Before the 15th ride: never charged.
// The Stripe subscription is canceled immediately with no proration and no final invoice.
async function cancelTrial(request, env) {
  const user = await authed(request, env, true);
  if (isResponse(user)) return user;
  const denied = ownerOnly(user);
  if (denied) return denied;
  const body = await readJson(request);
  if (isResponse(body)) return body;
  if (body.confirm !== true) return fail(400, "Confirm to cancel the trial.");
  const feedback = cancelFeedback(body);
  if (feedback.error) return fail(400, feedback.error);
  const company = await env.DB.prepare(`SELECT ${await trialCols(env)} FROM companies c WHERE c.id = ?`).bind(user.companyId).first();
  if (!company) return fail(404, "Company not found.");
  // Refresh first: a 15th ride may have just converted the trial.
  await companyTrial(env, user.companyId, company);
  const current = await env.DB.prepare(`SELECT ${await trialCols(env)} FROM companies c WHERE c.id = ?`).bind(user.companyId).first();
  if (current && canCancelPaid(current)) return cancelPaidSolo(env, user, current, feedback);
  if (!canCancelTrial(current)) return fail(409, "There is nothing to cancel on this account.");
  const now = Date.now();
  // Claim the cancel first so a ride completed at the same moment cannot convert the trial.
  const mode = TRIAL_CANCEL_MODE;
  const cols = trialCancelColumns(now);
  const claimed = await env.DB.prepare(
    `UPDATE companies SET trial_canceled_at = ?, trial_status = ?, trial_ended_at = ?, trial_end_reason = ?
     WHERE id = ? AND trial_billing = 'auto' AND trial_converted_at IS NULL AND trial_canceled_at IS NULL
       AND (trial_convert_claimed_at IS NULL OR trial_convert_claimed_at < ?)`
  ).bind(cols.trial_canceled_at, cols.trial_status, cols.trial_ended_at, cols.trial_end_reason, user.companyId, now - TRIAL_CONVERT_RETRY_MS).run();
  if (!claimed.meta.changes) return fail(409, "Your Solo plan is starting right now. Refresh in a moment, or email nudgedispatch@gmail.com.");
  try {
    await stripe(env, "DELETE", "/v1/subscriptions/" + encodeURIComponent(current.stripe_subscription_id), { invoice_now: false, prorate: false });
  } catch (error) {
    const gone = error instanceof StripeError && error.status === 404;
    if (!gone) {
      // Put the trial back so nothing is half-done, and let the owner try again.
      await env.DB.prepare("UPDATE companies SET trial_canceled_at = NULL, trial_status = 'trial', trial_ended_at = NULL, trial_end_reason = '' WHERE id = ? AND trial_canceled_at = ?").bind(user.companyId, now).run();
      return stripeFail(env, error);
    }
  }
  await env.DB.prepare("UPDATE companies SET billing_status = 'canceled', billing_event_at = ?, billing_updated_at = ? WHERE id = ?").bind(now, now, user.companyId).run();
  const ridesUsed = await completedRides(env, user.companyId);
  const feedbackId = crypto.randomUUID();
  await env.DB.prepare(
    "INSERT INTO cancellation_feedback (id, company_id, plan, rides_used, reasons, details, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
  ).bind(feedbackId, user.companyId, (current.billing_plan || "solo") + "-trial", ridesUsed, feedback.reasons ? JSON.stringify(feedback.reasons) : null, feedback.details, now).run();
  await writeAudit(env, user.userId, "trial.canceled", "company", user.companyId, { mode, ridesUsed, skipped: feedback.skipped });
  try {
    await notifyCancellation(env, { companyId: user.companyId, ridesUsed, reasons: feedback.reasons, details: feedback.details, mode });
  } catch (error) {
    console.log(JSON.stringify({ level: "warn", msg: "cancel notify", name: error instanceof Error ? error.name : "Error" }));
  }
  const t = await companyTrial(env, user.companyId);
  return json({ ok: true, canceled: true, kind: "trial", charged: false, mode, trial: t ? trialJson(t) : null, banner: t ? trialBanner(t) : null });
}
__name(cancelTrial, "cancelTrial");
// Paid Solo (after the 15th ride): cancel the Stripe subscription now with no proration and no final invoice,
// so there are no further charges. No refund for the current month; access runs to the paid-through date
// (the existing "ending" billing banner), then the account locks with data kept.
async function cancelPaidSolo(env, user, current, feedback) {
  const now = Date.now();
  try {
    await stripe(env, "DELETE", "/v1/subscriptions/" + encodeURIComponent(current.stripe_subscription_id), { invoice_now: false, prorate: false });
  } catch (error) {
    if (!(error instanceof StripeError && error.status === 404)) return stripeFail(env, error);
  }
  await env.DB.prepare("UPDATE companies SET billing_status = 'canceled', billing_event_at = ?, billing_updated_at = ? WHERE id = ?").bind(now, now, user.companyId).run();
  const ridesUsed = await completedRides(env, user.companyId);
  await env.DB.prepare(
    "INSERT INTO cancellation_feedback (id, company_id, plan, rides_used, reasons, details, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
  ).bind(crypto.randomUUID(), user.companyId, current.billing_plan || "solo", ridesUsed, feedback.reasons ? JSON.stringify(feedback.reasons) : null, feedback.details, now).run();
  await writeAudit(env, user.userId, "plan.canceled", "company", user.companyId, { ridesUsed, skipped: feedback.skipped });
  try {
    await notifyCancellation(env, { companyId: user.companyId, ridesUsed, reasons: feedback.reasons, details: feedback.details, mode: "paid" });
  } catch (error) {
    console.log(JSON.stringify({ level: "warn", msg: "cancel notify", name: error instanceof Error ? error.name : "Error" }));
  }
  const until = Number(current.billing_paid_through) > now ? Number(current.billing_paid_through) : null;
  return json({ ok: true, canceled: true, kind: "paid", charged: false, accessUntil: until });
}
__name(cancelPaidSolo, "cancelPaidSolo");
// Email to nudgedispatch@gmail.com when an account is canceled (Jesse approved, Nov 17, 2026).
// Sends only when CANCEL_NOTIFY = "on" AND the RESEND_API_KEY secret is set; otherwise a no-op.
// From: CANCEL_NOTIFY_FROM, or Resend's shared test sender until nudgedispatch.com is verified in Resend
// (that sender only delivers to the Resend account owner's own address, which is this notice's recipient).
// Fails soft: a Resend error is logged (status only) and never breaks the cancel.
var RESEND_TEST_FROM = "Nudge Dispatch <onboarding@resend.dev>";
async function notifyCancellation(env, info) {
  if (!env || env.CANCEL_NOTIFY !== "on" || !env.RESEND_API_KEY) return { sent: false };
  const to = (env.CANCEL_NOTIFY_TO || "nudgedispatch@gmail.com").trim();
  const from = (env.CANCEL_NOTIFY_FROM || "").trim() || RESEND_TEST_FROM;
  const company = await env.DB.prepare("SELECT name FROM companies WHERE id = ?").bind(info.companyId).first();
  const text = [
    info.mode === "paid" ? "A paid Solo subscription was canceled." : "A free trial was canceled.",
    "Company: " + (company && company.name || info.companyId),
    "Rides used: " + info.ridesUsed + " of " + TRIAL_RIDE_LIMIT,
    "Reasons: " + (info.reasons ? info.reasons.join(", ") : "(skipped)"),
    "Comment: " + (info.details || "(none)")
  ].join("\n");
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { authorization: "Bearer " + env.RESEND_API_KEY, "content-type": "application/json" },
    body: JSON.stringify({ from, to: [to], subject: info.mode === "paid" ? "Nudge Dispatch subscription canceled" : "Nudge Dispatch trial canceled", text })
  });
  if (!res.ok) console.log(JSON.stringify({ level: "warn", msg: "cancel notify not sent", status: res.status, testSender: from === RESEND_TEST_FROM }));
  return { sent: res.ok };
}
__name(notifyCancellation, "notifyCancellation");
async function platformCancellationFeedback(request, env) {
  const user = await platformUser(request, env, false);
  if (isResponse(user)) return user;
  const rows = await env.DB.prepare(
    `SELECT f.id, f.company_id, f.plan, f.rides_used, f.reasons, f.details, f.created_at, c.name AS company_name
     FROM cancellation_feedback f LEFT JOIN companies c ON c.id = f.company_id ORDER BY f.created_at DESC LIMIT 200`
  ).all();
  const labels = Object.fromEntries(CANCEL_REASONS);
  const feedback = (rows.results || []).map((r) => {
    let reasons = null;
    try { reasons = r.reasons ? JSON.parse(r.reasons) : null; } catch { reasons = null; }
    return { id: r.id, companyId: r.company_id, companyName: r.company_name || "", plan: r.plan, ridesUsed: r.rides_used, reasons, reasonLabels: reasons ? reasons.map((k) => labels[k] || k) : [], details: r.details || "", createdAt: r.created_at };
  });
  return json({ ok: true, feedback });
}
__name(platformCancellationFeedback, "platformCancellationFeedback");
async function loadBookingSettings(env, companyId) {
  let row = null;
  try {
    row = await env.DB.prepare("SELECT airports_json, capacities_json, flight_rules_json, updated_at FROM booking_settings WHERE company_id = ?").bind(companyId).first();
  } catch {
    row = null;
  }
  const parse = (text, fallback) => {
    try { return JSON.parse(text || ""); } catch { return fallback; }
  };
  const airports = validateAirportConfig(row ? parse(row.airports_json, null) : null).config || { version: 1, airports: [] };
  const capacities = validateCapacities(row ? parse(row.capacities_json, null) : null).capacities || { ...DEFAULT_CAPACITIES };
  return { airports, capacities, flightRules: flightRules(row ? parse(row.flight_rules_json, {}) : {}), updatedAt: row ? row.updated_at : null };
}
__name(loadBookingSettings, "loadBookingSettings");
// Booking page analytics id (migration 0027). { ok: false } until the column exists; the page then simply has no tag.
async function loadAnalyticsId(env, companyId) {
  try {
    const row = await env.DB.prepare("SELECT analytics_id FROM booking_settings WHERE company_id = ?").bind(companyId).first();
    return { ok: true, id: row ? storedAnalyticsId(row.analytics_id) : "" };
  } catch (error) {
    if (!/analytics_id/.test(String(error && error.message))) throw error;
    return { ok: false, id: "" };
  }
}
__name(loadAnalyticsId, "loadAnalyticsId");
async function fleetClassSet(env, companyId) {
  const rows = await env.DB.prepare("SELECT vehicle, deleted_at FROM drivers WHERE company_id = ? AND deleted_at IS NULL").bind(companyId).all();
  return fleetClasses(rows.results || []);
}
__name(fleetClassSet, "fleetClassSet");
// Rate-sheet vehicles this fleet can run (an SUV-only roster hides Sedan), with seats capped by the
// fleet's passenger limit for that class (sedans hold 3 by default).
function offeredVehicles(sheet, classes, capacities) {
  return bookableVehicles(sheet.vehicles || [], classes).map((v) => ({ ...v, seats: seatsFor(v, capacities) }));
}
__name(offeredVehicles, "offeredVehicles");
async function publicQuoteInfo(env, companyId, settings) {
  const saved = await loadRateSheet(env, companyId);
  if (!(saved && saved.enabled && saved.sheet)) return null;
  const s = settings || await loadBookingSettings(env, companyId);
  const classes = await fleetClassSet(env, companyId);
  const info = publicSheetInfo({ ...saved.sheet, vehicles: offeredVehicles(saved.sheet, classes, s.capacities) });
  info.vehicles = info.vehicles.map((v) => ({ ...v, vehicleClass: vehicleClassOf(v.name) }));
  return info;
}
__name(publicQuoteInfo, "publicQuoteInfo");
function placesEnabled(env) {
  return String(env.PLACES_AUTOCOMPLETE || "off").toLowerCase() === "on" && !!env.GOOGLE_MAPS_SERVER_KEY;
}
__name(placesEnabled, "placesEnabled");
// Dec 10, 2026: address suggestions were off everywhere in Nudge because PLACES_AUTOCOMPLETE was never set in prod.
// When Nudge's own Places key path is off, fall back to the existing Iron Gate maps proxy (Places API (New)),
// called server-to-server with igMapsHeaders (service key, or the old allowed origin until the key is set). No Google key is stored for this path.
const IG_MAPS_AUTOCOMPLETE = "https://irongate-maps.irongatevip.workers.dev/api/places/autocomplete";
async function placesSuggestions(env, q, session) {
  q = str(q, 120);
  if (q.length < 3) return [];
  const tok = /^[A-Za-z0-9_-]{8,64}$/.test(session || "") ? session : crypto.randomUUID().replace(/-/g, "");
  if (placesEnabled(env)) {
    try {
      const r = await fetch("https://places.googleapis.com/v1/places:autocomplete", {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": env.GOOGLE_MAPS_SERVER_KEY, "x-goog-fieldmask": "suggestions.placePrediction.text" },
        body: JSON.stringify({ input: q, includedRegionCodes: ["us"], sessionToken: tok })
      });
      if (r.ok) {
        const data = await r.json();
        return (data.suggestions || []).map((x) => x.placePrediction && x.placePrediction.text && x.placePrediction.text.text).filter(Boolean).slice(0, 5);
      }
    } catch {
    }
  }
  try {
    const r = await fetch(IG_MAPS_AUTOCOMPLETE, {
      method: "POST",
      headers: igMapsHeaders(env),
      body: JSON.stringify({ input: q, session: tok })
    });
    if (!r.ok) return [];
    const data = await r.json();
    if (!data || !data.ok) return [];
    return (Array.isArray(data.suggestions) ? data.suggestions : []).map((x) => x && typeof x.text === "string" ? x.text.trim() : "").filter(Boolean).slice(0, 5);
  } catch {
    return [];
  }
}
__name(placesSuggestions, "placesSuggestions");
// Signed-in owner/driver app: address suggestions on the new-ride and edit-ride forms. Read-only (no DB writes).
async function postOwnerPlaces(request, env) {
  const user = await authed(request, env, false);
  if (isResponse(user)) return user;
  const body = await readJson(request);
  if (isResponse(body)) return body;
  return json({ ok: true, suggestions: await placesSuggestionsNearBase(env, request, user.companyId, body.q, str(body.session, 64)) });
}
__name(postOwnerPlaces, "postOwnerPlaces");
// Airport side of a public booking or quote. Replaces the typed pickup or drop-off with the terminal.
function applyAirportChoice(body, settings, vehicleName) {
  const choice = readAirportChoice(body, settings.airports, vehicleClassOf(vehicleName));
  if (choice.error) return { error: choice.error };
  if (!choice.airport) return { airport: null, pickup: str(body.pickup, 200), dropoff: str(body.dropoff, 200) };
  const pickup = choice.airport.side === "pickup" ? choice.address : str(body.pickup, 200);
  const dropoff = choice.airport.side === "dropoff" ? choice.address : str(body.dropoff, 200);
  return { airport: choice.airport, pickup, dropoff };
}
__name(applyAirportChoice, "applyAirportChoice");
async function getPublicBook(request, env, slug) {
  const company = await publicBookingCompany(env, slug);
  if (!company) return fail(404, "Booking page not found.");
  if (publicBillingLocked(company)) {
    return json({ ok: true, open: false, companyName: publicCompanyName(company), logoDataUrl: company.logo_data_url || "", themeColor: (company.theme_color || ""), theme: themeVars(company.theme_color || ""), website: publicWebsiteUrl(company.website), quotes: null, closed: publicPausedView(company) });
  }
  const trial = await companyTrial(env, company.id, company);
  const settings = await loadBookingSettings(env, company.id);
  if (trial && !trial.open) {
    return json({
      ok: true,
      open: false,
      companyName: publicCompanyName(company),
      logoDataUrl: company.logo_data_url || "", themeColor: (company.theme_color || ""), theme: themeVars(company.theme_color || ""),
      website: publicWebsiteUrl(company.website),
      quotes: null,
      closed: publicClosedView(company)
    });
  }
  return json({
    ok: true,
    open: true,
    companyName: publicCompanyName(company),
    logoDataUrl: company.logo_data_url || "", themeColor: (company.theme_color || ""), theme: themeVars(company.theme_color || ""),
    website: publicWebsiteUrl(company.website),
    quotes: await publicQuoteInfo(env, company.id, settings),
    airports: publicAirportInfo(settings.airports),
    capacities: settings.capacities,
    // Suggestions are always offered now: Nudge's Places key when PLACES_AUTOCOMPLETE=on, else the Iron Gate maps proxy.
    places: true,
    // Only while assisted booking is on AND still paid (checked now, not remembered) and the chat Worker is configured.
    ...(assistedActive(company) && assistedChatOrigin(env) ? { assistedBooking: { enabled: true, chatUrl: assistedChatOrigin(env) + "/api/chat", config: await loadAssistedConfig(env, company.id) } } : {})
  });
}
__name(getPublicBook, "getPublicBook");
async function readPublicJson(request) {
  const type = request.headers.get("content-type") || "";
  if (!type.toLowerCase().includes("application/json")) return fail(415, "Expected JSON.");
  const len = Number(request.headers.get("content-length") || "0");
  if (Number.isFinite(len) && len > 8e3) return fail(413, "That request is too large.");
  const text = await request.text();
  if (text.length > 8e3) return fail(413, "That request is too large.");
  try {
    const value = JSON.parse(text);
    if (!value || typeof value !== "object" || Array.isArray(value)) return fail(400, "Expected an object.");
    return value;
  } catch {
    return fail(400, "Expected JSON.");
  }
}
__name(readPublicJson, "readPublicJson");

function bookingQuoteJson(quoted, now) {
  return quoted ? JSON.stringify({
    v: 1, basis: quoted.basis, label: quoted.label, vehicle: quoted.vehicle,
    lines: quoted.lines, notes: quoted.notes, miles: quoted.miles ?? null, minutes: quoted.minutes ?? null, at: now,
    oneWayCents: quoted.oneWayCents ?? null, roundTripFactor: quoted.roundTripFactor ?? null
  }) : null;
}
__name(bookingQuoteJson, "bookingQuoteJson");
function quoteSplitOpts(row) {
  try {
    const q = row && row.quote_json ? JSON.parse(row.quote_json) : {};
    return { oneWayCents: q.oneWayCents, factor: q.roundTripFactor };
  } catch {
    return {};
  }
}
__name(quoteSplitOpts, "quoteSplitOpts");
function readReturnWhen(tripType, date, body, onCall = false) {
  let returnDate = str(body.returnDate, 10);
  let returnTime = str(body.returnTime, 5);
  if (tripType !== "round-trip") return { returnDate: "", returnTime: "" };
  if (onCall) {
    // On call ("text when ready"): the return has a date (default the pickup date) and no pickup time.
    returnTime = "";
    if (!returnDate) returnDate = date || "";
  }
  if (returnDate && !validDate(returnDate)) return { error: "Enter a valid return date." };
  if (returnTime && !validTime(returnTime)) return { error: "Enter a valid return time." };
  if (returnDate && !returnTime && !onCall) return { error: "Enter the return time." };
  if (returnTime && !returnDate) return { error: "Enter the return date." };
  if (returnDate && date && returnDate < date) return { error: "Choose a return date on or after the pickup date." };
  return { returnDate, returnTime };
}
__name(readReturnWhen, "readReturnWhen");
function insertRequestedRide(env, row) {
  return env.DB.prepare(
    `INSERT INTO rides (id, company_id, client_id, driver_user_id, pickup_date, pickup_time, pickup, dropoff, passengers, flight, fare_cents, notes, status, payment, created_at, updated_at, approval, source, trip_type, vehicle_name, hours, quote_cents, quote_json, airport_json, luggage, stops_json, return_date, return_time, group_id, leg)
     VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, 0, ?, 'scheduled', 'unpaid', ?, ?, 'requested', 'booking-page', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(
    row.id, row.companyId, row.clientId, row.date, row.time, row.pickup, row.dropoff, row.passengers, row.flight, row.notes, row.now, row.now,
    row.tripType, row.vehicleName, row.hours, row.quoteCents, row.quoteJson, row.airportJson, row.luggage, row.stopsJson,
    row.returnDate || "", row.returnTime || "", row.groupId || "", row.leg ?? null
  );
}
__name(insertRequestedRide, "insertRequestedRide");
async function postPublicBook(request, env, slug) {
  const company = await publicBookingCompany(env, slug);
  if (!company) return fail(404, "Booking page not found.");
  if (publicBillingLocked(company)) {
    const paused = publicPausedView(company);
    return json({ ok: false, error: paused.message, closed: paused }, 403);
  }
  const trial = await companyTrial(env, company.id, company);
  if (trial && !trial.open) {
    const closed = publicClosedView(company);
    return json({ ok: false, error: closed.message, closed }, 403);
  }
  const body = await readPublicJson(request);
  if (isResponse(body)) return body;
  // Trap only fields a real browser form never autofills. "company_website" used to be
  // the honeypot name in the form; browsers filled it from a saved profile, the API
  // returned 201 with the company name, and no ride was stored.
  if (str(body.hp_extra, 200) || str(body.website, 200)) {
    return json({ ok: true, companyName: publicCompanyName(company) }, 201);
  }
  if (!await bookingAllowed(env, request, slug)) return fail(429, "Please wait a few minutes and try again.");
  const name = str(body.name, 80);
  const phone = str(body.phone, 40);
  const emailRaw = body.email;
  const email = emailRaw ? normEmail(emailRaw) : "";
  const date = str(body.date, 10);
  const time = str(body.time, 5);
  const tripTypeIn = TRIP_TYPES.includes(body.tripType) ? body.tripType : "";
  const settings = await loadBookingSettings(env, company.id);
  const rates = await loadRateSheet(env, company.id);
  const sheet = rates && rates.enabled ? rates.sheet : null;
  const classes = sheet ? await fleetClassSet(env, company.id) : /* @__PURE__ */ new Set();
  const offered = sheet ? offeredVehicles(sheet, classes, settings.capacities) : [];
  const passengers = Number(body.passengers ?? 1);
  let vehicleRow = sheet ? offered.find((v) => v.id === str(body.vehicle, 40)) || null : null;
  if (sheet && str(body.vehicle, 40) && !vehicleRow) return fail(400, "That vehicle isn't available. Choose another.");
  if (sheet && !vehicleRow && Number.isInteger(passengers)) vehicleRow = vehicleForPassengers(offered, passengers, settings.capacities);
  if (sheet && vehicleRow && Number.isInteger(passengers) && !vehiclesForPassengers([vehicleRow], passengers, settings.capacities).length) {
    return fail(400, `${vehicleRow.name} seats up to ${vehicleRow.seats}. Choose a larger vehicle.`);
  }
  const placed = applyAirportChoice(body, settings, vehicleRow ? vehicleRow.name : "");
  if (placed.error) return fail(400, placed.error);
  const stopsIn = readStops(body.stops);
  if (stopsIn.error) return fail(400, stopsIn.error);
  const stops = stopsIn.stops;
  const pickup = placed.pickup;
  const dropoff = placed.dropoff || (tripTypeIn === "hourly" ? "As directed (hourly)" : "");
  const flight = str(body.flight, 12).toUpperCase();
  const notes = str(body.notes, 2e3);
  const luggageRaw = body.luggage === "" || body.luggage == null ? null : Number(body.luggage);
  if (luggageRaw !== null && (!Number.isInteger(luggageRaw) || luggageRaw < 0 || luggageRaw > 30)) return fail(400, "Enter luggage from 0 to 30 pieces.");
  if (!name) return fail(400, "Enter your name.");
  if (phoneDigits(phone).length < 7) return fail(400, "Enter a valid mobile phone.");
  if (emailRaw && !email) return fail(400, "Enter a valid email, or leave it blank.");
  if (!validDate(date)) return fail(400, "Enter the pickup date.");
  if (date < todayIso()) return fail(400, "Choose a pickup date of today or later.");
  if (!validTime(time)) return fail(400, "Enter the pickup time.");
  if (!pickup) return fail(400, "Enter the pickup address.");
  if (!dropoff) return fail(400, "Enter the drop-off address.");
  if (!Number.isInteger(passengers) || passengers < 1 || passengers > 14) return fail(400, "Enter passengers from 1 to 14.");
  const trip = readTrip({ ...body, pickup, dropoff, vehicle: vehicleRow ? vehicleRow.id : "" }, sheet);
  trip.airport = placed.airport || null;
  if (tripTypeIn === "hourly" && trip.hours === null) return fail(400, "Choose how many hours.");
  const onCallFlag = readOnCallFlag(body);
  const mirrorStops = readMirrorStopsFlag(body);
  const ret = readReturnWhen(trip.tripType, date, body, onCallFlag === true);
  if (ret.error) return fail(400, ret.error);
  // Server-side estimate only. Any price fields in the request body are ignored.
  // A trip with stops gets no automatic estimate: the operator prices it on approval.
  const q = sheet && !stops.length ? await quoteTrip(env, request, company.id, sheet, trip, true) : null;
  const quoted = q && q.available ? q : null;
  const now = Date.now();
  const existingClients = await env.DB.prepare("SELECT id, name, phone, email, notes FROM clients WHERE company_id = ? LIMIT 500").bind(company.id).all();
  let clientId;
  const match = (existingClients.results || []).find((row) => phonesMatch(row.phone, phone));
  if (match) {
    clientId = match.id;
    if (email && !match.email) {
      await env.DB.prepare("UPDATE clients SET email = ?, updated_at = ? WHERE company_id = ? AND id = ?").bind(email, now, company.id, clientId).run();
    }
  } else {
    clientId = crypto.randomUUID();
    await env.DB.prepare("INSERT INTO clients (id, company_id, name, phone, email, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").bind(clientId, company.id, name, phone, email, "", now, now).run();
  }
  const bookingSchema = await hasBookingSchema(env);
  const twoLeg = bookingSchema && wantsTwoLegBooking(trip.tripType, ret.returnDate, ret.returnTime, onCallFlag);
  const split = twoLeg || shouldSplitRoundTrip(trip.tripType, date, ret.returnDate, ret.returnTime);
  const sameDayReturn = !!(trip.tripType === "round-trip" && ret.returnDate && ret.returnTime && !split);
  const leg2 = buildLeg2Defaults(
    { date, pickup, dropoff, stops },
    { date: ret.returnDate || date, time: ret.returnTime, onCall: onCallFlag === true || (twoLeg && !ret.returnTime), mirrorStops, ...(twoLeg && body.returnDropoff ? { dropoff: str(body.returnDropoff, 200) } : {}), ...(twoLeg && Array.isArray(body.returnStops) ? { stops: readStops(body.returnStops).stops || [] } : {}), ...(twoLeg && body.returnPickup ? { pickup: str(body.returnPickup, 200) } : {}) }
  );
  const fares = quoted ? splitRoundTripFareCents(quoted.totalCents, { oneWayCents: quoted.oneWayCents, factor: quoted.roundTripFactor }) : { outboundCents: 0, returnCents: 0 };
  const rideId = crypto.randomUUID();
  const returnId = split ? crypto.randomUUID() : "";
  const groupId = split ? roundTripGroupId(rideId) : "";
  const bookingId = twoLeg ? bookingIdFor(rideId) : "";
  const qJson = bookingQuoteJson(quoted, now);
  const base = {
    companyId: company.id, clientId, passengers, flight, notes, now,
    tripType: trip.tripType, vehicleName: trip.vehicleName, hours: trip.tripType === "hourly" ? trip.hours : null,
    quoteJson: qJson, luggage: luggageRaw
  };
  const statements = [
    insertRequestedRide(env, {
      ...base, id: rideId, date, time, pickup, dropoff,
      quoteCents: quoted ? (split ? fares.outboundCents : quoted.totalCents) : null,
      airportJson: placed.airport ? JSON.stringify(placed.airport) : null,
      stopsJson: stopsToStored(stops),
      returnDate: sameDayReturn ? ret.returnDate : "",
      returnTime: sameDayReturn ? ret.returnTime : "",
      groupId, leg: split ? 1 : null
    })
  ];
  if (split) {
    const backAirport = flipAirport(placed.airport);
    statements.push(insertRequestedRide(env, {
      ...base, id: returnId, date: twoLeg ? leg2.date : ret.returnDate, time: twoLeg ? leg2.time : ret.returnTime,
      pickup: twoLeg ? leg2.pickup : dropoff, dropoff: twoLeg ? leg2.dropoff : pickup,
      quoteCents: quoted ? fares.returnCents : null,
      airportJson: backAirport ? JSON.stringify(backAirport) : null,
      stopsJson: stopsToStored(twoLeg ? leg2.stops : []),
      returnDate: "", returnTime: "", groupId, leg: 2
    }));
    if (twoLeg) {
      statements.push(...bookingContainerStatements(env, {
        bookingId, companyId: company.id, clientId, groupId, leg1Id: rideId, leg2Id: returnId, now,
        contactName: name, contactPhone: phone, contactEmail: email,
        quoteCents: quoted ? quoted.totalCents : null, totalCents: null, status: "pending_approval",
        returnMode: leg2.returnMode, mirrorStops, notes, source: "booking-page",
        leg1Split: quoted ? fares.outboundCents : null, leg2Split: quoted ? fares.returnCents : null
      }));
    }
  }
  await env.DB.batch(statements);
  await autoRestoreClient(env, company.id, clientId, rideId, "", "booking-page");
  if (vapidConfigured(env)) inBackground(request, () => notifyOwnersNewRequest(env, company.id, rideId));
  const view = quoted ? quoteView(quoted, publicCompanyName(company)) : null;
  return json({
    ok: true,
    companyName: publicCompanyName(company),
    estimate: view ? { total: view.total, estimate: view.estimate, label: view.label, confirm: view.confirm } : null,
    trip: { pickup, dropoff, stops, vehicle: trip.vehicleName || "", airport: placed.airport ? airportSummary(placed.airport) : "", meeting: riderMeetingNote(placed.airport) }
  }, 201);
}
__name(postPublicBook, "postPublicBook");
// Dec 3, 2026: preferred-driver auto-assign. Fleets only (a solo account's only driver is the owner).
// "Unavailable" means the driver is off the roster (removed) or already has another non-cancelled ride that
// day. There is no availability calendar. Approval never falls back (the ride stays unassigned with a
// warning); dispatcher-created and confirmed recurring rides fall back to the next available driver.
async function clientPreferredDriver(env, companyId, clientId) {
  try {
    const row = await env.DB.prepare("SELECT preferred_driver_user_id AS id FROM clients WHERE company_id = ? AND id = ?").bind(companyId, clientId).first();
    return row && row.id ? row.id : null;
  } catch {
    return null;
  }
}
__name(clientPreferredDriver, "clientPreferredDriver");
async function driverBookedOn(env, companyId, driverId, dates, excludeRideIds) {
  const skip = excludeRideIds.filter(Boolean);
  for (const date of dates.filter(Boolean)) {
    const marks = skip.map(() => "?").join(", ");
    const row = await env.DB.prepare(
      `SELECT 1 AS hit FROM rides WHERE company_id = ? AND driver_user_id = ? AND pickup_date = ? AND status != 'cancelled'${skip.length ? ` AND id NOT IN (${marks})` : ""} LIMIT 1`
    ).bind(companyId, driverId, date, ...skip).first();
    if (row) return date;
  }
  return "";
}
__name(driverBookedOn, "driverBookedOn");
async function driverFirstName(env, companyId, driverId) {
  const row = await env.DB.prepare("SELECT name FROM drivers WHERE company_id = ? AND user_id = ?").bind(companyId, driverId).first();
  return row && row.name ? firstNameOf(row.name) : "Your preferred driver";
}
__name(driverFirstName, "driverFirstName");
function firstNameOf(name) {
  const first = String(name || "").trim().split(/\s+/)[0] || "";
  return first.slice(0, 40);
}
__name(firstNameOf, "firstNameOf");
async function pickDriver(env, user, clientId, dates, { fallback = false, excludeRideIds = [] } = {}) {
  const none = { driverId: null, autoAssigned: false, fellBack: false, warning: "" };
  if (user.accountKind !== "fleet") return none;
  const preferred = await clientPreferredDriver(env, user.companyId, clientId);
  if (!preferred) return none;
  const onRoster = await activeDriver(env, user.companyId, preferred);
  const docsBlock = onRoster ? await driverAssignBlock(env, user.companyId, preferred) : "";
  const bookedOn = onRoster && !docsBlock ? await driverBookedOn(env, user.companyId, preferred, dates, excludeRideIds) : "";
  if (onRoster && !docsBlock && !bookedOn) return { driverId: preferred, autoAssigned: true, fellBack: false, warning: "" };
  const name = await driverFirstName(env, user.companyId, preferred);
  const why = !onRoster ? "is no longer on the roster" : docsBlock ? "does not have approved documents yet" : "is already booked on " + bookedOn;
  if (fallback) {
    const rows = await env.DB.prepare(
      `${DRIVER_ROWS} AND m.role = 'driver' ORDER BY COALESCE(NULLIF(d.name, ''), u.email) COLLATE NOCASE`
    ).bind(user.companyId).all();
    for (const row of rows.results || []) {
      if (row.id === preferred) continue;
      if (await driverAssignBlock(env, user.companyId, row.id)) continue;
      if (await driverBookedOn(env, user.companyId, row.id, dates, excludeRideIds)) continue;
      return { driverId: row.id, autoAssigned: true, fellBack: true, warning: name + " " + why + ", so this ride went to " + firstNameOf(row.driver_name || "") + " instead. Change the driver if you prefer." };
    }
  }
  return { driverId: null, autoAssigned: false, fellBack: false, warning: name + " " + why + ". This ride is unassigned: choose a driver." };
}
__name(pickDriver, "pickDriver");
function driverNote(pick) {
  const p = pick || {};
  return { autoAssigned: !!p.autoAssigned, driverFellBack: !!p.fellBack, driverWarning: p.warning || "" };
}
__name(driverNote, "driverNote");
async function decideBooking(request, env, id, decision) {
  const user = await authed(request, env, true);
  if (isResponse(user)) return user;
  const denied = ownerOnly(user);
  if (denied) return denied;
  const existing = await ownedRide(env, user, id);
  if (!existing) return fail(404, "Ride not found.");
  if (existing.approval !== "requested") return fail(409, "This request has already been decided.");
  const now = Date.now();
  let result;
  let pick = null;
  if (decision === "approve") {
    // Declining always works; approving a new request is paused once the trial has ended.
    const trial = await companyTrial(env, user.companyId);
    if (trial && !trial.open) return trialBlocked();
    let finalCents = null;
    const type = request.headers.get("content-type") || "";
    const body = type.toLowerCase().includes("application/json") ? await readJson(request) : {};
    if (isResponse(body)) return body;
    // A typed final price is required. The estimate is only a suggestion and is never used silently.
    const fareRaw = typeof body.fare === "string" ? body.fare.trim() : body.fare;
    if (fareRaw === void 0 || fareRaw === null || fareRaw === "") return fail(400, "Enter the final price to approve.");
    finalCents = parseFare(fareRaw);
    if (finalCents === null) return fail(400, "Enter the final price in dollars, such as 125 or 125.50.");
    let driverId = user.accountKind === "individual" ? user.userId : existing.driver_user_id;
    const twoLegOnApprove = !isSplitLeg(existing) && await hasBookingSchema(env) && wantsTwoLegBooking(existing.trip_type, existing.return_date, existing.return_time, null);
    const splitOnApprove = twoLegOnApprove || (!isSplitLeg(existing) && shouldSplitRoundTrip(existing.trip_type, existing.pickup_date, existing.return_date, existing.return_time));
    if (user.accountKind === "fleet") {
      if (body.driverUserId !== void 0) {
        // The dispatcher's choice on the approve form wins. "" or null means leave it unassigned.
        const chosen = await scheduleDriverFor(env, user, body.driverUserId === null || body.driverUserId === "" ? null : str(body.driverUserId, 36), { gate: true });
        if (chosen.error) return chosen.error;
        driverId = chosen.driverId;
        if (driverId && body.force !== true) {
          const clash = await driverClash(env, user.companyId, driverId, existing.pickup_date, existing.pickup_time, existing.id);
          if (clash) return clash;
        }
      } else if (!existing.driver_user_id) {
        pick = await pickDriver(env, user, existing.client_id, splitOnApprove ? [existing.pickup_date, existing.return_date] : [existing.pickup_date], { fallback: false, excludeRideIds: [existing.id] });
        driverId = pick.driverId;
      } else {
        const blocked = await driverAssignBlock(env, user.companyId, existing.driver_user_id);
        if (blocked) return fail(409, blocked);
      }
    }
    if (splitOnApprove) {
      const fares = splitRoundTripFareCents(finalCents, quoteSplitOpts(existing));
      const returnId = crypto.randomUUID();
      const groupId = roundTripGroupId(existing.id);
      const backAirport = flipAirport(parseStoredAirport(existing.airport_json));
      const approveLeg2 = buildLeg2Defaults(
        { date: existing.pickup_date, pickup: existing.pickup, dropoff: existing.dropoff, stops: parseStoredStops(existing.stops_json) },
        { date: existing.return_date, time: existing.return_time, mirrorStops: true }
      );
      const approveBookingId = twoLegOnApprove ? bookingIdFor(existing.id) : "";
      try {
        const approveStmts = [
          env.DB.prepare("UPDATE rides SET approval = 'approved', status = 'scheduled', driver_user_id = ?, fare_cents = ?, return_date = '', return_time = '', group_id = ?, leg = 1, updated_at = ? WHERE company_id = ? AND id = ? AND approval = 'requested'").bind(driverId, fares.outboundCents, groupId, now, user.companyId, id),
          env.DB.prepare(
            `INSERT INTO rides (id, company_id, client_id, driver_user_id, pickup_date, pickup_time, pickup, dropoff, passengers, flight, fare_cents, notes, status, payment, created_at, updated_at, approval, source, trip_type, vehicle_name, hours, quote_cents, quote_json, airport_json, luggage, stops_json, return_date, return_time, group_id, leg)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'scheduled', 'unpaid', ?, ?, 'approved', ?, ?, ?, ?, ?, ?, ?, ?, '', '', ?, 2)`
          ).bind(
            returnId, user.companyId, existing.client_id, driverId, existing.return_date, existing.return_time, existing.dropoff, existing.pickup,
            existing.passengers, existing.flight, fares.returnCents, existing.notes, now, now, existing.source || "booking-page",
            existing.trip_type, existing.vehicle_name, existing.hours, existing.quote_cents, existing.quote_json,
            backAirport ? JSON.stringify(backAirport) : null, existing.luggage, stopsToStored(twoLegOnApprove ? approveLeg2.stops : []), groupId
          )
        ];
        if (twoLegOnApprove) {
          approveStmts[1] = env.DB.prepare(
            "INSERT INTO rides (id, company_id, client_id, driver_user_id, pickup_date, pickup_time, pickup, dropoff, passengers, flight, fare_cents, notes, status, payment, created_at, updated_at, approval, source, trip_type, vehicle_name, hours, quote_cents, quote_json, airport_json, luggage, stops_json, return_date, return_time, group_id, leg)" +
            " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'scheduled', 'unpaid', ?, ?, 'approved', ?, ?, ?, ?, ?, ?, ?, ?, ?, '', '', ?, 2)"
          ).bind(
            returnId, user.companyId, existing.client_id, driverId, approveLeg2.date, approveLeg2.time, approveLeg2.pickup, approveLeg2.dropoff,
            existing.passengers, existing.flight, fares.returnCents, existing.notes, now, now, existing.source || "booking-page",
            existing.trip_type, existing.vehicle_name, existing.hours, existing.quote_cents, existing.quote_json,
            backAirport ? JSON.stringify(backAirport) : null, existing.luggage, stopsToStored(approveLeg2.stops), groupId
          );
          const c = await env.DB.prepare("SELECT name, phone, email FROM clients WHERE company_id = ? AND id = ?").bind(user.companyId, existing.client_id).first();
          approveStmts.push(...bookingContainerStatements(env, {
            bookingId: approveBookingId, companyId: user.companyId, clientId: existing.client_id, groupId, leg1Id: id, leg2Id: returnId, now,
            contactName: c ? c.name : "", contactPhone: c ? c.phone : "", contactEmail: c ? c.email : "",
            quoteCents: existing.quote_cents ?? null, totalCents: finalCents, status: "scheduled",
            returnMode: "scheduled", mirrorStops: true, notes: existing.notes, source: existing.source || "booking-page",
            leg1Split: fares.outboundCents, leg2Split: fares.returnCents
          }));
        }
        await env.DB.batch(approveStmts);
      } catch (error) {
        if (isConstraintError(error)) return fail(409, "This request has already been decided.");
        throw error;
      }
      result = { meta: { changes: 1 } };
      queueRideAlert(request, env, user, id, driverId, "assigned");
      queueRideAlert(request, env, user, returnId, driverId, "assigned");
      const row = await ownedRide(env, user, id);
      const back = await ownedRide(env, user, returnId);
      return json({ ok: true, ride: row ? rideJson(row, user.role) : null, returnRide: back ? rideJson(back, user.role) : null, groupId, ids: [id, returnId], ...driverNote(pick) });
    }
    if (existing.booking_id && existing.group_id && await hasBookingSchema(env)) {
      // Two-leg booking request: approving either leg approves its still-requested sibling too (one request, one decision).
      const legs = await bookingLegs(env, user.companyId, existing.booking_id);
      const leg1 = legs.leg1 || existing;
      const leg2 = legs.leg2;
      // The approve form is per leg and pre-fills that leg's estimate share, so the typed price is this leg's fare.
      // The sibling leg keeps the fare share it was given (its estimate share), unless it already has its own.
      const target = existing;
      const sibling = leg1 && leg1.id === target.id ? leg2 : leg1;
      const siblingCents = sibling ? (Number(sibling.fare_cents) || Number(sibling.quote_cents) || 0) : 0;
      const stmts = [env.DB.prepare("UPDATE rides SET approval = 'approved', status = 'scheduled', driver_user_id = COALESCE(driver_user_id, ?), fare_cents = ?, fare_split = ?, updated_at = ? WHERE company_id = ? AND id = ? AND approval = 'requested'").bind(driverId, finalCents, finalCents, now, user.companyId, target.id)];
      if (sibling && sibling.approval === "requested") stmts.push(env.DB.prepare("UPDATE rides SET approval = 'approved', status = 'scheduled', driver_user_id = COALESCE(driver_user_id, ?), fare_cents = ?, fare_split = ?, updated_at = ? WHERE company_id = ? AND id = ? AND approval = 'requested'").bind(driverId, siblingCents, siblingCents, now, user.companyId, sibling.id));
      stmts.push(env.DB.prepare("UPDATE bookings SET total_cents = ?, status = 'scheduled', updated_at = ? WHERE company_id = ? AND id = ?").bind(finalCents + siblingCents, now, user.companyId, existing.booking_id));
      try {
        const out = await env.DB.batch(stmts);
        result = { meta: { changes: out[0] && out[0].meta ? out[0].meta.changes : 0 } };
      } catch (error) {
        if (isConstraintError(error)) return fail(409, "This request has already been decided.");
        throw error;
      }
      if (!result.meta.changes) return fail(409, "This request has already been decided.");
      queueRideAlert(request, env, user, leg1.id, driverId, "assigned");
      if (leg2) queueRideAlert(request, env, user, leg2.id, driverId, "assigned");
      const row = await ownedRide(env, user, target.id);
      const back = sibling ? await ownedRide(env, user, sibling.id) : null;
      return json({ ok: true, ride: row ? rideJson(row, user.role) : null, returnRide: back ? rideJson(back, user.role) : null, groupId: existing.group_id, bookingId: existing.booking_id, ids: [target.id, sibling ? sibling.id : ""].filter(Boolean), ...driverNote(pick) });
    }
    result = await env.DB.prepare("UPDATE rides SET approval = 'approved', status = 'scheduled', driver_user_id = ?, fare_cents = ?, updated_at = ? WHERE company_id = ? AND id = ? AND approval = 'requested'").bind(driverId, finalCents, now, user.companyId, id).run();
    if (result.meta.changes) queueRideAlert(request, env, user, id, driverId, "assigned");
  } else if (existing.group_id) {
    result = await env.DB.prepare("UPDATE rides SET approval = 'declined', status = 'cancelled', updated_at = ? WHERE company_id = ? AND group_id = ? AND approval = 'requested'").bind(now, user.companyId, existing.group_id).run();
  } else {
    result = await env.DB.prepare("UPDATE rides SET approval = 'declined', status = 'cancelled', updated_at = ? WHERE company_id = ? AND id = ? AND approval = 'requested'").bind(now, user.companyId, id).run();
  }
  if (!result.meta.changes) return fail(409, "This request has already been decided.");
  const row = await ownedRide(env, user, id);
  return json({ ok: true, ride: row ? rideJson(row, user.role) : null, ...driverNote(pick) });
}
__name(decideBooking, "decideBooking");

// ---- Rate sheet + instant quotes (draft, Nov 10, 2026) ----
// Prices are always computed here from the company's saved rate sheet. The booking page only
// displays what this returns; any price a browser sends is ignored.
async function limitHit(env, bucket, maxHits, windowMs) {
  const now = Date.now();
  const row = await env.DB.prepare("SELECT hits, window_started FROM booking_limits WHERE bucket = ?").bind(bucket).first();
  if (!row || now - row.window_started > windowMs) {
    await env.DB.prepare(
      `INSERT INTO booking_limits (bucket, hits, window_started) VALUES (?, 1, ?)
       ON CONFLICT(bucket) DO UPDATE SET hits = 1, window_started = excluded.window_started`
    ).bind(bucket, now).run();
    return true;
  }
  if (row.hits >= maxHits) return false;
  await env.DB.prepare("UPDATE booking_limits SET hits = hits + 1 WHERE bucket = ?").bind(bucket).run();
  return true;
}
__name(limitHit, "limitHit");
async function loadRateSheet(env, companyId) {
  const row = await env.DB.prepare("SELECT enabled, sheet_json, updated_at FROM rate_sheets WHERE company_id = ?").bind(companyId).first();
  if (!row) return null;
  let sheet = null;
  try {
    sheet = JSON.parse(row.sheet_json || "{}");
  } catch {
    sheet = null;
  }
  if (!sheet || sheet.version !== 1 || !Array.isArray(sheet.vehicles) || !sheet.vehicles.length) return { enabled: false, sheet: null, updatedAt: row.updated_at };
  return { enabled: !!row.enabled, sheet, updatedAt: row.updated_at };
}
__name(loadRateSheet, "loadRateSheet");
// Owner switch "Use distance pricing on the booking page" (like Iron Gate CRM More). Stored inside the
// company's rate_sheets.sheet_json as distancePricing: false. Missing = on, so existing companies keep
// today's booking-page prices. Off: the booking page gives no road-distance price for one-way/round trips
// (the rider sees "Price on request"); flat fares and hourly estimates are unchanged. The owner's
// "Try a quote" is not affected.
function distancePricingOn(sheet) {
  return !(sheet && sheet.distancePricing === false);
}
__name(distancePricingOn, "distancePricingOn");
async function getRateSheet(request, env) {
  const user = await authed(request, env, false);
  if (isResponse(user)) return user;
  const denied = ownerOnly(user);
  if (denied) return denied;
  const saved = await loadRateSheet(env, user.companyId);
  return json({
    ok: true,
    enabled: !!(saved && saved.enabled),
    rateSheet: saved && saved.sheet ? sheetForEditor(saved.sheet) : null,
    updatedAt: saved ? saved.updatedAt : null,
    distanceLookup: routingProvider(env, request) !== "none",
    distancePricing: distancePricingOn(saved && saved.sheet)
  });
}
__name(getRateSheet, "getRateSheet");
async function putRateSheet(request, env) {
  const user = await authed(request, env, true);
  if (isResponse(user)) return user;
  const denied = ownerOnly(user);
  if (denied) return denied;
  const body = await readJson(request);
  if (isResponse(body)) return body;
  const enabled = body.enabled === true;
  const parsed = validateRateSheet(body.rateSheet);
  if (parsed.error) return fail(400, parsed.error);
  // Keep the stored distance-pricing switch unless this save sends it.
  const previous = await loadRateSheet(env, user.companyId);
  let distancePricing = distancePricingOn(previous && previous.sheet);
  if (typeof body.distancePricing === "boolean") distancePricing = body.distancePricing;
  if (!distancePricing) parsed.sheet.distancePricing = false;
  const now = Date.now();
  await env.DB.prepare(
    `INSERT INTO rate_sheets (company_id, enabled, sheet_json, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(company_id) DO UPDATE SET enabled = excluded.enabled, sheet_json = excluded.sheet_json, updated_at = excluded.updated_at`
  ).bind(user.companyId, enabled ? 1 : 0, JSON.stringify(parsed.sheet), now).run();
  return json({ ok: true, enabled, rateSheet: sheetForEditor(parsed.sheet), updatedAt: now, distanceLookup: routingProvider(env, request) !== "none", distancePricing });
}
__name(putRateSheet, "putRateSheet");
function readTrip(body, sheet) {
  const tripType = TRIP_TYPES.includes(body.tripType) ? body.tripType : "";
  const vehicleId = str(body.vehicle, 40);
  const vehicle = sheet && Array.isArray(sheet.vehicles) ? sheet.vehicles.find((v) => v.id === vehicleId) : null;
  const hoursNum = Number(body.hours);
  // Hours are kept whatever the trip type: an hourly trip needs them, and for other trip types the quote
  // uses hourly pricing when hours are given (and the vehicle has an hourly rate).
  const hours = Number.isFinite(hoursNum) && hoursNum > 0 && hoursNum <= 24 && Math.round(hoursNum * 2) === hoursNum * 2 ? hoursNum : null;
  const passengers = Number(body.passengers ?? 1);
  return {
    tripType,
    vehicle: vehicle ? vehicle.id : "",
    vehicleName: vehicle ? vehicle.name : "",
    hours,
    pickup: str(body.pickup, 200),
    dropoff: str(body.dropoff, 200),
    passengers: Number.isInteger(passengers) ? passengers : 1
  };
}
__name(readTrip, "readTrip");
// Road distance. Google Routes API (Compute Routes Essentials) when the GOOGLE_MAPS_SERVER_KEY
// secret is set; otherwise no distance, and the quote falls back to flat fares / hourly / "operator
// will confirm". QUOTE_DEV_FAKE_ROUTE=1 (local .dev.vars only, and only on localhost) returns a
// made-up distance so the distance path can be tested without a key.
function routingProvider(env, request) {
  if (env.GOOGLE_MAPS_SERVER_KEY) return "google";
  if (env.QUOTE_DEV_FAKE_ROUTE === "1") {
    const host = new URL(request.url).hostname;
    if (host === "127.0.0.1" || host === "localhost") return "fake";
  }
  return "none";
}
__name(routingProvider, "routingProvider");
// Bare place names near the company's base (Dec 11, 2026): "Roswell" alone was read by Google Routes as Roswell, NM.
// The company's base is its concierge base point, else its business address (Business details) placed on the map.
// Tests only: on localhost, ROUTES_TEST_BASE (a local mock URL) stands in for Google Routes.
function routesTestBase(env, request) {
  const test = env && env.ROUTES_TEST_BASE;
  const host = new URL(request.url).hostname;
  if (test && (host === "127.0.0.1" || host === "localhost")) return String(test).replace(/\/+$/, "");
  return "https://routes.googleapis.com";
}
__name(routesTestBase, "routesTestBase");
async function companyBasePoint(env, request, companyId) {
  try {
    const row = await env.DB.prepare("SELECT base_lat, base_lng FROM cb_company_settings WHERE company_id = ?").bind(companyId).first();
    if (row && Number.isFinite(row.base_lat) && Number.isFinite(row.base_lng)) return { lat: row.base_lat, lng: row.base_lng };
  } catch {
  }
  try {
    const inv = await env.DB.prepare("SELECT address FROM invoice_settings WHERE company_id = ?").bind(companyId).first();
    const address = inv && String(inv.address || "").replace(/\s+/g, " ").trim();
    if (address && address.length >= 4) return lookupPoint(env, address, fetch, request).then((r) => r.point);
  } catch {
  }
  return null;
}
__name(companyBasePoint, "companyBasePoint");
async function resolveBarePlaces(env, request, companyId, pickup, dropoff) {
  if (!isBarePlaceName(pickup) && !isBarePlaceName(dropoff)) return { pickup, dropoff, tag: "" };
  const base = await companyBasePoint(env, request, companyId);
  if (!base) return { pickup, dropoff, tag: "" };
  const [pa, pb] = await Promise.all([
    isBarePlaceName(pickup) ? nearestSameNamePlace(env, pickup, base, fetch, request) : null,
    isBarePlaceName(dropoff) ? nearestSameNamePlace(env, dropoff, base, fetch, request) : null
  ]);
  return {
    pickup: pa ? pa.address : pickup,
    dropoff: pb ? pb.address : dropoff,
    tag: "|base:" + base.lat.toFixed(3) + "," + base.lng.toFixed(3)
  };
}
__name(resolveBarePlaces, "resolveBarePlaces");
async function routeMiles(env, request, companyId, pickup, dropoff) {
  const provider = routingProvider(env, request);
  if (provider === "none") return null;
  const typedA = pickup.toLowerCase().replace(/\s+/g, " ").trim();
  const typedB = dropoff.toLowerCase().replace(/\s+/g, " ").trim();
  if (typedA.length < 4 || typedB.length < 4 || typedA === typedB) return null;
  const resolved = provider === "google" ? await resolveBarePlaces(env, request, companyId, pickup, dropoff) : { pickup, dropoff, tag: "" };
  pickup = resolved.pickup;
  dropoff = resolved.dropoff;
  const a = pickup.toLowerCase().replace(/\s+/g, " ").trim();
  const b = dropoff.toLowerCase().replace(/\s+/g, " ").trim();
  if (a.length < 4 || b.length < 4) return null;
  if (provider === "fake") {
    if (/far away/.test(a + " " + b)) return { miles: 640, minutes: 560 };
    const h = parseInt((await sha256Hex(a + "|" + b)).slice(0, 6), 16);
    const miles = 5 + (h % 350) / 10;
    return { miles, minutes: Math.round(miles * 1.6) };
  }
  const cacheKey = new Request("https://route-cache.nudgedispatch.invalid/v1/" + await sha256Hex(provider + "|" + a + "|" + b + resolved.tag));
  const cache = typeof caches !== "undefined" ? caches.default : null;
  if (cache) {
    try {
      const hit = await cache.match(cacheKey);
      if (hit) {
        const j = await hit.json();
        return j && j.miles > 0 ? j : null;
      }
    } catch {
    }
  }
  // Cost guard: at most 500 uncached lookups per company per day (well inside Google's 10,000 free/month for one busy company).
  if (!await limitHit(env, "route:" + companyId, 500, 24 * 60 * 60 * 1e3)) return null;
  let result = null;
  try {
    const routesBase = routesTestBase(env, request);
    const r = await fetch(routesBase + "/directions/v2:computeRoutes", {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": env.GOOGLE_MAPS_SERVER_KEY, "x-goog-fieldmask": "routes.distanceMeters,routes.duration" },
      // TRAFFIC_UNAWARE + only distance/duration keeps this on the Compute Routes Essentials SKU.
      body: JSON.stringify({ origin: { address: pickup }, destination: { address: dropoff }, travelMode: "DRIVE", routingPreference: "TRAFFIC_UNAWARE", regionCode: "us", units: "IMPERIAL" }),
      signal: AbortSignal.timeout(4e3)
    });
    if (r.ok) {
      const j = await r.json();
      const route = j && j.routes && j.routes[0];
      if (route && route.distanceMeters > 0) {
        const secs = parseInt(String(route.duration || "0").replace("s", ""), 10) || 0;
        result = { miles: Math.round(route.distanceMeters / 160.9344) / 10, minutes: Math.round(secs / 60) };
      }
    } else {
      console.log(JSON.stringify({ level: "warn", msg: "routes", status: r.status }));
    }
  } catch (error) {
    console.log(JSON.stringify({ level: "warn", msg: "routes", name: error instanceof Error ? error.name : "Error" }));
    return null;
  }
  if (cache) {
    try {
      await cache.put(cacheKey, new Response(JSON.stringify(result || { miles: 0 }), { headers: { "content-type": "application/json", "cache-control": "max-age=" + (result ? 604800 : 3600) } }));
    } catch {
    }
  }
  return result;
}
__name(routeMiles, "routeMiles");
// Nearest drivers for a ride (Dec 9, 2026). Owner only. Uses ONLY locations Nudge already holds: a driver who is
// sharing on a ride right now with a fix newer than LOC_TTL_MS. One Google Routes matrix call (server key) turns those
// positions into drive distance and minutes to this ride's pickup; the answer carries names, miles, minutes and fix age,
// never coordinates, and nothing about it reaches a rider or the public pages. Drivers who aren't sharing aren't listed.
async function driverEtas(env, request, companyId, pickup, drivers) {
  const provider = routingProvider(env, request);
  if (provider === "none" || !drivers.length || String(pickup || "").trim().length < 4) return null;
  if (provider === "fake") {
    const out = [];
    for (const d of drivers) {
      const h = parseInt((await sha256Hex(d.lat + "," + d.lng + "|" + String(pickup).toLowerCase())).slice(0, 6), 16);
      const miles = 1 + (h % 290) / 10;
      out.push({ miles: Math.round(miles * 10) / 10, minutes: Math.round(miles * 2) });
    }
    return out;
  }
  // Cost guard: at most 200 lookups per company per day.
  if (!await limitHit(env, "nearest:" + companyId, 200, 24 * 60 * 60 * 1e3)) return null;
  try {
    const r = await fetch("https://routes.googleapis.com/distanceMatrix/v2:computeRouteMatrix", {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": env.GOOGLE_MAPS_SERVER_KEY, "x-goog-fieldmask": "originIndex,distanceMeters,duration,condition" },
      body: JSON.stringify({
        origins: drivers.map((d) => ({ waypoint: { location: { latLng: { latitude: d.lat, longitude: d.lng } } } })),
        destinations: [{ waypoint: { address: pickup } }],
        travelMode: "DRIVE",
        routingPreference: "TRAFFIC_UNAWARE",
        regionCode: "us"
      }),
      signal: AbortSignal.timeout(5e3)
    });
    if (!r.ok) {
      console.log(JSON.stringify({ level: "warn", msg: "nearest drivers", status: r.status }));
      return null;
    }
    const rows = await r.json();
    const out = drivers.map(() => null);
    for (const row of Array.isArray(rows) ? rows : []) {
      const i = Number(row.originIndex);
      if (!Number.isInteger(i) || i < 0 || i >= out.length || row.condition !== "ROUTE_EXISTS" || !(row.distanceMeters >= 0)) continue;
      const secs = parseInt(String(row.duration || "0").replace("s", ""), 10) || 0;
      out[i] = { miles: Math.round(row.distanceMeters / 160.9344) / 10, minutes: Math.round(secs / 60) };
    }
    return out;
  } catch (error) {
    console.log(JSON.stringify({ level: "warn", msg: "nearest drivers", name: error instanceof Error ? error.name : "Error" }));
    return null;
  }
}
__name(driverEtas, "driverEtas");
async function getNearestDrivers(request, env, rideId) {
  const user = await authed(request, env, false);
  if (isResponse(user)) return user;
  const denied = ownerOnly(user);
  if (denied) return denied;
  if (user.accountKind !== "fleet") return fail(403, "Nearest drivers is for fleet accounts.");
  const ride = await ownedRide(env, user, rideId);
  if (!ride) return fail(404, "Ride not found.");
  if (ride.status === "completed" || ride.status === "cancelled") return fail(409, "This ride is already finished.");
  const now = Date.now();
  const rows = await env.DB.prepare(
    `SELECT dl.user_id, dl.lat, dl.lng, dl.fix_at, d.name, d.vehicle
     FROM driver_locations dl JOIN drivers d ON d.user_id = dl.user_id AND d.company_id = dl.company_id AND d.deleted_at IS NULL
     WHERE dl.company_id = ? AND dl.sharing = 1 AND dl.lat IS NOT NULL AND dl.lng IS NOT NULL AND dl.fix_at IS NOT NULL AND dl.fix_at >= ?
     ORDER BY dl.fix_at DESC`
  ).bind(user.companyId, now - LOC_TTL_MS).all();
  const seen = new Set();
  const fresh = [];
  for (const row of rows.results || []) {
    if (seen.has(row.user_id)) continue;
    seen.add(row.user_id);
    fresh.push(row);
    if (fresh.length >= 15) break;
  }
  const etas = await driverEtas(env, request, user.companyId, ride.pickup, fresh.map((row) => ({ lat: row.lat, lng: row.lng })));
  const drivers = fresh.map((row, i) => ({
    id: row.user_id,
    name: row.name || "",
    vehicle: row.vehicle || "",
    miles: etas && etas[i] ? etas[i].miles : null,
    minutes: etas && etas[i] ? etas[i].minutes : null,
    ageMinutes: Math.max(0, Math.round((now - row.fix_at) / 6e4)),
    assigned: row.user_id === ride.driver_user_id
  })).sort((a, b) => (a.minutes === null ? 1e9 : a.minutes) - (b.minutes === null ? 1e9 : b.minutes) || a.ageMinutes - b.ageMinutes);
  return json({
    ok: true,
    rideId: ride.id,
    drivers,
    distances: !!etas,
    note: drivers.length ? (etas ? "" : "Distances are not available right now.") : "No drivers are sharing a fresh location. Only drivers on a ride who share their location show here."
  });
}
__name(getNearestDrivers, "getNearestDrivers");
// bookingPage: true for the public booking page (quote and submit), which honours the owner's
// distance-pricing switch. The owner's Try a quote passes false.
const DISTANCE_OFF_MESSAGE = "Send the request and the operator will confirm the price.";
async function quoteTrip(env, request, companyId, sheet, trip, bookingPage = false) {
  if (!sheet || !trip.vehicle) return null;
  const req = { tripType: trip.tripType || "one-way", vehicle: trip.vehicle, pickup: trip.pickup, dropoff: trip.dropoff, hours: trip.hours, passengers: trip.passengers, airport: trip.airport || null };
  const wantsDistance = needsDistance(sheet, req);
  if (bookingPage && wantsDistance && !distancePricingOn(sheet)) {
    return { available: false, reason: "distance-off", message: DISTANCE_OFF_MESSAGE };
  }
  const route = wantsDistance ? await routeMiles(env, request, companyId, trip.pickup, trip.dropoff) : null;
  return computeQuote(sheet, req, route);
}
__name(quoteTrip, "quoteTrip");
function quoteView(q, companyName) {
  if (!q) return null;
  if (!q.available) return { available: false, message: q.message || "" };
  return {
    available: true,
    total: formatCents(q.totalCents),
    totalCents: q.totalCents,
    basis: q.basis,
    estimate: q.basis === "distance",
    label: q.label,
    vehicle: q.vehicle,
    lines: q.lines.map((line) => ({ label: line.label, amount: formatCents(line.cents) })),
    notes: q.notes || [],
    miles: q.miles ?? null,
    minutes: q.minutes ?? null,
    confirm: "Final price confirmed by " + String(companyName || "the operator").replace(/\.+$/, "") + " when they approve."
  };
}
__name(quoteView, "quoteView");
async function postPublicQuote(request, env, slug) {
  const company = await publicBookingCompany(env, slug);
  if (!company) return fail(404, "Booking page not found.");
  if (publicBillingLocked(company)) return json({ ok: true, quote: null, closed: true });
  const trial = await companyTrial(env, company.id, company);
  if (trial && !trial.open) return json({ ok: true, quote: null, closed: true });
  const body = await readPublicJson(request);
  if (isResponse(body)) return body;
  const saved = await loadRateSheet(env, company.id);
  if (!saved || !saved.enabled || !saved.sheet) return json({ ok: true, quote: null });
  const ipHash = await sha256Hex("book-ip:" + clientIp(request));
  if (!await limitHit(env, "qip:" + ipHash, 120, 15 * 60 * 1e3) || !await limitHit(env, "qslug:" + slug, 600, 15 * 60 * 1e3)) {
    return fail(429, "Please wait a few minutes and try again.");
  }
  // A trip with stops is never auto-priced: the operator confirms the fare.
  const stopsIn = readStops(body.stops);
  if (stopsIn.error) return fail(400, stopsIn.error);
  if (stopsIn.stops.length) return json({ ok: true, quote: { available: false, stops: stopsIn.stops.length, message: STOPS_PRICE_MESSAGE } });
  const settings = await loadBookingSettings(env, company.id);
  const classes = await fleetClassSet(env, company.id);
  const offered = offeredVehicles(saved.sheet, classes, settings.capacities);
  const vehicleRow = offered.find((v) => v.id === str(body.vehicle, 40)) || vehicleForPassengers(offered, Number(body.passengers ?? 1), settings.capacities);
  const placed = applyAirportChoice(body, settings, vehicleRow ? vehicleRow.name : "");
  if (placed.error) return json({ ok: true, quote: null });
  const trip = readTrip({ ...body, pickup: placed.pickup, dropoff: placed.dropoff, vehicle: vehicleRow ? vehicleRow.id : "" }, saved.sheet);
  trip.airport = placed.airport || null;
  const q = await quoteTrip(env, request, company.id, saved.sheet, trip, true);
  return json({ ok: true, quote: quoteView(q, publicCompanyName(company)), pickup: placed.pickup, dropoff: placed.dropoff });
}
__name(postPublicQuote, "postPublicQuote");
async function getBookingSettings(request, env) {
  const user = await authed(request, env, false);
  if (isResponse(user)) return user;
  const denied = ownerOnly(user);
  if (denied) return denied;
  const s = await loadBookingSettings(env, user.companyId);
  const analytics = await loadAnalyticsId(env, user.companyId);
  const classes = await fleetClassSet(env, user.companyId);
  return json({ ok: true, settings: { airports: s.airports, capacities: s.capacities, flightRules: s.flightRules, analyticsId: analytics.id, analyticsReady: analytics.ok }, fleetClasses: [...classes], flightTracking: flightProvider(env).ready, presets: ["ATL"] });
}
__name(getBookingSettings, "getBookingSettings");
async function putBookingSettings(request, env) {
  const user = await authed(request, env, true);
  if (isResponse(user)) return user;
  const denied = ownerOnly(user);
  if (denied) return denied;
  const body = await readJson(request);
  if (isResponse(body)) return body;
  const current = await loadBookingSettings(env, user.companyId);
  let airports = current.airports;
  if (Array.isArray(body.preset)) {
    airports = presetConfig(body.preset);
  } else if (body.airports !== void 0) {
    const v = validateAirportConfig(body.airports);
    if (v.error) return fail(400, v.error);
    airports = v.config;
  }
  let capacities = current.capacities;
  if (body.capacities !== void 0) {
    const v = validateCapacities(body.capacities);
    if (v.error) return fail(400, v.error);
    capacities = v.capacities;
  }
  let rules = current.flightRules;
  if (body.flightRules !== void 0) {
    const early = Number(body.flightRules && body.flightRules.earlyMinutes);
    if (body.flightRules && body.flightRules.earlyMinutes !== void 0 && !(early >= 15 && early <= 30)) return fail(400, "Early-arrival alerts must be from 15 to 30 minutes.");
    rules = flightRules(body.flightRules);
  }
  let analyticsId = null;
  if (body.analyticsId !== void 0) {
    const read = readAnalyticsId(body.analyticsId);
    if (read.error) return fail(400, read.error);
    const probe = await loadAnalyticsId(env, user.companyId);
    if (!probe.ok && read.id) return fail(409, NEEDS_DB_UPDATE);
    if (probe.ok) analyticsId = read.id;
  }
  const now = Date.now();
  await env.DB.prepare(
    `INSERT INTO booking_settings (company_id, airports_json, capacities_json, flight_rules_json, updated_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(company_id) DO UPDATE SET airports_json = excluded.airports_json, capacities_json = excluded.capacities_json, flight_rules_json = excluded.flight_rules_json, updated_at = excluded.updated_at`
  ).bind(user.companyId, JSON.stringify(airports), JSON.stringify(capacities), JSON.stringify(rules), now).run();
  if (analyticsId !== null) await env.DB.prepare("UPDATE booking_settings SET analytics_id = ? WHERE company_id = ?").bind(analyticsId, user.companyId).run();
  const savedAnalytics = await loadAnalyticsId(env, user.companyId);
  return json({ ok: true, settings: { airports, capacities, flightRules: rules, analyticsId: savedAnalytics.id, analyticsReady: savedAnalytics.ok } });
}
__name(putBookingSettings, "putBookingSettings");
// ---- Assisted booking add-on ($10/month, optional, ships off) ----
// The owner's switch and the add-on's payment are separate: the server refuses to turn it on until the add-on is paid
// (see app/assisted-booking.js), and the public booking page only gets the assistant while it is on and still paid.
const ASSISTED_ROW_COLS = "id, name, stripe_customer_id, stripe_subscription_id, billing_status, billing_paid_through, billing_last_paid_at, assisted_booking_enabled, assisted_booking_updated_at, assisted_booking_grant, assisted_booking_paid_through, assisted_booking_item_id";
async function assistedRow(env, companyId) {
  return env.DB.prepare(`SELECT ${ASSISTED_ROW_COLS} FROM companies WHERE id = ?`).bind(companyId).first();
}
__name(assistedRow, "assistedRow");
async function loadAssistedConfig(env, companyId) {
  try {
    const row = await env.DB.prepare("SELECT assisted_booking_json FROM booking_settings WHERE company_id = ?").bind(companyId).first();
    return parseAssistedConfig(row && row.assisted_booking_json);
  } catch {
    return parseAssistedConfig("");
  }
}
__name(loadAssistedConfig, "loadAssistedConfig");
// Remove the add-on's Stripe subscription item so it is not billed again. Nothing is refunded; the paid period stays paid.
async function endAssistedItem(env, row) {
  if (!row.assisted_booking_item_id) return "";
  try {
    await stripe(env, "DELETE", "/v1/subscription_items/" + encodeURIComponent(row.assisted_booking_item_id), { proration_behavior: "none" });
  } catch (error) {
    if (!(error instanceof StripeError && error.status === 404)) return "Assisted booking is off, but its monthly charge could not be ended automatically. Nudge will end it.";
  }
  await env.DB.prepare("UPDATE companies SET assisted_booking_item_id = NULL WHERE id = ?").bind(row.id).run();
  return "Assisted booking is off and will not renew. The month you already paid for is not refunded.";
}
__name(endAssistedItem, "endAssistedItem");
// Add the $10/month add-on item to the company's live Stripe subscription (or reuse it). Returns { itemId, note } or a Response.
async function ensureAssistedItem(env, row, now) {
  const priceId = assistedPriceId(env);
  if (!priceId) return fail(409, "The Stripe price for assisted booking is not set up yet (ASSISTED_BOOKING_PRICE_ID). Nothing was added.");
  if (!row.stripe_subscription_id || !payingNow(row, now)) return fail(409, "The company has to be a paying Stripe customer before this can be added.");
  try {
    const sub = await liveSubscription(env, row.stripe_subscription_id);
    if (!sub) return fail(409, "The Stripe " + stripeModeWord(env) + " subscription is canceled.");
    if (sub.status === "incomplete") return fail(409, "The first invoice on this Stripe " + stripeModeWord(env) + " subscription is not paid yet.");
    const have = ((sub.items && sub.items.data) || []).find((it) => it.price && it.price.id === priceId);
    if (have) return { itemId: have.id, note: "The add-on is already on the subscription." };
    // always_invoice: Stripe bills the prorated first period now; its paid invoice sets paid-through (webhook).
    const item = await stripe(env, "POST", "/v1/subscription_items", { subscription: sub.id, price: priceId, quantity: 1, proration_behavior: "always_invoice", metadata: { app: "nudge-dispatch", company_id: row.id, addon: "assisted-booking" } }, `assisted-item-${row.id}-${now}`);
    return { itemId: item.id, note: "Added to the Stripe " + stripeModeWord(env) + " subscription. It turns on once that invoice is paid." };
  } catch (error) {
    return stripeFail(env, error);
  }
}
__name(ensureAssistedItem, "ensureAssistedItem");
async function getAssistedBooking(request, env) {
  const user = await authed(request, env, false);
  if (isResponse(user)) return user;
  const denied = ownerOnly(user);
  if (denied) return denied;
  const row = await assistedRow(env, user.companyId);
  if (!row) return fail(404, "Company not found.");
  return json({ ok: true, assisted: assistedJson(row, await loadAssistedConfig(env, user.companyId), env) });
}
__name(getAssistedBooking, "getAssistedBooking");
async function putAssistedBooking(request, env) {
  const user = await authed(request, env, true);
  if (isResponse(user)) return user;
  const denied = ownerOnly(user);
  if (denied) return denied;
  const body = await readJson(request);
  if (isResponse(body)) return body;
  if (body.enabled !== void 0 && typeof body.enabled !== "boolean") return fail(400, "enabled must be true or false.");
  let config = null;
  if (body.config !== void 0) {
    const v = sanitizeAssistedConfig(body.config);
    if (v.error) return fail(400, v.error);
    config = v.config;
  }
  if (body.enabled === void 0 && !config) return fail(400, "Send enabled or config.");
  const row = await assistedRow(env, user.companyId);
  if (!row) return fail(404, "Company not found.");
  const now = Date.now();
  // The gate: the server decides, whatever the browser says.
  let pendingNote = "";
  if (body.enabled === true) {
    if (!assistedChatOrigin(env)) return fail(409, ASSISTED_UNAVAILABLE_NOTE);
    const problem = assistedEnableProblem(row, now);
    if (problem) {
      // Not paid yet. A paying Stripe customer on the normal billing path is charged $10/month only now, because they asked
      // for it: the item is added, and the add-on turns on when that invoice is paid (webhook). Anyone else is refused.
      if (grantOf(row) !== "none" || !row.stripe_subscription_id || !payingNow(row, now) || !assistedPriceId(env)) return fail(403, problem);
      const added = await ensureAssistedItem(env, row, now);
      if (added instanceof Response) return added;
      await env.DB.prepare("UPDATE companies SET assisted_booking_item_id = ? WHERE id = ?").bind(added.itemId, row.id).run();
      row.assisted_booking_item_id = added.itemId;
      pendingNote = added.note;
    }
  }
  let note = pendingNote;
  if (config) {
    const current = await loadBookingSettings(env, user.companyId);
    await env.DB.prepare(
      `INSERT INTO booking_settings (company_id, airports_json, capacities_json, flight_rules_json, assisted_booking_json, updated_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(company_id) DO UPDATE SET assisted_booking_json = excluded.assisted_booking_json, updated_at = excluded.updated_at`
    ).bind(user.companyId, JSON.stringify(current.airports), JSON.stringify(current.capacities), JSON.stringify(current.flightRules), JSON.stringify(config), now).run();
  }
  if (body.enabled !== void 0) {
    await env.DB.prepare("UPDATE companies SET assisted_booking_enabled = ?, assisted_booking_updated_at = ? WHERE id = ?").bind(body.enabled ? 1 : 0, now, user.companyId).run();
    await writeAudit(env, user.userId, body.enabled ? "assisted.on" : "assisted.off", "company", user.companyId, { name: row.name, grant: grantOf(row) });
    if (!body.enabled) note = await endAssistedItem(env, row);
  }
  const fresh = await assistedRow(env, user.companyId);
  return json({ ok: true, assisted: assistedJson(fresh, await loadAssistedConfig(env, user.companyId), env), note });
}
__name(putAssistedBooking, "putAssistedBooking");
function parsePaidThrough(v) {
  if (v === null) return { value: null };
  if (typeof v === "number" && Number.isFinite(v) && v > 0) return { value: Math.floor(v) };
  if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}(T[0-9:.+-]+Z?)?$/.test(v)) {
    const ms = Date.parse(v.length === 10 ? v + "T23:59:59-05:00" : v);
    if (Number.isFinite(ms)) return { value: ms };
  }
  return { error: "paidThrough must be a date like 2027-01-31, a millisecond timestamp, or null." };
}
__name(parsePaidThrough, "parsePaidThrough");
// Platform admin: record how this company pays for assisted booking, and add or remove the Stripe item.
//   grant none   = billed on the company's Stripe subscription (add the item; the paid invoice sets paid-through)
//   grant paid   = payment collected outside Stripe (needs paidThrough in the future), e.g. an invoice
//   grant comped = charge waived (paidThrough optional)
async function platformAssistedChange(request, env, id) {
  const user = await platformUser(request, env, true);
  if (isResponse(user)) return user;
  const body = await readJson(request);
  if (isResponse(body)) return body;
  if (body.grant === void 0 && body.paidThrough === void 0 && body.stripeItem === void 0) return fail(400, "Send grant, paidThrough, or stripeItem.");
  if (body.grant !== void 0 && !ASSISTED_BOOKING_GRANTS.includes(body.grant)) return fail(400, "grant must be none, paid, or comped.");
  if (body.stripeItem !== void 0 && body.stripeItem !== "add" && body.stripeItem !== "remove") return fail(400, "stripeItem must be add or remove.");
  const row = await assistedRow(env, id);
  if (!row) return fail(404, "No company with that id.");
  const now = Date.now();
  const grant = body.grant === void 0 ? grantOf(row) : body.grant;
  let through = row.assisted_booking_paid_through || null;
  if (body.paidThrough !== void 0) {
    const v = parsePaidThrough(body.paidThrough);
    if (v.error) return fail(400, v.error);
    through = v.value;
  }
  if (grant === "paid" && !(through && through > now)) return fail(400, "A paid grant needs a paid-through date in the future.");
  if (grant === "comped" && through && through <= now) return fail(400, "A comped grant with a paid-through date needs it in the future.");
  let itemId = row.assisted_booking_item_id || null;
  let stripeNote = "";
  if (body.stripeItem === "add") {
    if (grant !== "none") return fail(409, "Grants are billed outside Stripe. Set grant to none to add the Stripe item.");
    const added = await ensureAssistedItem(env, row, now);
    if (added instanceof Response) return added;
    itemId = added.itemId;
    stripeNote = added.note;
  } else if (body.stripeItem === "remove") {
    if (row.assisted_booking_item_id) stripeNote = (await endAssistedItem(env, row)) || "";
    itemId = null;
    if (stripeNote.includes("could not be ended")) return fail(502, stripeNote);
  }
  const next = { ...row, assisted_booking_grant: grant, assisted_booking_paid_through: through };
  const stillPaid = assistedPaid(next, now).paid;
  await env.DB.prepare("UPDATE companies SET assisted_booking_grant = ?, assisted_booking_paid_through = ?, assisted_booking_item_id = ?, assisted_booking_updated_at = ?, assisted_booking_enabled = CASE WHEN ? = 1 THEN assisted_booking_enabled ELSE 0 END WHERE id = ?")
    .bind(grant, through, itemId, now, stillPaid ? 1 : 0, id).run();
  await writeAudit(env, user.userId, "assisted.billing", "company", id, { name: row.name, grant, paid_through: through, stripe_item: body.stripeItem || "" });
  const fresh = await assistedRow(env, id);
  return json({ ok: true, id, assisted: assistedJson(fresh, await loadAssistedConfig(env, id), env), note: stripeNote });
}
__name(platformAssistedChange, "platformAssistedChange");
// Address suggestions for the booking page. Same-origin proxy so no Google key is in the page.
// Off unless PLACES_AUTOCOMPLETE=on and GOOGLE_MAPS_SERVER_KEY has the Places API (New) enabled.
async function postPublicPlaces(request, env, slug) {
  const company = await publicBookingCompany(env, slug);
  if (!company) return fail(404, "Booking page not found.");
  const body = await readPublicJson(request);
  if (isResponse(body)) return body;
  const q = str(body.q, 120);
  if (q.length < 3) return json({ ok: true, suggestions: [] });
  const ipHash = await sha256Hex("book-ip:" + clientIp(request));
  if (!await limitHit(env, "pip:" + ipHash, 200, 15 * 60 * 1e3) || !await limitHit(env, "pco:" + company.id, 3e3, 24 * 60 * 60 * 1e3)) return json({ ok: true, suggestions: [] });
  return json({ ok: true, suggestions: await placesSuggestionsNearBase(env, request, company.id, q, str(body.session, 64)) });
}
__name(postPublicPlaces, "postPublicPlaces");
// Suggestions as before, except a bare place name ("Roswell") lists the same-name place nearest the company's base first.
async function placesSuggestionsNearBase(env, request, companyId, q, session) {
  q = str(q, 120);
  if (q.length < 3 || !isBarePlaceName(q)) return placesSuggestions(env, q, session);
  const base = await companyBasePoint(env, request, companyId);
  if (!base) return placesSuggestions(env, q, session);
  const list = await suggestPlacesWithIds(env, q, session, base, fetch, request);
  if (!list) return placesSuggestions(env, q, session);
  return orderSuggestionsNearBase(env, q, list, base, fetch, request);
}
__name(placesSuggestionsNearBase, "placesSuggestionsNearBase");
// Cron: watch flights for airport pickups and alert the assigned driver on any change.
async function runFlightChecks(env, nowMs, fetchImpl) {
  const provider = flightProvider(env);
  if (!provider.ready) return { checked: 0, alerts: 0, skipped: provider.problem };
  const now = nowMs || Date.now();
  const day = (offset) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(now + offset));
  const rows = await env.DB.prepare(
    `SELECT id, company_id, pickup_date, pickup_time, pickup, flight, status, approval, airport_json, flight_status_json, flight_checked_at
     FROM rides WHERE status = 'scheduled' AND flight != '' AND approval != 'declined' AND pickup_date IN (?, ?, ?) LIMIT 200`
  ).bind(day(-864e5), day(0), day(864e5)).all();
  let checked = 0, made = 0;
  for (const row of rows.results || []) {
    const airport = parseStoredAirport(row.airport_json);
    const arrival = airport ? airport.side === "pickup" : /\bairport\b|\b[A-Z]{3} airport/i.test(row.pickup || "");
    if (!arrival) continue;
    const pickupMs = easternMs(row.pickup_date, row.pickup_time);
    if (!shouldWatch(row, now, pickupMs)) continue;
    if (row.flight_checked_at && now - row.flight_checked_at < 4 * 60 * 1e3) continue;
    const ident = normalizeFlight(row.flight);
    if (!ident) continue;
    checked++;
    let result;
    try {
      result = await fetchFlightSnapshot(env, ident, pickupMs, fetchImpl);
    } catch {
      result = { ok: false };
    }
    await env.DB.prepare("UPDATE rides SET flight_checked_at = ? WHERE id = ? AND company_id = ?").bind(now, row.id, row.company_id).run();
    if (!result.ok) continue;
    let prev = null;
    try { prev = row.flight_status_json ? JSON.parse(row.flight_status_json) : null; } catch { prev = null; }
    const settings = await loadBookingSettings(env, row.company_id);
    const alerts = flightAlerts(prev, result.snapshot, settings.flightRules, { flight: ident, pickupTimeLabel: time12(row.pickup_time) });
    for (const a of alerts) {
      const res = await env.DB.prepare(
        "INSERT OR IGNORE INTO flight_alerts (id, company_id, ride_id, kind, alert_key, message, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
      ).bind(crypto.randomUUID(), row.company_id, row.id, a.kind, a.key, a.message, now).run();
      if (res.meta && res.meta.changes) made++;
    }
    await env.DB.prepare("UPDATE rides SET flight_status_json = ? WHERE id = ? AND company_id = ?").bind(JSON.stringify(result.snapshot), row.id, row.company_id).run();
  }
  return { checked, alerts: made };
}
__name(runFlightChecks, "runFlightChecks");
function easternMs(date, time) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date || "");
  const n = /^(\d{2}):(\d{2})$/.exec(time || "");
  if (!m || !n) return null;
  const guess = Date.UTC(+m[1], +m[2] - 1, +m[3], +n[1], +n[2]);
  for (const offsetH of [4, 5]) {
    const at = guess + offsetH * 3600e3;
    const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour12: false, hour: "2-digit", minute: "2-digit" }).format(new Date(at));
    if (parts.replace(/^24/, "00") === time) return at;
  }
  return guess + 5 * 3600e3;
}
__name(easternMs, "easternMs");
async function previewRateSheet(request, env) {
  const user = await authed(request, env, true);
  if (isResponse(user)) return user;
  const denied = ownerOnly(user);
  if (denied) return denied;
  const body = await readJson(request);
  if (isResponse(body)) return body;
  const saved = await loadRateSheet(env, user.companyId);
  if (!saved || !saved.sheet) return fail(404, "Save your rate sheet first.");
  const trip = readTrip(body, saved.sheet);
  const settings = await loadSettings(env, user.companyId);
  const q = await quoteTrip(env, request, user.companyId, saved.sheet, trip);
  return json({ ok: true, quote: quoteView(q, settings && settings.business_name || user.companyName) });
}
__name(previewRateSheet, "previewRateSheet");
function parseQuoteJson(text) {
  if (!text) return null;
  try {
    const q = JSON.parse(text);
    return q && typeof q === "object" ? q : null;
  } catch {
    return null;
  }
}
__name(parseQuoteJson, "parseQuoteJson");


async function rateLimitAllow(env, bucket, windowMs, maxHits) {
  const now = Date.now();
  const row = await env.DB.prepare("SELECT hits, window_started FROM booking_limits WHERE bucket = ?").bind(bucket).first();
  if (!row || now - row.window_started > windowMs) {
    await env.DB.prepare(
      `INSERT INTO booking_limits (bucket, hits, window_started) VALUES (?, 1, ?)
       ON CONFLICT(bucket) DO UPDATE SET hits = 1, window_started = excluded.window_started`
    ).bind(bucket, now).run();
    return true;
  }
  if (row.hits >= maxHits) return false;
  await env.DB.prepare("UPDATE booking_limits SET hits = hits + 1 WHERE bucket = ?").bind(bucket).run();
  return true;
}
__name(rateLimitAllow, "rateLimitAllow");
async function slugTakenBy(env, slug, ignoreSignupId) {
  const company = await env.DB.prepare("SELECT id FROM companies WHERE booking_slug = ?").bind(slug).first();
  if (company) return "company";
  const pending = await env.DB.prepare(
    "SELECT id FROM signups WHERE booking_slug = ? AND status = 'pending' AND expires_at > ?"
  ).bind(slug, Date.now()).first();
  if (pending && pending.id !== ignoreSignupId) return "pending";
  return "";
}
__name(slugTakenBy, "slugTakenBy");
async function suggestAvailableSlug(env, raw, ignoreSignupId) {
  const baseProblem = slugProblem(raw);
  const base = baseProblem ? slugBaseFromName(raw) : normalizeSlug(raw);
  for (let i = 0; i < 30; i++) {
    const slug = i === 0 ? base : i < 20 ? `${base}-${i + 1}` : `${base}-${crypto.randomUUID().replace(/-/g, "").slice(0, 6)}`;
    if (slugProblem(slug)) continue;
    if (!await slugTakenBy(env, slug, ignoreSignupId)) return slug;
  }
  return "c-" + crypto.randomUUID().replace(/-/g, "").slice(0, 10);
}
__name(suggestAvailableSlug, "suggestAvailableSlug");
async function signupConfig(_request, env) {
  return json({ ok: true, ...signupPublicConfig(env) });
}
__name(signupConfig, "signupConfig");
async function signupSlugCheck(request, env) {
  const ipHash = await sha256Hex("signup-slug:" + clientIp(request));
  if (!await rateLimitAllow(env, "signup-slug:" + ipHash, SIGNUP_RATE_WINDOW_MS, SIGNUP_SLUG_MAX)) {
    return fail(429, "Too many attempts. Wait a few minutes and try again.");
  }
  const url = new URL(request.url);
  const rawSlug = url.searchParams.get("slug") || "";
  const rawName = url.searchParams.get("name") || "";
  const wanted = rawSlug.trim() ? normalizeSlug(rawSlug) : (rawName.trim() ? slugBaseFromName(str(rawName, 80)) : "");
  if (!wanted) return json({ ok: true, available: false, slug: "", suggestion: "", path: "", error: "Enter a company code." });
  const problem = slugProblem(wanted);
  if (problem) {
    const suggestion = rawName.trim() ? await suggestAvailableSlug(env, rawName) : "";
    return json({ ok: true, available: false, slug: wanted, suggestion, path: "", error: problem });
  }
  const taken = await slugTakenBy(env, wanted);
  if (!taken) {
    return json({ ok: true, available: true, slug: wanted, suggestion: wanted, path: "/book/" + wanted + "/", error: "" });
  }
  const suggestion = await suggestAvailableSlug(env, wanted);
  return json({ ok: true, available: false, slug: wanted, suggestion, path: "", error: "That company code is taken. Try another." });
}
__name(signupSlugCheck, "signupSlugCheck");
async function startSignup(request, env) {
  const ipHash = await sha256Hex("signup:" + clientIp(request));
  if (!await rateLimitAllow(env, "signup:" + ipHash, SIGNUP_RATE_WINDOW_MS, SIGNUP_POST_MAX)) {
    return fail(429, "Too many attempts. Wait a few minutes and try again.");
  }
  const body = await readJson(request);
  if (isResponse(body)) return body;
  const fields = signupFieldProblems(body);
  if (fields) return fail(400, fields);
  if (signupWantsSms(body)) return fail(400, "Texting is available on Small fleet and up.");
  const email = normSignupEmail(body.email);
  const passwordIssue = passwordProblem(body.password, email);
  if (passwordIssue) return fail(400, passwordIssue);
  const turnstile = await verifyTurnstile(env, body.turnstileToken, clientIp(request));
  if (!turnstile.ok) return fail(400, turnstile.error);
  if (isListedPlatformAdmin(env, email)) return fail(409, "That email already has an account.");
  const existing = await env.DB.prepare("SELECT id FROM users WHERE email = ?").bind(email).first();
  if (existing) return fail(409, "That email already has an account. Sign in instead.");
  const slug = suggestedSlug(body.companyName, body.bookingSlug);
  if (await slugTakenBy(env, slug)) return fail(409, "That company code is taken. Try another.");
  const now = Date.now();
  await env.DB.prepare("UPDATE signups SET status = 'expired' WHERE email = ? AND status = 'pending'").bind(email).run();
  const hashed = await hashPassword(body.password);
  const signupId = crypto.randomUUID();
  const companyName = str(body.companyName, 80);
  const ownerName = str(body.ownerName, 80);
  const ownerPhone = normalizeSignupPhone(body.ownerPhone);
  const address = str(body.address, 200);
  const businessPhone = normalizeSignupPhone(body.businessPhone) || ownerPhone;
  const website = str(body.website, 120);
  const logo = typeof body.logoDataUrl === "string" ? body.logoDataUrl : "";
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO signups (id, email, password_hash, password_salt, password_iterations, password_kdf, owner_name, owner_phone,
         company_name, booking_slug, plan, sms_addon, business_address, business_phone, business_website, logo_data_url, theme_color,
         terms_accepted_at, terms_version, status, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`
    ).bind(
      signupId, email, hashed.hash, hashed.salt, hashed.iterations, hashed.kdf, ownerName, ownerPhone,
      companyName, slug, PUBLIC_BILLING_PLAN, address, businessPhone, website, logo, normalizeThemeHex(body.themeColor) || "",
      now, SIGNUP_TERMS_VERSION, now, now + SIGNUP_TTL_MS
    ),
    // SaaS notice acceptance, stored like the Terms consent: when (created_at) + wording version (detail.version).
    env.DB.prepare(
      "INSERT INTO admin_audit (id, actor_user_id, action, target_type, target_id, detail, created_at) VALUES (?, ?, ?, 'signup', ?, ?, ?)"
    ).bind(crypto.randomUUID(), "", SAAS_NOTICE_AUDIT_ACTION, signupId, JSON.stringify({ version: SAAS_NOTICE_VERSION, termsVersion: SIGNUP_TERMS_VERSION }), now)
  ]);
  const problem = stripeKeyProblem(env);
  if (problem) {
    await env.DB.prepare("UPDATE signups SET status = 'abandoned' WHERE id = ?").bind(signupId).run();
    return fail(503, "Billing is not available right now. Email nudgedispatch@gmail.com.");
  }
  try {
    const L = LOOKUP[PUBLIC_BILLING_PLAN];
    // Check the Solo price exists before sending anyone to Stripe, so the trial can always convert.
    const prices = await pricesByLookup(env, [L.base]);
    if (!prices[L.base]) {
      await env.DB.prepare("UPDATE signups SET status = 'abandoned' WHERE id = ?").bind(signupId).run();
      return fail(409, "Stripe " + stripeModeWord(env) + " catalog is missing prices: " + L.base + ".");
    }
    const customer = await stripe(env, "POST", "/v1/customers", {
      email, name: ownerName || companyName, phone: ownerPhone || void 0,
      metadata: { app: "nudge-dispatch", purpose: "signup", signup_id: signupId, slug, company: companyName }
    }, "nudge-signup-cus-" + signupId);
    if (!customer || typeof customer.id !== "string") {
      await env.DB.prepare("UPDATE signups SET status = 'abandoned' WHERE id = ?").bind(signupId).run();
      return fail(502, "Stripe did not create the customer.");
    }
    const { params } = checkoutParams({
      origin: new URL(request.url).origin,
      customerId: customer.id,
      signupId,
      slug,
      pmc: env.STRIPE_CARD_PAYMENT_CONFIGURATION || "",
      excludedTypes: CARD_SETUP_EXCLUDED_TYPES
    });
    const session = await stripe(env, "POST", "/v1/checkout/sessions", params, "nudge-signup-" + signupId);
    if (!session.url || !/^https:\/\/checkout\.stripe\.com\//.test(session.url)) {
      await env.DB.prepare("UPDATE signups SET status = 'abandoned' WHERE id = ?").bind(signupId).run();
      return fail(502, "Stripe did not return a card page.");
    }
    await env.DB.prepare("UPDATE signups SET stripe_checkout_session_id = ?, stripe_customer_id = ? WHERE id = ?").bind(session.id, customer.id, signupId).run();
    return json({ ok: true, url: session.url }, 201);
  } catch (error) {
    await env.DB.prepare("UPDATE signups SET status = 'abandoned' WHERE id = ?").bind(signupId).run();
    return stripeFail(env, error);
  }
}
__name(startSignup, "startSignup");
async function fulfillSignup(env, session, signup) {
  if (signup.status === "complete" && signup.company_id) return { companyId: signup.company_id, result: "signup already complete", already: true };
  const problem = signupSessionProblem(session, signup);
  if (problem) return { companyId: signup.company_id || null, result: "ignored: " + problem, error: problem };
  const now = Date.now();
  const customerId = typeof session.customer === "string" ? session.customer : session.customer && session.customer.id;
  if (!customerId) return { companyId: null, result: "ignored: missing customer", error: "Stripe did not save the card. Try again." };
  // Card saved in setup mode (not charged). Cards only.
  const si = session.setup_intent && typeof session.setup_intent === "object"
    ? session.setup_intent
    : typeof session.setup_intent === "string" ? await stripe(env, "GET", "/v1/setup_intents/" + encodeURIComponent(session.setup_intent), { expand: ["payment_method"] }) : null;
  const pmRef = si && si.payment_method;
  const pm = pmRef && typeof pmRef === "object" ? pmRef : typeof pmRef === "string" ? await stripe(env, "GET", "/v1/payment_methods/" + encodeURIComponent(pmRef)) : null;
  if (!pm || !isCardPaymentMethod(pm)) return { companyId: null, result: "ignored: not a card", error: NOT_A_CARD };
  await stripe(env, "POST", "/v1/customers/" + encodeURIComponent(customerId), { invoice_settings: { default_payment_method: pm.id } }, "nudge-signup-cusdefault-" + signup.id);
  const prices = await pricesByLookup(env, [LOOKUP[PUBLIC_BILLING_PLAN].base]);
  const priceId = prices[LOOKUP[PUBLIC_BILLING_PLAN].base];
  if (!priceId) return { companyId: null, result: "ignored: missing Solo price", error: "Billing is not available right now. Email nudgedispatch@gmail.com." };
  // Idempotent per signup: the return page and the webhook may both get here.
  const sub = await stripe(env, "POST", "/v1/subscriptions", trialSubscriptionParams({
    customerId, priceId, paymentMethodId: pm.id, signupId: signup.id, slug: signup.booking_slug, nowMs: now
  }), "nudge-signup-sub-" + signup.id);
  const subscriptionId = sub && sub.id || "";
  if (!subscriptionId) return { companyId: null, result: "ignored: missing subscription", error: "Stripe did not start the trial. Try again." };
  const companyId = crypto.randomUUID();
  const userId = crypto.randomUUID();
  const kind = kindForPlan(PUBLIC_BILLING_PLAN);
  const liveFlag = stripeKeyMode(env) === "live" ? 1 : 0;
  const billingStatus = subStatusToBilling(sub && sub.status) || "active";
  try {
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO companies (id, name, created_at, kind, status, booking_slug, trial_status, trial_started_at, trial_ride_limit, trial_days, trial_billing, billing_plan,
           sms_addon_enabled, sms_addon_updated_at, setup_fee, signup_id, terms_accepted_at, terms_version,
           stripe_customer_id, stripe_subscription_id, stripe_livemode, billing_status, billing_updated_at, billing_past_due_at)
         VALUES (?, ?, ?, ?, 'active', ?, 'trial', ?, ?, ?, 'auto', ?, 0, ?, 'charge', ?, ?, ?, ?, ?, ?, ?, ?, NULL)`
      ).bind(companyId, signup.company_name || "My car service", now, kind, signup.booking_slug, now, TRIAL_RIDE_LIMIT, TRIAL_TIME_LIMIT_DAYS, PUBLIC_BILLING_PLAN, now,
        signup.id, signup.terms_accepted_at || now, signup.terms_version || SIGNUP_TERMS_VERSION,
        customerId, subscriptionId, liveFlag, billingStatus, now),
      env.DB.prepare(
        `INSERT INTO users (id, company_id, email, password_hash, password_salt, password_iterations, password_kdf, created_at, password_changed_at, full_name, phone, terms_accepted_at, terms_version)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(userId, companyId, signup.email, signup.password_hash, signup.password_salt, signup.password_iterations, signup.password_kdf || PASSWORD_KDF, now, now, signup.owner_name || "", signup.owner_phone || "", signup.terms_accepted_at || now, signup.terms_version || SIGNUP_TERMS_VERSION),
      env.DB.prepare("INSERT INTO memberships (company_id, user_id, role, created_at) VALUES (?, ?, 'owner', ?)").bind(companyId, userId, now),
      env.DB.prepare(
        `INSERT INTO invoice_settings (company_id, business_name, address, phone, email, website, logo_data_url, theme_color, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(companyId, signup.company_name || "", signup.business_address || "", signup.business_phone || signup.owner_phone || "", signup.email, signup.business_website || "", signup.logo_data_url || "", signup.theme_color || "", now),
      // Carry the signup's SaaS notice acceptance (original time + wording version) over to the new company.
      env.DB.prepare(
        `INSERT INTO admin_audit (id, actor_user_id, action, target_type, target_id, detail, created_at)
         SELECT ?, ?, action, 'company', ?, detail, created_at FROM admin_audit
         WHERE action = ? AND target_type = 'signup' AND target_id = ? LIMIT 1`
      ).bind(crypto.randomUUID(), userId, companyId, SAAS_NOTICE_AUDIT_ACTION, signup.id)
    ]);
  } catch (error) {
    if (error instanceof Error && /UNIQUE/i.test(error.message)) {
      const again = await env.DB.prepare("SELECT company_id, status FROM signups WHERE id = ?").bind(signup.id).first();
      if (again && again.status === "complete" && again.company_id) return { companyId: again.company_id, result: "signup already complete", already: true };
      const taken = await env.DB.prepare("SELECT id FROM companies WHERE booking_slug = ?").bind(signup.booking_slug).first();
      if (taken) return { companyId: null, result: "slug taken", error: "That company code is taken. Try another." };
      const userClash = await env.DB.prepare("SELECT id FROM users WHERE email = ?").bind(signup.email).first();
      if (userClash) return { companyId: null, result: "email taken", error: "That email already has an account. Sign in instead." };
    }
    throw error;
  }
  await env.DB.prepare(
    "UPDATE signups SET status = 'complete', company_id = ?, stripe_customer_id = ?, stripe_subscription_id = ?, completed_at = ? WHERE id = ? AND status = 'pending'"
  ).bind(companyId, customerId, subscriptionId, now, signup.id).run();
  // Card summary (brand + last 4 only) for More > Payment method. Already the customer's default.
  const summary = cardSummary(pm);
  if (summary) {
    try { await saveCardSummary(env, companyId, summary); } catch { /* best-effort; trial already started */ }
  }
  return { companyId, userId, result: "signup fulfilled (15-ride trial)" };
}
__name(fulfillSignup, "fulfillSignup");
async function completeSignup(request, env) {
  const body = await readJson(request);
  if (isResponse(body)) return body;
  const sessionId = typeof body.sessionId === "string" ? body.sessionId : "";
  if (!/^cs_(test|live)_[A-Za-z0-9]{10,200}$/.test(sessionId)) return fail(400, "That payment link is not valid.");
  const problem = stripeKeyProblem(env);
  if (problem) return fail(503, "Billing is not available right now. Email nudgedispatch@gmail.com.");
  try {
    const session = await stripe(env, "GET", "/v1/checkout/sessions/" + encodeURIComponent(sessionId), { expand: ["setup_intent.payment_method"] });
    const signupId = session.metadata && session.metadata.signup_id || "";
    const signup = signupId
      ? await env.DB.prepare("SELECT * FROM signups WHERE id = ?").bind(signupId).first()
      : await env.DB.prepare("SELECT * FROM signups WHERE stripe_checkout_session_id = ?").bind(sessionId).first();
    if (!signup) return fail(404, "We couldn't find that signup. If you were charged, email nudgedispatch@gmail.com.");
    const fulfilled = await fulfillSignup(env, session, signup);
    if (fulfilled.error) return fail(409, fulfilled.error);
    const companyId = fulfilled.companyId;
    const user = await env.DB.prepare("SELECT id, email FROM users WHERE company_id = ?").bind(companyId).first();
    if (!user) return fail(500, "Your account was created, but we couldn't sign you in. Try signing in from the home page.");
    const sessionRow = await startSession(env, request, user.id);
    const company = await env.DB.prepare("SELECT name, booking_slug FROM companies WHERE id = ?").bind(companyId).first();
    const slug = company && company.booking_slug || signup.booking_slug || "";
    return json({
      ok: true,
      ...publicUser({ email: user.email, companyName: (company && company.name) || signup.company_name || "", csrf: sessionRow.csrf, role: "owner", accountKind: "individual" }),
      bookingSlug: slug,
      bookingPath: slug ? "/book/" + slug + "/" : "",
      qrPath: slug ? "/book/" + slug + "/qr/" : ""
    }, fulfilled.already ? 200 : 201, { "set-cookie": sessionRow.cookie });
  } catch (error) {
    return stripeFail(env, error);
  }
}
__name(completeSignup, "completeSignup");
// Concierge booking (migration 0030). See app/concierge-api.js.
async function cbCompanyOpen(env, companyId) {
  const row = await env.DB.prepare(`SELECT ${await trialCols(env)}, c.status, c.stripe_customer_id, c.billing_past_due_at, c.billing_last_paid_at, c.billing_event_at, c.billing_updated_at FROM companies c WHERE c.id = ?`).bind(companyId).first();
  if (!row || row.status !== "active") return false;
  if (billingAccess(row, Date.now()).locked) return false;
  // Same rule as the booking page, without side effects: a trial that has ended takes no new bookings.
  const t = trialState(row, await completedRides(env, companyId), Date.now());
  return !(t && t.open === false);
}
__name(cbCompanyOpen, "cbCompanyOpen");
const CB_DEPS = {
  json, fail, isResponse, readJson, str, normEmail, readCookie, sha256Hex, safeEqual, randomToken, hashPassword, verifyPassword, dummyVerify,
  passwordProblem, loginLocked, noteFailure, clearFailures, PASSWORD_KDF, requireAdmin, writeAudit, authed, ownerOnly, routingProvider, limitHit,
  cbCompanyOpen, todayIso, loadRateSheet, loadBookingSettings, fleetClassSet, offeredVehicles, readTrip, quoteTrip, bookingQuoteJson, inBackground,
  pushToUser, companyTrial, trialBlocked, parseFare, scheduleDriverFor, autoRestoreClient, queueRideAlert, phonesMatch, driverAssignBlock, activeDriver, driverClash
};
// Part C hooks: driver picker, favorites, busy-driver rule, commission ledger.
const CB_EXTRAS = makeCbExtras(CB_DEPS);
Object.assign(CB_DEPS, { cbSearchExtras: CB_EXTRAS.cbSearchExtras, cbCheckDriver: CB_EXTRAS.cbCheckDriver, cbPickDriver: CB_EXTRAS.cbPickDriver, cbInboxExtras: CB_EXTRAS.cbInboxExtras, cbRoster: CB_EXTRAS.rosterFor });
// Concierge admin page (signed-in platform admin or allowlisted owner; see app/concierge-admin-api.js).
const CAD_DEPS = { ...CB_DEPS, requireUser, requireCsrf, placesSuggestions };
// Tests only: a fixed clock for the ride-message cron. Ignored whenever SMS_MODE is live.
function rideMessagesNow(env) {
  const n = Number(env && env.RIDE_MESSAGES_TEST_NOW);
  return String(env && env.SMS_MODE || "").toLowerCase() !== "live" && Number.isFinite(n) && n > 0 ? n : void 0;
}
__name(rideMessagesNow, "rideMessagesNow");
// Client ride messages (migration 0032): confirmation reminder and thank-you text. See app/ride-reminders-api.js.
const RR = makeRideReminders({
  json, fail, isResponse, authed, ownerOnly, readJson, readPublicJson, rateLimitAllow, sha256Hex, randomToken, clientIp, firstNameOf, longDate, writeAudit,
  billingRow, smsOn, smsAllowed, planOf, payingNow, textingProblem, recipientProblem, usCanadaE164, sendBlandSms, stripeKeyProblem, reportSmsUsage, SMS_NOT_PAYING_NOTE,
  companyOpen: cbCompanyOpen, notifyOwners: notifyOwnersRide
});
const DOCS_DEPS = { authed, platformUser, json, fail, isResponse, ownerOnly, ownedRide };

// ---- Two-leg round-trip bookings (Dec 19, 2026, migration 0033) ----
// After a leg's status / progress changes: record a completed outcome and refresh the container status.
async function afterLegChange(env, companyId, before) {
  try {
    if (!await hasBookingSchema(env)) return;
    const row = await env.DB.prepare("SELECT booking_id, status, leg_outcome FROM rides WHERE company_id = ? AND id = ?").bind(companyId, before.id).first();
    if (!row || !row.booking_id) return;
    if (row.status === "completed" && row.leg_outcome !== "completed") {
      await env.DB.prepare("UPDATE rides SET leg_outcome = 'completed' WHERE company_id = ? AND id = ?").bind(companyId, before.id).run();
    } else if (row.status !== "completed" && row.leg_outcome === "completed") {
      await env.DB.prepare("UPDATE rides SET leg_outcome = '' WHERE company_id = ? AND id = ?").bind(companyId, before.id).run();
    } else if (row.status === "cancelled" && !row.leg_outcome) {
      await env.DB.prepare("UPDATE rides SET leg_outcome = 'cancelled' WHERE company_id = ? AND id = ?").bind(companyId, before.id).run();
    }
    await syncBookingStatus(env, companyId, row.booking_id);
  } catch (error) {
    console.log(JSON.stringify({ level: "warn", msg: "booking status sync", name: error instanceof Error ? error.name : "Error" }));
  }
}
__name(afterLegChange, "afterLegChange");

// One bookings row (client, contact, booking-level quote/total, derived status) owns two independent
// rides rows: leg 1 outbound and leg 2 return. Both legs share booking_id and group_id.
var BOOKING_NEEDS_DB_UPDATE = "Round-trip bookings need a database update first.";
function bookingLegJson(row, owner) {
  if (!row || row.booking_id === void 0) return {};
  const leg = legLifecycleStatus(row);
  const out = {
    bookingId: row.booking_id || "",
    returnMode: row.booking_id ? (row.return_mode || "scheduled") : "",
    customerReadyAt: row.customer_ready_at || "",
    legOutcome: row.leg_outcome || "",
    legStatus: row.booking_id ? leg.key : "",
    legStatusLabel: row.booking_id ? leg.label : ""
  };
  if (owner) out.fareSplitCents = row.fare_split == null ? null : Number(row.fare_split);
  return out;
}
__name(bookingLegJson, "bookingLegJson");

async function bookingLegs(env, companyId, bookingId) {
  const rows = await env.DB.prepare((await rideSelect(env)) + " WHERE r.company_id = ? AND r.booking_id = ? ORDER BY r.leg").bind(companyId, bookingId).all();
  const list = rows.results || [];
  return { list, leg1: list.find((r) => Number(r.leg) === 1) || null, leg2: list.find((r) => Number(r.leg) === 2) || null };
}
__name(bookingLegs, "bookingLegs");

async function syncBookingStatus(env, companyId, bookingId) {
  if (!bookingId || !await hasBookingSchema(env)) return null;
  const { leg1, leg2 } = await bookingLegs(env, companyId, bookingId);
  if (!leg1 && !leg2) return null;
  const derived = deriveBookingStatus(leg1, leg2);
  await env.DB.prepare("UPDATE bookings SET status = ?, updated_at = ? WHERE company_id = ? AND id = ?").bind(derived.key, Date.now(), companyId, bookingId).run();
  return derived;
}
__name(syncBookingStatus, "syncBookingStatus");

// Statements that attach a container to two legs that already exist (or are inserted in the same batch).
function bookingContainerStatements(env, b) {
  const now = b.now || Date.now();
  return [
    env.DB.prepare(
      "INSERT INTO bookings (id, company_id, client_id, group_id, contact_name, contact_phone, contact_email, trip_type, quote_cents, total_cents, payment, status, return_mode, mirror_stops, notes, source, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'round-trip', ?, ?, 'unpaid', ?, ?, ?, ?, ?, ?, ?)"
    ).bind(b.bookingId, b.companyId, b.clientId, b.groupId, b.contactName || "", b.contactPhone || "", b.contactEmail || "", b.quoteCents ?? null, b.totalCents ?? null, b.status || "scheduled", b.returnMode || "scheduled", b.mirrorStops === false ? 0 : 1, b.notes || "", b.source || "", now, now),
    env.DB.prepare("UPDATE rides SET booking_id = ?, fare_split = ? WHERE company_id = ? AND id = ?").bind(b.bookingId, b.leg1Split ?? null, b.companyId, b.leg1Id),
    env.DB.prepare("UPDATE rides SET booking_id = ?, return_mode = ?, fare_split = ? WHERE company_id = ? AND id = ?").bind(b.bookingId, b.returnMode || "scheduled", b.leg2Split ?? null, b.companyId, b.leg2Id)
  ];
}
__name(bookingContainerStatements, "bookingContainerStatements");

// Owner/dispatcher view of one booking: container + both legs with their independent state.
function bookingJson(b, legs, role) {
  const derived = deriveBookingStatus(legs.leg1, legs.leg2);
  const legOut = (r) => r ? rideJson(r, role) : null;
  const leg1 = legs.leg1, leg2 = legs.leg2;
  const sum = (leg1 ? Number(leg1.fare_cents) || 0 : 0) + (leg2 ? Number(leg2.fare_cents) || 0 : 0);
  return {
    id: b.id,
    groupId: b.group_id || "",
    clientId: b.client_id,
    clientName: (leg1 || leg2 || {}).client_name || b.contact_name || "",
    contactName: b.contact_name || "",
    contactPhone: b.contact_phone || "",
    contactEmail: b.contact_email || "",
    tripType: b.trip_type || "round-trip",
    quoteCents: b.quote_cents == null ? null : Number(b.quote_cents),
    totalCents: b.total_cents == null ? sum : Number(b.total_cents),
    legsFareCents: sum,
    payment: b.payment || "unpaid",
    status: derived.key,
    statusLabel: derived.label,
    returnMode: b.return_mode || "scheduled",
    mirrorStops: Number(b.mirror_stops) !== 0,
    invoiceId: b.invoice_id || "",
    notes: b.notes || "",
    source: b.source || "",
    leg1Id: leg1 ? leg1.id : "",
    leg2Id: leg2 ? leg2.id : "",
    legs: [legOut(leg1), legOut(leg2)].filter(Boolean),
    createdAt: b.created_at,
    updatedAt: b.updated_at
  };
}
__name(bookingJson, "bookingJson");

async function ownedBooking(env, user, id) {
  if (!BOOKING_ID_RE.test(id)) return null;
  return env.DB.prepare("SELECT * FROM bookings WHERE company_id = ? AND id = ?").bind(user.companyId, id).first();
}
__name(ownedBooking, "ownedBooking");

async function bookingResponse(env, user, b, extra = {}, status = 200) {
  const legs = await bookingLegs(env, user.companyId, b.id);
  const fresh = await env.DB.prepare("SELECT * FROM bookings WHERE company_id = ? AND id = ?").bind(user.companyId, b.id).first();
  return json({ ok: true, booking: bookingJson(fresh || b, legs, user.role), ...extra }, status);
}
__name(bookingResponse, "bookingResponse");

async function requireBookingOwner(request, env, write) {
  const user = await authed(request, env, write);
  if (isResponse(user)) return user;
  const denied = ownerOnly(user);
  if (denied) return denied;
  if (!await hasBookingSchema(env)) return fail(409, BOOKING_NEEDS_DB_UPDATE);
  return user;
}
__name(requireBookingOwner, "requireBookingOwner");

async function listBookings(request, env) {
  const user = await requireBookingOwner(request, env, false);
  if (isResponse(user)) return user;
  const rows = await env.DB.prepare("SELECT * FROM bookings WHERE company_id = ? ORDER BY created_at DESC LIMIT 200").bind(user.companyId).all();
  const out = [];
  for (const b of rows.results || []) out.push(bookingJson(b, await bookingLegs(env, user.companyId, b.id), user.role));
  return json({ ok: true, bookings: out });
}
__name(listBookings, "listBookings");

async function getBooking(request, env, id) {
  const user = await requireBookingOwner(request, env, false);
  if (isResponse(user)) return user;
  const b = await ownedBooking(env, user, id);
  if (!b) return fail(404, "Booking not found.");
  await syncBookingStatus(env, user.companyId, b.id);
  return bookingResponse(env, user, b);
}
__name(getBooking, "getBooking");

// Booking-level quote / total / payment / notes.
async function patchBooking(request, env, id) {
  const user = await requireBookingOwner(request, env, true);
  if (isResponse(user)) return user;
  const b = await ownedBooking(env, user, id);
  if (!b) return fail(404, "Booking not found.");
  const body = await readJson(request);
  if (isResponse(body)) return body;
  const sets = [];
  const vals = [];
  for (const [key, col] of [["total", "total_cents"], ["quote", "quote_cents"]]) {
    if (body[key] === void 0) continue;
    const cents = readMoneyCents(body[key]);
    if (cents === void 0) return fail(400, "Enter the " + key + " in dollars, such as 125 or 125.50.");
    sets.push(col + " = ?");
    vals.push(cents);
  }
  if (body.payment !== void 0) {
    const pay = str(body.payment, 20);
    if (!["unpaid", "invoiced", "paid"].includes(pay)) return fail(400, "Payment must be unpaid, invoiced, or paid.");
    sets.push("payment = ?");
    vals.push(pay);
  }
  if (body.notes !== void 0) {
    sets.push("notes = ?");
    vals.push(str(body.notes, 2e3));
  }
  if (!sets.length) return fail(400, "Nothing to update.");
  const now = Date.now();
  const stmts = [env.DB.prepare("UPDATE bookings SET " + sets.join(", ") + ", updated_at = ? WHERE company_id = ? AND id = ?").bind(...vals, now, user.companyId, id)];
  if (body.payment !== void 0) stmts.push(env.DB.prepare("UPDATE rides SET payment = ?, updated_at = ? WHERE company_id = ? AND booking_id = ?").bind(str(body.payment, 20), now, user.companyId, id));
  await env.DB.batch(stmts);
  return bookingResponse(env, user, b);
}
__name(patchBooking, "patchBooking");

// Edit one leg on its own: leg 2 pickup / stops / drop-off / date / time / return mode, driver, fare split, outcome.
async function patchBookingLeg(request, env, id, legNo) {
  const user = await requireBookingOwner(request, env, true);
  if (isResponse(user)) return user;
  const b = await ownedBooking(env, user, id);
  if (!b) return fail(404, "Booking not found.");
  const legs = await bookingLegs(env, user.companyId, id);
  const leg = legNo === 1 ? legs.leg1 : legs.leg2;
  if (!leg) return fail(404, "Leg not found.");
  const body = await readJson(request);
  if (isResponse(body)) return body;
  const sets = [];
  const vals = [];
  const now = Date.now();
  if (body.date !== void 0) {
    const d = str(body.date, 10);
    if (!validDate(d)) return fail(400, "Enter a valid date.");
    sets.push("pickup_date = ?"); vals.push(d);
  }
  let mode = leg.return_mode || "scheduled";
  if (legNo === 2 && (body.returnMode !== void 0 || body.return_mode !== void 0 || body.onCall !== void 0)) {
    const flag = readOnCallFlag(body);
    if (flag === null) return fail(400, "Return mode must be scheduled or on_call.");
    mode = flag ? "on_call" : "scheduled";
    sets.push("return_mode = ?"); vals.push(mode);
    if (flag) { sets.push("pickup_time = ?"); vals.push(""); }
  }
  if (body.time !== void 0) {
    const t = str(body.time, 5);
    if (t) {
      if (!validTime(t)) return fail(400, "Enter a valid time.");
      mode = "scheduled";
      if (legNo === 2) { sets.push("return_mode = ?"); vals.push("scheduled"); }
    } else if (legNo !== 2 || mode !== "on_call") {
      return fail(400, "Enter the pickup time.");
    }
    sets.push("pickup_time = ?"); vals.push(t);
  }
  if (legNo === 2 && mode === "scheduled" && body.time === void 0 && !leg.pickup_time && sets.includes("return_mode = ?")) return fail(400, "Enter the return pickup time, or keep it on call.");
  for (const [key, col, label] of [["pickup", "pickup", "pickup"], ["dropoff", "dropoff", "drop-off"]]) {
    if (body[key] === void 0) continue;
    const v = str(body[key], 200);
    if (!v) return fail(400, "Enter the " + label + " address.");
    sets.push(col + " = ?"); vals.push(v);
  }
  if (body.stops !== void 0) {
    const st = readStops(body.stops);
    if (st.error) return fail(400, st.error);
    sets.push("stops_json = ?"); vals.push(stopsToStored(st.stops));
  }
  if (body.fareSplit !== void 0) {
    const cents = readMoneyCents(body.fareSplit);
    if (cents === void 0) return fail(400, "Enter the fare split in dollars, such as 60 or 60.50.");
    sets.push("fare_split = ?"); vals.push(cents);
  }
  let outcomeStmt = null;
  if (body.outcome !== void 0) {
    const o = str(body.outcome, 20).toLowerCase().replace("-", "_");
    if (!["", "completed", "cancelled", "no_show"].includes(o)) return fail(400, "Outcome must be completed, cancelled, no_show, or blank.");
    if (o === "completed") {
      sets.push("status = 'completed'", "progress = 'Completed'", "leg_outcome = 'completed'");
    } else if (o === "cancelled" || o === "no_show") {
      if (leg.status === "completed") return fail(409, "A completed leg stays on the books.");
      sets.push("status = 'cancelled'");
      sets.push("leg_outcome = ?"); vals.push(o);
    } else {
      if (leg.approval === "declined") return fail(409, "A declined request stays on the books.");
      sets.push("status = 'scheduled'", "leg_outcome = ''");
    }
    outcomeStmt = o;
  }
  let driverChange = null;
  if (body.driverUserId !== void 0) {
    if (user.accountKind !== "fleet") return fail(403, "An individual account cannot assign drivers.");
    const driverId = body.driverUserId === null || body.driverUserId === "" ? null : str(body.driverUserId, 36);
    if (driverId) {
      const member = await env.DB.prepare(
        "SELECT m.role FROM memberships m LEFT JOIN drivers d ON d.user_id = m.user_id AND d.company_id = m.company_id WHERE m.company_id = ? AND m.user_id = ? AND d.deleted_at IS NULL"
      ).bind(user.companyId, driverId).first();
      if (!member) return fail(404, "That driver is not in this company.");
      const blocked = await driverAssignBlock(env, user.companyId, driverId);
      if (blocked) return fail(409, blocked);
    }
    driverChange = driverId;
    sets.push("driver_user_id = ?"); vals.push(driverId);
  }
  if (!sets.length) return fail(400, "Nothing to update.");
  sets.push("updated_at = ?"); vals.push(now);
  await env.DB.prepare("UPDATE rides SET " + sets.join(", ") + " WHERE company_id = ? AND id = ?").bind(...vals, user.companyId, leg.id).run();
  if (outcomeStmt === "cancelled" || outcomeStmt === "no_show") {
    if (leg.status !== "cancelled") await snapshotRide(env, user, leg.id, "cancelled");
    if (leg.driver_user_id) queueRideAlert(request, env, user, leg.id, leg.driver_user_id, "cancelled");
  }
  if (driverChange !== null && driverChange !== leg.driver_user_id) {
    if (driverChange) queueRideAlert(request, env, user, leg.id, driverChange, "assigned");
    if (leg.driver_user_id) queueRideAlert(request, env, user, leg.id, leg.driver_user_id, "unassigned");
  }
  if (legNo === 2 && sets.includes("return_mode = ?")) {
    await env.DB.prepare("UPDATE bookings SET return_mode = ?, updated_at = ? WHERE company_id = ? AND id = ?").bind(mode, now, user.companyId, id).run();
  }
  await syncBookingStatus(env, user.companyId, id);
  return bookingResponse(env, user, b);
}
__name(patchBookingLeg, "patchBookingLeg");

// Per-leg cancel / no-show. Only this leg changes; the other leg keeps its own status.
async function setLegOutcomeRoute(request, env, rideId, outcome) {
  const user = await authed(request, env, true);
  if (isResponse(user)) return user;
  const denied = ownerOnly(user);
  if (denied) return denied;
  const existing = await ownedRide(env, user, rideId);
  if (!existing) return fail(404, "Ride not found.");
  if (existing.approval === "requested") return fail(409, "Decline this request instead of cancelling.");
  if (existing.approval === "declined") return fail(409, "A declined request stays on the books.");
  if (existing.status === "completed") return fail(409, "A completed ride stays on the books. Change the payment status if you need to.");
  const now = Date.now();
  const schema = await hasBookingSchema(env);
  if (schema) {
    await env.DB.prepare("UPDATE rides SET status = 'cancelled', leg_outcome = ?, updated_at = ? WHERE company_id = ? AND id = ?").bind(outcome, now, user.companyId, rideId).run();
  } else {
    await env.DB.prepare("UPDATE rides SET status = 'cancelled', updated_at = ? WHERE company_id = ? AND id = ?").bind(now, user.companyId, rideId).run();
  }
  if (existing.status !== "cancelled") {
    await snapshotRide(env, user, rideId, "cancelled");
    await CB_EXTRAS.cbLedger(env, rideId, user.companyId, "void");
    if (existing.driver_user_id) queueRideAlert(request, env, user, rideId, existing.driver_user_id, "cancelled");
  }
  const bookingStatus = schema && existing.booking_id ? await syncBookingStatus(env, user.companyId, existing.booking_id) : null;
  const row = await ownedRide(env, user, rideId);
  return json({ ok: true, ride: row ? rideJson(row, user.role) : null, outcome, ...(bookingStatus ? { bookingStatus: bookingStatus.key, bookingStatusLabel: bookingStatus.label } : {}) });
}
__name(setLegOutcomeRoute, "setLegOutcomeRoute");

// Mark the return customer ready (owner/dispatcher, or the driver assigned to leg 2).
async function markCustomerReady(request, env, targetId) {
  const user = await authed(request, env, true);
  if (isResponse(user)) return user;
  if (!await hasBookingSchema(env)) return fail(409, BOOKING_NEEDS_DB_UPDATE);
  let leg2 = null;
  if (BOOKING_ID_RE.test(targetId)) {
    leg2 = (await bookingLegs(env, user.companyId, targetId)).leg2;
  } else {
    const row = await ownedRide(env, user, targetId);
    if (row && row.booking_id) {
      const legs = await bookingLegs(env, user.companyId, row.booking_id);
      leg2 = legs.leg2;
    }
  }
  if (!leg2) return fail(404, "Return leg not found.");
  if (user.role !== "owner" && leg2.driver_user_id !== user.userId) return fail(404, "Return leg not found.");
  if (leg2.approval === "requested" || leg2.approval === "declined") return fail(409, "Approve this request first.");
  if (leg2.status !== "scheduled") return fail(409, "The return leg is no longer scheduled.");
  const body = await readOptionalJson(request);
  if (isResponse(body)) return body;
  const now = Date.now();
  const sets = ["customer_ready_at = ?"];
  const vals = [leg2.customer_ready_at || String(now)];
  if (body.time !== void 0 && str(body.time, 5)) {
    const t = str(body.time, 5);
    if (!validTime(t)) return fail(400, "Enter a valid pickup time.");
    sets.push("pickup_time = ?", "return_mode = 'scheduled'");
    vals.push(t);
  }
  if (body.date !== void 0 && str(body.date, 10)) {
    const d = str(body.date, 10);
    if (!validDate(d)) return fail(400, "Enter a valid date.");
    sets.push("pickup_date = ?");
    vals.push(d);
  }
  sets.push("updated_at = ?"); vals.push(now);
  await env.DB.prepare("UPDATE rides SET " + sets.join(", ") + " WHERE company_id = ? AND id = ?").bind(...vals, user.companyId, leg2.id).run();
  const bookingStatus = await syncBookingStatus(env, user.companyId, leg2.booking_id);
  const row = await ownedRide(env, user, leg2.id);
  if (user.role === "owner" && leg2.driver_user_id && !leg2.customer_ready_at) queueRideAlert(request, env, user, leg2.id, leg2.driver_user_id, "assigned");
  return json({ ok: true, ride: row ? rideJson(row, user.role) : null, bookingId: leg2.booking_id, customerReadyAt: vals[0], ...(bookingStatus ? { bookingStatus: bookingStatus.key, bookingStatusLabel: bookingStatus.label } : {}) });
}
__name(markCustomerReady, "markCustomerReady");

// Booking-level invoice: one invoice for the whole round trip, attached to leg 1. Per-ride invoices keep working.
async function createBookingInvoice(request, env, id) {
  const user = await requireBookingOwner(request, env, true);
  if (isResponse(user)) return user;
  const b = await ownedBooking(env, user, id);
  if (!b) return fail(404, "Booking not found.");
  const legs = await bookingLegs(env, user.companyId, id);
  if (!legs.leg1 || !legs.leg2) return fail(409, "This booking is missing a leg.");
  if (b.invoice_id) {
    const existing = await env.DB.prepare("SELECT id FROM invoices WHERE company_id = ? AND id = ?").bind(user.companyId, b.invoice_id).first();
    if (existing) return getInvoice(request, env, existing.id);
  }
  const derived = deriveBookingStatus(legs.leg1, legs.leg2);
  const done = (r) => ["completed", "cancelled", "no_show", "declined"].includes(legLifecycleStatus(r).key);
  if (!done(legs.leg1) || !done(legs.leg2)) return fail(409, "Finish both legs (or cancel / no-show a leg) before creating the booking invoice. Status: " + derived.label + ".");
  const prior = await env.DB.prepare("SELECT id, ride_id FROM invoices WHERE company_id = ? AND ride_id IN (?, ?)").bind(user.companyId, legs.leg1.id, legs.leg2.id).all();
  if ((prior.results || []).length) return fail(409, "A leg of this booking already has its own invoice. Use the per-leg invoices instead.");
  const settings = await loadSettings(env, user.companyId);
  if (!settings || !settings.business_name) return fail(400, "Add your business name in More before creating an invoice.");
  const client = await ownedClient(env, user.companyId, b.client_id);
  const body = await readOptionalJson(request);
  if (isResponse(body)) return body;
  const extra = readAddons(body.addons);
  if (extra.error) return fail(400, extra.error);
  const billable = [legs.leg1, legs.leg2].filter((r) => legLifecycleStatus(r).key === "completed");
  const legsTotal = billable.reduce((n, r) => n + (Number(r.fare_cents) || 0), 0);
  const bothDone = billable.length === 2;
  const fare = bothDone && b.total_cents != null ? Number(b.total_cents) : legsTotal;
  const tip = billable.reduce((n, r) => n + (Number(r.tip_cents) || 0), 0);
  const issuedOn = todayIso();
  const number = await nextInvoiceNumber(env, user.companyId, settings.prefix);
  const leg1 = legs.leg1, leg2 = legs.leg2;
  const lines = [
    settings.business_name,
    "Invoice " + number,
    "Issued " + longDate(issuedOn),
    "",
    "Bill to: " + (leg1.client_name || b.contact_name || ""),
    "",
    "Round trip booking " + b.id + " (" + derived.label + ")",
    "Leg 1 (outbound): " + longDate(leg1.pickup_date) + ", " + time12(leg1.pickup_time) + " ET",
    "Pickup: " + leg1.pickup,
    ...stopLines(parseStoredStops(leg1.stops_json)),
    "Drop-off: " + leg1.dropoff,
    "Leg 1 status: " + legLifecycleStatus(leg1).label,
    "",
    "Leg 2 (return): " + longDate(leg2.pickup_date) + ", " + (leg2.pickup_time ? time12(leg2.pickup_time) + " ET" : "on call"),
    "Pickup: " + leg2.pickup,
    ...stopLines(parseStoredStops(leg2.stops_json)),
    "Drop-off: " + leg2.dropoff,
    "Leg 2 status: " + legLifecycleStatus(leg2).label,
    "",
    "Round-trip fare: " + money(fare)
  ];
  if (tip) lines.push("Tip: " + money(tip));
  for (const a of extra.addons || []) lines.push((a.label || "Extra") + ": " + money(Number(a.unitCents) || 0) * (Number(a.qty) || 1));
  lines.push("Total: " + money(fare + tip + (extra.totalCents || 0)));
  if (settings.gratuity_note) lines.push("", settings.gratuity_note);
  if (settings.terms) lines.push(settings.terms);
  const trip = {
    bookingId: b.id, booking: true, tripType: "round-trip", bookingStatus: derived.label,
    date: leg1.pickup_date, time: leg1.pickup_time, pickup: leg1.pickup, dropoff: leg1.dropoff,
    passengers: leg1.passengers, fareCents: fare,
    legs: [leg1, leg2].map((r) => ({ id: r.id, leg: Number(r.leg), date: r.pickup_date, time: r.pickup_time, pickup: r.pickup, dropoff: r.dropoff, stops: parseStoredStops(r.stops_json), status: legLifecycleStatus(r).label, fareCents: Number(r.fare_cents) || 0 })),
    ...(tip ? { tipCents: tip } : {}),
    ...(extra.addons && extra.addons.length ? { addons: extra.addons } : {})
  };
  const invoiceId = crypto.randomUUID();
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO invoices (id, company_id, ride_id, number, amount_cents, issued_on, snapshot_text, bill_name, bill_phone, bill_email, trip_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
    ).bind(invoiceId, user.companyId, leg1.id, number, fare + tip + (extra.totalCents || 0), issuedOn, lines.join("\n"), leg1.client_name || b.contact_name || "", client?.phone || b.contact_phone || "", client?.email || b.contact_email || "", JSON.stringify(trip), now),
    env.DB.prepare("UPDATE bookings SET invoice_id = ?, payment = CASE WHEN payment = 'paid' THEN 'paid' ELSE 'invoiced' END, updated_at = ? WHERE company_id = ? AND id = ?").bind(invoiceId, now, user.companyId, id),
    env.DB.prepare("UPDATE rides SET payment = 'invoiced', updated_at = ? WHERE company_id = ? AND booking_id = ? AND payment = 'unpaid'").bind(now, user.companyId, id)
  ]);
  return getInvoice(request, env, invoiceId);
}
__name(createBookingInvoice, "createBookingInvoice");

async function handleApi(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method.toUpperCase();
  if (method === "GET" && path === "/api/health") return json({ ok: true, service: "nudge-app" });
  if (path === "/api/signup/config" && method === "GET") return signupConfig(request, env);
  if (path === "/api/signup/slug" && method === "GET") return signupSlugCheck(request, env);
  if (path === "/api/signup" && method === "POST") return startSignup(request, env);
  if (path === "/api/signup/complete" && method === "POST") return completeSignup(request, env);
  // Stripe calls this directly (no X-Nudge-Client header); it is authenticated by the Stripe-Signature HMAC instead.
  if (path === "/api/stripe/webhook" && method === "POST") {
    try { return await stripeWebhook(request, env); } catch (error) {
      console.log(JSON.stringify({ level: "error", msg: "stripe webhook", name: error instanceof Error ? error.name : "Error" }));
      return fail(500, "Webhook error.");
    }
  }
  // PayPal calls this directly; each delivery is checked with PayPal's verify-webhook-signature for the fleet's app.
  if (path === "/api/paypal/webhook" && method === "POST") {
    try { return await paypalWebhook(request, env); } catch (error) {
      console.log(JSON.stringify({ level: "error", msg: "paypal webhook", name: error instanceof Error ? error.name : "Error" }));
      return fail(500, "Webhook error.");
    }
  }
  if (method !== "GET" && method !== "HEAD" && !clientHeader(request)) return fail(403, "Blocked.");
  try {
    // Concierge booking (migration 0030): concierge routes use their own session (cookie nudge_cb), never nudge_session.
    if (path === "/api/concierge/status" && method === "GET") return cbStatus(request, env, CB_DEPS);
    if (path === "/api/concierge/login" && method === "POST") return cbLogin(request, env, CB_DEPS);
    if (path === "/api/concierge/logout" && method === "POST") return cbLogout(request, env, CB_DEPS);
    if (path === "/api/concierge/setup" && method === "POST") return cbSetup(request, env, CB_DEPS);
    if (path === "/api/concierge/me" && method === "GET") return cbMe(request, env, CB_DEPS);
    if (path === "/api/admin/concierge/hotels" && method === "POST") return adminCbHotel(request, env, CB_DEPS);
    if (path === "/api/admin/concierge/concierges" && method === "POST") return adminCbConcierge(request, env, CB_DEPS);
    const adminCbStatusMatch = /^\/api\/admin\/concierge\/concierges\/([0-9a-f-]{36})\/status$/.exec(path);
    if (adminCbStatusMatch && method === "POST") return adminCbConciergeStatus(request, env, CB_DEPS, adminCbStatusMatch[1]);
    if (path === "/api/admin/concierge/settings" && (method === "GET" || method === "PUT")) return adminCbSettings(request, env, CB_DEPS);
    // Concierge admin page: guarded in the module (platform admin or an owner on the PLATFORM_ADMIN_EMAILS list), never the admin token.
    if (path === "/api/concierge-admin/me" && method === "GET") return cadMe(request, env, CAD_DEPS);
    if (path === "/api/concierge-admin/overview" && method === "GET") return cadOverview(request, env, CAD_DEPS);
    if (path === "/api/concierge-admin/requests" && method === "GET") return cadRequests(request, env, CAD_DEPS);
    if (path === "/api/concierge-admin/places" && method === "POST") return cadPlaces(request, env, CAD_DEPS);
    if (path === "/api/concierge-admin/hotels" && method === "POST") return cadHotelCreate(request, env, CAD_DEPS);
    const cadHotel = /^\/api\/concierge-admin\/hotels\/([0-9a-f-]{36})(\/status|\/concierges)?$/.exec(path);
    if (cadHotel && !cadHotel[2] && method === "PUT") return cadHotelUpdate(request, env, CAD_DEPS, cadHotel[1]);
    if (cadHotel && cadHotel[2] === "/status" && method === "POST") return cadHotelStatus(request, env, CAD_DEPS, cadHotel[1]);
    if (cadHotel && cadHotel[2] === "/concierges" && method === "POST") return cadConciergeCreate(request, env, CAD_DEPS, cadHotel[1]);
    const cadPerson = /^\/api\/concierge-admin\/concierges\/([0-9a-f-]{36})\/(invite|cancel|status)$/.exec(path);
    if (cadPerson && method === "POST") return (cadPerson[2] === "invite" ? cadConciergeInvite : cadPerson[2] === "cancel" ? cadConciergeCancel : cadConciergeStatus)(request, env, CAD_DEPS, cadPerson[1]);
    if (path === "/api/concierge-network" && method === "GET") return getCbNetwork(request, env, CB_DEPS);
    if (path === "/api/concierge-network" && method === "PUT") return putCbNetwork(request, env, CB_DEPS);
    if (path === "/api/concierge/search" && method === "POST") return cbSearch(request, env, CB_DEPS);
    if (path === "/api/concierge/requests" && method === "GET") return cbList(request, env, CB_DEPS);
    if (path === "/api/concierge/requests" && method === "POST") return cbSend(request, env, CB_DEPS);
    const cbReqMatch = /^\/api\/concierge\/requests\/([0-9a-f-]{36})(\/cancel)?$/.exec(path);
    if (cbReqMatch && !cbReqMatch[2] && method === "GET") return cbGet(request, env, CB_DEPS, cbReqMatch[1]);
    if (cbReqMatch && cbReqMatch[2] && method === "POST") return cbCancel(request, env, CB_DEPS, cbReqMatch[1]);
    if (path === "/api/concierge-inbox" && method === "GET") return ownerInbox(request, env, CB_DEPS);
    if (path === "/api/concierge/favorites" && method === "GET") return cbFavorites(request, env, CB_DEPS);
    if (path === "/api/concierge/favorites" && method === "POST") return cbFavoriteAdd(request, env, CB_DEPS);
    const cbFavMatch = /^\/api\/concierge\/favorites\/([0-9a-f-]{36})$/.exec(path);
    if (cbFavMatch && method === "DELETE") return cbFavoriteRemove(request, env, CB_DEPS, cbFavMatch[1]);
    if (path === "/api/concierge/earnings" && method === "GET") return cbEarnings(request, env, CB_DEPS);
    if (path === "/api/concierge-earnings" && method === "GET") return ownerCbEarnings(request, env, CB_DEPS);
    const cbInboxMatch = /^\/api\/concierge-inbox\/([0-9a-f-]{36})\/(accept|decline)$/.exec(path);
    if (cbInboxMatch && method === "POST") return cbInboxMatch[2] === "accept" ? ownerAccept(request, env, CB_DEPS, cbInboxMatch[1]) : ownerDecline(request, env, CB_DEPS, cbInboxMatch[1]);
    if (path === "/api/admin/invites" && method === "POST") return adminInvite(request, env);
    if (path === "/api/admin/resets" && method === "POST") return adminReset(request, env);
    if (path === "/api/admin/promote-platform-admin" && method === "POST") return adminPromote(request, env);
    if (path === "/api/admin/trials" && method === "GET") return adminTrials(request, env);
    const adminTrial = /^\/api\/admin\/companies\/([0-9a-f-]{36})\/trial$/.exec(path);
    if (adminTrial && method === "POST") return adminTrialChange(request, env, adminTrial[1]);
    // Driver documents and trip reports (migration 0023). See app/driver-docs-api.js.
    if (path === "/api/platform/driver-docs" && method === "GET") return platformDocs(request, env, DOCS_DEPS);
    if (path === "/api/platform/driver-docs/audit" && method === "GET") return platformDocAudit(request, env, DOCS_DEPS);
    const platformDocsCompany = /^\/api\/platform\/driver-docs\/company\/([0-9a-f-]{36})$/.exec(path);
    if (platformDocsCompany && method === "GET") return platformCompanyDocs(request, env, DOCS_DEPS, platformDocsCompany[1]);
    const platformDocsFile = /^\/api\/platform\/driver-docs\/file\/([0-9a-f-]{36})$/.exec(path);
    if (platformDocsFile && method === "GET") return platformDocFile(request, env, DOCS_DEPS, platformDocsFile[1]);
    const platformTrip = /^\/api\/platform\/rides\/([0-9a-f-]{36})\/trip-log$/.exec(path);
    if (platformTrip && method === "GET") return platformTripLog(request, env, DOCS_DEPS, platformTrip[1]);
    if (path === "/api/driver-docs/me" && method === "GET") return myDocs(request, env, DOCS_DEPS);
    const myDocUpload = /^\/api\/driver-docs\/me\/([a-z_]{1,20})$/.exec(path);
    if (myDocUpload && method === "PUT") return uploadMyDoc(request, env, DOCS_DEPS, myDocUpload[1]);
    const docFileMatch = /^\/api\/driver-docs\/file\/([0-9a-f-]{36})$/.exec(path);
    if (docFileMatch && method === "GET") return docFile(request, env, DOCS_DEPS, docFileMatch[1]);
    if (path === "/api/driver-docs" && method === "GET") return ownerDocs(request, env, DOCS_DEPS);
    if (path === "/api/driver-docs/badge" && method === "GET") return ownerDocsBadge(request, env, DOCS_DEPS);
    if (path === "/api/driver-docs/settings" && method === "PUT") return setDocsRequired(request, env, DOCS_DEPS);
    const docReview = /^\/api\/driver-docs\/([0-9a-f-]{36})\/(approve|reject)$/.exec(path);
    if (docReview && method === "POST") return reviewDoc(request, env, DOCS_DEPS, docReview[1], docReview[2]);
    const tripLog = /^\/api\/rides\/([0-9a-f-]{36})\/trip-log$/.exec(path);
    if (tripLog && method === "GET") return getTripLog(request, env, DOCS_DEPS, tripLog[1]);
    if (tripLog && method === "POST") return postTripLog(request, env, DOCS_DEPS, tripLog[1]);
    // Owner trip report with driver hours (migration 0025). See app/trip-report-api.js.
    if (path === "/api/trip-report" && method === "GET") return tripReport(request, env, DOCS_DEPS);
    if (path === "/api/trip-report/export" && method === "POST") return tripReportExport(request, env, DOCS_DEPS);
    if (path === "/api/duty" && method === "GET") return dutyMine(request, env, DOCS_DEPS);
    if (path === "/api/duty" && method === "POST") return dutyTap(request, env, DOCS_DEPS);
    if (path === "/api/duty/correct" && method === "POST") return dutyCorrect(request, env, DOCS_DEPS);
    if (path === "/api/platform/accounts" && method === "GET") return platformAccounts(request, env);
    if (path === "/api/platform/invites" && method === "POST") return platformInvite(request, env);
    if (path === "/api/platform/resets" && method === "POST") return platformReset(request, env);
    if (path === "/api/platform/audit" && method === "GET") return platformAudit(request, env);
    if (path === "/api/platform/trials" && method === "GET") return platformTrials(request, env);
    if (path === "/api/platform/cancellation-feedback" && method === "GET") return platformCancellationFeedback(request, env);
    const platformTrial = /^\/api\/platform\/companies\/([0-9a-f-]{36})\/trial$/.exec(path);
    if (platformTrial && method === "POST") return platformTrialChange(request, env, platformTrial[1]);
    const platformCompany = /^\/api\/platform\/companies\/([0-9a-f-]{36})$/.exec(path);
    if (platformCompany && method === "PATCH") return platformUpdateCompany(request, env, platformCompany[1]);
    const platformSuspend = /^\/api\/platform\/companies\/([0-9a-f-]{36})\/suspend$/.exec(path);
    if (platformSuspend && method === "POST") return platformStatus(request, env, platformSuspend[1], "suspended");
    const platformReactivate = /^\/api\/platform\/companies\/([0-9a-f-]{36})\/reactivate$/.exec(path);
    if (platformReactivate && method === "POST") return platformStatus(request, env, platformReactivate[1], "active");
    const platformSms = /^\/api\/platform\/companies\/([0-9a-f-]{36})\/sms$/.exec(path);
    if (platformSms && method === "POST") return platformSmsChange(request, env, platformSms[1]);
    const platformSub = /^\/api\/platform\/companies\/([0-9a-f-]{36})\/subscription$/.exec(path);
    if (platformSub && method === "POST") return platformStartSubscription(request, env, platformSub[1]);
    const platformExempt = /^\/api\/platform\/companies\/([0-9a-f-]{36})\/billing-exempt$/.exec(path);
    if (platformExempt && method === "POST") return platformBillingExempt(request, env, platformExempt[1]);
    const platformSetupFee = /^\/api\/platform\/companies\/([0-9a-f-]{36})\/setup-fee$/.exec(path);
    if (platformSetupFee && method === "POST") return platformSetupFeeChange(request, env, platformSetupFee[1]);
    if (path === "/api/platform/billing" && method === "GET") return platformBillingStatus(request, env);
    if (path === "/api/platform/billing/sms-meter" && method === "POST") return platformSetupSmsMeter(request, env);
    if (path === "/api/invites/peek" && method === "POST") return peekInvite(request, env);
    if (path === "/api/sms/status" && method === "GET") return smsStatus(request, env);
    if (path === "/api/sms/messages" && method === "GET") return listSentTexts(request, env);
    if (path === "/api/reminders/settings" && method === "GET") return RR.getSettings(request, env);
    if (path === "/api/reminders/settings" && method === "PUT") return RR.putSettings(request, env);
    if (path === "/api/account/password" && method === "POST") return changePassword(request, env);
    if (path === "/api/logout-all" && method === "POST") return logoutEverywhere(request, env);
    const rideText = /^\/api\/rides\/([0-9a-f-]{36})\/text$/.exec(path);
    if (rideText && method === "POST") return postRideText(request, env, rideText[1]);
    if (path === "/api/billing" && method === "GET") return ownerBilling(request, env);
    if (path === "/api/billing/portal" && method === "POST") return billingPortal(request, env);
    if (path === "/api/billing/payment-method" && method === "GET") return ownerPaymentMethod(request, env);
    if (path === "/api/billing/payment-method/session" && method === "POST") return ownerCardSession(request, env);
    if (path === "/api/billing/payment-method/confirm" && method === "POST") return ownerCardConfirm(request, env);
    if (path === "/api/billing/pay-invoice" && method === "POST") return ownerPayInvoice(request, env);
    if (path === "/api/invites/accept" && method === "POST") return acceptInvite(request, env);
    if (path === "/api/login" && method === "POST") return login(request, env);
    if (path === "/api/logout" && method === "POST") return logout(request, env);
    if (path === "/api/me" && method === "GET") return me(request, env);
    if (path === "/api/trial" && method === "GET") return getTrial(request, env);
    if (path === "/api/trial/cancel" && method === "POST") return cancelTrial(request, env);
    if (path === "/api/account/cancel" && method === "POST") return cancelTrial(request, env);
    if (path === "/api/trial/notice/dismiss" && method === "POST") return dismissTrialNotice(request, env);
    if (path === "/api/export/rides.csv" && method === "GET") return exportRides(request, env);
    if (path === "/api/export/clients.csv" && method === "GET") return exportClients(request, env);
    if (path === "/api/drivers" && method === "GET") return listDrivers(request, env);
    if (path === "/api/drivers" && method === "POST") return createDriver(request, env);
    const driverPass = /^\/api\/drivers\/([0-9a-f-]{36})\/passcode$/.exec(path);
    if (driverPass && method === "PUT") return setDriverPasscode(request, env, driverPass[1]);
    if (driverPass && method === "DELETE") return clearDriverPasscode(request, env, driverPass[1]);
    const driverOne = /^\/api\/drivers\/([0-9a-f-]{36})$/.exec(path);
    if (driverOne && method === "PATCH") return updateDriver(request, env, driverOne[1]);
    if (driverOne && method === "DELETE") return deleteDriver(request, env, driverOne[1]);
    if (path === "/api/driver-login" && method === "POST") return driverLogin(request, env);
    if (path === "/api/clients" && method === "GET") return listClients(request, env);
    if (path === "/api/clients" && method === "POST") return createClient(request, env);
    const clientMatch = /^\/api\/clients\/([0-9a-f-]{36})$/.exec(path);
    if (clientMatch && method === "GET") return getClient(request, env, clientMatch[1]);
    if (clientMatch && method === "PATCH") return updateClient(request, env, clientMatch[1]);
    if (clientMatch && method === "DELETE") return deleteClient(request, env, clientMatch[1]);
    const clientRestore = /^\/api\/clients\/([0-9a-f-]{36})\/restore$/.exec(path);
    if (clientRestore && method === "POST") return restoreClient(request, env, clientRestore[1]);
    if (path === "/api/places/autocomplete" && method === "POST") return postOwnerPlaces(request, env);
    if (path === "/api/calendar-feed" && method === "GET") return calendarFeedStatus(request, env);
    if (path === "/api/calendar-feed" && method === "POST") return calendarFeedCreate(request, env);
    if (path === "/api/calendar-feed" && method === "DELETE") return calendarFeedRevoke(request, env);
    if (path === "/api/push/config" && method === "GET") return pushConfig(request, env);
    if (path === "/api/push/subscribe" && method === "POST") return pushSubscribe(request, env);
    if (path === "/api/push/unsubscribe" && method === "POST") return pushUnsubscribe(request, env);
    if (path === "/api/push/test" && method === "POST") return pushTest(request, env);
    if (path === "/api/bookings" && method === "GET") return listBookings(request, env);
    const bookingMatch = /^\/api\/bookings\/(BK-[0-9a-f]{16})$/.exec(path);
    if (bookingMatch && method === "GET") return getBooking(request, env, bookingMatch[1]);
    if (bookingMatch && method === "PATCH") return patchBooking(request, env, bookingMatch[1]);
    const bookingLegMatch = /^\/api\/bookings\/(BK-[0-9a-f]{16})\/legs\/([12])$/.exec(path);
    if (bookingLegMatch && method === "PATCH") return patchBookingLeg(request, env, bookingLegMatch[1], Number(bookingLegMatch[2]));
    const bookingInvoiceMatch = /^\/api\/bookings\/(BK-[0-9a-f]{16})\/invoice$/.exec(path);
    if (bookingInvoiceMatch && method === "POST") return createBookingInvoice(request, env, bookingInvoiceMatch[1]);
    const bookingReadyMatch = /^\/api\/bookings\/(BK-[0-9a-f]{16})\/customer-ready$/.exec(path);
    if (bookingReadyMatch && method === "POST") return markCustomerReady(request, env, bookingReadyMatch[1]);
    const rideReadyMatch = /^\/api\/rides\/([0-9a-f-]{36})\/customer-ready$/.exec(path);
    if (rideReadyMatch && method === "POST") return markCustomerReady(request, env, rideReadyMatch[1]);
    const noShowMatch = /^\/api\/rides\/([0-9a-f-]{36})\/no-show$/.exec(path);
    if (noShowMatch && method === "POST") return setLegOutcomeRoute(request, env, noShowMatch[1], "no_show");
    if (path === "/api/rides" && method === "GET") return listRides(request, env);
    if (path === "/api/rides" && method === "POST") return createRide(request, env);
    if (path === "/api/rides/delete-selected" && method === "POST") return deleteSelectedRides(request, env);
    const rideMatch = /^\/api\/rides\/([0-9a-f-]{36})$/.exec(path);
    if (rideMatch && method === "GET") return getRide(request, env, rideMatch[1]);
    if (rideMatch && method === "PATCH") return updateRide(request, env, rideMatch[1]);
    const rideMapMatch = /^\/api\/rides\/([0-9a-f-]{36})\/map$/.exec(path);
    if (rideMapMatch && method === "GET") return getRideMap(request, env, rideMapMatch[1]);
    const progressMatch = /^\/api\/rides\/([0-9a-f-]{36})\/progress$/.exec(path);
    if (progressMatch && method === "POST") return postProgress(request, env, progressMatch[1]);
    const nearestMatch = /^\/api\/rides\/([0-9a-f-]{36})\/nearest-drivers$/.exec(path);
    if (nearestMatch && method === "GET") return getNearestDrivers(request, env, nearestMatch[1]);
    const completeMatch = /^\/api\/rides\/([0-9a-f-]{36})\/complete$/.exec(path);
    if (completeMatch && method === "POST") return postProgress(request, env, completeMatch[1], "Completed");
    const cancelMatch = /^\/api\/rides\/([0-9a-f-]{36})\/cancel$/.exec(path);
    if (cancelMatch && method === "POST") return setRideStatus(request, env, cancelMatch[1], "cancelled");
    const legOutcomeMatch = /^\/api\/rides\/([0-9a-f-]{36})\/leg-outcome$/.exec(path);
    if (legOutcomeMatch && method === "POST") {
      const body = await readOptionalJson(request.clone());
      const o = !isResponse(body) && body && typeof body.outcome === "string" ? body.outcome : "cancelled";
      return setLegOutcomeRoute(request, env, legOutcomeMatch[1], o === "no_show" ? "no_show" : "cancelled");
    }
    const invoiceMatch = /^\/api\/rides\/([0-9a-f-]{36})\/invoice$/.exec(path);
    if (invoiceMatch && method === "POST") return createInvoice(request, env, invoiceMatch[1]);
    if (path === "/api/paypal/credentials" && method === "GET") return getPayPalCredentials(request, env);
    if (path === "/api/paypal/credentials" && method === "PUT") return putPayPalCredentials(request, env);
    if (path === "/api/paypal/credentials" && method === "DELETE") return deletePayPalCredentials(request, env);
    if (path === "/api/paypal/credentials/test" && method === "POST") return testPayPalCredentials(request, env);
    const invoiceGet = /^\/api\/invoices\/([0-9a-f-]{36})$/.exec(path);
    if (invoiceGet && method === "GET") return getInvoice(request, env, invoiceGet[1]);
    const invoicePdf = /^\/api\/invoices\/([0-9a-f-]{36})\/pdf$/.exec(path);
    if (invoicePdf && method === "GET") return getInvoicePdf(request, env, invoicePdf[1]);
    const invoiceTextRoute = /^\/api\/invoices\/([0-9a-f-]{36})\/text$/.exec(path);
    if (invoiceTextRoute && method === "POST") return postInvoiceText(request, env, invoiceTextRoute[1]);
    const reviewTextRoute = /^\/api\/rides\/([0-9a-f-]{36})\/review-text$/.exec(path);
    if (reviewTextRoute && method === "POST") return postReviewText(request, env, reviewTextRoute[1]);
    const invoicePayPal = /^\/api\/invoices\/([0-9a-f-]{36})\/paypal$/.exec(path);
    if (invoicePayPal && method === "POST") return sendPayPalInvoice(request, env, invoicePayPal[1]);
    const invoicePayPalSync = /^\/api\/invoices\/([0-9a-f-]{36})\/paypal\/sync$/.exec(path);
    if (invoicePayPalSync && method === "POST") return syncPayPalInvoice(request, env, invoicePayPalSync[1]);
    if (path === "/api/location" && method === "GET") return getLocation(request, env);
    if (path === "/api/location/sharing" && method === "POST") return setSharing(request, env);
    if (path === "/api/location" && method === "POST") return postLocation(request, env);
    if (path === "/api/location/links" && method === "POST") return createLocationLink(request, env);
    const revokeLink = /^\/api\/location\/links\/([0-9a-f-]{36})\/revoke$/.exec(path);
    if (revokeLink && method === "POST") return revokeLocationLink(request, env, revokeLink[1]);
    const viewLink = /^\/api\/location\/view\/([A-Za-z0-9_-]{20,})$/.exec(path);
    if (viewLink && method === "GET") return viewLocation(env, viewLink[1]);
    if (path === "/api/brand" && method === "GET") return getBrand(request, env);
    if (path === "/api/brand" && method === "PUT") return putBrand(request, env);
    if (path === "/api/brand" && method === "DELETE") return deleteBrand(request, env);
    if (path === "/api/brand/check" && method === "POST") return checkBrand(request, env);
    if (path === "/api/brand/suggest" && method === "POST") return suggestBrandApi(request, env);
    const platformBrandSuggest = /^\/api\/platform\/companies\/([0-9a-f-]{36})\/brand\/suggest$/.exec(path);
    if (platformBrandSuggest && method === "POST") return suggestBrandApi(request, env, platformBrandSuggest[1]);
    if (path === "/api/brand/preview.css" && method === "GET") return brandPreviewCss(request, env);
    const platformBrand = /^\/api\/platform\/companies\/([0-9a-f-]{36})\/brand$/.exec(path);
    if (platformBrand && method === "GET") return getBrand(request, env, platformBrand[1]);
    if (platformBrand && method === "PUT") return putBrand(request, env, platformBrand[1]);
    if (platformBrand && method === "DELETE") return deleteBrand(request, env, platformBrand[1]);
    if (path === "/api/settings" && method === "GET") return getSettings(request, env);
    if (path === "/api/settings" && method === "PUT") return putSettings(request, env);
    if (path === "/api/rate-sheet" && method === "GET") return getRateSheet(request, env);
    if (path === "/api/rate-sheet" && method === "PUT") return putRateSheet(request, env);
    if (path === "/api/rate-sheet/preview" && method === "POST") return previewRateSheet(request, env);
    if (path === "/api/booking-settings" && method === "GET") return getBookingSettings(request, env);
    if (path === "/api/booking-settings" && method === "PUT") return putBookingSettings(request, env);
    if (path === "/api/assisted-booking" && method === "GET") return getAssistedBooking(request, env);
    if (path === "/api/assisted-booking" && method === "PUT") return putAssistedBooking(request, env);
    const platformAssisted = /^\/api\/platform\/companies\/([0-9a-f-]{36})\/assisted-booking$/.exec(path);
    if (platformAssisted && method === "POST") return platformAssistedChange(request, env, platformAssisted[1]);
    const publicPlaces = /^\/api\/public\/book\/([^/]+)\/places$/.exec(path);
    if (publicPlaces && method === "POST") return postPublicPlaces(request, env, decodeURIComponent(publicPlaces[1]));
    const publicQuote = /^\/api\/public\/book\/([^/]+)\/quote$/.exec(path);
    if (publicQuote && method === "POST") return postPublicQuote(request, env, decodeURIComponent(publicQuote[1]));
    const receiptOne = /^\/api\/receipt\/([A-Za-z0-9_-]{1,64})$/.exec(path);
    if (receiptOne && method === "GET") return getReceipt(request, env, receiptOne[1]);
    const receiptDriver = /^\/api\/receipt\/([A-Za-z0-9_-]{1,64})\/driver$/.exec(path);
    if (receiptDriver && method === "POST") return postReceiptDriver(request, env, receiptDriver[1]);
    const confirmOne = /^\/api\/confirm\/([A-Za-z0-9_-]{1,64})$/.exec(path);
    if (confirmOne && method === "GET") return RR.publicGet(request, env, confirmOne[1]);
    if (confirmOne && method === "POST") return RR.publicAnswer(request, env, confirmOne[1]);
    const confirmStop = /^\/api\/confirm\/([A-Za-z0-9_-]{1,64})\/stop$/.exec(path);
    if (confirmStop && method === "POST") return RR.publicOptOut(request, env, confirmStop[1]);
    const publicBook = /^\/api\/public\/book\/([^/]+)$/.exec(path);
    if (publicBook && method === "GET") return getPublicBook(request, env, decodeURIComponent(publicBook[1]));
    if (publicBook && method === "POST") return postPublicBook(request, env, decodeURIComponent(publicBook[1]));
    const approveMatch = /^\/api\/rides\/([0-9a-f-]{36})\/approve$/.exec(path);
    if (approveMatch && method === "POST") return decideBooking(request, env, approveMatch[1], "approve");
    const declineMatch = /^\/api\/rides\/([0-9a-f-]{36})\/decline$/.exec(path);
    if (declineMatch && method === "POST") return decideBooking(request, env, declineMatch[1], "decline");
    if (path === "/api/schedules" && method === "GET") return listSchedules(request, env);
    if (path === "/api/schedules" && method === "POST") return createSchedule(request, env);
    if (path === "/api/schedules/upcoming" && method === "GET") return upcomingSchedules(request, env);
    const scheduleOne = /^\/api\/schedules\/([0-9a-f-]{36})$/.exec(path);
    if (scheduleOne && method === "GET") return getScheduleOne(request, env, scheduleOne[1]);
    if (scheduleOne && method === "PATCH") return updateSchedule(request, env, scheduleOne[1]);
    if (scheduleOne && method === "DELETE") return deleteSchedule(request, env, scheduleOne[1]);
    const occurrenceOne = /^\/api\/schedules\/([0-9a-f-]{36})\/occurrences\/(\d{4}-\d{2}-\d{2})(?:\/(confirm|skip))?$/.exec(path);
    if (occurrenceOne && occurrenceOne[3] === "confirm" && method === "POST") return confirmOccurrence(request, env, occurrenceOne[1], occurrenceOne[2]);
    if (occurrenceOne && occurrenceOne[3] === "skip" && method === "POST") return skipOccurrence(request, env, occurrenceOne[1], occurrenceOne[2]);
    if (occurrenceOne && !occurrenceOne[3] && method === "DELETE") return unskipOccurrence(request, env, occurrenceOne[1], occurrenceOne[2]);
    return fail(404, "Not found.");
  } catch (error) {
    console.log(JSON.stringify({ level: "error", msg: "api", path, name: error instanceof Error ? error.name : "Error" }));
    return fail(500, "Something went wrong.");
  }
}
__name(handleApi, "handleApi");
async function adminInvite(request, env) {
  const denied = await requireAdmin(request, env);
  if (denied) return denied;
  const body = await readJson(request);
  if (isResponse(body)) return body;
  const email = normEmail(body.email);
  const companyName = str(body.companyName, 80);
  if (!email) return fail(400, "Enter a valid email.");
  if (!companyName) return fail(400, "Enter the company name.");
  const accountKind = body.accountKind === void 0 || body.accountKind === "individual" ? "individual" : body.accountKind === "fleet" ? "fleet" : "";
  if (!accountKind) return fail(400, "Account type must be individual or fleet.");
  const existing = await env.DB.prepare("SELECT id FROM users WHERE email = ?").bind(email).first();
  if (existing) return fail(409, "That email already has an account.");
  const invite = await createInvite(env, email, "invite", companyName, null, { accountKind });
  return json({ ok: true, email, expiresAt: invite.expiresAt, inviteToken: invite.token }, 201);
}
__name(adminInvite, "adminInvite");
async function adminPromote(request, env) {
  const denied = await requireAdmin(request, env);
  if (denied) return denied;
  const body = await readJson(request);
  if (isResponse(body)) return body;
  const email = normEmail(body.email);
  if (!isListedPlatformAdmin(env, email)) return fail(400, "That email cannot be promoted.");
  const report = await promotePlatformAdmin(env, email);
  if (!report.found || !report.passwordUnchanged || report.sessionsAfter !== report.sessionsBefore) {
    return fail(404, "No account with that email.");
  }
  const actor = await env.DB.prepare("SELECT id FROM users WHERE email = ?").bind(email).first();
  if (actor) {
    await writeAudit(env, actor.id, "account.promote", "user", actor.id, {
      companyName: report.companyName || "",
      clients: report.clients,
      rides: report.rides,
      invoices: report.invoices,
      companyRemoved: report.companyRemoved
    });
  }
  return json({ ok: true, ...report });
}
__name(adminPromote, "adminPromote");
async function adminReset(request, env) {
  const denied = await requireAdmin(request, env);
  if (denied) return denied;
  const body = await readJson(request);
  if (isResponse(body)) return body;
  const email = normEmail(body.email);
  if (!email) return fail(400, "Enter a valid email.");
  const user = await env.DB.prepare("SELECT id, company_id FROM users WHERE email = ?").bind(email).first();
  if (!user) return fail(404, "No account with that email.");
  const company = await env.DB.prepare("SELECT name FROM companies WHERE id = ?").bind(user.company_id).first();
  const invite = await createInvite(env, email, "reset", company?.name || "", user.id);
  return json({ ok: true, email, expiresAt: invite.expiresAt, inviteToken: invite.token }, 201);
}
__name(adminReset, "adminReset");
async function adminTrialRow(env, id) {
  return env.DB.prepare(
    `SELECT ${await trialCols(env)}, c.name, c.status, c.booking_slug, c.billing_last_paid_at,
            (SELECT u.email FROM memberships m JOIN users u ON u.id = m.user_id
              WHERE m.company_id = c.id AND m.role = 'owner' ORDER BY m.created_at LIMIT 1) AS owner_email,
            (SELECT COUNT(*) FROM rides r WHERE r.company_id = c.id AND r.status = 'scheduled' AND r.approval IN ('none', 'approved')) AS scheduled,
            (SELECT COUNT(*) FROM rides r WHERE r.company_id = c.id AND r.approval = 'requested') AS requested
     FROM companies c WHERE c.id = ?`
  ).bind(id).first();
}
__name(adminTrialRow, "adminTrialRow");
async function adminTrialView(env, row) {
  const t = await companyTrial(env, row.id, row);
  return {
    id: row.id,
    name: row.name,
    accountStatus: row.status,
    ownerEmail: row.owner_email || "",
    bookingSlug: row.booking_slug || "",
    scheduledRides: row.scheduled || 0,
    waitingRequests: row.requested || 0,
    billingExempt: Number(row.billing_exempt) === 1,
    trial: trialJson(t)
  };
}
__name(adminTrialView, "adminTrialView");
async function adminTrials(request, env) {
  const denied = await requireAdmin(request, env);
  if (denied) return denied;
  return trialsList(env);
}
__name(adminTrials, "adminTrials");
async function trialsList(env) {
  const ids = await env.DB.prepare("SELECT id FROM companies ORDER BY created_at").all();
  const companies = [];
  for (const { id } of ids.results || []) {
    const row = await adminTrialRow(env, id);
    if (row) companies.push(await adminTrialView(env, row));
  }
  const onTrial = companies.filter((c) => c.accountStatus === "active" && (c.trial.state === "normal" || c.trial.state === "warning")).length;
  return json({ ok: true, trials: { onTrial, rideLimit: TRIAL_RIDE_LIMIT }, companies });
}
__name(trialsList, "trialsList");
async function adminTrialChange(request, env, id) {
  const denied = await requireAdmin(request, env);
  if (denied) return denied;
  return trialChange(request, env, id);
}
__name(adminTrialChange, "adminTrialChange");
// Same trial controls for Jesse's signed-in platform admin screen (Accounts).
async function platformTrials(request, env) {
  const user = await platformUser(request, env, false);
  if (isResponse(user)) return user;
  return trialsList(env);
}
__name(platformTrials, "platformTrials");
async function platformTrialChange(request, env, id) {
  const user = await platformUser(request, env, true);
  if (isResponse(user)) return user;
  return trialChange(request, env, id, user.id);
}
__name(platformTrialChange, "platformTrialChange");
async function trialChange(request, env, id, actorId = "admin-token") {
  const body = await readJson(request);
  if (isResponse(body)) return body;
  const row = await adminTrialRow(env, id);
  if (!row) return fail(404, "No company with that id.");
  if (body.moveBack === true) return moveCompanyBackToTrial(env, row, actorId);
  const change = applyTrialChange(row, body, Date.now());
  if (change.error) return fail(400, change.error);
  const n = change.next;
  await env.DB.prepare(
    `UPDATE companies SET trial_status = ?, trial_ride_limit = ?, trial_days = ?, trial_started_at = ?, trial_ended_at = ?, trial_end_reason = ? WHERE id = ?`
  ).bind(n.trial_status, n.trial_ride_limit, n.trial_days, n.trial_started_at, n.trial_ended_at, n.trial_end_reason, id).run();
  const fresh = await adminTrialRow(env, id);
  return json({ ok: true, company: await adminTrialView(env, fresh) });
}
__name(trialChange, "trialChange");
// Platform admin "Move back to free trial" (rules in trial.js moveBackToTrial). Never calls Stripe.
async function moveCompanyBackToTrial(env, row, actorId) {
  const completed = await completedRides(env, row.id);
  const result = moveBackToTrial(row, completed, Date.now());
  if (result.error) return fail(409, result.error);
  const n = result.next;
  await env.DB.prepare(
    `UPDATE companies SET trial_status = ?, trial_ended_at = ?, trial_end_reason = ?, trial_started_at = ?, trial_ride_limit = ?, trial_days = ?,
       trial_billing = ?, trial_converted_at = ?, trial_convert_claimed_at = ?, trial_convert_error = ?, trial_canceled_at = ?,
       trial_notice_dismissed_at = ?, stripe_subscription_id = ? WHERE id = ?`
  ).bind(n.trial_status, n.trial_ended_at, n.trial_end_reason, n.trial_started_at, n.trial_ride_limit, n.trial_days, n.trial_billing,
    n.trial_converted_at, n.trial_convert_claimed_at, n.trial_convert_error, n.trial_canceled_at, n.trial_notice_dismissed_at,
    n.stripe_subscription_id, row.id).run();
  await writeAudit(env, actorId, "trial.moved_back", "company", row.id, {
    fresh: result.fresh, ridesCompleted: completed, rideLimit: n.trial_ride_limit, autoConvert: n.trial_billing === "auto",
    detachedSubscription: result.detachedSubscription ? row.stripe_subscription_id : null
  });
  const fresh = await adminTrialRow(env, row.id);
  return json({ ok: true, movedBack: { fresh: result.fresh, autoConvert: n.trial_billing === "auto" }, company: await adminTrialView(env, fresh) });
}
__name(moveCompanyBackToTrial, "moveCompanyBackToTrial");
function csvCell(value) {
  let text = value === null || value === void 0 ? "" : String(value);
  // Keep spreadsheet apps from treating a cell as a formula.
  if (/^[=+\-@\t\r]/.test(text)) text = "'" + text;
  return /[",\n\r]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
}
__name(csvCell, "csvCell");
function csvResponse(filename, header, rows) {
  const body = [header, ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
  return new Response(body, {
    status: 200,
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${filename}"`,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff"
    }
  });
}
__name(csvResponse, "csvResponse");
async function exportRides(request, env) {
  const user = await authed(request, env, false);
  if (isResponse(user)) return user;
  const denied = ownerOnly(user);
  if (denied) return denied;
  const rows = await env.DB.prepare(`${await rideSelect(env)} WHERE r.company_id = ? ORDER BY r.pickup_date, r.pickup_time`).bind(user.companyId).all();
  return csvResponse("rides-" + todayIso() + ".csv",
    ["Date", "Time", "Client", "Client phone", "Client email", "Pickup", "Drop-off", "Passengers", "Flight", "Status", "Fare", "Estimate", "Payment", "Trip type", "Vehicle", "Hours", "Notes", "Source", "Stops"],
    (rows.results || []).map((r) => [r.pickup_date, r.pickup_time, r.client_name, r.client_phone, r.client_email, r.pickup, r.dropoff, r.passengers, r.flight,
      displayRideStatus(r), (r.fare_cents / 100).toFixed(2), r.quote_cents === null || r.quote_cents === void 0 ? "" : (r.quote_cents / 100).toFixed(2),
      r.payment, TRIP_LABELS[r.trip_type] || "", r.vehicle_name || "", r.hours ?? "", r.notes, r.source || "", stopsCell(parseStoredStops(r.stops_json))]));
}
__name(exportRides, "exportRides");
async function exportClients(request, env) {
  const user = await authed(request, env, false);
  if (isResponse(user)) return user;
  const denied = ownerOnly(user);
  if (denied) return denied;
  const rows = await env.DB.prepare("SELECT name, phone, email, notes FROM clients WHERE company_id = ? ORDER BY name COLLATE NOCASE").bind(user.companyId).all();
  return csvResponse("clients-" + todayIso() + ".csv", ["Name", "Phone", "Email", "Notes"], (rows.results || []).map((r) => [r.name, r.phone, r.email, r.notes]));
}
__name(exportClients, "exportClients");
function planKind(plan) {
  if (plan === "solo" || plan === "individual") return "individual";
  if (plan === "fleet" || plan === "small") return "fleet";
  return "";
}
__name(planKind, "planKind");
function planLabel(kind) {
  return kind === "fleet" ? "fleet" : "solo";
}
__name(planLabel, "planLabel");
async function writeAudit(env, actorId, action, targetType, targetId, detail) {
  await env.DB.prepare(
    "INSERT INTO admin_audit (id, actor_user_id, action, target_type, target_id, detail, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
  ).bind(crypto.randomUUID(), actorId, action, targetType, targetId, JSON.stringify(detail), Date.now()).run();
}
__name(writeAudit, "writeAudit");
async function platformUser(request, env, mutate) {
  const user = await requireUser(request, env);
  if (isResponse(user) || !user.platformAdmin) return fail(404, "Not found.");
  if (mutate) {
    const csrf = await requireCsrf(request, user);
    if (csrf) return csrf;
  }
  return user;
}
__name(platformUser, "platformUser");
async function platformAccounts(request, env) {
  const user = await platformUser(request, env, false);
  if (isResponse(user)) return user;
  const exemptList = (await hasExemptColumn(env)) ? " c.billing_exempt, c.billing_exempt_at," : "";
  const rows = await env.DB.prepare(
    `SELECT c.id, c.name, c.kind, c.status, c.created_at, c.billing_plan, c.sms_addon_enabled, c.stripe_customer_id, c.stripe_subscription_id, c.stripe_livemode, c.billing_status, c.billing_paid_through, c.billing_last_paid_at, c.billing_past_due_at, c.billing_event_at, c.billing_updated_at, c.setup_fee, c.pm_brand, c.pm_last4, c.pm_exp_month, c.pm_exp_year, c.booking_slug,${exemptList}
            (SELECT u.email FROM memberships m JOIN users u ON u.id = m.user_id
              WHERE m.company_id = c.id AND m.role = 'owner' ORDER BY m.created_at LIMIT 1) AS owner_email,
            (SELECT COUNT(*) FROM memberships m LEFT JOIN drivers d ON d.user_id = m.user_id AND d.company_id = m.company_id WHERE m.company_id = c.id AND m.role = 'driver' AND d.deleted_at IS NULL) AS driver_count,
            (SELECT MAX(u.last_sign_in_at) FROM users u WHERE u.company_id = c.id) AS last_sign_in_at,
            (SELECT COUNT(*) FROM sms_messages s WHERE s.company_id = c.id AND s.status = 'sent' AND s.created_at >= ?) AS texts_month
     FROM companies c
     ORDER BY c.created_at DESC`
  ).bind(monthStartMs()).all();
  const accounts = (rows.results || []).map((row) => ({
    id: row.id,
    name: row.name,
    plan: planLabel(row.kind),
    status: row.status === "suspended" ? "suspended" : "active",
    createdAt: row.created_at,
    ownerEmail: row.owner_email || "",
    driverCount: row.driver_count || 0,
    lastSignInAt: row.last_sign_in_at,
    bookingSlug: row.booking_slug || "",
    bookingUrl: bookingPreviewUrl(row.booking_slug),
    billingExempt: Number(row.billing_exempt) === 1,
    billing: { ...billingJson(row, row.driver_count || 0), textsThisMonth: row.texts_month || 0, textingReady: !textingProblem(env), access: (({ state, locked, until, reason }) => ({ state, locked, until, reason }))(billingAccess(row, Date.now())), pastDueAt: row.billing_past_due_at || null }
  }));
  await writeAudit(env, user.userId, "accounts.list", "platform", "", { count: accounts.length });
  const connection = billingConnection(env);
  return json({ ok: true, accounts, stripeTestMode: connection.testMode, stripeMode: connection.mode });
}
__name(platformAccounts, "platformAccounts");
async function platformInvite(request, env) {
  const user = await platformUser(request, env, true);
  if (isResponse(user)) return user;
  const body = await readJson(request);
  if (isResponse(body)) return body;
  const email = normEmail(body.email);
  const companyName = str(body.companyName, 80);
  const accountKind = planKind(body.plan);
  const billingPlan = normPlan(body.plan);
  // Texting is no longer chosen at signup; it can be added once the customer is paying.
  const smsAddon = false;
  if (!email) return fail(400, "Enter a valid email.");
  if (!companyName) return fail(400, "Enter the company name.");
  if (!accountKind || !billingPlan) return fail(400, "Plan must be solo, small, or fleet.");
  if (smsAddon && !smsAllowed(billingPlan)) return fail(400, "The texting add-on is for Small fleet and Fleet plans only.");
  if (isListedPlatformAdmin(env, email)) return fail(409, "That email already has an account.");
  const existing = await env.DB.prepare("SELECT id FROM users WHERE email = ?").bind(email).first();
  if (existing) return fail(409, "That email already has an account.");
  const invite = await createInvite(env, email, "invite", companyName, null, { accountKind, billingPlan, smsAddon });
  await writeAudit(env, user.userId, "invite.create", "invite", email, { email, companyName, plan: billingPlan, sms: smsAddon ? "on" : "off", expiresAt: invite.expiresAt });
  return json({ ok: true, email, companyName, plan: planLabel(accountKind), billingPlan, smsAddon, expiresAt: invite.expiresAt, inviteToken: invite.token }, 201);
}
__name(platformInvite, "platformInvite");
async function platformReset(request, env) {
  const user = await platformUser(request, env, true);
  if (isResponse(user)) return user;
  const body = await readJson(request);
  if (isResponse(body)) return body;
  const email = normEmail(body.email);
  if (!email) return fail(400, "Enter a valid email.");
  const target = await env.DB.prepare("SELECT id, company_id FROM users WHERE email = ?").bind(email).first();
  if (!target) return fail(404, "No account with that email.");
  const company = target.company_id ? await env.DB.prepare("SELECT name FROM companies WHERE id = ?").bind(target.company_id).first() : null;
  const invite = await createInvite(env, email, "reset", company?.name || "", target.id);
  await writeAudit(env, user.userId, "password.reset", "user", target.id, { email, expiresAt: invite.expiresAt });
  return json({ ok: true, email, expiresAt: invite.expiresAt, inviteToken: invite.token }, 201);
}
__name(platformReset, "platformReset");
async function platformUpdateCompany(request, env, id) {
  const user = await platformUser(request, env, true);
  if (isResponse(user)) return user;
  const body = await readJson(request);
  if (isResponse(body)) return body;
  const name = str(body.name, 80);
  const accountKind = planKind(body.plan);
  const billingPlan = normPlan(body.plan);
  if (!name) return fail(400, "Enter the company name.");
  if (!accountKind || !billingPlan) return fail(400, "Plan must be solo, small, or fleet.");
  const existing = await env.DB.prepare("SELECT id, kind, billing_plan, sms_addon_enabled, stripe_subscription_id FROM companies WHERE id = ?").bind(id).first();
  if (!existing) return fail(404, "No company with that id.");
  if (smsOn(existing) && !smsAllowed(billingPlan)) return fail(409, "Turn texting off first. The texting add-on is for Small fleet and Fleet plans only.");
  if (existing.stripe_subscription_id && planOf(existing) !== billingPlan) return fail(409, "This company has a Stripe " + stripeModeWord(env) + " subscription. Plan changes on a subscription are not built yet; cancel it in the Stripe " + stripeModeWord(env) + " dashboard first.");
  await env.DB.prepare("UPDATE companies SET name = ?, kind = ?, billing_plan = ? WHERE id = ?").bind(name, accountKind, billingPlan, id).run();
  await writeAudit(env, user.userId, "company.update", "company", id, { name, plan: billingPlan });
  return json({ ok: true, id, name, plan: planLabel(accountKind), billingPlan });
}
__name(platformUpdateCompany, "platformUpdateCompany");
async function platformStatus(request, env, id, status) {
  const user = await platformUser(request, env, true);
  if (isResponse(user)) return user;
  const existing = await env.DB.prepare("SELECT id, name FROM companies WHERE id = ?").bind(id).first();
  if (!existing) return fail(404, "No company with that id.");
  await env.DB.prepare("UPDATE companies SET status = ? WHERE id = ?").bind(status, id).run();
  if (status === "suspended") {
    await env.DB.prepare(
      "DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE company_id = ?)"
    ).bind(id).run();
  }
  await writeAudit(env, user.userId, status === "suspended" ? "company.suspend" : "company.reactivate", "company", id, { name: existing.name, status });
  return json({ ok: true, id, status });
}
__name(platformStatus, "platformStatus");
async function platformAudit(request, env) {
  const user = await platformUser(request, env, false);
  if (isResponse(user)) return user;
  const rows = await env.DB.prepare(
    `SELECT id, action, target_type, target_id, detail, created_at
     FROM admin_audit ORDER BY created_at DESC LIMIT 50`
  ).all();
  return json({
    ok: true,
    audit: (rows.results || []).map((row) => ({
      id: row.id,
      action: row.action,
      targetType: row.target_type,
      targetId: row.target_id,
      detail: row.detail,
      createdAt: row.created_at
    }))
  });
}
__name(platformAudit, "platformAudit");

// ---- Plan billing + SMS texting add-on ----
// Stripe mode comes from STRIPE_SECRET_KEY. A live key runs only when STRIPE_MODE is live.
// These endpoints store the texting choice and keep the Stripe subscription in step with it.
async function peekInvite(request, env) {
  const body = await readJson(request);
  if (isResponse(body)) return body;
  const token = typeof body.token === "string" ? body.token : "";
  if (!token) return fail(400, "This setup link is invalid or already used.");
  const row = await env.DB.prepare(
    `SELECT purpose, account_kind, join_company_id, join_role, billing_plan, sms_addon FROM invites
     WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?`
  ).bind(await sha256Hex(token), Date.now()).first();
  if (!row) return fail(400, "This setup link is invalid or already used.");
  if (row.purpose !== "invite" || (row.join_company_id && row.join_role === "driver")) return json({ ok: true, kind: row.purpose === "reset" ? "reset" : "driver" });
  const plan = normPlan(row.billing_plan) || (row.account_kind === "fleet" ? "small" : "solo");
  return json({ ok: true, kind: "owner", plan, planLabel: PLAN_LABELS[plan], smsAllowed: smsAllowed(plan), smsAddon: false, smsLater: SMS_NOT_PAYING_NOTE, smsPriceText: SMS_PRICE_TEXT, smsNote: SMS_COMING_SOON });
}
__name(peekInvite, "peekInvite");
async function driverCountFor(env, companyId) {
  const row = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM memberships m
     LEFT JOIN drivers d ON d.user_id = m.user_id AND d.company_id = m.company_id
     WHERE m.company_id = ? AND m.role = 'driver' AND d.deleted_at IS NULL`
  ).bind(companyId).first();
  return (row && row.n) || 0;
}
__name(driverCountFor, "driverCountFor");
async function billingRow(env, id) {
  const exemptSel = await exemptCols(env, "");
  return env.DB.prepare(
    `SELECT id, name, kind, billing_plan, sms_addon_enabled, sms_setup_billed_at, stripe_customer_id, stripe_subscription_id, stripe_livemode, billing_status, billing_paid_through, billing_last_paid_at, setup_fee, pm_brand, pm_last4, pm_exp_month, pm_exp_year${exemptSel} FROM companies WHERE id = ?`
  ).bind(id).first();
}
__name(billingRow, "billingRow");
function stripeModeWord(env) {
  return stripeKeyMode(env) === "live" ? "live" : "test";
}
__name(stripeModeWord, "stripeModeWord");
function stripeFail(env, error) {
  if (error instanceof StripeError) return fail(error.status === 503 ? 503 : 502, "Stripe (" + stripeModeWord(env) + " mode): " + error.message);
  throw error;
}
__name(stripeFail, "stripeFail");
async function ownerBilling(request, env) {
  const user = await authed(request, env, false);
  if (isResponse(user)) return user;
  const denied = ownerOnly(user);
  if (denied) return denied;
  const row = await billingRow(env, user.companyId);
  if (!row) return fail(404, "Not found.");
  const b = billingJson(row, await driverCountFor(env, row.id));
  return json({ ok: true, billing: { plan: b.plan, planLabel: b.planLabel, smsAddon: b.smsAddon, smsAllowed: b.smsAllowed, smsPriceText: b.smsPriceText, smsNote: b.smsNote, monthlyEstimate: b.monthlyEstimate, canManageBilling: !!row.stripe_customer_id, free: Number(row.billing_exempt) === 1, livemode: b.livemode } });
}
__name(ownerBilling, "ownerBilling");
// Stripe customer portal: card update + invoice history only. Owner only; needs the company's Stripe customer.
async function billingPortal(request, env) {
  const user = await authed(request, env, true);
  if (isResponse(user)) return user;
  const denied = ownerOnly(user);
  if (denied) return denied;
  const row = await env.DB.prepare("SELECT id, stripe_customer_id FROM companies WHERE id = ?").bind(user.companyId).first();
  if (!row || !row.stripe_customer_id) return fail(404, "There is no billing account for this company yet.");
  const problem = stripeKeyProblem(env);
  if (problem) return fail(503, "Billing is not available right now. Email nudgedispatch@gmail.com.");
  const origin = new URL(request.url).origin;
  try {
    const session = await stripe(env, "POST", "/v1/billing_portal/sessions", {
      customer: row.stripe_customer_id,
      return_url: origin + "/#/settings",
      configuration: env.STRIPE_PORTAL_CONFIGURATION || undefined
    });
    if (!session.url || !/^https:\/\/billing\.stripe\.com\//.test(session.url)) return fail(502, "Stripe did not return a billing page.");
    await writeAudit(env, user.userId, "billing.portal", "company", row.id, { mode: stripeModeWord(env) });
    return json({ ok: true, url: session.url });
  } catch (error) {
    if (error instanceof StripeError) return fail(502, "Could not open the billing page. Try again, or email nudgedispatch@gmail.com.");
    throw error;
  }
}
__name(billingPortal, "billingPortal");
// ---- Client payment method (Jesse, Nov 16, 2026). Card details are entered on Stripe-hosted pages and
// stored only by Stripe. D1 keeps brand, last 4, and expiry for display. Owner only, company-scoped. ----
// Fallback when STRIPE_CARD_PAYMENT_CONFIGURATION is unset: hide what can be hidden. Link can't be excluded this
// way, so the confirm step also refuses any non-card payment method. Set the card-only config in every environment.
const CARD_SETUP_EXCLUDED_TYPES = ["klarna", "cashapp", "amazon_pay", "affirm", "afterpay_clearpay", "us_bank_account", "zip", "alipay", "paypal", "revolut_pay", "crypto"];
const NOT_A_CARD = "Only a credit or debit card can be saved. Tap Add card and enter a card.";
const BILLING_NOT_STARTED = "Billing not started yet. Your Nudge Dispatch contact starts it when your plan begins.";
function openInvoiceJson(inv) {
  if (!inv || typeof inv !== "object" || inv.status !== "open") return null;
  const url = typeof inv.hosted_invoice_url === "string" && /^https:\/\/invoice\.stripe\.com\//.test(inv.hosted_invoice_url) ? inv.hosted_invoice_url : "";
  return { id: inv.id, amountDue: Number(inv.amount_due) || 0, currency: inv.currency || "usd", url };
}
__name(openInvoiceJson, "openInvoiceJson");
async function saveCardSummary(env, companyId, summary) {
  await env.DB.prepare("UPDATE companies SET pm_brand = ?, pm_last4 = ?, pm_exp_month = ?, pm_exp_year = ?, pm_updated_at = ? WHERE id = ?")
    .bind(summary ? summary.brand : null, summary ? summary.last4 : null, summary ? summary.expMonth : null, summary ? summary.expYear : null, Date.now(), companyId).run();
}
__name(saveCardSummary, "saveCardSummary");
// Reads the default card and the open invoice from Stripe, refreshes the D1 summary.
async function syncCompanyCard(env, row) {
  const customer = await stripe(env, "GET", "/v1/customers/" + encodeURIComponent(row.stripe_customer_id), { expand: ["invoice_settings.default_payment_method"] });
  let pm = customer && !customer.deleted && customer.invoice_settings ? customer.invoice_settings.default_payment_method : null;
  let sub = null;
  if (row.stripe_subscription_id) {
    sub = await stripe(env, "GET", "/v1/subscriptions/" + encodeURIComponent(row.stripe_subscription_id), { expand: ["default_payment_method", "latest_invoice"] });
    if ((!pm || typeof pm !== "object") && sub && sub.default_payment_method && typeof sub.default_payment_method === "object") pm = sub.default_payment_method;
  }
  const summary = cardSummary(pm && typeof pm === "object" ? pm : null);
  await saveCardSummary(env, row.id, summary);
  const live = sub && !["canceled", "incomplete_expired"].includes(sub.status);
  return { paymentMethod: summary, openInvoice: live ? openInvoiceJson(sub.latest_invoice) : null, subscriptionStatus: (sub && sub.status) || "" };
}
__name(syncCompanyCard, "syncCompanyCard");
// Make a SetupIntent's card the default for the customer's invoices and the current subscription.
async function useCardForCompany(env, row, pm) {
  const pmId = typeof pm === "string" ? pm : pm && pm.id;
  if (!pmId || !/^pm_[A-Za-z0-9]+$/.test(pmId)) throw new StripeError(502, "Stripe did not return a card.");
  // Cards only: check the type before making it the default anywhere.
  const full = pm && typeof pm === "object" && pm.type ? pm : await stripe(env, "GET", "/v1/payment_methods/" + encodeURIComponent(pmId));
  if (!isCardPaymentMethod(full)) {
    // Checkout already attached it to the customer; detach so it can never be charged.
    await stripe(env, "POST", "/v1/payment_methods/" + encodeURIComponent(pmId) + "/detach", {}, `nudge-detach-${pmId}`);
    return { refused: true };
  }
  await stripe(env, "POST", "/v1/customers/" + encodeURIComponent(row.stripe_customer_id), { invoice_settings: { default_payment_method: pmId } }, `nudge-card-cus-${row.id}-${pmId}`);
  if (row.stripe_subscription_id) {
    const sub = await liveSubscription(env, row.stripe_subscription_id);
    if (sub) await stripe(env, "POST", "/v1/subscriptions/" + encodeURIComponent(sub.id), { default_payment_method: pmId }, `nudge-card-sub-${row.id}-${pmId}`);
  }
  const summary = cardSummary(full);
  await saveCardSummary(env, row.id, summary);
  return summary;
}
__name(useCardForCompany, "useCardForCompany");
// "" when the Checkout Session is a finished card setup for this company's Stripe customer.
function setupSessionProblem(session, row) {
  if (!session || session.object !== "checkout.session") return "Stripe did not return the card setup.";
  const customer = typeof session.customer === "string" ? session.customer : session.customer && session.customer.id;
  if (!customer || customer !== row.stripe_customer_id) return "That card setup belongs to a different billing account.";
  if (session.mode !== "setup") return "That Stripe page was not a card setup.";
  if (session.status !== "complete") return "The card was not saved. Try again.";
  const si = session.setup_intent;
  if (!si || typeof si !== "object" || si.status !== "succeeded") return "Stripe has not confirmed the card yet. Try again in a moment.";
  return "";
}
__name(setupSessionProblem, "setupSessionProblem");
async function ownerBillingCompany(request, env, mutate) {
  const user = await authed(request, env, mutate);
  if (isResponse(user)) return { response: user };
  const denied = ownerOnly(user);
  if (denied) return { response: denied };
  const row = await billingRow(env, user.companyId);
  if (!row) return { response: fail(404, "Not found.") };
  return { user, row };
}
__name(ownerBillingCompany, "ownerBillingCompany");
async function ownerPaymentMethod(request, env) {
  const { response, row } = await ownerBillingCompany(request, env, false);
  if (response) return response;
  if (!row.stripe_customer_id) return json({ ok: true, started: false, message: BILLING_NOT_STARTED, paymentMethod: null, openInvoice: null });
  const base = { ok: true, started: true, livemode: Number(row.stripe_livemode) === 1, billingStatus: row.billing_status || "" };
  if (stripeKeyProblem(env)) return json({ ...base, paymentMethod: paymentMethodJson(row), openInvoice: null, stale: true });
  try {
    const synced = await syncCompanyCard(env, row);
    return json({ ...base, ...synced });
  } catch (error) {
    if (error instanceof StripeError) return json({ ...base, paymentMethod: paymentMethodJson(row), openInvoice: null, stale: true });
    throw error;
  }
}
__name(ownerPaymentMethod, "ownerPaymentMethod");
async function ownerCardSession(request, env) {
  const { response, user, row } = await ownerBillingCompany(request, env, true);
  if (response) return response;
  if (!row.stripe_customer_id) return fail(409, BILLING_NOT_STARTED);
  if (stripeKeyProblem(env)) return fail(503, "Billing is not available right now. Email nudgedispatch@gmail.com.");
  const origin = new URL(request.url).origin;
  try {
    const session = await stripe(env, "POST", "/v1/checkout/sessions", {
      mode: "setup",
      customer: row.stripe_customer_id,
      currency: "usd",
      // The pinned API version refuses payment_method_types on Checkout. Cards only comes from a payment method
      // configuration that enables only cards (STRIPE_CARD_PAYMENT_CONFIGURATION, pmc_...).
      ...(cardOnlyPaymentConfig(env) ? { payment_method_configuration: cardOnlyPaymentConfig(env) } : { excluded_payment_method_types: CARD_SETUP_EXCLUDED_TYPES }),
      success_url: origin + "/?card_session={CHECKOUT_SESSION_ID}#/settings",
      cancel_url: origin + "/#/settings",
      metadata: { app: "nudge-dispatch", company_id: row.id, purpose: "card" },
      setup_intent_data: { metadata: { app: "nudge-dispatch", company_id: row.id } }
    });
    if (!session.url || !/^https:\/\/checkout\.stripe\.com\//.test(session.url)) return fail(502, "Stripe did not return a card page.");
    await writeAudit(env, user.userId, "billing.card_session", "company", row.id, { mode: stripeModeWord(env) });
    return json({ ok: true, url: session.url });
  } catch (error) {
    if (error instanceof StripeError) return fail(502, "Could not open the secure card page. Try again, or email nudgedispatch@gmail.com.");
    throw error;
  }
}
__name(ownerCardSession, "ownerCardSession");
async function ownerCardConfirm(request, env) {
  const { response, user, row } = await ownerBillingCompany(request, env, true);
  if (response) return response;
  const body = await readJson(request);
  if (isResponse(body)) return body;
  const sessionId = typeof body.sessionId === "string" ? body.sessionId : "";
  if (!/^cs_(test|live)_[A-Za-z0-9]{10,200}$/.test(sessionId)) return fail(400, "That card setup link is not valid.");
  if (!row.stripe_customer_id) return fail(409, BILLING_NOT_STARTED);
  if (stripeKeyProblem(env)) return fail(503, "Billing is not available right now. Email nudgedispatch@gmail.com.");
  try {
    const session = await stripe(env, "GET", "/v1/checkout/sessions/" + encodeURIComponent(sessionId), { expand: ["setup_intent.payment_method"] });
    const problem = setupSessionProblem(session, row);
    if (problem) return fail(409, problem);
    const summary = await useCardForCompany(env, row, session.setup_intent.payment_method);
    if (summary && summary.refused) {
      await writeAudit(env, user.userId, "billing.card_refused", "company", row.id, { reason: "not a card", mode: stripeModeWord(env) });
      return fail(409, NOT_A_CARD);
    }
    await writeAudit(env, user.userId, "billing.card_saved", "company", row.id, { brand: summary ? summary.brand : "", last4: summary ? summary.last4 : "", mode: stripeModeWord(env) });
    const synced = await syncCompanyCard(env, await billingRow(env, row.id));
    return json({ ok: true, started: true, ...synced, paymentMethod: synced.paymentMethod || summary });
  } catch (error) {
    if (error instanceof StripeError) return fail(502, "Stripe could not save the card. Try again, or email nudgedispatch@gmail.com.");
    throw error;
  }
}
__name(ownerCardConfirm, "ownerCardConfirm");
// Owner pays the open invoice (e.g. the first one) with the card on file. Explicit tap only.
async function ownerPayInvoice(request, env) {
  const { response, user, row } = await ownerBillingCompany(request, env, true);
  if (response) return response;
  if (!row.stripe_customer_id || !row.stripe_subscription_id) return fail(409, BILLING_NOT_STARTED);
  if (stripeKeyProblem(env)) return fail(503, "Billing is not available right now. Email nudgedispatch@gmail.com.");
  try {
    const synced = await syncCompanyCard(env, row);
    if (!synced.openInvoice) return fail(409, "There is no unpaid invoice right now.");
    if (!synced.paymentMethod) return fail(409, "Add a card first.");
    const inv = synced.openInvoice;
    const paid = await stripe(env, "POST", "/v1/invoices/" + encodeURIComponent(inv.id) + "/pay", {}, `nudge-pay-${inv.id}-${Math.floor(Date.now() / 60000)}`);
    await writeAudit(env, user.userId, "billing.pay_invoice", "company", row.id, { invoice: inv.id, amount: inv.amountDue, status: paid.status || "", mode: stripeModeWord(env) });
    if (paid.status !== "paid") return fail(402, "The payment did not go through. Try another card, or use the secure Stripe invoice page.");
    return json({ ok: true, paid: true, amountPaid: Number(paid.amount_paid) || inv.amountDue, paymentMethod: synced.paymentMethod });
  } catch (error) {
    if (error instanceof StripeError) {
      await writeAudit(env, user.userId, "billing.pay_invoice", "company", row.id, { status: "failed", http: error.status, mode: stripeModeWord(env) });
      // Card errors (402) carry Stripe's customer-safe decline message.
      return fail(error.status === 402 ? 402 : 502, error.status === 402 ? error.message : "Stripe could not take the payment. Try again, or email nudgedispatch@gmail.com.");
    }
    throw error;
  }
}
__name(ownerPayInvoice, "ownerPayInvoice");
// Authenticated self-check (signed with the webhook secret, so only Stripe's signer or we can call it). Reports classes only, never values.
async function stripeSelfCheck(env) {
  const key = typeof env.STRIPE_SECRET_KEY === "string" ? env.STRIPE_SECRET_KEY : "";
  const keyClass = stripeKeyClass(key);
  const connection = billingConnection(env);
  const out = { keyClass, keyLength: key.length > 90 ? "long" : key.length > 0 ? "short" : "none", mode: connection.mode, testMode: connection.testMode, problem: connection.problem, stripe: "not-tried", portalConfig: env.STRIPE_PORTAL_CONFIGURATION ? "set" : "unset", cardConfig: cardOnlyPaymentConfig(env) ? "set" : "unset", portal: "not-tried" };
  if (connection.problem) return out;
  try { await stripe(env, "GET", "/v1/billing/meters", { limit: 1 }); out.stripe = "ok"; } catch (e) { out.stripe = "error " + (e && e.status); }
  if (env.STRIPE_PORTAL_CONFIGURATION) {
    try {
      const c = await stripe(env, "GET", "/v1/billing_portal/configurations/" + encodeURIComponent(env.STRIPE_PORTAL_CONFIGURATION));
      const f = c.features || {};
      out.portal = { active: c.active, paymentMethodUpdate: !!(f.payment_method_update && f.payment_method_update.enabled), invoiceHistory: !!(f.invoice_history && f.invoice_history.enabled),
        cancel: !!(f.subscription_cancel && f.subscription_cancel.enabled), planSwitch: !!(f.subscription_update && f.subscription_update.enabled) };
    } catch (e) { out.portal = "error " + (e && e.status); }
  }
  return out;
}
__name(stripeSelfCheck, "stripeSelfCheck");
async function platformBillingStatus(request, env) {
  const user = await platformUser(request, env, false);
  if (isResponse(user)) return user;
  const connection = billingConnection(env);
  return json({ ok: true, ...connection });
}
__name(platformBillingStatus, "platformBillingStatus");
async function liveSubscription(env, subId) {
  if (!subId) return null;
  const sub = await stripe(env, "GET", "/v1/subscriptions/" + encodeURIComponent(subId));
  return sub && !["canceled", "incomplete_expired"].includes(sub.status) ? sub : null;
}
__name(liveSubscription, "liveSubscription");
async function platformSmsChange(request, env, id) {
  const user = await platformUser(request, env, true);
  if (isResponse(user)) return user;
  const body = await readJson(request);
  if (isResponse(body)) return body;
  if (typeof body.enabled !== "boolean") return fail(400, "Send enabled: true or false.");
  const row = await billingRow(env, id);
  if (!row) return fail(404, "No company with that id.");
  const plan = planOf(row);
  const setupFee = setupFeeOf(row);
  const enabled = body.enabled;
  if (enabled && !smsAllowed(plan)) return fail(400, "The texting add-on is for Small fleet and Fleet plans only.");
  if (enabled && Number(row.billing_exempt) === 1) return fail(409, SMS_FREE_ACCOUNT_NOTE);
  if (enabled && !payingNow(row)) return fail(409, SMS_NOT_PAYING_NOTE);
  const now = Date.now();
  let stripeNote = "No Stripe subscription yet, so only the account setting changed.";
  let setupBilledAt = row.sms_setup_billed_at || null;
  if (row.stripe_subscription_id) {
    try {
      const sub = await liveSubscription(env, row.stripe_subscription_id);
      if (sub && sub.status === "incomplete") return fail(409, "The first invoice on this Stripe " + stripeModeWord(env) + " subscription is not paid yet, so Stripe won't allow line-item changes. Pay it (or let it expire) and try again.");
      if (sub) {
        const catalog = await pricesWithProducts(env, smsLookupKeys());
        const prices = catalog.ids;
        const missing = smsLookupKeys().filter((k) => !prices[k]);
        if (enabled && missing.length) return fail(409, "Stripe " + stripeModeWord(env) + " catalog is missing texting prices: " + missing.join(", ") + ". Use \"Set up texting meter\" first.");
        // Texting setup fee follows the company's setup-fee choice. Checked before any Stripe change.
        let smsSetupPromoId = "";
        if (enabled && !setupBilledAt && smsSetupPromoCode(setupFee)) {
          const code = smsSetupPromoCode(setupFee);
          const promo = await findPromotion(env, code);
          if (!promo) return fail(409, "Promotion code " + code + " was not found in Stripe " + stripeModeWord(env) + " mode, so texting was not turned on. Fix it in Stripe or change this company's setup fee.");
          if (!couponCoversProduct(promo.coupon, catalog.products[LOOKUP.sms.setup])) return fail(409, "Promotion code " + code + " in Stripe " + stripeModeWord(env) + " mode does not cover the texting setup fee, so texting was not turned on. Change this company's setup fee or the coupon in Stripe.");
          smsSetupPromoId = promo.id;
        }
        const smsPriceIds = [prices[LOOKUP.sms.monthly], prices[LOOKUP.sms.overage]].filter(Boolean);
        const items = (sub.items && sub.items.data) || [];
        const present = items.filter((it) => smsPriceIds.includes(it.price && it.price.id));
        if (enabled) {
          for (const pid of smsPriceIds) {
            if (present.some((it) => it.price.id === pid)) continue;
            const params = { subscription: sub.id, price: pid, proration_behavior: "create_prorations", metadata: { app: "nudge-dispatch", company_id: row.id } };
            if (pid === prices[LOOKUP.sms.monthly]) params.quantity = 1;
            await stripe(env, "POST", "/v1/subscription_items", params, `sms-item-${row.id}-${pid}-${now}`);
          }
          if (!setupBilledAt) {
            // $75 one-time: pending invoice item on the same subscription, so it lands on the next invoice.
            await stripe(env, "POST", "/v1/invoiceitems", smsSetupInvoiceItem(sub.customer, sub.id, prices[LOOKUP.sms.setup], row.id, smsSetupPromoId), `sms-setup-${row.id}`);
            setupBilledAt = now;
          }
          stripeNote = "Texting items added to the Stripe " + stripeModeWord(env) + " subscription.";
        } else {
          for (const it of present) {
            await stripe(env, "DELETE", "/v1/subscription_items/" + encodeURIComponent(it.id), { proration_behavior: "create_prorations" });
          }
          stripeNote = "Texting items removed from the Stripe " + stripeModeWord(env) + " subscription.";
        }
      } else {
        stripeNote = "The Stripe " + stripeModeWord(env) + " subscription is canceled, so only the account setting changed.";
      }
    } catch (error) {
      return stripeFail(env, error);
    }
  }
  await env.DB.prepare("UPDATE companies SET sms_addon_enabled = ?, sms_addon_updated_at = ?, sms_setup_billed_at = ?, billing_updated_at = ? WHERE id = ?")
    .bind(enabled ? 1 : 0, now, setupBilledAt, now, id).run();
  await writeAudit(env, user.userId, enabled ? "sms.on" : "sms.off", "company", id, { name: row.name, plan, setup_fee: setupFee, stripe: row.stripe_subscription_id ? "synced" : "none" });
  const fresh = await billingRow(env, id);
  return json({ ok: true, id, billing: billingJson(fresh, await driverCountFor(env, id)), note: stripeNote });
}
__name(platformSmsChange, "platformSmsChange");
async function platformStartSubscription(request, env, id) {
  const user = await platformUser(request, env, true);
  if (isResponse(user)) return user;
  const body = await readJson(request);
  if (isResponse(body)) return body;
  const row = await billingRow(env, id);
  if (!row) return fail(404, "No company with that id.");
  if (Number(row.billing_exempt) === 1) return fail(409, FREE_ACCOUNT_BILLING_NOTE);
  const problem = stripeKeyProblem(env);
  if (problem) return fail(503, problem.replace(" Texting was saved on the account only.", ""));
  const plan = planOf(row);
  // Texting is added only after the customer is paying, so a new subscription never includes it.
  const sms = false;
  const setupFee = setupFeeFromBody(body, row);
  if (!setupFee) return fail(400, "Setup fee must be free, charge, or beta.");
  try {
    if (await liveSubscription(env, row.stripe_subscription_id)) return fail(409, "This company already has a Stripe " + stripeModeWord(env) + " subscription.");
    const L = LOOKUP[plan];
    const catalog = await pricesWithProducts(env, [L.base, L.extra, L.setup, ...(sms ? smsLookupKeys() : [])]);
    const prices = catalog.ids;
    let promoId = "";
    const code = setupPromoCode(setupFee);
    if (code) {
      const promo = await findPromotion(env, code);
      if (!promo) return fail(409, "Promotion code " + code + " was not found in Stripe " + stripeModeWord(env) + " mode.");
      if (prices[L.setup] && !couponCoversProduct(promo.coupon, catalog.products[L.setup])) return fail(409, "Promotion code " + code + " in Stripe " + stripeModeWord(env) + " mode does not cover the " + PLAN_LABELS[plan] + " setup fee.");
      promoId = promo.id;
    }
    const drivers = await driverCountFor(env, id);
    const built = subscriptionPlanItems(plan, drivers, sms, prices, setupFee, promoId);
    if (built.missing.length) return fail(409, "Stripe " + stripeModeWord(env) + " catalog is missing prices: " + built.missing.join(", ") + (sms ? ". If it is the texting overage, use \"Set up texting meter\" first." : "."));
    let customerId = row.stripe_customer_id;
    if (!customerId) {
      const customer = await stripe(env, "POST", "/v1/customers", { name: row.name, metadata: { app: "nudge-dispatch", company_id: row.id } }, `nudge-customer-${row.id}`);
      customerId = customer.id;
    }
    const sub = await stripe(env, "POST", "/v1/subscriptions", {
      customer: customerId,
      items: built.items,
      add_invoice_items: built.addInvoiceItems,
      collection_method: "charge_automatically",
      payment_behavior: "default_incomplete",
      payment_settings: { save_default_payment_method: "on_subscription" },
      metadata: { app: "nudge-dispatch", company_id: row.id, plan, sms: sms ? "on" : "off", setup_fee: setupFee },
      expand: ["latest_invoice"]
    }, `nudge-sub-${row.id}-${Date.now()}`);
    const now = Date.now();
    const liveFlag = stripeKeyMode(env) === "live" ? 1 : 0;
    await env.DB.prepare("UPDATE companies SET stripe_customer_id = ?, stripe_subscription_id = ?, stripe_livemode = ?, billing_updated_at = ?, sms_setup_billed_at = COALESCE(sms_setup_billed_at, ?), billing_status = ?, billing_past_due_at = NULL, sms_addon_enabled = 0, setup_fee = ? WHERE id = ?")
      .bind(customerId, sub.id, liveFlag, now, sms ? now : null, subStatusToBilling(sub.status) || "incomplete", setupFee, id).run();
    await writeAudit(env, user.userId, "billing.subscribe", "company", id, { name: row.name, plan, sms: sms ? "on" : "off", setup_fee: setupFee, mode: stripeModeWord(env) });
    const inv = sub.latest_invoice && typeof sub.latest_invoice === "object" ? sub.latest_invoice : null;
    return json({ ok: true, id, setupFee, subscriptionId: sub.id, status: sub.status, invoiceUrl: (inv && inv.hosted_invoice_url) || "", amountDue: inv ? inv.amount_due : null, testMode: liveFlag === 0 }, 201);
  } catch (error) {
    return stripeFail(env, error);
  }
}
__name(platformStartSubscription, "platformStartSubscription");
// Free account (no charge) switch. Platform admin only. Never touches Stripe or the stored trial columns.
// ON: refused while the company has a live Stripe subscription (cancel it in Stripe first: this switch never cancels one).
// OFF: normal rules resume from the stored state (a manual trial already past its limit ends again on the next check;
// nothing is charged: a company that can be switched on has no live subscription to convert).
const FREE_ACCOUNT_BILLING_NOTE = "This is a free account (no charge), so subscriptions and setup fees are off. Turn Free account off first.";
async function platformBillingExempt(request, env, id) {
  const user = await platformUser(request, env, true);
  if (isResponse(user)) return user;
  const body = await readJson(request);
  if (isResponse(body)) return body;
  if (typeof body.exempt !== "boolean") return fail(400, "Send exempt: true or false.");
  if (!(await hasExemptColumn(env))) return fail(503, "Database update needed (migration 0024_billing_exempt) before the free account switch can be used. Nothing was changed.");
  const row = await billingRow(env, id);
  if (!row) return fail(404, "No company with that id.");
  const was = Number(row.billing_exempt) === 1;
  if (body.exempt && !was) {
    const live = row.stripe_subscription_id && (row.billing_status || "") !== "canceled";
    if (live) return fail(409, `This company has a live Stripe subscription (${row.billing_status || "unknown status"}). Making it a free account does not cancel it, so cancel it in Stripe first. Nothing was changed.`);
  }
  const now = Date.now();
  if (body.exempt) await env.DB.prepare("UPDATE companies SET billing_exempt = 1, billing_exempt_at = COALESCE(CASE WHEN billing_exempt = 1 THEN billing_exempt_at END, ?) WHERE id = ?").bind(now, id).run();
  else await env.DB.prepare("UPDATE companies SET billing_exempt = 0 WHERE id = ?").bind(id).run();
  if (body.exempt !== was) await writeAudit(env, user.userId, body.exempt ? "billing.free_on" : "billing.free_off", "company", id, { name: row.name });
  const fresh = await billingRow(env, id);
  const t = await companyTrial(env, id);
  return json({ ok: true, id, exempt: body.exempt, changed: body.exempt !== was, billing: billingJson(fresh, await driverCountFor(env, id)), trial: t ? trialJson(t) : null });
}
__name(platformBillingExempt, "platformBillingExempt");
// Change a company's setup-fee choice. Only affects setup fees billed after the change
// (the plan setup at subscription start, and the texting setup fee when texting is first turned on).
async function platformSetupFeeChange(request, env, id) {
  const user = await platformUser(request, env, true);
  if (isResponse(user)) return user;
  const body = await readJson(request);
  if (isResponse(body)) return body;
  const setupFee = normSetupFee(body.setupFee);
  if (!setupFee) return fail(400, "Setup fee must be free, charge, or beta.");
  const row = await billingRow(env, id);
  if (!row) return fail(404, "No company with that id.");
  if (Number(row.billing_exempt) === 1) return fail(409, FREE_ACCOUNT_BILLING_NOTE);
  const before = setupFeeOf(row);
  await env.DB.prepare("UPDATE companies SET setup_fee = ?, billing_updated_at = ? WHERE id = ?").bind(setupFee, Date.now(), id).run();
  await writeAudit(env, user.userId, "billing.setup_fee", "company", id, { name: row.name, setup_fee: setupFee, before });
  const fresh = await billingRow(env, id);
  return json({ ok: true, id, billing: billingJson(fresh, await driverCountFor(env, id)) });
}
__name(platformSetupFeeChange, "platformSetupFeeChange");
// One-time catalog step: Stripe meters can't be made from the connector, so the app makes the
// texting meter + the $0.03/text-after-500 metered price itself. Idempotent. Lookup keys match live.
async function platformSetupSmsMeter(request, env) {
  const user = await platformUser(request, env, true);
  if (isResponse(user)) return user;
  const problem = stripeKeyProblem(env);
  if (problem) return fail(503, problem.replace(" Texting was saved on the account only.", ""));
  try {
    const existing = await pricesByLookup(env, [LOOKUP.sms.overage]);
    if (existing[LOOKUP.sms.overage]) return json({ ok: true, created: false, priceId: existing[LOOKUP.sms.overage], testMode: stripeModeWord(env) !== "live" });
    const meters = await stripe(env, "GET", "/v1/billing/meters", { status: "active", limit: 100 });
    let meter = (meters.data || []).find((m) => m.event_name === SMS_METER_EVENT);
    if (!meter) {
      meter = await stripe(env, "POST", "/v1/billing/meters", {
        display_name: "Nudge Dispatch texts sent",
        event_name: SMS_METER_EVENT,
        default_aggregation: { formula: "sum" },
        customer_mapping: { type: "by_id", event_payload_key: "stripe_customer_id" },
        value_settings: { event_payload_key: "value" }
      }, "nudge-sms-meter");
    }
    const products = await stripe(env, "GET", "/v1/products/search", { query: "metadata['tier']:'sms_overage' AND active:'true'" });
    const product = products.data && products.data[0];
    if (!product) return fail(409, "Stripe " + stripeModeWord(env) + " product for extra texts (metadata tier=sms_overage) was not found.");
    const price = await stripe(env, "POST", "/v1/prices", {
      product: product.id,
      currency: "usd",
      nickname: "SMS extra texts ($0.03 each after 500/month)",
      lookup_key: LOOKUP.sms.overage,
      recurring: { interval: "month", usage_type: "metered", meter: meter.id },
      billing_scheme: "tiered",
      tiers_mode: "graduated",
      tiers: [{ up_to: 500, unit_amount: 0 }, { up_to: "inf", unit_amount_decimal: "3" }],
      metadata: { app: "nudge-dispatch", tier: "sms_overage", included_texts: "500" }
    }, "nudge-sms-overage-price");
    await writeAudit(env, user.userId, "billing.sms_meter", "platform", "", { meter: meter.id, price: price.id, mode: stripeModeWord(env) });
    return json({ ok: true, created: true, meterId: meter.id, priceId: price.id, testMode: stripeModeWord(env) !== "live" }, 201);
  } catch (error) {
    return stripeFail(env, error);
  }
}
__name(platformSetupSmsMeter, "platformSetupSmsMeter");

// ---- Texting through Bland (DRAFT). Only companies with the texting add-on can send. ----
function monthStartMs(now = Date.now()) {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
}
__name(monthStartMs, "monthStartMs");
async function smsStatus(request, env) {
  const user = await authed(request, env, false);
  if (isResponse(user)) return user;
  const row = await billingRow(env, user.companyId);
  if (!row) return fail(404, "Not found.");
  const addon = smsOn(row) && smsAllowed(planOf(row)) && payingNow(row);
  const problem = addon ? textingProblem(env) : (smsOn(row) && !payingNow(row) ? SMS_NOT_PAYING_NOTE : "The texting add-on is not on for this account.");
  const sent = await env.DB.prepare("SELECT COUNT(*) AS n FROM sms_messages WHERE company_id = ? AND status = 'sent' AND created_at >= ?").bind(row.id, monthStartMs()).first();
  return json({ ok: true, addon, ready: addon && !problem, problem, mode: smsMode(env), sentThisMonth: (sent && sent.n) || 0, included: 500 });
}
__name(smsStatus, "smsStatus");
// Owner "Sent texts" list (Dec 9, 2026): every text Nudge sent or tried to send for this company, newest first.
// Read only. The app never stores the message body or the full number, only the last four digits.
var SENT_TEXT_KINDS = { on_my_way: "On my way", arrived: "Arrived", invoice: "Invoice link", review: "Review request", confirm: "Ride confirmation", thanks: "Thank you" };
async function listSentTexts(request, env) {
  const user = await authed(request, env, false);
  if (isResponse(user)) return user;
  const denied = ownerOnly(user);
  if (denied) return denied;
  const rows = await env.DB.prepare(
    `SELECT s.id, s.kind, s.to_last4, s.status, s.reason, s.created_at, s.ride_id, c.name AS client_name, r.pickup_date, r.pickup_time
     FROM sms_messages s
     LEFT JOIN rides r ON r.id = s.ride_id AND r.company_id = s.company_id
     LEFT JOIN clients c ON c.id = r.client_id AND c.company_id = r.company_id
     WHERE s.company_id = ? ORDER BY s.created_at DESC LIMIT 100`
  ).bind(user.companyId).all();
  const texts = (rows.results || []).map((row) => ({
    id: row.id,
    kind: row.kind,
    kindLabel: SENT_TEXT_KINDS[row.kind] || String(row.kind || "Text").slice(0, 30),
    status: row.status,
    toLast4: row.to_last4 || "",
    reason: row.status === "sent" ? "" : String(row.reason || "").slice(0, 160),
    at: row.created_at,
    rideId: row.ride_id || "",
    clientName: row.client_name || "",
    rideDate: row.pickup_date || "",
    rideTime: row.pickup_time || ""
  }));
  return json({ ok: true, texts });
}
__name(listSentTexts, "listSentTexts");
// Owner password change and "Sign out everywhere" (Dec 9, 2026). Both use the existing users and sessions tables.
// They check the session and CSRF directly, so a paused (billing-locked) owner can still secure the account.
async function ownerSecurityUser(request, env) {
  const user = await requireUser(request, env);
  if (isResponse(user)) return user;
  if (user.platformAdmin) return fail(404, "Not found.");
  const denied = ownerOnly(user);
  if (denied) return denied;
  const csrf = await requireCsrf(request, user);
  if (csrf) return csrf;
  return user;
}
__name(ownerSecurityUser, "ownerSecurityUser");
async function changePassword(request, env) {
  const user = await ownerSecurityUser(request, env);
  if (isResponse(user)) return user;
  const body = await readJson(request);
  if (isResponse(body)) return body;
  const current = typeof body.currentPassword === "string" ? body.currentPassword : "";
  const next = typeof body.newPassword === "string" ? body.newPassword : "";
  if (!current) return fail(400, "Enter your current password.");
  const email = normEmail(user.email);
  if (await loginLocked(env, email)) return fail(429, "Too many attempts. Wait a few minutes and try again.");
  const checked = await checkPassword(env, email, current);
  if (!checked || checked.id !== user.userId) {
    await noteFailure(env, email);
    return fail(401, "Your current password is wrong.");
  }
  const problem = newPasswordProblem(current, next, email);
  if (problem) return fail(400, problem);
  const hashed = await hashPassword(next);
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare("UPDATE users SET password_hash = ?, password_salt = ?, password_iterations = ?, password_kdf = ?, password_changed_at = ? WHERE id = ?")
      .bind(hashed.hash, hashed.salt, hashed.iterations, PASSWORD_KDF, now, user.userId),
    // Every other phone and browser is signed out. This one stays signed in.
    env.DB.prepare("DELETE FROM sessions WHERE user_id = ? AND id != ?").bind(user.userId, user.sessionId),
    env.DB.prepare("INSERT INTO admin_audit (id, actor_user_id, action, target_type, target_id, detail, created_at) VALUES (?, ?, 'account.password_change', 'user', ?, ?, ?)")
      .bind(crypto.randomUUID(), user.userId, user.userId, JSON.stringify({ companyId: user.companyId }), now)
  ]);
  await clearFailures(env, email);
  return json({ ok: true, signedOutElsewhere: true });
}
__name(changePassword, "changePassword");
async function logoutEverywhere(request, env) {
  const user = await ownerSecurityUser(request, env);
  if (isResponse(user)) return user;
  await revokeAll(env, user.userId);
  await stopSharing(env, user.userId, user.companyId);
  await env.DB.prepare("INSERT INTO admin_audit (id, actor_user_id, action, target_type, target_id, detail, created_at) VALUES (?, ?, 'account.logout_all', 'user', ?, ?, ?)")
    .bind(crypto.randomUUID(), user.userId, user.userId, JSON.stringify({ companyId: user.companyId }), Date.now()).run();
  return json({ ok: true }, 200, { "set-cookie": clearCookie(request) });
}
__name(logoutEverywhere, "logoutEverywhere");
async function postRideText(request, env, id) {
  const user = await authed(request, env, true);
  if (isResponse(user)) return user;
  const ride = await ownedRide(env, user, id);
  if (!ride) return fail(404, "Ride not found.");
  const body = await readJson(request);
  if (isResponse(body)) return body;
  if (body.kind !== "on_my_way") return fail(400, "Choose which text to send.");
  if (ride.status !== "scheduled" || ride.approval === "requested" || ride.approval === "declined") return fail(409, "Texts can only be sent for a scheduled ride.");
  const company = await billingRow(env, user.companyId);
  if (!company || !smsOn(company) || !smsAllowed(planOf(company))) return fail(403, "The texting add-on is not on for this account.");
  if (!payingNow(company)) return fail(403, SMS_NOT_PAYING_NOTE);
  const problem = textingProblem(env);
  if (problem) return fail(503, problem);
  const already = await env.DB.prepare("SELECT id FROM sms_messages WHERE ride_id = ? AND kind = 'on_my_way' AND status = 'sent'").bind(ride.id).first();
  if (already) return fail(409, "The On my way text was already sent for this ride.");
  const to = usCanadaE164(ride.client_phone || "");
  const now = Date.now();
  const msgId = crypto.randomUUID();
  const last4 = to ? to.slice(-4) : null;
  const blocked = recipientProblem(env, to);
  if (blocked) {
    await env.DB.prepare("INSERT INTO sms_messages (id, company_id, ride_id, user_id, kind, to_last4, status, reason, created_at) VALUES (?, ?, ?, ?, 'on_my_way', ?, 'blocked', ?, ?)")
      .bind(msgId, company.id, ride.id, user.userId, last4, blocked, now).run();
    return fail(422, blocked);
  }
  const settings = await env.DB.prepare("SELECT business_name FROM invoice_settings WHERE company_id = ?").bind(company.id).first();
  const message = onMyWayMessage((settings && settings.business_name) || company.name, ride.client_name, ride.pickup_time);
  if (body.preview === true) return json({ ok: true, preview: message, toLast4: last4 });
  const sent = await sendBlandSms(env, to, message, "nudge-" + ride.id + "-on_my_way");
  if (!sent.ok) {
    await env.DB.prepare("INSERT INTO sms_messages (id, company_id, ride_id, user_id, kind, to_last4, status, reason, created_at) VALUES (?, ?, ?, ?, 'on_my_way', ?, 'failed', ?, ?)")
      .bind(msgId, company.id, ride.id, user.userId, last4, sent.reason, now).run();
    return fail(502, sent.reason);
  }
  try {
    await env.DB.prepare("INSERT INTO sms_messages (id, company_id, ride_id, user_id, kind, to_last4, status, provider_message_id, created_at) VALUES (?, ?, ?, ?, 'on_my_way', ?, 'sent', ?, ?)")
      .bind(msgId, company.id, ride.id, user.userId, last4, sent.messageId || null, now).run();
  } catch (error) {
    if (error instanceof Error && /UNIQUE/i.test(error.message)) return fail(409, "The On my way text was already sent for this ride.");
    throw error;
  }
  // Count it on the Stripe meter (500 included, then $0.03). Skipped (kept for later) if not subscribed.
  let metered = false;
  if (company.stripe_customer_id && !stripeKeyProblem(env)) {
    try {
      await reportSmsUsage(env, company.stripe_customer_id, msgId, 1);
      await env.DB.prepare("UPDATE sms_messages SET meter_reported_at = ? WHERE id = ?").bind(Date.now(), msgId).run();
      metered = true;
    } catch (error) {
      console.log(JSON.stringify({ level: "warn", msg: "sms meter", name: error instanceof Error ? error.name : "Error" }));
    }
  }
  return json({ ok: true, sent: true, toLast4: last4, metered });
}
__name(postRideText, "postRideText");

// ---- Stripe webhook. Verifies Stripe-Signature, idempotent by event id. ----
// A test key ignores livemode events. A live key (STRIPE_MODE=live) ignores test-mode events.
async function stripeWebhook(request, env) {
  const raw = await request.text();
  if (raw.length > 1e6) return fail(413, "Too large.");
  const problem = await verifyStripeSignature(raw, request.headers.get("stripe-signature"), env.STRIPE_WEBHOOK_SECRET || "");
  if (problem) return fail(400, "Invalid signature.");
  let event;
  try { event = JSON.parse(raw); } catch { return fail(400, "Bad payload."); }
  if (!event || typeof event.id !== "string" || typeof event.type !== "string") return fail(400, "Bad payload.");
  if (event.type === "nudge.self_check") return json({ received: true, selfCheck: await stripeSelfCheck(env) });
  const gate = stripeWebhookMode(env);
  if (!gate.mode) return json({ received: true, ignored: gate.problem || "stripe key is not enabled for this mode" });
  const decision = webhookLivemodeDecision(event, gate.mode);
  if (!decision.process) return json({ received: true, ignored: decision.ignored });
  const now = Date.now();
  if (!HANDLED_EVENTS.includes(event.type)) return json({ received: true, ignored: "event type not handled" });
  const claimed = await env.DB.prepare("INSERT OR IGNORE INTO stripe_events (id, type, livemode, received_at) VALUES (?, ?, ?, ?)").bind(event.id, event.type, decision.livemode, now).run();
  if (!claimed.meta.changes) return json({ received: true, duplicate: true });
  let result;
  try {
    result = await applyStripeEvent(env, event);
  } catch (error) {
    await env.DB.prepare("DELETE FROM stripe_events WHERE id = ? AND processed_at IS NULL").bind(event.id).run(); // let Stripe retry
    throw error;
  }
  await env.DB.prepare("UPDATE stripe_events SET company_id = ?, result = ?, processed_at = ? WHERE id = ?").bind(result.companyId || null, result.result, Date.now(), event.id).run();
  return json({ received: true, result: result.result });
}
__name(stripeWebhook, "stripeWebhook");
async function applyStripeEvent(env, event) {
  const obj = event.data && event.data.object;
  if (event.type === "checkout.session.completed" && obj && isSignupCheckout(obj)) {
    const session = await stripe(env, "GET", "/v1/checkout/sessions/" + encodeURIComponent(obj.id), { expand: ["setup_intent.payment_method"] });
    const signupId = (session.metadata && session.metadata.signup_id) || (obj.metadata && obj.metadata.signup_id) || "";
    const signup = signupId ? await env.DB.prepare("SELECT * FROM signups WHERE id = ?").bind(signupId).first() : null;
    if (!signup) return { result: "ignored: unknown signup" };
    const fulfilled = await fulfillSignup(env, session, signup);
    return { companyId: fulfilled.companyId || null, result: fulfilled.result || "signup" };
  }
  const refs = refsOf(event.type, obj);
  if (!refs.customer && !refs.subscription) return { result: "ignored: no customer" };
  const company = await env.DB.prepare(
    `SELECT id, name, stripe_customer_id, stripe_subscription_id, billing_event_at, trial_billing, trial_status, trial_converted_at, trial_canceled_at FROM companies
     WHERE (stripe_subscription_id IS NOT NULL AND stripe_subscription_id = ?) OR (stripe_customer_id IS NOT NULL AND stripe_customer_id = ?)
     ORDER BY CASE WHEN stripe_subscription_id = ? THEN 0 ELSE 1 END LIMIT 1`
  ).bind(refs.subscription || "", refs.customer || "", refs.subscription || "").first();
  if (!company) return { result: "ignored: unknown customer" };
  // A different (older) subscription for the same customer must not change the current one's status.
  if (refs.subscription && company.stripe_subscription_id && refs.subscription !== company.stripe_subscription_id) return { companyId: company.id, result: "ignored: not the current subscription" };
  const livemode = event.livemode === true ? 1 : 0;
  await env.DB.prepare("UPDATE companies SET stripe_livemode = ? WHERE id = ?").bind(livemode, company.id).run();
  if (event.type === "checkout.session.completed") {
    // Card added on Stripe Checkout (setup mode). The return page usually saves it first; this covers a closed tab.
    if (!obj || obj.mode !== "setup") return { companyId: company.id, result: "ignored: not a card setup" };
    const row = await billingRow(env, company.id);
    const session = await stripe(env, "GET", "/v1/checkout/sessions/" + encodeURIComponent(obj.id), { expand: ["setup_intent.payment_method"] });
    const problem = setupSessionProblem(session, row);
    if (problem) return { companyId: company.id, result: "ignored: " + problem };
    const summary = await useCardForCompany(env, row, session.setup_intent.payment_method);
    if (summary && summary.refused) return { companyId: company.id, result: "ignored: not a card" };
    return { companyId: company.id, result: summary ? "card saved" : "card saved (no card details)" };
  }
  const createdMs = Number(event.created || 0) * 1000;
  const stale = company.billing_event_at && createdMs && createdMs < company.billing_event_at;
  const now = Date.now();
  if (event.type === "invoice.paid" || event.type === "invoice.payment_succeeded") {
    const autoTrialOpen = isAutoTrial(company) && !company.trial_converted_at;
    const amount = Number(obj && (obj.amount_paid ?? obj.total) || 0);
    if (autoTrialOpen && amount <= 0) {
      // The $0 invoice Stripe issues when a trialing subscription starts. Still on the free trial.
      // Its period runs to the far-off Stripe trial_end, so it must not set a paid-through date.
      if (stale) return { companyId: company.id, result: "ignored: older event" };
      await env.DB.prepare("UPDATE companies SET billing_status = 'active', billing_past_due_at = NULL, billing_event_at = ? WHERE id = ?").bind(createdMs || now, company.id).run();
      return { companyId: company.id, result: "trial started ($0 invoice)" };
    }
    const through = paidThroughMs(obj);
    // Paid dates always move forward; status only if this event is not older than the last applied one.
    await env.DB.prepare(
      `UPDATE companies SET billing_last_paid_at = MAX(COALESCE(billing_last_paid_at, 0), ?),
         billing_paid_through = CASE WHEN ? IS NULL THEN billing_paid_through ELSE MAX(COALESCE(billing_paid_through, 0), ?) END,
         billing_updated_at = ? WHERE id = ?`
    ).bind(createdMs || now, through, through, now, company.id).run();
    // Assisted booking add-on ($10/month): only an invoice line carrying its own price moves its paid-through date.
    const addOnThrough = assistedLinePaidThrough(obj, assistedPriceId(env));
    if (addOnThrough) {
      await env.DB.prepare("UPDATE companies SET assisted_booking_paid_through = MAX(COALESCE(assisted_booking_paid_through, 0), ?), assisted_booking_updated_at = ? WHERE id = ?").bind(addOnThrough, now, company.id).run();
    }
    if (stale) return { companyId: company.id, result: "paid recorded (older event, status kept)" };
    // A real payment. For a self-serve trial this also records the conversion if Stripe ended the trial itself.
    await env.DB.prepare(
      `UPDATE companies SET billing_status = 'active', billing_past_due_at = NULL, billing_event_at = ?, trial_status = 'active',
         trial_converted_at = CASE WHEN trial_billing = 'auto' THEN COALESCE(trial_converted_at, ?) ELSE trial_converted_at END WHERE id = ?`
    ).bind(createdMs || now, now, company.id).run();
    return { companyId: company.id, result: "paying" };
  }
  if (stale) return { companyId: company.id, result: "ignored: older event" };
  if (event.type === "invoice.payment_failed") {
    // The 7-day grace period runs from the FIRST failure; later failed retries don't extend it.
    await env.DB.prepare("UPDATE companies SET billing_status = 'past_due', billing_past_due_at = COALESCE(billing_past_due_at, ?), billing_event_at = ?, billing_updated_at = ? WHERE id = ?").bind(createdMs || now, createdMs || now, now, company.id).run();
    return { companyId: company.id, result: "past_due" };
  }
  if (event.type === "customer.subscription.deleted") {
    await env.DB.prepare("UPDATE companies SET billing_status = 'canceled', billing_event_at = ?, billing_updated_at = ? WHERE id = ?").bind(createdMs || now, now, company.id).run();
    if (isAutoTrial(company) && !company.trial_converted_at && !company.trial_canceled_at) {
      // Canceled outside the app (Stripe dashboard or portal) during the free trial: same as Cancel trial, never charged.
      const cols = trialCancelColumns(now);
      await env.DB.prepare("UPDATE companies SET trial_canceled_at = ?, trial_status = ?, trial_ended_at = ?, trial_end_reason = ? WHERE id = ? AND trial_converted_at IS NULL AND trial_canceled_at IS NULL")
        .bind(cols.trial_canceled_at, cols.trial_status, cols.trial_ended_at, cols.trial_end_reason, company.id).run();
      return { companyId: company.id, result: "trial canceled" };
    }
    return { companyId: company.id, result: "canceled" };
  }
  if (event.type === "customer.subscription.trial_will_end") {
    // No time expiry: if the 730-day Stripe trial horizon is near and the 15 rides aren't used, push it out again.
    if (!isAutoTrial(company) || company.trial_converted_at || company.trial_canceled_at || company.trial_status !== "trial") return { companyId: company.id, result: "ignored: not an open ride trial" };
    await stripe(env, "POST", "/v1/subscriptions/" + encodeURIComponent(company.stripe_subscription_id), { trial_end: stripeTrialEnd(now), proration_behavior: "none" }, "nudge-trial-extend-" + company.id + "-" + event.id);
    return { companyId: company.id, result: "trial extended" };
  }
  if (event.type === "customer.subscription.updated") {
    const status = subStatusToBilling(obj && obj.status);
    if (!status) return { companyId: company.id, result: "ignored: status " + String(obj && obj.status) };
    await env.DB.prepare(
      `UPDATE companies SET billing_status = ?,
         billing_past_due_at = CASE WHEN ? = 'past_due' THEN COALESCE(billing_past_due_at, ?) WHEN ? = 'active' THEN NULL ELSE billing_past_due_at END,
         billing_event_at = ?, billing_updated_at = ? WHERE id = ?`
    ).bind(status, status, createdMs || now, status, createdMs || now, now, company.id).run();
    return { companyId: company.id, result: status };
  }
  return { companyId: company.id, result: "ignored" };
}
__name(applyStripeEvent, "applyStripeEvent");
async function acceptInvite(request, env) {
  const body = await readJson(request);
  if (isResponse(body)) return body;
  const token = typeof body.token === "string" ? body.token : "";
  const emailHint = normEmail(body.email);
  const invite = token ? await claimInvite(env, token) : null;
  if (!invite) return fail(400, "This setup link is invalid or already used.");
  const problem = passwordProblem(body.password, invite.email);
  if (problem) {
    await releaseInvite(env, invite.id);
    return fail(400, problem);
  }
  if (emailHint && emailHint !== invite.email) {
    await releaseInvite(env, invite.id);
    return fail(400, "This setup link is invalid or already used.");
  }
  // Account creation from a setup link (owner or driver) needs the Terms + Privacy checkbox. Password resets don't.
  if (invite.purpose === "invite" && body.termsAccepted !== true) {
    await releaseInvite(env, invite.id);
    return fail(400, TERMS_CONSENT_ERROR);
  }
  const password = body.password;
  try {
    if (invite.purpose === "invite" && invite.join_company_id && invite.join_role === "driver") {
      const company = await env.DB.prepare("SELECT id, name, kind FROM companies WHERE id = ?").bind(invite.join_company_id).first();
      if (!company || company.kind !== "fleet") {
        await releaseInvite(env, invite.id);
        return fail(400, "This driver link is no longer valid.");
      }
      const userId = crypto.randomUUID();
      const now = Date.now();
      const hashed = await hashPassword(password);
      await env.DB.batch([
        env.DB.prepare(
          "INSERT INTO users (id, company_id, email, password_hash, password_salt, password_iterations, password_kdf, created_at, password_changed_at, terms_accepted_at, terms_version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
        ).bind(userId, company.id, invite.email, hashed.hash, hashed.salt, hashed.iterations, PASSWORD_KDF, now, now, now, SIGNUP_TERMS_VERSION),
        env.DB.prepare("INSERT INTO memberships (company_id, user_id, role, created_at) VALUES (?, ?, 'driver', ?)").bind(company.id, userId, now)
      ]);
      const session = await startSession(env, request, userId);
      return json({ ok: true, ...publicUser({ email: invite.email, companyName: company.name, csrf: session.csrf, role: "driver", accountKind: "fleet" }) }, 201, { "set-cookie": session.cookie });
    }
    if (invite.purpose === "invite") {
      const userId = crypto.randomUUID();
      const companyId = crypto.randomUUID();
      const now = Date.now();
      const hashed = await hashPassword(password);
      const kind = invite.account_kind === "fleet" ? "fleet" : "individual";
      const billingPlan = normPlan(invite.billing_plan) || (kind === "fleet" ? "small" : "solo");
      // Texting is never turned on at signup (only after the company is paying).
      const smsChoice = 0;
      await env.DB.batch([
        env.DB.prepare("INSERT INTO companies (id, name, created_at, kind, trial_started_at, billing_plan, sms_addon_enabled, sms_addon_updated_at, terms_accepted_at, terms_version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").bind(companyId, invite.company_name || "My car service", now, kind, now, billingPlan, smsChoice, now, now, SIGNUP_TERMS_VERSION),
        env.DB.prepare(
          "INSERT INTO users (id, company_id, email, password_hash, password_salt, password_iterations, password_kdf, created_at, password_changed_at, terms_accepted_at, terms_version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
        ).bind(userId, companyId, invite.email, hashed.hash, hashed.salt, hashed.iterations, PASSWORD_KDF, now, now, now, SIGNUP_TERMS_VERSION),
        env.DB.prepare("INSERT INTO memberships (company_id, user_id, role, created_at) VALUES (?, ?, 'owner', ?)").bind(companyId, userId, now),
        env.DB.prepare(
          `INSERT INTO invoice_settings (company_id, business_name, email, updated_at) VALUES (?, ?, ?, ?)`
        ).bind(companyId, invite.company_name || "", invite.email, now)
      ]);
      await ensureBookingSlug(env, companyId);
      const session = await startSession(env, request, userId);
      return json({ ok: true, ...publicUser({ email: invite.email, companyName: invite.company_name || "", csrf: session.csrf, role: "owner", accountKind: kind }) }, 201, { "set-cookie": session.cookie });
    }
    if (invite.purpose === "reset" && invite.user_id) {
      const hashed = await hashPassword(password);
      const now = Date.now();
      await env.DB.prepare(
        "UPDATE users SET password_hash = ?, password_salt = ?, password_iterations = ?, password_kdf = ?, password_changed_at = ? WHERE id = ?"
      ).bind(hashed.hash, hashed.salt, hashed.iterations, PASSWORD_KDF, now, invite.user_id).run();
      await revokeAll(env, invite.user_id);
      await clearFailures(env, invite.email);
      const profile = await accountProfile(env, invite.user_id);
      if (!profile || profile.suspended) return fail(403, "This company is suspended.");
      const session = await startSession(env, request, invite.user_id);
      return json({ ok: true, ...publicUser({ ...profile, csrf: session.csrf, access: await companyAccess(env, profile) }) }, 200, { "set-cookie": session.cookie });
    }
    await releaseInvite(env, invite.id);
    return fail(400, "This setup link is invalid or already used.");
  } catch (error) {
    await releaseInvite(env, invite.id);
    if (error instanceof Error && /UNIQUE/i.test(error.message)) return fail(409, "That email already has an account.");
    throw error;
  }
}
__name(acceptInvite, "acceptInvite");
async function findDriverCompany(env, code) {
  const slug = code.toLowerCase();
  const bySlug = await env.DB.prepare(
    "SELECT id, name, kind, status, booking_slug FROM companies WHERE booking_slug = ?"
  ).bind(slug).first();
  if (bySlug) return bySlug;
  const rows = await env.DB.prepare(
    "SELECT id, name, kind, status, booking_slug FROM companies WHERE name = ? COLLATE NOCASE"
  ).bind(code).all();
  const list = rows.results || [];
  return list.length === 1 ? list[0] : null;
}
__name(findDriverCompany, "findDriverCompany");
async function driverLogin(request, env) {
  const body = await readJson(request);
  if (isResponse(body)) return body;
  const code = str(body.company, 80);
  const named = driverFields({ name: body.name, vehicle: "", plate: "" });
  const passcode = typeof body.passcode === "string" ? body.passcode.trim() : "";
  if (!code || named.error || !passcode) return fail(401, "Name or passcode is wrong.");
  const attemptKey = `driver:${code.toLowerCase()}:${named.name.toLowerCase()}`;
  if (await loginLocked(env, attemptKey)) return fail(429, "Too many attempts. Wait a few minutes and try again.");
  const company = await findDriverCompany(env, code);
  const driver = company && company.kind === "fleet" ? await env.DB.prepare(
    `SELECT user_id, login, passcode_hash, passcode_salt, passcode_iterations, passcode_kdf
     FROM drivers WHERE company_id = ? AND name = ? COLLATE NOCASE AND deleted_at IS NULL`
  ).bind(company.id, named.name).first() : null;
  const usable = driver && driver.login === "passcode" && driver.passcode_kdf === PASSWORD_KDF && driver.passcode_hash && driver.passcode_salt;
  const ok = usable ? await verifyPassword(passcode, driver.passcode_salt, driver.passcode_hash, driver.passcode_iterations || PASSWORD_ITERATIONS) : false;
  if (!usable) await dummyVerify(passcode);
  if (!ok || !driver) {
    await noteFailure(env, attemptKey);
    return fail(401, "Name or passcode is wrong.");
  }
  const profile = await accountProfile(env, driver.user_id);
  if (!profile) {
    await noteFailure(env, attemptKey);
    return fail(401, "Name or passcode is wrong.");
  }
  if (profile.suspended || company.status !== "active") return fail(403, "This company is suspended.");
  await clearFailures(env, attemptKey);
  await env.DB.prepare("UPDATE users SET last_sign_in_at = ? WHERE id = ?").bind(Date.now(), driver.user_id).run();
  const session = await startSession(env, request, driver.user_id);
  return json({ ok: true, ...publicUser({ ...profile, csrf: session.csrf, access: await companyAccess(env, profile) }) }, 200, { "set-cookie": session.cookie });
}
__name(driverLogin, "driverLogin");
async function login(request, env) {
  const body = await readJson(request);
  if (isResponse(body)) return body;
  const email = normEmail(body.email);
  const password = typeof body.password === "string" ? body.password : "";
  if (!email || !password) return fail(401, "Email or password is wrong.");
  if (await loginLocked(env, email)) return fail(429, "Too many attempts. Wait a few minutes and try again.");
  const user = await checkPassword(env, email, password);
  if (!user) {
    await noteFailure(env, email);
    return fail(401, "Email or password is wrong.");
  }
  const profile = await accountProfile(env, user.id);
  if (!profile) return fail(401, "Email or password is wrong.");
  if (profile.suspended) return fail(403, "This company is suspended.");
  await clearFailures(env, email);
  await env.DB.prepare("UPDATE users SET last_sign_in_at = ? WHERE id = ?").bind(Date.now(), user.id).run();
  const session = await startSession(env, request, user.id);
  return json({ ok: true, ...publicUser({ ...profile, csrf: session.csrf, access: await companyAccess(env, profile) }) }, 200, { "set-cookie": session.cookie });
}
__name(login, "login");
async function logout(request, env) {
  const user = await currentUser(request, env);
  if (user) {
    const csrf = await requireCsrf(request, user);
    if (csrf) return csrf;
    await revokeSession(env, user.sessionId);
    await stopSharing(env, user.userId, user.companyId);
  }
  return json({ ok: true }, 200, { "set-cookie": clearCookie(request) });
}
__name(logout, "logout");
async function me(request, env) {
  const user = await requireUser(request, env);
  if (isResponse(user)) return user;
  return json({ ok: true, ...publicUser(user) });
}
__name(me, "me");
async function authed(request, env, mutate) {
  const user = await requireUser(request, env);
  if (isResponse(user)) return user;
  if (user.platformAdmin) return fail(404, "Not found.");
  if (user.access && user.access.locked) {
    const path = new URL(request.url).pathname;
    const allowed = (request.method === "GET" && LOCKED_ALLOWED.has(path)) || (request.method === "POST" && LOCKED_POST_ALLOWED.has(path));
    if (!allowed) return billingLockedResponse(user);
  }
  if (mutate) {
    const csrf = await requireCsrf(request, user);
    if (csrf) return csrf;
  }
  return user;
}
__name(authed, "authed");
async function listClients(request, env) {
  const user = await authed(request, env, false);
  if (isResponse(user)) return user;
  const denied = ownerOnly(user);
  if (denied) return denied;
  // ?archived=1 lists archived clients only; the default list (and the new-ride picker) hides them.
  const archived = new URL(request.url).searchParams.get("archived") === "1";
  let rows;
  let archiveOn = true;
  try {
    rows = await env.DB.prepare(
      "SELECT * FROM clients WHERE company_id = ? AND archived_at IS " + (archived ? "NOT NULL" : "NULL") + " ORDER BY name COLLATE NOCASE"
    ).bind(user.companyId).all();
  } catch (err) {
    if (!isMissingArchiveCol(err)) throw err;
    archiveOn = false;
    rows = archived ? { results: [] } : await env.DB.prepare(
      "SELECT id, name, phone, email, notes, created_at, updated_at FROM clients WHERE company_id = ? ORDER BY name COLLATE NOCASE"
    ).bind(user.companyId).all();
  }
  let archivedCount = 0;
  if (archiveOn) archivedCount = Number((await env.DB.prepare("SELECT COUNT(*) AS n FROM clients WHERE company_id = ? AND archived_at IS NOT NULL").bind(user.companyId).first())?.n || 0);
  return json({ ok: true, clients: (rows.results || []).map(clientJson), archivedCount, archiveOn });
}
__name(listClients, "listClients");
function clientFields(body) {
  const name = str(body.name, 80);
  const phone = str(body.phone, 40);
  const email = body.email ? normEmail(body.email) : "";
  const notes = str(body.notes, 2e3);
  if (!name) return { name, phone, email, notes, error: "Enter the client name." };
  if (body.email && !email) return { name, phone, email, notes, error: "Enter a valid client email, or leave it blank." };
  return { name, phone, email, notes, error: "" };
}
__name(clientFields, "clientFields");
// Dec 3, 2026 (migration 0021). body.preferredDriverUserId: a driver id sets it, "" or null clears it,
// absent leaves it alone. Fleets only; the driver must be on this company's roster.
async function readPreferredDriver(env, user, body) {
  if (body.preferredDriverUserId === void 0) return { set: false, driverId: null };
  if (user.accountKind !== "fleet") return { set: false, driverId: null };
  const raw = body.preferredDriverUserId === null || body.preferredDriverUserId === "" ? null : str(body.preferredDriverUserId, 36);
  if (!raw) return { set: true, driverId: null };
  const driver = await scheduleDriverFor(env, user, raw);
  if (driver.error) return { error: driver.error };
  return { set: true, driverId: driver.driverId };
}
__name(readPreferredDriver, "readPreferredDriver");
async function savePreferredDriver(env, companyId, clientId, driverId) {
  try {
    await env.DB.prepare("UPDATE clients SET preferred_driver_user_id = ? WHERE company_id = ? AND id = ?").bind(driverId, companyId, clientId).run();
  } catch (error) {
    if (/no such column|preferred_driver/i.test(error instanceof Error ? error.message + " " + String(error.cause || "") : String(error))) {
      return fail(409, "Database update needed before a preferred driver can be saved.");
    }
    throw error;
  }
  return null;
}
__name(savePreferredDriver, "savePreferredDriver");
async function createClient(request, env) {
  const user = await authed(request, env, true);
  if (isResponse(user)) return user;
  const denied = ownerOnly(user);
  if (denied) return denied;
  const body = await readJson(request);
  if (isResponse(body)) return body;
  const fields = clientFields(body);
  if (fields.error) return fail(400, fields.error);
  const preferred = await readPreferredDriver(env, user, body);
  if (preferred.error) return preferred.error;
  const now = Date.now();
  const id = crypto.randomUUID();
  await env.DB.prepare(
    "INSERT INTO clients (id, company_id, name, phone, email, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
  ).bind(id, user.companyId, fields.name, fields.phone, fields.email, fields.notes, now, now).run();
  if (preferred.set && preferred.driverId) {
    const saved = await savePreferredDriver(env, user.companyId, id, preferred.driverId);
    if (saved) return saved;
  }
  return json({ ok: true, client: clientJson({ id, ...fields, preferred_driver_user_id: preferred.driverId || null, created_at: now, updated_at: now }) }, 201);
}
__name(createClient, "createClient");
async function ownedClient(env, companyId, id) {
  // SELECT * so archived_at comes back after migration 0018 and nothing breaks before it.
  return env.DB.prepare(
    "SELECT * FROM clients WHERE company_id = ? AND id = ?"
  ).bind(companyId, id).first();
}
__name(ownedClient, "ownedClient");
async function getClient(request, env, id) {
  const user = await authed(request, env, false);
  if (isResponse(user)) return user;
  const denied = ownerOnly(user);
  if (denied) return denied;
  const row = await ownedClient(env, user.companyId, id);
  if (!row) return fail(404, "Client not found.");
  return json({ ok: true, client: clientJson(row), history: await clientHistory(env, user.companyId, id) });
}
__name(getClient, "getClient");
// What "Delete client" would keep. Invoices hang off rides (invoices.ride_id), so any invoice implies a ride.
async function clientHistory(env, companyId, id) {
  const today = todayIso();
  const n = /* @__PURE__ */ __name(async (sql, ...b) => Number((await env.DB.prepare(sql).bind(...b).first())?.n || 0), "n");
  const [rides, upcomingRides, invoices, schedules, activeSchedules] = await Promise.all([
    n("SELECT COUNT(*) AS n FROM rides WHERE company_id = ? AND client_id = ?", companyId, id),
    n("SELECT COUNT(*) AS n FROM rides WHERE company_id = ? AND client_id = ? AND status = 'scheduled' AND pickup_date >= ?", companyId, id, today),
    n("SELECT COUNT(*) AS n FROM invoices i JOIN rides r ON r.id = i.ride_id AND r.company_id = i.company_id WHERE i.company_id = ? AND r.client_id = ?", companyId, id),
    n("SELECT COUNT(*) AS n FROM ride_schedules WHERE company_id = ? AND client_id = ?", companyId, id),
    n("SELECT COUNT(*) AS n FROM ride_schedules WHERE company_id = ? AND client_id = ? AND active = 1", companyId, id)
  ]);
  return { rides, upcomingRides, invoices, schedules, activeSchedules, hardDelete: !rides && !invoices && !schedules };
}
__name(clientHistory, "clientHistory");
async function updateClient(request, env, id) {
  const user = await authed(request, env, true);
  if (isResponse(user)) return user;
  const denied = ownerOnly(user);
  if (denied) return denied;
  const existing = await ownedClient(env, user.companyId, id);
  if (!existing) return fail(404, "Client not found.");
  const body = await readJson(request);
  if (isResponse(body)) return body;
  const fields = clientFields({ ...existing, name: body.name ?? existing.name, phone: body.phone ?? existing.phone, email: body.email ?? existing.email, notes: body.notes ?? existing.notes });
  if (fields.error) return fail(400, fields.error);
  const preferred = await readPreferredDriver(env, user, body);
  if (preferred.error) return preferred.error;
  const now = Date.now();
  await env.DB.prepare(
    "UPDATE clients SET name = ?, phone = ?, email = ?, notes = ?, updated_at = ? WHERE company_id = ? AND id = ?"
  ).bind(fields.name, fields.phone, fields.email, fields.notes, now, user.companyId, id).run();
  let preferredId = existing.preferred_driver_user_id || null;
  if (preferred.set && preferred.driverId !== preferredId) {
    const saved = await savePreferredDriver(env, user.companyId, id, preferred.driverId);
    if (saved) return saved;
    preferredId = preferred.driverId;
  }
  return json({ ok: true, client: clientJson({ ...existing, ...fields, preferred_driver_user_id: preferredId, updated_at: now }) });
}
__name(updateClient, "updateClient");
// Owner "Delete client" (Nov 20, 2026). Company owner only; every query is scoped to the owner's company_id.
// No rides, invoices or schedules -> the client row is deleted. Otherwise the client is ARCHIVED (migration 0018):
// rides, invoices and billed totals stay; active regular schedules are paused (active = 0, end date kept) so no
// new dates come due. Restore clears the archive flag and leaves schedules paused for the owner to turn back on.
async function deleteClient(request, env, id) {
  const user = await authed(request, env, true);
  if (isResponse(user)) return user;
  const denied = ownerOnly(user);
  if (denied) return denied;
  const existing = await ownedClient(env, user.companyId, id);
  if (!existing) return fail(404, "Client not found.");
  const h = await clientHistory(env, user.companyId, id);
  const now = Date.now();
  if (h.hardDelete) {
    const gone = "NOT EXISTS (SELECT 1 FROM clients WHERE company_id = ? AND id = ?)";
    const res = await env.DB.batch([
      // Guarded: a ride or schedule added since the check above keeps the client.
      env.DB.prepare("DELETE FROM clients WHERE company_id = ? AND id = ? AND NOT EXISTS (SELECT 1 FROM rides WHERE company_id = ? AND client_id = ?) AND NOT EXISTS (SELECT 1 FROM ride_schedules WHERE company_id = ? AND client_id = ?)").bind(user.companyId, id, user.companyId, id, user.companyId, id),
      env.DB.prepare("INSERT INTO admin_audit (id, actor_user_id, action, target_type, target_id, detail, created_at) SELECT ?, ?, 'client.delete', 'client', ?, ?, ? WHERE " + gone).bind(crypto.randomUUID(), user.userId, id, JSON.stringify({ companyId: user.companyId, hard: true }), now, user.companyId, id)
    ]);
    if (!res[0].meta.changes) return fail(409, "This client just got a ride or schedule. Refresh and try again.");
    return json({ ok: true, deleted: true });
  }
  if (existing.archived_at) return json({ ok: true, archived: true, already: true, history: h, pausedSchedules: 0 });
  try {
    const res = await env.DB.batch([
      env.DB.prepare("UPDATE clients SET archived_at = ?, updated_at = ? WHERE company_id = ? AND id = ? AND archived_at IS NULL").bind(now, now, user.companyId, id),
      env.DB.prepare("UPDATE ride_schedules SET active = 0, updated_at = ? WHERE company_id = ? AND client_id = ? AND active = 1").bind(now, user.companyId, id),
      env.DB.prepare("INSERT INTO admin_audit (id, actor_user_id, action, target_type, target_id, detail, created_at) VALUES (?, ?, 'client.archive', 'client', ?, ?, ?)").bind(crypto.randomUUID(), user.userId, id, JSON.stringify({ companyId: user.companyId, rides: h.rides, invoices: h.invoices, schedules: h.schedules, pausedSchedules: h.activeSchedules }), now)
    ]);
    return json({ ok: true, archived: true, history: h, pausedSchedules: res[1].meta.changes || 0 });
  } catch (err) {
    if (isMissingArchiveCol(err)) return json({ ok: false, needsMigration: true, error: "This client has rides or schedules, so they would be archived, not deleted. Archiving needs a database update first. Nothing was changed." }, 409);
    throw err;
  }
}
__name(deleteClient, "deleteClient");
async function restoreClient(request, env, id) {
  const user = await authed(request, env, true);
  if (isResponse(user)) return user;
  const denied = ownerOnly(user);
  if (denied) return denied;
  const existing = await ownedClient(env, user.companyId, id);
  if (!existing) return fail(404, "Client not found.");
  if (!("archived_at" in existing)) return fail(409, "Archive needs a database update first.");
  if (!existing.archived_at) return json({ ok: true, restored: false, client: clientJson(existing) });
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare("UPDATE clients SET archived_at = NULL, updated_at = ? WHERE company_id = ? AND id = ?").bind(now, user.companyId, id),
    env.DB.prepare("INSERT INTO admin_audit (id, actor_user_id, action, target_type, target_id, detail, created_at) VALUES (?, ?, 'client.restore', 'client', ?, ?, ?)").bind(crypto.randomUUID(), user.userId, id, JSON.stringify({ companyId: user.companyId }), now)
  ]);
  return json({ ok: true, restored: true, client: clientJson({ ...existing, archived_at: null, updated_at: now }) });
}
__name(restoreClient, "restoreClient");
var RIDE_SELECT_BASE = `SELECT r.id, r.client_id, c.name AS client_name, c.phone AS client_phone, c.email AS client_email, r.pickup_date, r.pickup_time, r.pickup, r.dropoff,
  r.passengers, r.flight, r.fare_cents, r.notes, r.status, r.payment, r.progress, r.en_route_at, r.arrived_at, r.picked_up_at, r.completed_at,
  r.driver_user_id, drv.name AS assigned_driver_name, drv.vehicle AS assigned_driver_vehicle, drv.plate AS assigned_driver_plate, r.created_at, r.updated_at, r.approval, r.source, r.trip_type, r.vehicle_name, r.hours, r.quote_cents, r.quote_json,
  r.airport_json, r.luggage, r.stops_json, r.return_date, r.return_time, r.group_id, r.leg,
  (SELECT fa.message FROM flight_alerts fa WHERE fa.company_id = r.company_id AND fa.ride_id = r.id ORDER BY fa.created_at DESC LIMIT 1) AS flight_alert,
  (SELECT fa.kind FROM flight_alerts fa WHERE fa.company_id = r.company_id AND fa.ride_id = r.id ORDER BY fa.created_at DESC LIMIT 1) AS flight_alert_kind,
  (SELECT fa.created_at FROM flight_alerts fa WHERE fa.company_id = r.company_id AND fa.ride_id = r.id ORDER BY fa.created_at DESC LIMIT 1) AS flight_alert_at
  FROM rides r JOIN clients c ON c.id = r.client_id AND c.company_id = r.company_id
  LEFT JOIN drivers drv ON drv.user_id = r.driver_user_id AND drv.company_id = r.company_id`;
var RIDE_SELECT_LIFECYCLE = RIDE_SELECT_BASE.replace("r.group_id, r.leg,", "r.group_id, r.leg, r.tip_cents, r.driver_notes, r.stage_times_json,");
// Two-leg round-trip bookings (migration 0033). Checked at run time so the Worker is safe before the migration.
var bookingSchemaState = { ok: false, checkedAt: 0 };
async function hasBookingSchema(env) {
  if (bookingSchemaState.ok) return true;
  const now = Date.now();
  if (bookingSchemaState.checkedAt && now - bookingSchemaState.checkedAt < 30000) return false;
  bookingSchemaState.checkedAt = now;
  try {
    await env.DB.prepare("SELECT booking_id, return_mode, customer_ready_at, leg_outcome, fare_split FROM rides LIMIT 1").first();
    await env.DB.prepare("SELECT id FROM bookings LIMIT 1").first();
    bookingSchemaState.ok = true;
    return true;
  } catch (error) {
    if (!/booking_id|return_mode|customer_ready_at|leg_outcome|fare_split|bookings/.test(String(error && error.message) + " " + String(error && error.cause || ""))) throw error;
    return false;
  }
}
__name(hasBookingSchema, "hasBookingSchema");
async function rideSelect(env) {
  const base = (await hasRideLifecycleCols(env)) ? RIDE_SELECT_LIFECYCLE : RIDE_SELECT_BASE;
  if (!(await hasBookingSchema(env))) return base;
  return base.replace("r.group_id, r.leg,", "r.group_id, r.leg, r.booking_id, r.return_mode, r.customer_ready_at, r.leg_outcome, r.fare_split,");
}
__name(rideSelect, "rideSelect");
// Owner Rides tabs (Dec 9, 2026). tab=upcoming | unpaid | all. Every tab also carries the requests waiting for approval
// and the Today block (today's rides, plus any ride already in progress), so those never fall off a filtered tab.
// No tab keeps the old single list. Drivers always get their own rides only, newest first.
async function listRides(request, env) {
  const user = await authed(request, env, false);
  if (isResponse(user)) return user;
  if (user.role === "driver") {
    const rows2 = await env.DB.prepare(`${await rideSelect(env)} WHERE r.company_id = ? AND r.driver_user_id = ? ORDER BY r.pickup_date DESC, r.pickup_time DESC LIMIT 200`).bind(user.companyId, user.userId).all();
    // Leg 2 of a two-leg booking shows to its driver only near its pickup time or once the customer is ready.
    const nowMs = Date.now();
    const visible = (rows2.results || []).filter((row) => shouldSurfaceLegInDriverView(row, nowMs));
    return json({ ok: true, rides: visible.map((row) => rideJson(row, user.role)) });
  }
  const params = new URL(request.url).searchParams;
  const tab = ridesTab(params.get("tab"));
  if (!tab) {
    const rows3 = await env.DB.prepare(`${await rideSelect(env)} WHERE r.company_id = ? ORDER BY r.pickup_date DESC, r.pickup_time DESC LIMIT 200`).bind(user.companyId).all();
    await RR.attach(env, user.companyId, rows3.results);
    return json({ ok: true, rides: (rows3.results || []).map((row) => rideJson(row, user.role)) });
  }
  const today = todayInZone();
  const PENDING = "COALESCE(r.approval, '') = 'requested'";
  const CLOSED = "(r.status = 'cancelled' OR COALESCE(r.approval, '') = 'declined')";
  const TODAY = `(NOT ${CLOSED} AND NOT ${PENDING} AND ((r.pickup_date = ? AND r.status IN ('scheduled', 'completed')) OR (r.progress != '' AND r.pickup_date <= ? AND r.status != 'completed')))`;
  let where;
  let binds;
  let limit = RIDES_TAB_LIMIT;
  let offset = 0;
  if (tab === "upcoming") {
    where = `(${PENDING} OR ${TODAY} OR (NOT ${CLOSED} AND r.pickup_date >= ?))`;
    binds = [today, today, today];
  } else if (tab === "unpaid") {
    where = `(${PENDING} OR ${TODAY} OR (NOT ${CLOSED} AND r.payment != 'paid'))`;
    binds = [today, today];
  } else {
    limit = RIDES_ALL_PAGE;
    offset = Math.max(0, Math.min(100000, Number.parseInt(params.get("offset") || "0", 10) || 0));
    where = "1 = 1";
    binds = [];
  }
  // One extra row tells us whether there is another page (All tab only; the other tabs are not paged).
  const rows = await env.DB.prepare(`${await rideSelect(env)} WHERE r.company_id = ? AND ${where} ORDER BY r.pickup_date ${tab === "upcoming" ? "ASC" : "DESC"}, r.pickup_time ${tab === "upcoming" ? "ASC" : "DESC"} LIMIT ? OFFSET ?`).bind(user.companyId, ...binds, limit + 1, offset).all();
  const list = rows.results || [];
  const hasMore = list.length > limit;
  await RR.attach(env, user.companyId, list);
  return json({ ok: true, tab, today, offset, hasMore: tab === "all" ? hasMore : false, rides: list.slice(0, limit).map((row) => rideJson(row, user.role)) });
}
__name(listRides, "listRides");
// Owner "Delete selected" for declined and cancelled rides (Dec 9, 2026, Jesse). Often these are test rides.
// Mirrors the Iron Gate CRM cleanup: checkbox-selected rides, owner only, every query scoped to the owner's company.
// Deletable = shown as "Declined" (approval = 'declined') or "Cancelled" (status = 'cancelled') in the owner app.
// Booking-page requests are rides rows, so a declined request is covered by the same rule; the legacy
// ride_requests table is not read or written by the app.
// Never deleted: completed rides (the only rides counted toward the 15-ride trial), open requests, scheduled rides,
// Never deleted (Jesse, 10:03 PM: "Make sure holds on payments through PayPal are not affected"): anything with a
// financial or payment-hold record. That is payment invoiced/paid, any invoice row, a PayPal invoice id or PayPal
// status on the invoice, or a PayPal webhook event for that invoice. Nudge stores no PayPal orders/authorizations and
// no Stripe card holds per ride (Stripe is only the company's own Nudge subscription), so there is nothing else to check.
// This delete only touches D1. It never calls PayPal or Stripe, so no hold, authorization or invoice is voided,
// cancelled or released.
// Never deleted either: rides with trip-log entries. ride_trip_log is append-only (a trigger blocks DELETE) and
// references rides(id), so such a ride cannot be removed without a migration. Declined requests are never started,
// so test rides do not have trip-log entries.
// Linked records of a deleted ride: flight alerts and live location rows are removed;
// schedule occurrences and text-message log rows keep their row with ride_id cleared, so a confirmed regular-schedule
// date is not offered again and the monthly text count does not change. No migration needed.
var DELETE_RIDES_MAX = 50;
var RIDE_DELETE_PAYPAL_SQL = `(EXISTS (
    SELECT 1 FROM invoices i WHERE i.company_id = r.company_id AND i.ride_id = r.id
      AND (IFNULL(i.paypal_invoice_id, '') <> '' OR IFNULL(i.paypal_status, '') <> '' OR IFNULL(i.paypal_sent_at, 0) <> 0
        OR EXISTS (SELECT 1 FROM paypal_events pe WHERE IFNULL(i.paypal_invoice_id, '') <> '' AND pe.resource_id = i.paypal_invoice_id))
  ))`;
var RIDE_DELETE_FINANCIAL_SQL = "(r.payment IN ('invoiced', 'paid') OR EXISTS (SELECT 1 FROM invoices i WHERE i.company_id = r.company_id AND i.ride_id = r.id) OR " + RIDE_DELETE_PAYPAL_SQL + ")";
var RIDE_DELETE_STATUS_SQL = "r.status <> 'completed' AND (r.approval = 'declined' OR (r.status = 'cancelled' AND r.approval <> 'requested'))";
var RIDE_DELETE_TRIP_LOG_SQL = "EXISTS (SELECT 1 FROM ride_trip_log t WHERE t.company_id = r.company_id AND t.ride_id = r.id)";
var RIDE_DELETE_ELIGIBLE_SQL = RIDE_DELETE_STATUS_SQL + " AND NOT " + RIDE_DELETE_FINANCIAL_SQL + " AND NOT " + RIDE_DELETE_TRIP_LOG_SQL;
var RIDE_DELETE_ELIGIBLE_NO_TRIP_LOG_SQL = RIDE_DELETE_STATUS_SQL + " AND NOT " + RIDE_DELETE_FINANCIAL_SQL;
function isMissingTable(error, table) {
  const text = error instanceof Error ? error.message + " " + String(error.cause || "") : String(error);
  return new RegExp("no such table: (\\w+\\.)?" + table, "i").test(text);
}
__name(isMissingTable, "isMissingTable");
async function deleteSelectedRides(request, env) {
  const user = await authed(request, env, true);
  if (isResponse(user)) return user;
  const denied = ownerOnly(user);
  if (denied) return denied;
  const body = await readJson(request);
  if (isResponse(body)) return body;
  if (body.confirm !== true) return fail(400, "Confirm the delete first.");
  if (!Array.isArray(body.rideIds) || !body.rideIds.length) return fail(400, "Select the declined or cancelled rides to delete.");
  const ids = [];
  const seen = /* @__PURE__ */ new Set();
  for (const x of body.rideIds) {
    if (typeof x !== "string" || !/^[0-9a-f-]{36}$/.test(x)) return fail(400, "Bad request.");
    if (!seen.has(x)) { seen.add(x); ids.push(x); }
  }
  if (ids.length > DELETE_RIDES_MAX) return fail(400, "Delete up to " + DELETE_RIDES_MAX + " rides at a time.");
  const ph = ids.map(() => "?").join(",");
  const selectRows = /* @__PURE__ */ __name((tripLog) => env.DB.prepare(
    `SELECT r.id, r.status, r.approval, r.payment, ${RIDE_DELETE_FINANCIAL_SQL} AS financial, ${RIDE_DELETE_PAYPAL_SQL} AS paypal, ${tripLog ? RIDE_DELETE_TRIP_LOG_SQL : "0"} AS trip_log
     FROM rides r WHERE r.company_id = ? AND r.id IN (${ph})`
  ).bind(user.companyId, ...ids).all(), "selectRows");
  let hasTripLogTable = true;
  let rows;
  try {
    rows = (await selectRows(true)).results || [];
  } catch (error) {
    if (!isMissingTable(error, "ride_trip_log")) throw error;
    hasTripLogTable = false;
    rows = (await selectRows(false)).results || [];
  }
  const byId = new Map(rows.map((r) => [r.id, r]));
  const eligible = [];
  const skippedIds = [];
  const rejected = [];
  for (const id of ids) {
    const r = byId.get(id);
    // Another company's ride looks the same as a missing one.
    if (!r) { rejected.push({ id, reason: "not_found" }); continue; }
    const closed = r.status !== "completed" && (r.approval === "declined" || (r.status === "cancelled" && r.approval !== "requested"));
    if (!closed) { rejected.push({ id, reason: "not_declined_or_cancelled", status: displayRideStatus(r) }); continue; }
    if (Number(r.paypal)) { skippedIds.push({ id, reason: "paypal" }); continue; }
    if (Number(r.financial)) { skippedIds.push({ id, reason: "invoice_or_payment" }); continue; }
    if (Number(r.trip_log)) { skippedIds.push({ id, reason: "trip_log" }); continue; }
    eligible.push(id);
  }
  if (!eligible.length) {
    return json({ ok: true, deleted: 0, ids: [], skipped: skippedIds.length, skippedIds, rejected });
  }
  const eph = eligible.map(() => "?").join(",");
  const selected = `r.company_id = ? AND r.id IN (${eph}) AND ${hasTripLogTable ? RIDE_DELETE_ELIGIBLE_SQL : RIDE_DELETE_ELIGIBLE_NO_TRIP_LOG_SQL}`;
  const inSelected = `company_id = ? AND ride_id IN (SELECT r.id FROM rides r WHERE ${selected})`;
  // Dependent statements carry the company twice (their own row and the rides sub-select).
  const bindDep = /* @__PURE__ */ __name((sql) => env.DB.prepare(sql).bind(user.companyId, user.companyId, ...eligible), "bindDep");
  const bindRide = /* @__PURE__ */ __name((sql) => env.DB.prepare(sql).bind(user.companyId, ...eligible), "bindRide");
  const head = [
    bindDep("DELETE FROM flight_alerts WHERE " + inSelected),
    bindDep("DELETE FROM driver_locations WHERE " + inSelected),
    bindDep("DELETE FROM location_links WHERE " + inSelected),
    bindDep("UPDATE sms_messages SET ride_id = NULL WHERE " + inSelected),
    bindDep("UPDATE ride_schedule_occurrences SET ride_id = NULL WHERE " + inSelected)
  ];
  const tail = [
    bindRide("DELETE FROM rides WHERE id IN (SELECT r.id FROM rides r WHERE " + selected + ")"),
    env.DB.prepare(
      "INSERT INTO admin_audit (id, actor_user_id, action, target_type, target_id, detail, created_at) VALUES (?, ?, 'rides.delete_selected', 'ride', 'bulk', ?, ?)"
    ).bind(crypto.randomUUID(), user.userId, JSON.stringify({ companyId: user.companyId, deleted: eligible, skipped: skippedIds, rejected }), Date.now())
  ];
  const res = await env.DB.batch([...head, ...tail]);
  const deleted = Number(res[res.length - 2].meta.changes) || 0;
  return json({ ok: true, deleted, ids: deleted === eligible.length ? eligible : void 0, skipped: skippedIds.length, skippedIds, rejected });
}
__name(deleteSelectedRides, "deleteSelectedRides");
async function ownedRide(env, user, id) {
  if (user.role === "driver") {
    const row = await env.DB.prepare(`${await rideSelect(env)} WHERE r.company_id = ? AND r.id = ? AND r.driver_user_id = ?`).bind(user.companyId, id, user.userId).first();
    // A hidden return leg is "not found" for its driver until it surfaces (same rule as the driver ride list).
    if (row && !shouldSurfaceLegInDriverView(row, Date.now())) return null;
    return row;
  }
  return env.DB.prepare(`${await rideSelect(env)} WHERE r.company_id = ? AND r.id = ?`).bind(user.companyId, id).first();
}
__name(ownedRide, "ownedRide");
function rideFields(body) {
  const clientId = str(body.clientId, 36);
  const date = str(body.date, 10);
  const time = str(body.time, 5);
  const pickup = str(body.pickup, 200);
  const dropoff = str(body.dropoff, 200);
  const flight = str(body.flight, 12).toUpperCase();
  const notes = str(body.notes, 2e3);
  const passengers = Number(body.passengers ?? 1);
  const fare = parseFare(body.fare);
  if (!/^[0-9a-f-]{36}$/.test(clientId)) return { error: "Choose a client." };
  if (!validDate(date)) return { error: "Enter the pickup date." };
  if (!validTime(time)) return { error: "Enter the pickup time." };
  if (!pickup) return { error: "Enter the pickup address." };
  if (!dropoff) return { error: "Enter the drop-off address." };
  if (!Number.isInteger(passengers) || passengers < 1 || passengers > 14) return { error: "Enter passengers from 1 to 14." };
  if (fare === null) return { error: "Enter the fare in dollars, such as 125 or 125.50." };
  const stopsIn = readStops(body.stops);
  if (stopsIn.error) return { error: stopsIn.error };
  const bags = readBags(body.bags);
  if (bags.error) return { error: bags.error };
  const tripType = TRIP_TYPES.includes(body.tripType) ? body.tripType : "";
  const ret = readReturnWhen(tripType, date, body, readOnCallFlag(body) === true);
  if (ret.error) return { error: ret.error };
  return { error: "", fields: { luggage: bags.value, source: readSource(body.source), client_id: clientId, pickup_date: date, pickup_time: time, pickup, dropoff, passengers, flight, fare_cents: fare, notes, stops_json: stopsToStored(stopsIn.stops), trip_type: tripType, return_date: ret.returnDate, return_time: ret.returnTime } };
}
__name(rideFields, "rideFields");
async function createRide(request, env) {
  const user = await authed(request, env, true);
  if (isResponse(user)) return user;
  const denied = ownerOnly(user);
  if (denied) return denied;
  const trial = await companyTrial(env, user.companyId);
  if (trial && !trial.open) return trialBlocked();
  const body = await readJson(request);
  if (isResponse(body)) return body;
  const parsed = rideFields(body);
  if (!parsed.fields) return fail(400, parsed.error);
  const extras = readLifecycleExtras(body);
  if (extras.error) return fail(400, extras.error);
  const wantsExtras = !!extras.tip || !!extras.notes;
  if (wantsExtras && !await hasRideLifecycleCols(env)) return fail(409, NEEDS_DB_UPDATE);
  const client = await ownedClient(env, user.companyId, parsed.fields.client_id);
  if (!client) return fail(404, "Client not found.");
  const now = Date.now();
  const id = crypto.randomUUID();
  const f = parsed.fields;
  let driverId = user.accountKind === "individual" ? user.userId : null;
  let pick = null;
  if (user.accountKind === "fleet") {
    if (body.driverUserId !== void 0) {
      const chosen = await scheduleDriverFor(env, user, body.driverUserId === null || body.driverUserId === "" ? null : str(body.driverUserId, 36), { gate: true });
      if (chosen.error) return chosen.error;
      driverId = chosen.driverId;
      if (driverId && body.force !== true) {
        const clash = await driverClash(env, user.companyId, driverId, f.pickup_date, f.pickup_time, "");
        if (clash) return clash;
      }
    } else {
      pick = await pickDriver(env, user, f.client_id, [f.pickup_date, f.return_date], { fallback: true });
      driverId = pick.driverId;
    }
  }
  const ownerOnCall = readOnCallFlag(body);
  const ownerMirror = readMirrorStopsFlag(body);
  const twoLeg = await hasBookingSchema(env) && wantsTwoLegBooking(f.trip_type, f.return_date, f.return_time, ownerOnCall);
  const split = twoLeg || shouldSplitRoundTrip(f.trip_type, f.pickup_date, f.return_date, f.return_time);
  const sameDayReturn = !!(f.trip_type === "round-trip" && f.return_date && f.return_time && !split);
  const cols = "id, company_id, client_id, driver_user_id, pickup_date, pickup_time, pickup, dropoff, passengers, flight, fare_cents, notes, status, payment, created_at, updated_at, source, trip_type, stops_json, return_date, return_time, group_id, leg, luggage";
  const sourceText = f.source || "owner";
  if (split) {
    const fares = splitRoundTripFareCents(f.fare_cents);
    const returnId = crypto.randomUUID();
    const groupId = roundTripGroupId(id);
    const l2 = buildLeg2Defaults(
      { date: f.pickup_date, pickup: f.pickup, dropoff: f.dropoff, stops: parseStoredStops(f.stops_json) },
      { date: f.return_date || f.pickup_date, time: f.return_time, onCall: ownerOnCall === true, mirrorStops: ownerMirror,
        ...(body.returnPickup ? { pickup: str(body.returnPickup, 200) } : {}),
        ...(body.returnDropoff ? { dropoff: str(body.returnDropoff, 200) } : {}),
        ...(Array.isArray(body.returnStops) ? { stops: readStops(body.returnStops).stops || [] } : {}) }
    );
    // Leg 2 driver: defaults to leg 1's driver; a fleet can pick a different driver for the return.
    let leg2Driver = driverId;
    if (twoLeg && user.accountKind === "fleet" && body.returnDriverUserId !== void 0) {
      const chosen = await scheduleDriverFor(env, user, body.returnDriverUserId === null || body.returnDriverUserId === "" ? null : str(body.returnDriverUserId, 36), { gate: true });
      if (chosen.error) return chosen.error;
      leg2Driver = chosen.driverId;
    }
    const stmts = [
      env.DB.prepare(`INSERT INTO rides (${cols}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'scheduled', 'unpaid', ?, ?, ?, ?, ?, '', '', ?, 1, ?)`).bind(id, user.companyId, f.client_id, driverId, f.pickup_date, f.pickup_time, f.pickup, f.dropoff, f.passengers, f.flight, fares.outboundCents, f.notes, now, now, sourceText, f.trip_type, f.stops_json, groupId, f.luggage),
      env.DB.prepare(`INSERT INTO rides (${cols}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'scheduled', 'unpaid', ?, ?, ?, ?, ?, '', '', ?, 2, ?)`).bind(returnId, user.companyId, f.client_id, twoLeg ? leg2Driver : driverId, twoLeg ? l2.date : f.return_date, twoLeg ? l2.time : f.return_time, twoLeg ? l2.pickup : f.dropoff, twoLeg ? l2.dropoff : f.pickup, f.passengers, f.flight, fares.returnCents, f.notes, now, now, sourceText, f.trip_type, stopsToStored(twoLeg ? l2.stops : []), groupId, f.luggage)
    ];
    if (twoLeg) {
      const c = await env.DB.prepare("SELECT name, phone, email FROM clients WHERE company_id = ? AND id = ?").bind(user.companyId, f.client_id).first();
      stmts.push(...bookingContainerStatements(env, {
        bookingId: bookingIdFor(id), companyId: user.companyId, clientId: f.client_id, groupId, leg1Id: id, leg2Id: returnId, now,
        contactName: c ? c.name : "", contactPhone: c ? c.phone : "", contactEmail: c ? c.email : "",
        quoteCents: null, totalCents: f.fare_cents, status: "scheduled",
        returnMode: l2.returnMode, mirrorStops: ownerMirror, notes: f.notes, source: sourceText,
        leg1Split: fares.outboundCents, leg2Split: fares.returnCents
      }));
    }
    await env.DB.batch(stmts);
    if (wantsExtras) {
      // The tip goes on the first leg only so it is billed once. Driver notes go on both legs.
      await env.DB.batch([
        env.DB.prepare("UPDATE rides SET tip_cents = ?, driver_notes = ? WHERE company_id = ? AND id = ?").bind(extras.tip || 0, extras.notes || "", user.companyId, id),
        env.DB.prepare("UPDATE rides SET driver_notes = ? WHERE company_id = ? AND id = ?").bind(extras.notes || "", user.companyId, returnId)
      ]);
    }
    await autoRestoreClient(env, user.companyId, f.client_id, id, user.userId, "owner");
    const row = await ownedRide(env, user, id);
    const back = await ownedRide(env, user, returnId);
    if (driverId && user.accountKind === "fleet") {
      queueRideAlert(request, env, user, id, driverId, "assigned");
      queueRideAlert(request, env, user, returnId, driverId, "assigned");
    }
    return json({ ok: true, ride: row ? rideJson(row, user.role) : null, returnRide: back ? rideJson(back, user.role) : null, groupId, ids: [id, returnId], ...driverNote(pick) }, 201);
  }
  await env.DB.prepare(
    `INSERT INTO rides (${cols}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'scheduled', 'unpaid', ?, ?, ?, ?, ?, ?, ?, '', NULL, ?)`
  ).bind(id, user.companyId, f.client_id, driverId, f.pickup_date, f.pickup_time, f.pickup, f.dropoff, f.passengers, f.flight, f.fare_cents, f.notes, now, now, sourceText, f.trip_type, f.stops_json, sameDayReturn ? f.return_date : "", sameDayReturn ? f.return_time : "", f.luggage).run();
  if (wantsExtras) await env.DB.prepare("UPDATE rides SET tip_cents = ?, driver_notes = ? WHERE company_id = ? AND id = ?").bind(extras.tip || 0, extras.notes || "", user.companyId, id).run();
  await autoRestoreClient(env, user.companyId, f.client_id, id, user.userId, "owner");
  if (driverId && user.accountKind === "fleet") queueRideAlert(request, env, user, id, driverId, "assigned");
  const row = await ownedRide(env, user, id);
  return json({ ok: true, ride: row ? rideJson(row, user.role) : null, ...driverNote(pick) }, 201);
}
__name(createRide, "createRide");
// Regular client schedules (see app/schedules.js and migrations/0007_ride_schedules.sql).
// Nothing here creates a ride or sends a message on its own: rides come only from the owner's Confirm.
var SCHEDULE_SELECT = `SELECT s.*, c.name AS client_name, drv.name AS driver_name
  FROM ride_schedules s JOIN clients c ON c.id = s.client_id AND c.company_id = s.company_id
  LEFT JOIN drivers drv ON drv.user_id = s.driver_user_id AND drv.company_id = s.company_id AND drv.deleted_at IS NULL`;
function scheduleShape(row) {
  return {
    monthDays: parseDayList(row.month_days, "month"),
    weekDays: parseDayList(row.week_days, "week"),
    startDate: row.start_date,
    endDate: row.end_date || null,
    lookaheadDays: row.lookahead_days,
    active: row.active === 1
  };
}
__name(scheduleShape, "scheduleShape");
function occurrenceJson(row, hit) {
  return {
    scheduleId: row.id,
    date: hit.date,
    dateLabel: shortDate(hit.date),
    time: row.pickup_time,
    clientId: row.client_id,
    clientName: row.client_name,
    label: row.label || "",
    pickup: row.pickup,
    dropoff: row.dropoff,
    stops: parseStoredStops(row.stops_json),
    passengers: row.passengers,
    flight: row.flight,
    fareCents: row.fare_cents ?? null,
    fare: row.fare_cents === null || row.fare_cents === void 0 ? "" : money(row.fare_cents),
    driverName: row.driver_name || "",
    lastDayFallback: hit.lastDayFallback,
    note: hit.note
  };
}
__name(occurrenceJson, "occurrenceJson");
function scheduleJson(row, handled, today) {
  const shape = scheduleShape(row);
  const json2 = {
    id: row.id,
    clientId: row.client_id,
    clientName: row.client_name,
    label: row.label || "",
    ...shape,
    time: row.pickup_time,
    pickup: row.pickup,
    dropoff: row.dropoff,
    stops: parseStoredStops(row.stops_json),
    passengers: row.passengers,
    flight: row.flight,
    notes: row.notes,
    fareCents: row.fare_cents ?? null,
    fare: row.fare_cents === null || row.fare_cents === void 0 ? "" : money(row.fare_cents),
    driverUserId: row.driver_user_id || null,
    driverName: row.driver_name || "",
    summary: describeSchedule(shape),
    monthEndNote: monthEndNote(shape),
    updatedAt: row.updated_at
  };
  if (handled && today) json2.upcoming = pendingOccurrences(shape, today, handled).map((hit) => occurrenceJson(row, hit));
  return json2;
}
__name(scheduleJson, "scheduleJson");
async function ownedSchedule(env, companyId, id) {
  return env.DB.prepare(`${SCHEDULE_SELECT} WHERE s.company_id = ? AND s.id = ?`).bind(companyId, id).first();
}
__name(ownedSchedule, "ownedSchedule");
async function handledDates(env, companyId, fromIso, toIso) {
  const rows = await env.DB.prepare(
    "SELECT schedule_id, occurs_on FROM ride_schedule_occurrences WHERE company_id = ? AND occurs_on >= ? AND occurs_on <= ?"
  ).bind(companyId, fromIso, toIso).all();
  const map = new Map();
  for (const r of rows.results || []) {
    if (!map.has(r.schedule_id)) map.set(r.schedule_id, new Set());
    map.get(r.schedule_id).add(r.occurs_on);
  }
  return map;
}
__name(handledDates, "handledDates");
async function scheduleOwner(request, env, mutate) {
  const user = await authed(request, env, mutate);
  if (isResponse(user)) return user;
  const denied = ownerOnly(user);
  if (denied) return denied;
  return user;
}
__name(scheduleOwner, "scheduleOwner");
async function activeDriver(env, companyId, driverId) {
  return env.DB.prepare(
    `SELECT m.role FROM memberships m
     LEFT JOIN drivers d ON d.user_id = m.user_id AND d.company_id = m.company_id
     WHERE m.company_id = ? AND m.user_id = ? AND d.deleted_at IS NULL`
  ).bind(companyId, driverId).first();
}
__name(activeDriver, "activeDriver");
async function listSchedules(request, env) {
  const user = await scheduleOwner(request, env, false);
  if (isResponse(user)) return user;
  const url = new URL(request.url);
  const clientId = url.searchParams.get("clientId") || "";
  if (clientId && !/^[0-9a-f-]{36}$/.test(clientId)) return fail(400, "Choose a client.");
  const rows = clientId
    ? await env.DB.prepare(`${SCHEDULE_SELECT} WHERE s.company_id = ? AND s.client_id = ? ORDER BY s.created_at`).bind(user.companyId, clientId).all()
    : await env.DB.prepare(`${SCHEDULE_SELECT} WHERE s.company_id = ? ORDER BY c.name COLLATE NOCASE, s.created_at`).bind(user.companyId).all();
  const today = todayInZone();
  const handled = await handledDates(env, user.companyId, today, addDays(today, MAX_LOOKAHEAD_DAYS));
  return json({ ok: true, today, schedules: (rows.results || []).map((row) => scheduleJson(row, handled.get(row.id) || /* @__PURE__ */ new Set(), today)) });
}
__name(listSchedules, "listSchedules");
async function upcomingSchedules(request, env) {
  const user = await scheduleOwner(request, env, false);
  if (isResponse(user)) return user;
  const rows = await env.DB.prepare(`${SCHEDULE_SELECT} WHERE s.company_id = ? AND s.active = 1`).bind(user.companyId).all();
  const today = todayInZone();
  const handled = await handledDates(env, user.companyId, today, addDays(today, MAX_LOOKAHEAD_DAYS));
  const items = [];
  for (const row of rows.results || []) {
    for (const hit of pendingOccurrences(scheduleShape(row), today, handled.get(row.id) || /* @__PURE__ */ new Set())) items.push(occurrenceJson(row, hit));
  }
  items.sort((a, b) => (a.date + a.time + a.clientName).localeCompare(b.date + b.time + b.clientName));
  return json({ ok: true, today, count: items.length, occurrences: items });
}
__name(upcomingSchedules, "upcomingSchedules");
async function scheduleDriverFor(env, user, driverId, opts = {}) {
  if (user.accountKind !== "fleet") return { driverId: null };
  if (!driverId) return { driverId: null };
  const member = await activeDriver(env, user.companyId, driverId);
  if (!member) return { error: fail(404, "That driver is not in this company.") };
  // opts.gate: this call assigns a ride, so the driver-documents gate applies (no-op while the company switch is off).
  if (opts.gate) {
    const blocked = await driverAssignBlock(env, user.companyId, driverId);
    if (blocked) return { error: fail(409, blocked) };
  }
  return { driverId };
}
__name(scheduleDriverFor, "scheduleDriverFor");
async function getScheduleOne(request, env, id) {
  const user = await scheduleOwner(request, env, false);
  if (isResponse(user)) return user;
  const row = await ownedSchedule(env, user.companyId, id);
  if (!row) return fail(404, "Schedule not found.");
  const today = todayInZone();
  const handled = await handledDates(env, user.companyId, today, addDays(today, MAX_LOOKAHEAD_DAYS));
  return json({ ok: true, today, schedule: scheduleJson(row, handled.get(row.id) || /* @__PURE__ */ new Set(), today) });
}
__name(getScheduleOne, "getScheduleOne");
async function createSchedule(request, env) {
  const user = await scheduleOwner(request, env, true);
  if (isResponse(user)) return user;
  const body = await readJson(request);
  if (isResponse(body)) return body;
  const parsed = readSchedule(body);
  if (!parsed.fields) return fail(400, parsed.error);
  const f = parsed.fields;
  if (!await ownedClient(env, user.companyId, f.client_id)) return fail(404, "Client not found.");
  const driver = await scheduleDriverFor(env, user, f.driver_user_id);
  if (driver.error) return driver.error;
  const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM ride_schedules WHERE company_id = ?").bind(user.companyId).first();
  if (count && count.n >= 200) return fail(409, "This account already has 200 regular schedules.");
  const now = Date.now();
  const id = crypto.randomUUID();
  await env.DB.prepare(
    `INSERT INTO ride_schedules (id, company_id, client_id, label, month_days, week_days, pickup_time, pickup, dropoff, stops_json, passengers, flight, notes,
      fare_cents, driver_user_id, start_date, end_date, lookahead_days, active, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(id, user.companyId, f.client_id, f.label, f.month_days, f.week_days, f.pickup_time, f.pickup, f.dropoff, f.stops_json, f.passengers, f.flight, f.notes,
    f.fare_cents, driver.driverId, f.start_date, f.end_date, f.lookahead_days, f.active, now, now).run();
  const row = await ownedSchedule(env, user.companyId, id);
  const today = todayInZone();
  return json({ ok: true, schedule: row ? scheduleJson(row, /* @__PURE__ */ new Set(), today) : null }, 201);
}
__name(createSchedule, "createSchedule");
async function updateSchedule(request, env, id) {
  const user = await scheduleOwner(request, env, true);
  if (isResponse(user)) return user;
  const existing = await ownedSchedule(env, user.companyId, id);
  if (!existing) return fail(404, "Schedule not found.");
  const body = await readJson(request);
  if (isResponse(body)) return body;
  const parsed = readSchedule(body, scheduleJson(existing));
  if (!parsed.fields) return fail(400, parsed.error);
  const f = parsed.fields;
  if (!await ownedClient(env, user.companyId, f.client_id)) return fail(404, "Client not found.");
  let driverId = f.driver_user_id;
  if (body.driverUserId !== void 0 || f.driver_user_id !== existing.driver_user_id) {
    const driver = await scheduleDriverFor(env, user, f.driver_user_id);
    if (driver.error) return driver.error;
    driverId = driver.driverId;
  }
  const now = Date.now();
  await env.DB.prepare(
    `UPDATE ride_schedules SET client_id = ?, label = ?, month_days = ?, week_days = ?, pickup_time = ?, pickup = ?, dropoff = ?, stops_json = ?, passengers = ?,
      flight = ?, notes = ?, fare_cents = ?, driver_user_id = ?, start_date = ?, end_date = ?, lookahead_days = ?, active = ?, updated_at = ?
     WHERE company_id = ? AND id = ?`
  ).bind(f.client_id, f.label, f.month_days, f.week_days, f.pickup_time, f.pickup, f.dropoff, f.stops_json, f.passengers, f.flight, f.notes, f.fare_cents,
    driverId, f.start_date, f.end_date, f.lookahead_days, f.active, now, user.companyId, id).run();
  const row = await ownedSchedule(env, user.companyId, id);
  const today = todayInZone();
  const handled = await handledDates(env, user.companyId, today, addDays(today, MAX_LOOKAHEAD_DAYS));
  return json({ ok: true, schedule: row ? scheduleJson(row, handled.get(id) || /* @__PURE__ */ new Set(), today) : null });
}
__name(updateSchedule, "updateSchedule");
async function deleteSchedule(request, env, id) {
  const user = await scheduleOwner(request, env, true);
  if (isResponse(user)) return user;
  const existing = await ownedSchedule(env, user.companyId, id);
  if (!existing) return fail(404, "Schedule not found.");
  // Rides already confirmed from this schedule stay on the books; only the schedule and its date log go.
  await env.DB.batch([
    env.DB.prepare("DELETE FROM ride_schedule_occurrences WHERE company_id = ? AND schedule_id = ?").bind(user.companyId, id),
    env.DB.prepare("DELETE FROM ride_schedules WHERE company_id = ? AND id = ?").bind(user.companyId, id)
  ]);
  return json({ ok: true });
}
__name(deleteSchedule, "deleteSchedule");
// Shared checks for confirm / skip: the date must be a real occurrence of an active schedule, not long past.
async function occurrenceTarget(env, user, id, occursOn) {
  const row = await ownedSchedule(env, user.companyId, id);
  if (!row) return { error: fail(404, "Schedule not found.") };
  if (row.active !== 1) return { error: fail(409, "This schedule is paused. Resume it first.") };
  const hit = matchDate(scheduleShape(row), occursOn);
  if (!hit) return { error: fail(400, "That date is not on this schedule.") };
  const today = todayInZone();
  if (occursOn < addDays(today, -7)) return { error: fail(409, "That date has passed. Add the ride from + New if it happened.") };
  if (occursOn > addDays(today, MAX_LOOKAHEAD_DAYS)) return { error: fail(409, `You can confirm dates up to ${MAX_LOOKAHEAD_DAYS} days ahead.`) };
  const done = await env.DB.prepare("SELECT status, ride_id FROM ride_schedule_occurrences WHERE schedule_id = ? AND occurs_on = ?").bind(id, occursOn).first();
  if (done) return { error: json({ ok: false, error: done.status === "skipped" ? "That date was skipped. Undo the skip first." : "That date is already confirmed.", status: done.status, rideId: done.ride_id || null }, 409) };
  return { row, hit };
}
__name(occurrenceTarget, "occurrenceTarget");
function isConstraintError(error) {
  const text = error instanceof Error ? error.message + " " + String(error.cause || "") : String(error);
  return /UNIQUE|PRIMARY KEY|constraint/i.test(text);
}
__name(isConstraintError, "isConstraintError");
async function confirmOccurrence(request, env, id, occursOn) {
  const user = await scheduleOwner(request, env, true);
  if (isResponse(user)) return user;
  const trial = await companyTrial(env, user.companyId);
  if (trial && !trial.open) return trialBlocked();
  const body = await readJson(request);
  if (isResponse(body)) return body;
  const target = await occurrenceTarget(env, user, id, occursOn);
  if (target.error) return target.error;
  const s = target.row;
  const defaultFare = s.fare_cents === null || s.fare_cents === void 0 ? void 0 : (s.fare_cents / 100).toFixed(2);
  if (body.fare === void 0 && defaultFare === void 0) return fail(400, "This schedule has no default fare. Use Edit to enter the fare.");
  const parsed = rideFields({
    clientId: s.client_id,
    date: body.date ?? occursOn,
    time: body.time ?? s.pickup_time,
    pickup: body.pickup ?? s.pickup,
    dropoff: body.dropoff ?? s.dropoff,
    passengers: body.passengers ?? s.passengers,
    flight: body.flight ?? s.flight,
    fare: body.fare ?? defaultFare,
    notes: body.notes ?? s.notes,
    stops: body.stops === void 0 ? parseStoredStops(s.stops_json) : body.stops
  });
  if (!parsed.fields) return fail(400, parsed.error);
  const f = parsed.fields;
  if (!await ownedClient(env, user.companyId, f.client_id)) return fail(404, "Client not found.");
  let driverId = null;
  if (user.accountKind === "individual") driverId = user.userId;
  else if (body.driverUserId !== void 0) {
    const driver = await scheduleDriverFor(env, user, body.driverUserId === null || body.driverUserId === "" ? null : str(body.driverUserId, 36), { gate: true });
    if (driver.error) return driver.error;
    driverId = driver.driverId;
  } else if (s.driver_user_id && await activeDriver(env, user.companyId, s.driver_user_id)) {
    const blocked = await driverAssignBlock(env, user.companyId, s.driver_user_id);
    if (blocked) return fail(409, blocked);
    driverId = s.driver_user_id;
  }
  let pick = null;
  if (!driverId && user.accountKind === "fleet" && body.driverUserId === void 0) {
    // No driver on the schedule: use the client's preferred driver, or the next available one.
    pick = await pickDriver(env, user, f.client_id, [f.pickup_date], { fallback: true });
    driverId = pick.driverId;
  }
  const now = Date.now();
  const rideId = crypto.randomUUID();
  try {
    // One transaction: the occurrence row (primary key schedule_id + occurs_on) goes first, so a second
    // Confirm for the same date fails the whole batch and no second ride is written.
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO ride_schedule_occurrences (schedule_id, company_id, occurs_on, status, ride_id, created_at, updated_at) VALUES (?, ?, ?, 'confirmed', ?, ?, ?)"
      ).bind(id, user.companyId, occursOn, rideId, now, now),
      env.DB.prepare(
        `INSERT INTO rides (id, company_id, client_id, driver_user_id, pickup_date, pickup_time, pickup, dropoff, passengers, flight, fare_cents, notes, status, payment, created_at, updated_at, source, stops_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'scheduled', 'unpaid', ?, ?, 'schedule', ?)`
      ).bind(rideId, user.companyId, f.client_id, driverId, f.pickup_date, f.pickup_time, f.pickup, f.dropoff, f.passengers, f.flight, f.fare_cents, f.notes, now, now, f.stops_json)
    ]);
  } catch (error) {
    if (isConstraintError(error)) return fail(409, "That date is already confirmed or skipped.");
    throw error;
  }
  await autoRestoreClient(env, user.companyId, f.client_id, rideId, user.userId, "schedule");
  queueRideAlert(request, env, user, rideId, driverId, "assigned");
  const ride = await ownedRide(env, user, rideId);
  return json({ ok: true, occursOn, ride: ride ? rideJson(ride, user.role) : null, ...driverNote(pick) }, 201);
}
__name(confirmOccurrence, "confirmOccurrence");
async function skipOccurrence(request, env, id, occursOn) {
  const user = await scheduleOwner(request, env, true);
  if (isResponse(user)) return user;
  const target = await occurrenceTarget(env, user, id, occursOn);
  if (target.error) return target.error;
  const now = Date.now();
  try {
    await env.DB.prepare(
      "INSERT INTO ride_schedule_occurrences (schedule_id, company_id, occurs_on, status, ride_id, created_at, updated_at) VALUES (?, ?, ?, 'skipped', NULL, ?, ?)"
    ).bind(id, user.companyId, occursOn, now, now).run();
  } catch (error) {
    if (isConstraintError(error)) return fail(409, "That date is already confirmed or skipped.");
    throw error;
  }
  return json({ ok: true, occursOn, status: "skipped" });
}
__name(skipOccurrence, "skipOccurrence");
async function unskipOccurrence(request, env, id, occursOn) {
  const user = await scheduleOwner(request, env, true);
  if (isResponse(user)) return user;
  const row = await ownedSchedule(env, user.companyId, id);
  if (!row) return fail(404, "Schedule not found.");
  const done = await env.DB.prepare("SELECT status FROM ride_schedule_occurrences WHERE company_id = ? AND schedule_id = ? AND occurs_on = ?").bind(user.companyId, id, occursOn).first();
  if (!done) return fail(404, "That date was not skipped.");
  if (done.status !== "skipped") return fail(409, "A confirmed date stays. Cancel the ride instead.");
  await env.DB.prepare("DELETE FROM ride_schedule_occurrences WHERE company_id = ? AND schedule_id = ? AND occurs_on = ? AND status = 'skipped'").bind(user.companyId, id, occursOn).run();
  return json({ ok: true, occursOn });
}
__name(unskipOccurrence, "unskipOccurrence");
// In-app ride map (Dec 10, 2026). Same-origin image for the owner and the assigned driver only.
// Google Static Maps is called server-side with GOOGLE_MAPS_SERVER_KEY; the key never reaches the browser and is never logged.
var MAP_USER_LIMIT = 60; // uncached Google fetches per user per 15 minutes
var MAP_USER_WINDOW_MS = 15 * 60 * 1e3;
var MAP_CACHE_SECONDS = 10 * 60;
function mapsStaticBase(env) {
  // MAPS_STATIC_BASE is for local tests only (an http://127.0.0.1 mock); never set it in prod.
  const b = (env && env.MAPS_STATIC_BASE) || "";
  return /^http:\/\/127\.0\.0\.1:\d+$/.test(b) ? b : "https://maps.googleapis.com";
}
__name(mapsStaticBase, "mapsStaticBase");
function mapUnavailable(upstreamStatus) {
  return json({ ok: false, code: "maps_static_unavailable", upstreamStatus }, 502, { "cache-control": "no-store" });
}
__name(mapUnavailable, "mapUnavailable");
async function getRideMap(request, env, id) {
  const user = await authed(request, env, false);
  if (isResponse(user)) return user;
  if (user.role !== "owner" && user.role !== "driver") return fail(404, "Ride not found.");
  const ride = await ownedRide(env, user, id); // drivers only match rides assigned to them
  if (!ride) return fail(404, "Ride not found.");
  const points = tripPoints(ride.pickup, parseStoredStops(ride.stops_json), ride.dropoff);
  if (!points.length) return mapUnavailable(0);
  let driverFix = null;
  if (user.role === "owner" && ride.driver_user_id) {
    const row = await env.DB.prepare(
      "SELECT sharing, lat, lng, fix_at FROM driver_locations WHERE company_id = ? AND ride_id = ? AND user_id = ?"
    ).bind(user.companyId, ride.id, ride.driver_user_id).first();
    driverFix = freshDriverFix(row, Date.now());
  }
  const query = staticMapQuery(points, driverFix);
  const cacheKey = new Request("https://ride-map-cache.nudgedispatch.invalid/v1/" + await sha256Hex(mapCacheId(points, driverFix)));
  const cache = typeof caches !== "undefined" ? caches.default : null;
  const imageHeaders = (extra) => ({ "content-type": "image/png", "cache-control": "private, max-age=300", "x-content-type-options": "nosniff", ...extra });
  if (cache) {
    try {
      const hit = await cache.match(cacheKey);
      if (hit) return new Response(hit.body, { status: 200, headers: imageHeaders({ "x-map-cache": "hit" }) });
    } catch {
    }
  }
  if (!env.GOOGLE_MAPS_SERVER_KEY) {
    console.log(JSON.stringify({ level: "warn", msg: "ride-map", upstreamStatus: 0, reason: "no_key" }));
    return mapUnavailable(0);
  }
  if (!await limitHit(env, "ridemap:" + user.userId, MAP_USER_LIMIT, MAP_USER_WINDOW_MS)) {
    return json({ ok: false, code: "maps_static_unavailable", upstreamStatus: 0, reason: "rate_limited" }, 429, { "cache-control": "no-store" });
  }
  let upstreamStatus = 0;
  try {
    const upstream = await fetch(mapsStaticBase(env) + "/maps/api/staticmap?" + query + "&key=" + encodeURIComponent(env.GOOGLE_MAPS_SERVER_KEY), { signal: AbortSignal.timeout(6e3) });
    upstreamStatus = upstream.status;
    const type = upstream.headers.get("content-type") || "";
    if (!isImageResponse(upstream.status, type)) {
      console.log(JSON.stringify({ level: "warn", msg: "ride-map", upstreamStatus, contentType: type.split(";")[0].slice(0, 40) }));
      return mapUnavailable(upstreamStatus);
    }
    const bytes = await upstream.arrayBuffer();
    if (cache) {
      try {
        await cache.put(cacheKey, new Response(bytes, { headers: { "content-type": "image/png", "cache-control": "max-age=" + MAP_CACHE_SECONDS } }));
      } catch {
      }
    }
    console.log(JSON.stringify({ level: "info", msg: "ride-map", upstreamStatus }));
    return new Response(bytes, { status: 200, headers: imageHeaders({ "x-map-cache": "miss" }) });
  } catch (error) {
    console.log(JSON.stringify({ level: "warn", msg: "ride-map", upstreamStatus, reason: error instanceof Error ? error.name : "Error" }));
    return mapUnavailable(upstreamStatus);
  }
}
__name(getRideMap, "getRideMap");

async function getRide(request, env, id) {
  const user = await authed(request, env, false);
  if (isResponse(user)) return user;
  const row = await ownedRide(env, user, id);
  if (!row) return fail(404, "Ride not found.");
  const invoice = await env.DB.prepare("SELECT id, number FROM invoices WHERE company_id = ? AND ride_id = ?").bind(user.companyId, id).first();
  if (user.role === "owner") await RR.attach(env, user.companyId, [row]);
  return json({ ok: true, ride: rideJson(row, user.role), invoice: invoice || null });
}
__name(getRide, "getRide");
// Another live ride for this driver on the same date within the double-book window? Returns a 409 response, or null.
async function driverClash(env, companyId, driverId, date, time, excludeId) {
  const rows = await env.DB.prepare(
    `SELECT r.id, r.pickup_time, c.name AS client_name FROM rides r JOIN clients c ON c.id = r.client_id AND c.company_id = r.company_id
     WHERE r.company_id = ? AND r.driver_user_id = ? AND r.pickup_date = ? AND r.status = 'scheduled' AND COALESCE(r.approval, '') NOT IN ('requested', 'declined')`
  ).bind(companyId, driverId, date).all();
  const hit = findDriverOverlap(rows.results || [], time, excludeId);
  if (!hit) return null;
  const who = await env.DB.prepare("SELECT name FROM drivers WHERE company_id = ? AND user_id = ?").bind(companyId, driverId).first();
  return json({ ok: false, conflict: true, error: conflictMessage(who && who.name ? firstNameOf(who.name) : "", hit), conflictRideId: hit.id, conflictTime: hit.pickup_time }, 409);
}
__name(driverClash, "driverClash");
async function updateRide(request, env, id) {
  const user = await authed(request, env, true);
  if (isResponse(user)) return user;
  const denied = ownerOnly(user);
  if (denied) return denied;
  const existing = await ownedRide(env, user, id);
  if (!existing) return fail(404, "Ride not found.");
  if (existing.approval === "requested" || existing.approval === "declined") return fail(409, "Approve this request before editing it.");
  const body = await readJson(request);
  if (isResponse(body)) return body;
  const payment = body.payment === void 0 ? existing.payment : str(body.payment, 20);
  if (payment !== "unpaid" && payment !== "invoiced" && payment !== "paid") return fail(400, "Payment must be unpaid, invoiced, or paid.");
  const parsed = rideFields({
    clientId: body.clientId ?? existing.client_id,
    date: body.date ?? existing.pickup_date,
    time: body.time ?? existing.pickup_time,
    pickup: body.pickup ?? existing.pickup,
    dropoff: body.dropoff ?? existing.dropoff,
    passengers: body.passengers ?? existing.passengers,
    flight: body.flight ?? existing.flight,
    fare: body.fare === void 0 ? (existing.fare_cents / 100).toFixed(2) : body.fare,
    notes: body.notes ?? existing.notes,
    stops: body.stops === void 0 ? parseStoredStops(existing.stops_json) : body.stops,
    bags: body.bags === void 0 ? existing.luggage : body.bags,
    source: body.source === void 0 ? existing.source : body.source
  });
  if (!parsed.fields) return fail(400, parsed.error);
  const extras = readLifecycleExtras(body);
  if (extras.error) return fail(400, extras.error);
  const tipChanges = extras.tip !== void 0 && extras.tip !== (Number(existing.tip_cents) || 0);
  const notesChange = extras.notes !== void 0 && extras.notes !== (existing.driver_notes || "");
  if ((tipChanges || notesChange) && !await hasRideLifecycleCols(env)) return fail(409, NEEDS_DB_UPDATE);
  if (tipChanges) {
    // The invoice copies fare + tip when it is created and PayPal reads that amount, so a tip can't change after that.
    const billed = await env.DB.prepare("SELECT id FROM invoices WHERE company_id = ? AND ride_id = ?").bind(user.companyId, id).first();
    if (billed) return fail(409, "This ride already has an invoice, so the tip can't change. The tip was included when the invoice was created.");
  }
  const client = await ownedClient(env, user.companyId, parsed.fields.client_id);
  if (!client) return fail(404, "Client not found.");
  if (body.driverUserId !== void 0 && body.driverUserId !== existing.driver_user_id && body.driverUserId && user.accountKind === "fleet") {
    // Driver-documents gate, checked before anything on the ride is written.
    const blocked = await driverAssignBlock(env, user.companyId, str(body.driverUserId, 36));
    if (blocked) return fail(409, blocked);
  }
  // Double-booking warning (Dec 9, 2026): assigning a driver who has another live ride within two hours that day.
  // The owner can still go ahead: the app re-sends with force: true after they confirm.
  if (user.accountKind === "fleet" && body.force !== true) {
    const nextDriver = body.driverUserId === void 0 ? existing.driver_user_id : (body.driverUserId || null);
    const changed = body.driverUserId !== void 0 && nextDriver !== existing.driver_user_id;
    const moved = nextDriver && (parsed.fields.pickup_date !== existing.pickup_date || parsed.fields.pickup_time !== existing.pickup_time);
    if (nextDriver && (changed || moved) && existing.status === "scheduled") {
      const clash = await driverClash(env, user.companyId, nextDriver, parsed.fields.pickup_date, parsed.fields.pickup_time, id);
      if (clash) return clash;
    }
  }
  const now = Date.now();
  const f = parsed.fields;
  await env.DB.prepare(
    `UPDATE rides SET client_id = ?, pickup_date = ?, pickup_time = ?, pickup = ?, dropoff = ?, passengers = ?, flight = ?,
      fare_cents = ?, notes = ?, payment = ?, stops_json = ?, luggage = ?, source = ?, updated_at = ? WHERE company_id = ? AND id = ?`
  ).bind(f.client_id, f.pickup_date, f.pickup_time, f.pickup, f.dropoff, f.passengers, f.flight, f.fare_cents, f.notes, payment, f.stops_json, f.luggage, body.source === void 0 ? existing.source : f.source, now, user.companyId, id).run();
  if (tipChanges) await env.DB.prepare("UPDATE rides SET tip_cents = ? WHERE company_id = ? AND id = ?").bind(extras.tip, user.companyId, id).run();
  if (notesChange) await env.DB.prepare("UPDATE rides SET driver_notes = ? WHERE company_id = ? AND id = ?").bind(extras.notes, user.companyId, id).run();
  if (body.driverUserId !== void 0 && body.driverUserId !== existing.driver_user_id) {
    if (user.accountKind !== "fleet") return fail(403, "An individual account cannot assign drivers.");
    const driverId = body.driverUserId === null || body.driverUserId === "" ? null : str(body.driverUserId, 36);
    if (driverId) {
      const member = await env.DB.prepare(
        `SELECT m.role FROM memberships m
         LEFT JOIN drivers d ON d.user_id = m.user_id AND d.company_id = m.company_id
         WHERE m.company_id = ? AND m.user_id = ? AND d.deleted_at IS NULL`
      ).bind(user.companyId, driverId).first();
      if (!member) return fail(404, "That driver is not in this company.");
    }
    await env.DB.prepare("UPDATE rides SET driver_user_id = ?, updated_at = ? WHERE company_id = ? AND id = ?").bind(driverId, now, user.companyId, id).run();
    // Alerts go out after the response (ctx.waitUntil); a failed push never fails the assignment.
    if (driverId) queueRideAlert(request, env, user, id, driverId, "assigned");
    if (existing.driver_user_id) queueRideAlert(request, env, user, id, existing.driver_user_id, "unassigned");
  }
  const row = await ownedRide(env, user, id);
  return json({ ok: true, ride: row ? rideJson(row, user.role) : null });
}
__name(updateRide, "updateRide");
async function setRideStatus(request, env, id, status) {
  const user = await authed(request, env, true);
  if (isResponse(user)) return user;
  const existing = await ownedRide(env, user, id);
  if (!existing) return fail(404, "Ride not found.");
  if (existing.approval === "requested") return fail(409, "Decline this request instead of cancelling.");
  if (existing.approval === "declined") return fail(409, "A declined request stays on the books.");
  if (existing.status === "completed") return fail(409, "A completed ride stays on the books. Change the payment status if you need to.");
  const now = Date.now();
  await env.DB.prepare("UPDATE rides SET status = ?, updated_at = ? WHERE company_id = ? AND id = ?").bind(status, now, user.companyId, id).run();
  await afterLegChange(env, user.companyId, existing);
  if (status === "cancelled" && existing.status !== "cancelled") await snapshotRide(env, user, id, "cancelled");
  if (status === "cancelled" && existing.status !== "cancelled") await CB_EXTRAS.cbLedger(env, id, user.companyId, "void");
  if (status === "cancelled" && existing.status !== "cancelled" && existing.driver_user_id) queueRideAlert(request, env, user, id, existing.driver_user_id, "cancelled");
  const row = await ownedRide(env, user, id);
  return json({ ok: true, ride: row ? rideJson(row, user.role) : null });
}
__name(setRideStatus, "setRideStatus");
async function postProgress(request, env, id, forced) {
  const user = await authed(request, env, true);
  if (isResponse(user)) return user;
  const existing = await ownedRide(env, user, id);
  if (!existing) return fail(404, "Ride not found.");
  const body = forced ? { step: forced, from: existing.progress || "" } : await readJson(request);
  if (isResponse(body)) return body;
  const step = typeof body.step === "string" ? body.step : "";
  const from = typeof body.from === "string" ? body.from : "";
  const undo = body.undo === true;
  if (!isProgressStep(step) || !isProgressStep(from) || !step) return fail(400, "Choose the next ride step.");
  return applyProgress(env, user, existing, step, from, undo);
}
__name(postProgress, "postProgress");
async function applyProgress(env, user, existing, step, from, undo) {
  const companyId = user.companyId;
  if (existing.approval === "requested" || existing.approval === "declined") return fail(409, "Approve this request before moving the ride forward.");
  if (existing.status === "cancelled") return fail(409, "A cancelled ride cannot move forward.");
  const current = isProgressStep(existing.progress) ? existing.progress : "";
  if (!undo && current === step) {
    const same = await ownedRide(env, user, existing.id);
    return json({ ok: true, ride: same ? rideJson(same, user.role) : null });
  }
  const cols = await hasRideLifecycleCols(env);
  const steps = stepsForRide(existing, cols);
  const currentIndex = steps.indexOf(current);
  const stepIndex2 = steps.indexOf(step);
  if (stepIndex2 < 0 || currentIndex < 0) return fail(409, "That step is out of order. Refresh the ride and try the next one.");
  if (!undo) {
    if (from !== current || stepIndex2 !== currentIndex + 1) return fail(409, "That step is out of order. Refresh the ride and try the next one.");
  } else if (from !== current || stepIndex2 !== currentIndex - 1) {
    return fail(409, "Undo goes back one step.");
  }
  if (undo && current === "Completed") {
    const invoice = await env.DB.prepare("SELECT id FROM invoices WHERE company_id = ? AND ride_id = ?").bind(companyId, existing.id).first();
    if (invoice) return fail(409, "This ride already has an invoice, so the drop-off time stays.");
  }
  const now = Date.now();
  const stamp = /* @__PURE__ */ __name((name) => step === name ? now : null, "stamp");
  // Extra round-trip steps keep their times in stage_times_json (older rides and one-way rides never have this).
  const times = parseStageTimes(existing.stage_times_json);
  let timesSql = "";
  const timesBind = [];
  if (cols) {
    if (!undo && STAGE_ONLY.includes(step)) times[step] = now;
    if (undo && STAGE_ONLY.includes(current)) delete times[current];
    timesSql = ", stage_times_json = ?";
    timesBind.push(Object.keys(times).length ? JSON.stringify(times) : null);
  }
  let result;
  if (!undo) {
    result = await env.DB.prepare(
      `UPDATE rides SET progress = ?, status = ?, en_route_at = COALESCE(en_route_at, ?), arrived_at = COALESCE(arrived_at, ?), picked_up_at = COALESCE(picked_up_at, ?),
        completed_at = COALESCE(completed_at, ?), updated_at = ?${timesSql}
       WHERE company_id = ? AND id = ? AND progress = ? AND status != 'cancelled'`
    ).bind(
      step,
      step === "Completed" ? "completed" : "scheduled",
      stamp("En route"),
      stamp("Arrived"),
      stamp("Picked up"),
      stamp("Completed"),
      now,
      ...timesBind,
      companyId,
      existing.id,
      current
    ).run();
  } else {
    result = await env.DB.prepare(
      `UPDATE rides SET progress = ?, status = 'scheduled',
        en_route_at = CASE WHEN ? = 'En route' THEN NULL ELSE en_route_at END,
        arrived_at = CASE WHEN ? = 'Arrived' THEN NULL ELSE arrived_at END,
        picked_up_at = CASE WHEN ? = 'Picked up' THEN NULL ELSE picked_up_at END,
        completed_at = CASE WHEN ? = 'Completed' THEN NULL ELSE completed_at END,
        updated_at = ?${timesSql}
       WHERE company_id = ? AND id = ? AND progress = ?`
    ).bind(step, current, current, current, current, now, ...timesBind, companyId, existing.id, current).run();
  }
  if (!result.meta.changes) {
    const raced = await ownedRide(env, user, existing.id);
    if (raced && !undo && raced.progress === step) return json({ ok: true, ride: rideJson(raced, user.role) });
    return fail(409, "That step is out of order. Refresh the ride and try the next one.");
  }
  // Trip report: Picked up logs the pickup (and pre-entered stops), Dropped off logs the drop-off,
  // undo appends a correction. Never fails the step.
  await logProgress(env, user, existing, step, undo);
  // Trip report (migration 0025): driving time starts at En route / Picked up; Completed writes the trip record.
  await recordRideStep(env, user, existing, step, undo);
  // Concierge commission ledger: earned when a concierge ride completes, void if that is undone. Never fails the step.
  if (!undo && step === "Completed") await CB_EXTRAS.cbLedger(env, existing.id, companyId, "earn");
  if (undo && current === "Completed") await CB_EXTRAS.cbLedger(env, existing.id, companyId, "void");
  const row = await ownedRide(env, user, existing.id);
  if (!undo && step === "Arrived" && row) {
    try {
      await maybeSendArrivedText(env, user, row);
    } catch (error) {
      console.log(JSON.stringify({ level: "warn", msg: "arrived text", name: error instanceof Error ? error.name : "Error" }));
    }
  }
  if (!undo && step === "Completed") {
    // Counts the ride toward the free trial; the 15th completed ride converts a self-serve trial to Solo.
    try {
      await companyTrial(env, companyId);
    } catch (error) {
      console.log(JSON.stringify({ level: "warn", msg: "trial check", name: error instanceof Error ? error.name : "Error" }));
    }
  }
  await afterLegChange(env, companyId, existing);
  const fresh = !undo && step === "Arrived" ? await ownedRide(env, user, existing.id) : row;
  return json({ ok: true, ride: fresh ? rideJson(fresh, user.role) : null });
}
__name(applyProgress, "applyProgress");
async function maybeSendArrivedText(env, user, ride) {
  const company = await billingRow(env, user.companyId);
  if (!company || !smsOn(company) || !smsAllowed(planOf(company)) || !payingNow(company)) return;
  if (textingProblem(env)) return;
  const already = await env.DB.prepare("SELECT id FROM sms_messages WHERE ride_id = ? AND kind = 'arrived' AND status = 'sent'").bind(ride.id).first();
  if (already) return;
  const to = usCanadaE164(ride.client_phone || "");
  const now = Date.now();
  const msgId = crypto.randomUUID();
  const last4 = to ? to.slice(-4) : null;
  const blocked = recipientProblem(env, to);
  if (blocked) {
    await env.DB.prepare("INSERT INTO sms_messages (id, company_id, ride_id, user_id, kind, to_last4, status, reason, created_at) VALUES (?, ?, ?, ?, 'arrived', ?, 'blocked', ?, ?)")
      .bind(msgId, company.id, ride.id, user.userId, last4, blocked, now).run();
    return;
  }
  const settings = await env.DB.prepare("SELECT business_name FROM invoice_settings WHERE company_id = ?").bind(company.id).first();
  const message = arrivedMessage({
    companyName: (settings && settings.business_name) || company.name,
    driverName: ride.assigned_driver_name || "",
    vehicle: ride.assigned_driver_vehicle || ride.vehicle_name || "",
    plate: ride.assigned_driver_plate || "",
    meetingPoint: meetingPointForArrived(parseStoredAirport(ride.airport_json))
  });
  const sent = await sendBlandSms(env, to, message, "nudge-" + ride.id + "-arrived");
  if (!sent.ok) {
    await env.DB.prepare("INSERT INTO sms_messages (id, company_id, ride_id, user_id, kind, to_last4, status, reason, created_at) VALUES (?, ?, ?, ?, 'arrived', ?, 'failed', ?, ?)")
      .bind(msgId, company.id, ride.id, user.userId, last4, sent.reason, now).run();
    return;
  }
  try {
    await env.DB.prepare("INSERT INTO sms_messages (id, company_id, ride_id, user_id, kind, to_last4, status, provider_message_id, created_at) VALUES (?, ?, ?, ?, 'arrived', ?, 'sent', ?, ?)")
      .bind(msgId, company.id, ride.id, user.userId, last4, sent.messageId || null, now).run();
  } catch (error) {
    if (error instanceof Error && /UNIQUE/i.test(error.message)) return;
    throw error;
  }
  if (company.stripe_customer_id && !stripeKeyProblem(env)) {
    try {
      await reportSmsUsage(env, company.stripe_customer_id, msgId, 1);
      await env.DB.prepare("UPDATE sms_messages SET meter_reported_at = ? WHERE id = ?").bind(Date.now(), msgId).run();
    } catch (error) {
      console.log(JSON.stringify({ level: "warn", msg: "sms meter", name: error instanceof Error ? error.name : "Error" }));
    }
  }
}
__name(maybeSendArrivedText, "maybeSendArrivedText");
function invoiceText(settings, ride, number, issuedOn, addons = []) {
  const contact = [settings.address, settings.phone, settings.email, settings.website].filter(Boolean).join(" | ");
  const trip = [
    `Date / time: ${longDate(ride.pickup_date)}, ${time12(ride.pickup_time)}`,
    `Pickup: ${ride.pickup}`,
    ...stopLines(parseStoredStops(ride.stops_json)),
    `Drop-off: ${ride.dropoff}`
  ];
  if (ride.trip_type === "round-trip" && ride.leg) trip.unshift(`Round trip leg ${ride.leg} of 2`);
  else if (ride.trip_type === "round-trip") trip.unshift("Round trip");
  if (ride.flight) trip.push(`Flight: ${ride.flight}`);
  trip.push(`Passengers: ${ride.passengers}`);
  if (ride.return_date) trip.push(`Return: ${longDate(ride.return_date)}${ride.return_time ? ", " + time12(ride.return_time) : ""}`);
  const clock = rideSchedule({
    pickupDate: ride.pickup_date,
    pickupTime: ride.pickup_time,
    pickup: ride.pickup,
    dropoff: ride.dropoff,
    progress: ride.progress || "",
    status: ride.status,
    enRouteAt: ride.en_route_at,
    arrivedAt: ride.arrived_at,
    pickedUpAt: ride.picked_up_at,
    completedAt: ride.completed_at,
    round: stageRound(ride),
    stageTimes: parseStageTimes(ride.stage_times_json)
  });
  if (clock.enRouteLabel) trip.push(`On my way: ${clock.enRouteLabel} ET`);
  if (clock.arrivedLabel) trip.push(`Driver arrived: ${clock.arrivedLabel} ET`);
  if (clock.pickedUpLabel) trip.push(`Picked up: ${clock.pickedUpLabel} ET`);
  if (clock.droppedOffLabel) trip.push(`Dropped off: ${clock.droppedOffLabel} ET`);
  if (clock.toPickupMinutes !== null) trip.push(`On my way to pickup: ${clock.toPickupMinutes} min`);
  if (clock.waitingMinutes !== null) trip.push(`Waiting: ${clock.waitingMinutes} min`);
  if (clock.tripMinutes !== null) trip.push(`Trip: ${clock.tripMinutes} min`);
  if (clock.round) {
    if (clock.returnEnRouteLabel) trip.push(`Return, on my way: ${clock.returnEnRouteLabel} ET`);
    if (clock.returnArrivedLabel) trip.push(`Return, driver arrived: ${clock.returnArrivedLabel} ET`);
    if (clock.returnPickedUpLabel) trip.push(`Return, picked up: ${clock.returnPickedUpLabel} ET`);
    if (clock.returnDroppedOffLabel) trip.push(`Return, dropped off: ${clock.returnDroppedOffLabel} ET`);
    if (clock.returnTripMinutes !== null) trip.push(`Return trip: ${clock.returnTripMinutes} min`);
  }
  const tipCents = Number(ride.tip_cents) || 0;
  const addonCents = addonTotalCents(addons);
  const totalCents = ride.fare_cents + tipCents + addonCents;
  const payWith = payLines(payOptions(parseStoredPaymentMethods(settings.payment_methods_json), totalCents, number));
  const howToPay = payWith.length
    ? ["Pay with", ...payWith, ...(settings.payment_instructions ? ["", "Payment note", settings.payment_instructions] : [])]
    : ["How to pay", settings.payment_instructions || "Pay the operator directly. This invoice is not sent for you."];
  return [
    "INVOICE",
    settings.business_name,
    contact,
    "",
    `Invoice #: ${number}`,
    `Issued: ${longDate(issuedOn)}`,
    "Due: on receipt",
    `Amount due: ${money(totalCents)}`,
    "",
    "Bill to",
    ride.client_name,
    "",
    "Trip",
    ...trip,
    "",
    `1. Car service    ${money(ride.fare_cents)}`,
    ...tipCents > 0 ? [`2. Tip    ${money(tipCents)}`] : [],
    ...addonTextLines(addons, tipCents > 0 ? 3 : 2, money),
    "",
    ...howToPay,
    "",
    "Terms",
    settings.terms || "Due on receipt.",
    settings.gratuity_note || "Price does not include gratuity.",
    "",
    `Thank you for riding with ${settings.business_name.replace(/\.+$/, "")}.`,
    "Nothing was sent automatically. Copy, print, or download this invoice and send it yourself."
  ].join("\n");
}
__name(invoiceText, "invoiceText");

// ---- Booking page brand ("Match your website") ----
// Gating (Jesse, Nov 19, 2026): free trial uses standard stock. Owners on a paid plan edit their own brand;
// a platform admin (assisted setup) can set one for any company, and an admin-set brand renders on any plan.
async function companyPaid(env, companyId) {
  const row = await env.DB.prepare(`SELECT ${await trialCols(env)} FROM companies c WHERE c.id = ?`).bind(companyId).first();
  if (!row) return false;
  return trialState(row, 0).plan === "active";
}
__name(companyPaid, "companyPaid");
// The brand a public page should render for this company row (needs id + brand_json), or null.
async function renderedBrand(env, company) {
  if (!company) return null;
  const brand = parseBrand(company.brand_json);
  if (!brand) return null;
  if (brand.source !== "owner") return brand;
  return brandRenders(brand, await companyPaid(env, company.id)) ? brand : null;
}
__name(renderedBrand, "renderedBrand");
async function brandActor(request, env, companyId, mutate) {
  if (companyId) {
    const user = await platformUser(request, env, mutate);
    if (isResponse(user)) return user;
    const row = await env.DB.prepare("SELECT id, name, booking_slug FROM companies WHERE id = ?").bind(companyId).first();
    if (!row) return fail(404, "No company with that id.");
    return { user, companyId, admin: true, company: row };
  }
  const user = await authed(request, env, mutate);
  if (isResponse(user)) return user;
  const denied = ownerOnly(user);
  if (denied) return denied;
  const row = await env.DB.prepare("SELECT id, name, booking_slug FROM companies WHERE id = ?").bind(user.companyId).first();
  return { user, companyId: user.companyId, admin: false, company: row || { id: user.companyId } };
}
__name(brandActor, "brandActor");
// Body: { mode: "simple", simple: { base, primary, accent, background, text }, pair } or
//       { mode: "advanced", base, colors: {9 keys}, pair }
function brandFromBody(body) {
  const pair = typeof body.pair === "string" ? body.pair : "standard";
  if (body.mode === "advanced") {
    const fp = FONT_PAIRS.find((p) => p.id === pair) || FONT_PAIRS[0];
    const fonts = {};
    if (fp.heading) fonts.heading = fp.heading;
    if (fp.body) fonts.body = fp.body;
    return parseBrand({ v: 1, base: body.base === "dark" ? "dark" : "light", colors: body.colors || {}, fonts });
  }
  return parseBrand(deriveBrand(body.simple || {}, pair));
}
__name(brandFromBody, "brandFromBody");
function brandLockText(paid, brand) {
  if (paid) return "";
  if (brand && brand.source !== "owner") return "Your booking page brand was set up for you by Nudge Dispatch. Custom branding you edit yourself comes with a paid plan.";
  return "Your free trial uses the standard Nudge look. Matching your booking page to your website comes with a paid plan. Ask Jesse at nudgedispatch@gmail.com to upgrade or for assisted setup.";
}
__name(brandLockText, "brandLockText");
async function getBrand(request, env, companyId) {
  const a = await brandActor(request, env, companyId, false);
  if (isResponse(a)) return a;
  const settings = await loadSettings(env, a.companyId);
  const brand = parseBrand(settings && settings.brand_json);
  const paid = await companyPaid(env, a.companyId);
  const locked = !a.admin && !paid;
  return json({
    ok: true,
    admin: a.admin,
    companyName: (settings && settings.business_name) || (a.company && a.company.name) || "",
    bookingSlug: (a.company && a.company.booking_slug) || "",
    paid,
    locked,
    lockedText: locked ? brandLockText(paid, brand) : "",
    brand,
    simple: simpleOf(brand),
    pair: pairOf(brand),
    renders: !!brand && brandRenders(brand, paid),
    logoDataUrl: (settings && settings.logo_data_url) || "",
    fontPairs: FONT_PAIRS.map((p) => ({ id: p.id, name: p.name }))
  });
}
__name(getBrand, "getBrand");
async function checkBrand(request, env) {
  const user = await requireUser(request, env);
  if (isResponse(user)) return user;
  const csrf = await requireCsrf(request, user);
  if (csrf) return csrf;
  const body = await readJson(request);
  if (isResponse(body)) return body;
  const brand = brandFromBody(body);
  if (!brand) return json({ ok: true, brand: null, problems: brandContrastProblems(null) });
  return json({ ok: true, brand, simple: simpleOf(brand), problems: brandContrastProblems(brand) });
}
__name(checkBrand, "checkBrand");
async function brandPreviewCss(request, env) {
  const user = await requireUser(request, env);
  if (isResponse(user)) return new Response("", { status: 401, headers: securityHeaders("text/css; charset=utf-8", "no-store") });
  const raw = new URL(request.url).searchParams.get("b") || "";
  const brand = parseBrand(raw);
  const css = brand ? brandCss(brand, "#brand-live .bookpage-mock", { scoped: true }) : "";
  return new Response(css, { status: 200, headers: securityHeaders("text/css; charset=utf-8", "no-store") });
}
__name(brandPreviewCss, "brandPreviewCss");
async function ensureSettingsRow(env, companyId, name) {
  await env.DB.prepare("INSERT INTO invoice_settings (company_id, business_name, updated_at) VALUES (?, ?, ?) ON CONFLICT(company_id) DO NOTHING").bind(companyId, name || "", Date.now()).run();
}
__name(ensureSettingsRow, "ensureSettingsRow");
async function putBrand(request, env, companyId) {
  const a = await brandActor(request, env, companyId, true);
  if (isResponse(a)) return a;
  const paid = await companyPaid(env, a.companyId);
  if (!a.admin && !paid) return fail(403, brandLockText(paid, null));
  const body = await readJson(request);
  if (isResponse(body)) return body;
  const brand = brandFromBody(body);
  if (!brand) return fail(400, "Pick a color for every field.");
  const problems = brandContrastProblems(brand);
  if (problems.length) return json({ ok: false, error: "Some colors are hard to read. Adjust them before saving.", problems }, 400);
  let logo;
  if (body.logoDataUrl !== void 0) {
    if (body.logoDataUrl === "") logo = "";
    else if (typeof body.logoDataUrl !== "string" || body.logoDataUrl.length > 18e4 || !LOGO_RE.test(body.logoDataUrl)) {
      return fail(400, "The logo must be a PNG, JPG, or WebP image under about 120 KB.");
    } else logo = body.logoDataUrl;
  }
  const stored = brandJson(brand, a.admin ? "admin" : "owner");
  await ensureSettingsRow(env, a.companyId, a.company && a.company.name);
  const now = Date.now();
  if (logo !== void 0) {
    await env.DB.prepare("UPDATE invoice_settings SET brand_json = ?, logo_data_url = ?, updated_at = ? WHERE company_id = ?").bind(stored, logo, now, a.companyId).run();
  } else {
    await env.DB.prepare("UPDATE invoice_settings SET brand_json = ?, updated_at = ? WHERE company_id = ?").bind(stored, now, a.companyId).run();
  }
  if (a.admin) await writeAudit(env, a.user.userId, "brand.set", "company", a.companyId, { name: a.company && a.company.name, base: brand.base || "light", logo: logo !== void 0 });
  return getBrand(new Request(request.url, { headers: request.headers }), env, companyId);
}
__name(putBrand, "putBrand");
// "Paste your website URL" suggestions. Never saves anything; the owner reviews and presses Save.
var BRAND_SUGGEST_MAX = 10;
var BRAND_SUGGEST_WINDOW_MS = 60 * 60 * 1e3;
async function brandSuggestAllowed(env, companyId) {
  const bucket = "brand-suggest:" + companyId;
  const now = Date.now();
  const row = await env.DB.prepare("SELECT hits, window_started FROM booking_limits WHERE bucket = ?").bind(bucket).first();
  if (!row || now - row.window_started > BRAND_SUGGEST_WINDOW_MS) {
    await env.DB.prepare(
      `INSERT INTO booking_limits (bucket, hits, window_started) VALUES (?, 1, ?)
       ON CONFLICT(bucket) DO UPDATE SET hits = 1, window_started = excluded.window_started`
    ).bind(bucket, now).run();
    return true;
  }
  if (row.hits >= BRAND_SUGGEST_MAX) return false;
  await env.DB.prepare("UPDATE booking_limits SET hits = hits + 1 WHERE bucket = ?").bind(bucket).run();
  return true;
}
__name(brandSuggestAllowed, "brandSuggestAllowed");
async function suggestBrandApi(request, env, companyId) {
  const a = await brandActor(request, env, companyId, true);
  if (isResponse(a)) return a;
  const paid = await companyPaid(env, a.companyId);
  if (!a.admin && !paid) return fail(403, brandLockText(paid, null));
  const body = await readJson(request);
  if (isResponse(body)) return body;
  if (!await brandSuggestAllowed(env, a.companyId)) return fail(429, "That's a lot of lookups. Try again in an hour.");
  try {
    const out = await suggestBrand(typeof body.url === "string" ? body.url : "");
    const brand = parseBrand(deriveBrand(out.simple, out.simple.pair));
    return json({ ok: true, suggestion: out, problems: brandContrastProblems(brand) });
  } catch (e) {
    const known = e instanceof SuggestError;
    return json({ ok: false, error: known ? e.message : "We couldn't read that website.", code: known ? e.code : "fetch" }, known && e.code === "url" ? 400 : 422);
  }
}
__name(suggestBrandApi, "suggestBrandApi");
async function deleteBrand(request, env, companyId) {
  const a = await brandActor(request, env, companyId, true);
  if (isResponse(a)) return a;
  const paid = await companyPaid(env, a.companyId);
  if (!a.admin && !paid) return fail(403, brandLockText(paid, null));
  await env.DB.prepare("UPDATE invoice_settings SET brand_json = '', updated_at = ? WHERE company_id = ?").bind(Date.now(), a.companyId).run();
  if (a.admin) await writeAudit(env, a.user.userId, "brand.reset", "company", a.companyId, { name: a.company && a.company.name });
  return getBrand(new Request(request.url, { headers: request.headers }), env, companyId);
}
__name(deleteBrand, "deleteBrand");
async function loadSettings(env, companyId) {
  return env.DB.prepare("SELECT * FROM invoice_settings WHERE company_id = ?").bind(companyId).first();
}
__name(loadSettings, "loadSettings");
async function nextInvoiceNumber(env, companyId, prefix) {
  await env.DB.prepare("UPDATE invoice_settings SET next_number = next_number + 1 WHERE company_id = ?").bind(companyId).run();
  const row = await env.DB.prepare("SELECT next_number FROM invoice_settings WHERE company_id = ?").bind(companyId).first();
  const issued = (row?.next_number || 1) - 1;
  return `${prefix}${issued}`;
}
__name(nextInvoiceNumber, "nextInvoiceNumber");
async function createInvoice(request, env, rideId) {
  const user = await authed(request, env, true);
  if (isResponse(user)) return user;
  const denied = ownerOnly(user);
  if (denied) return denied;
  const ride = await ownedRide(env, user, rideId);
  if (!ride) return fail(404, "Ride not found.");
  const existing = await env.DB.prepare("SELECT id FROM invoices WHERE company_id = ? AND ride_id = ?").bind(user.companyId, rideId).first();
  if (existing) return getInvoice(request, env, existing.id);
  if (ride.status !== "completed") return fail(409, "Mark the ride complete before creating an invoice.");
  const settings = await loadSettings(env, user.companyId);
  if (!settings || !settings.business_name) return fail(400, "Add your business name in More before creating an invoice.");
  const client = await ownedClient(env, user.companyId, ride.client_id);
  // Extra charges (wait time, late night, and so on) are typed by the owner when the invoice is created.
  const body = await readOptionalJson(request);
  if (isResponse(body)) return body;
  const extra = readAddons(body.addons);
  if (extra.error) return fail(400, extra.error);
  const issuedOn = todayIso();
  const number = await nextInvoiceNumber(env, user.companyId, settings.prefix);
  const snapshot = invoiceText(settings, ride, number, issuedOn, extra.addons);
  const trip = {
    date: ride.pickup_date,
    time: ride.pickup_time,
    pickup: ride.pickup,
    dropoff: ride.dropoff,
    ...ride.stops_json ? { stops: parseStoredStops(ride.stops_json) } : {},
    passengers: ride.passengers,
    flight: ride.flight,
    fareCents: ride.fare_cents,
    ...Number(ride.tip_cents) > 0 ? { tipCents: Number(ride.tip_cents) } : {},
    ...extra.addons.length ? { addons: extra.addons } : {},
    tripType: ride.trip_type || "",
    ...ride.return_date ? { returnDate: ride.return_date, returnTime: ride.return_time || "" } : {},
    ...ride.leg ? { groupId: ride.group_id || "", leg: ride.leg } : {}
  };
  const id = crypto.randomUUID();
  const now = Date.now();
  await env.DB.prepare(
    `INSERT INTO invoices (id, company_id, ride_id, number, amount_cents, issued_on, snapshot_text, bill_name, bill_phone, bill_email, trip_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(id, user.companyId, rideId, number, ride.fare_cents + (Number(ride.tip_cents) || 0) + extra.totalCents, issuedOn, snapshot, ride.client_name, client?.phone || "", client?.email || "", JSON.stringify(trip), now).run();
  if (ride.payment === "unpaid") {
    await env.DB.prepare("UPDATE rides SET payment = 'invoiced', updated_at = ? WHERE company_id = ? AND id = ?").bind(now, user.companyId, rideId).run();
  }
  return getInvoice(request, env, id);
}
__name(createInvoice, "createInvoice");
// Dec 3, 2026 (migration 0021): rider receipt link. Public, no login. The token is the only credential, it only
// ever reaches one invoice's client, and the page shows the invoice number, amount and driver FIRST NAMES. It never
// returns plates, vehicles, emails, phones or internal ids.
const RECEIPT_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
const RECEIPT_TTL_MS = 180 * 24 * 60 * 60 * 1e3;
async function ensureReceiptToken(env, companyId, invoiceId) {
  try {
    const row = await env.DB.prepare("SELECT receipt_token FROM invoices WHERE company_id = ? AND id = ?").bind(companyId, invoiceId).first();
    if (!row) return "";
    if (row.receipt_token) return row.receipt_token;
    const token = randomToken();
    await env.DB.prepare("UPDATE invoices SET receipt_token = ? WHERE company_id = ? AND id = ? AND receipt_token IS NULL").bind(token, companyId, invoiceId).run();
    const again = await env.DB.prepare("SELECT receipt_token FROM invoices WHERE company_id = ? AND id = ?").bind(companyId, invoiceId).first();
    return again && again.receipt_token || "";
  } catch {
    return "";
  }
}
__name(ensureReceiptToken, "ensureReceiptToken");
async function receiptByToken(env, token) {
  if (!RECEIPT_TOKEN_RE.test(token)) return null;
  let row;
  try {
    row = await env.DB.prepare(
      `SELECT i.id, i.company_id, i.number, i.amount_cents, i.issued_on, i.created_at, r.client_id, s.business_name, c.name AS company_name, c.kind AS company_kind, c.status AS company_status
       FROM invoices i
       JOIN rides r ON r.company_id = i.company_id AND r.id = i.ride_id
       LEFT JOIN invoice_settings s ON s.company_id = i.company_id
       LEFT JOIN companies c ON c.id = i.company_id
       WHERE i.receipt_token = ?`
    ).bind(token).first();
  } catch {
    return null;
  }
  if (!row || Date.now() - Number(row.created_at || 0) > RECEIPT_TTL_MS) return null;
  if (row.company_kind !== "fleet" || row.company_status === "suspended") return null;
  return row;
}
__name(receiptByToken, "receiptByToken");
async function receiptDrivers(env, token, companyId) {
  const rows = await env.DB.prepare(`${DRIVER_ROWS} AND m.role = 'driver' ORDER BY COALESCE(NULLIF(d.name, ''), u.email) COLLATE NOCASE`).bind(companyId).all();
  const out = [];
  for (const row of rows.results || []) {
    const firstName = firstNameOf(row.driver_name || "");
    if (!firstName) continue;
    out.push({ id: row.id, key: (await sha256Hex(token + ":" + row.id)).slice(0, 16), firstName });
  }
  return out;
}
__name(receiptDrivers, "receiptDrivers");
async function getReceipt(request, env, token) {
  if (!await rateLimitAllow(env, "receipt:" + await sha256Hex("receipt-ip:" + clientIp(request)), 15 * 60 * 1e3, 60)) return fail(429, "Please wait a few minutes and try again.");
  const row = await receiptByToken(env, token);
  if (!row) return fail(404, "This link is not valid or has expired.");
  const drivers = await receiptDrivers(env, token, row.company_id);
  const preferred = await clientPreferredDriver(env, row.company_id, row.client_id);
  const selected = drivers.find((d) => d.id === preferred);
  return json({
    ok: true,
    business: row.business_name || row.company_name || "",
    number: row.number,
    fare: money(Number(row.amount_cents)),
    issuedOn: row.issued_on,
    drivers: drivers.map((d) => ({ key: d.key, firstName: d.firstName })),
    selected: selected ? selected.key : ""
  }, 200, { "cache-control": "no-store", "x-robots-tag": "noindex" });
}
__name(getReceipt, "getReceipt");
async function postReceiptDriver(request, env, token) {
  if (!await rateLimitAllow(env, "receipt-save:" + await sha256Hex("receipt-ip:" + clientIp(request)), 15 * 60 * 1e3, 30)) return fail(429, "Please wait a few minutes and try again.");
  const row = await receiptByToken(env, token);
  if (!row) return fail(404, "This link is not valid or has expired.");
  const body = await readPublicJson(request);
  if (isResponse(body)) return body;
  const key = typeof body.driver === "string" ? body.driver : "";
  let driverId = null;
  if (key) {
    const drivers = await receiptDrivers(env, token, row.company_id);
    const hit = drivers.find((d) => d.key === key);
    if (!hit) return fail(400, "Choose a driver from the list.");
    driverId = hit.id;
  }
  const saved = await savePreferredDriver(env, row.company_id, row.client_id, driverId);
  if (saved) return saved;
  return json({ ok: true }, 200, { "cache-control": "no-store" });
}
__name(postReceiptDriver, "postReceiptDriver");
async function getInvoice(request, env, id) {
  const user = await authed(request, env, false);
  if (isResponse(user)) return user;
  const denied = ownerOnly(user);
  if (denied) return denied;
  const row = await env.DB.prepare(
    `SELECT i.id, i.ride_id, i.number, i.amount_cents, i.issued_on, i.snapshot_text, i.bill_name, i.bill_phone, i.bill_email, i.trip_json,
            s.business_name, s.address, s.phone, s.email, s.website, s.payment_instructions, s.gratuity_note, s.terms, s.logo_data_url,
            s.payment_methods_json, r.payment AS ride_payment,
            i.paypal_invoice_id, i.paypal_mode, i.paypal_status, i.paypal_payer_url, i.paypal_sent_at, i.paypal_refunded, pc.mode AS paypal_app_mode
     FROM invoices i JOIN invoice_settings s ON s.company_id = i.company_id
     LEFT JOIN rides r ON r.company_id = i.company_id AND r.id = i.ride_id
     LEFT JOIN paypal_credentials pc ON pc.company_id = i.company_id
     WHERE i.company_id = ? AND i.id = ?`
  ).bind(user.companyId, id).first();
  if (!row) return fail(404, "Invoice not found.");
  const paypal = invoicePayPalJson(env, row);
  let receiptUrl = "";
  if (user.accountKind === "fleet") {
    const receiptToken = await ensureReceiptToken(env, user.companyId, row.id);
    if (receiptToken) receiptUrl = new URL(request.url).origin + "/r/" + receiptToken;
  }
  let payWith = payOptions(parseStoredPaymentMethods(row.payment_methods_json), Number(row.amount_cents), row.number);
  let snapshotText = row.snapshot_text;
  if (paypal.sent) {
    // A real PayPal invoice replaces the plain PayPal link on this invoice.
    payWith = payWith.filter((o) => o.kind !== "paypal");
    if (paypal.payerUrl) payWith.unshift({ kind: "paypal_invoice", label: "PayPal", handle: "", display: "PayPal invoice " + paypal.invoiceId, url: paypal.payerUrl, copy: "" });
    snapshotText = String(snapshotText).split("\n").filter((line) => !/^PayPal: /.test(line)).join("\n");
  }
  return json({
    ok: true,
    invoice: {
      id: row.id,
      receiptUrl,
      rideId: row.ride_id,
      number: row.number,
      amountCents: row.amount_cents,
      fare: money(Number(row.amount_cents)),
      issuedOn: row.issued_on,
      snapshotText,
      billTo: { name: row.bill_name, phone: row.bill_phone, email: row.bill_email },
      payment: row.ride_payment || "",
      payWith: payWith.map((o) => (o.kind === "cashapp" && o.url ? { ...o, qrSvg: qrSvgOf(o.url) } : o)),
      payLines: payLines(payWith),
      paypal,
      trip: JSON.parse(String(row.trip_json)),
      business: {
        name: row.business_name,
        address: row.address,
        phone: row.phone,
        email: row.email,
        website: row.website,
        paymentInstructions: row.payment_instructions,
        gratuityNote: row.gratuity_note,
        terms: row.terms,
        logoDataUrl: row.logo_data_url
      }
    }
  });
}
__name(getInvoice, "getInvoice");
// Invoice PDF (owner only): the same numbers as the invoice sheet, drawn on the server. Nothing is sent anywhere.
async function getInvoicePdf(request, env, id) {
  const res = await getInvoice(request, env, id);
  if (!res.ok) return res;
  const { invoice } = await res.json();
  const trip = invoice.trip || {};
  const business = invoice.business || {};
  const addons = storedAddons(trip);
  const tipCents = Number(trip.tipCents) || 0;
  const items = [["Car service", money(Number(trip.fareCents) || Number(invoice.amountCents) - tipCents - addonTotalCents(addons))]];
  if (tipCents > 0) items.push(["Tip", money(tipCents)]);
  for (const a of addons) items.push([a.qty > 1 ? `${a.label} (${a.qty} x ${money(a.unitCents)})` : a.label, money(a.qty * a.unitCents)]);
  const tripRows = [];
  if (trip.leg) tripRows.push(["Trip", `Round trip leg ${trip.leg} of 2`]);
  else if (trip.tripType === "round-trip") tripRows.push(["Trip", "Round trip"]);
  tripRows.push(["When", `${longDate(trip.date)}, ${time12(trip.time)}`], ["Pickup", trip.pickup || ""]);
  (Array.isArray(trip.stops) ? trip.stops : []).forEach((stop, i) => tripRows.push([`Stop ${i + 1}`, String(stop)]));
  tripRows.push(["Drop-off", trip.dropoff || ""]);
  if (trip.returnDate) tripRows.push(["Return", `${longDate(trip.returnDate)}${trip.returnTime ? ", " + time12(trip.returnTime) : ""}`]);
  tripRows.push(["Passengers", String(trip.passengers ?? "")]);
  if (trip.flight) tripRows.push(["Flight", trip.flight]);
  const cashapp = (invoice.payWith || []).find((o) => o.kind === "cashapp" && o.url);
  const bytes = buildInvoicePdf({
    business: business.name || "",
    contact: [business.address, business.phone, business.email, business.website].filter(Boolean).join(" | "),
    number: invoice.number,
    issued: longDate(invoice.issuedOn),
    due: "on receipt",
    total: money(Number(invoice.amountCents)),
    billTo: [invoice.billTo && invoice.billTo.name, invoice.billTo && invoice.billTo.phone, invoice.billTo && invoice.billTo.email],
    trip: tripRows,
    items,
    payLines: Array.isArray(invoice.payLines) ? invoice.payLines : [],
    notes: [business.paymentInstructions, business.terms, business.gratuityNote].filter(Boolean),
    qr: cashapp ? { text: cashapp.url, caption: "Scan to pay with Cash App" } : null
  });
  const file = "invoice-" + String(invoice.number).replace(/[^A-Za-z0-9_-]/g, "") + ".pdf";
  return new Response(bytes, { status: 200, headers: { "content-type": "application/pdf", "content-disposition": `attachment; filename="${file}"`, "cache-control": "no-store", "x-content-type-options": "nosniff" } });
}
__name(getInvoicePdf, "getInvoicePdf");

// Owner-tapped texts from the server (the owner's texting add-on, same gates and meter as On my way).
// Never automatic: every send is one button press, preview first, and each kind goes out once per ride.
async function sendManualText(env, user, ride, kind, build, preview) {
  const company = await billingRow(env, user.companyId);
  if (!company || !smsOn(company) || !smsAllowed(planOf(company))) return fail(403, "The texting add-on is not on for this account.");
  if (!payingNow(company)) return fail(403, SMS_NOT_PAYING_NOTE);
  const problem = textingProblem(env);
  if (problem) return fail(503, problem);
  const already = await env.DB.prepare("SELECT id FROM sms_messages WHERE ride_id = ? AND kind = ? AND status = 'sent'").bind(ride.id, kind).first();
  if (already) return fail(409, "This text was already sent for this ride.");
  const to = usCanadaE164(ride.client_phone || "");
  const now = Date.now();
  const msgId = crypto.randomUUID();
  const last4 = to ? to.slice(-4) : null;
  const blocked = recipientProblem(env, to);
  if (blocked) {
    await env.DB.prepare("INSERT INTO sms_messages (id, company_id, ride_id, user_id, kind, to_last4, status, reason, created_at) VALUES (?, ?, ?, ?, ?, ?, 'blocked', ?, ?)")
      .bind(msgId, company.id, ride.id, user.userId, kind, last4, blocked, now).run();
    return fail(422, blocked);
  }
  const settings = await env.DB.prepare("SELECT business_name FROM invoice_settings WHERE company_id = ?").bind(company.id).first();
  const built = await build((settings && settings.business_name) || company.name);
  if (built.error) return fail(built.status || 409, built.error);
  if (preview === true) return json({ ok: true, preview: built.message, toLast4: last4 });
  const sent = await sendBlandSms(env, to, built.message, "nudge-" + ride.id + "-" + kind);
  if (!sent.ok) {
    await env.DB.prepare("INSERT INTO sms_messages (id, company_id, ride_id, user_id, kind, to_last4, status, reason, created_at) VALUES (?, ?, ?, ?, ?, ?, 'failed', ?, ?)")
      .bind(msgId, company.id, ride.id, user.userId, kind, last4, sent.reason, now).run();
    return fail(502, sent.reason);
  }
  try {
    await env.DB.prepare("INSERT INTO sms_messages (id, company_id, ride_id, user_id, kind, to_last4, status, provider_message_id, created_at) VALUES (?, ?, ?, ?, ?, ?, 'sent', ?, ?)")
      .bind(msgId, company.id, ride.id, user.userId, kind, last4, sent.messageId || null, now).run();
  } catch (error) {
    if (error instanceof Error && /UNIQUE/i.test(error.message)) return fail(409, "This text was already sent for this ride.");
    throw error;
  }
  let metered = false;
  if (company.stripe_customer_id && !stripeKeyProblem(env)) {
    try {
      await reportSmsUsage(env, company.stripe_customer_id, msgId, 1);
      await env.DB.prepare("UPDATE sms_messages SET meter_reported_at = ? WHERE id = ?").bind(Date.now(), msgId).run();
      metered = true;
    } catch (error) {
      console.log(JSON.stringify({ level: "warn", msg: "sms meter", name: error instanceof Error ? error.name : "Error" }));
    }
  }
  return json({ ok: true, sent: true, toLast4: last4, metered });
}
__name(sendManualText, "sendManualText");
async function postInvoiceText(request, env, id) {
  const user = await authed(request, env, true);
  if (isResponse(user)) return user;
  const denied = ownerOnly(user);
  if (denied) return denied;
  const body = await readOptionalJson(request);
  if (isResponse(body)) return body;
  const inv = await env.DB.prepare("SELECT id, ride_id, number, amount_cents FROM invoices WHERE company_id = ? AND id = ?").bind(user.companyId, id).first();
  if (!inv) return fail(404, "Invoice not found.");
  const ride = await ownedRide(env, user, inv.ride_id);
  if (!ride) return fail(404, "Ride not found.");
  if (ride.payment === "paid") return fail(409, "This ride is already marked paid.");
  return sendManualText(env, user, ride, "invoice", async (businessName) => {
    if (user.accountKind !== "fleet") return { error: "The rider receipt link is for company accounts.", status: 409 };
    const token = await ensureReceiptToken(env, user.companyId, inv.id);
    if (!token) return { error: "The rider receipt link is not available yet (database update needed).", status: 409 };
    const url = new URL(request.url).origin + "/r/" + token;
    return { message: invoiceLinkMessage({ company: businessName, clientName: ride.client_name, number: inv.number, amount: money(Number(inv.amount_cents)), url }) };
  }, body.preview);
}
__name(postInvoiceText, "postInvoiceText");
async function postReviewText(request, env, rideId) {
  const user = await authed(request, env, true);
  if (isResponse(user)) return user;
  const denied = ownerOnly(user);
  if (denied) return denied;
  const body = await readOptionalJson(request);
  if (isResponse(body)) return body;
  const ride = await ownedRide(env, user, rideId);
  if (!ride) return fail(404, "Ride not found.");
  if (ride.status !== "completed") return fail(409, "Ask for a review after the ride is complete.");
  return sendManualText(env, user, ride, "review", async (businessName) => {
    const settings = await loadSettings(env, user.companyId);
    const url = settings && typeof settings.review_url === "string" ? settings.review_url : "";
    if (!url) return { error: "Add your review link in More first.", status: 409 };
    return { message: reviewMessage({ company: businessName, clientName: ride.client_name, url }) };
  }, body.preview);
}
__name(postReviewText, "postReviewText");
// PayPal invoicing settings (owner only). The secret is write-only: responses carry only its last 4.
function paypalSettingsJson(env, summary, request) {
  return {
    enabled: paypalServerMode(env) !== "off",
    problem: paypalServerProblem(env),
    serverMode: paypalServerMode(env),
    allowedModes: allowedAppModes(env),
    webhookUrl: new URL("/api/paypal/webhook", request.url).toString(),
    webhookEvents: PAYPAL_WEBHOOK_EVENTS,
    ...summary
  };
}
__name(paypalSettingsJson, "paypalSettingsJson");
function paypalFail(error) {
  if (error instanceof PayPalError) return fail(error.status >= 400 && error.status < 600 ? error.status : 502, error.message);
  throw error;
}
__name(paypalFail, "paypalFail");
async function getPayPalCredentials(request, env) {
  const user = await authed(request, env, false);
  if (isResponse(user)) return user;
  const denied = ownerOnly(user);
  if (denied) return denied;
  return json({ ok: true, paypal: paypalSettingsJson(env, await credentialsSummary(env, user.companyId), request) });
}
__name(getPayPalCredentials, "getPayPalCredentials");
async function putPayPalCredentials(request, env) {
  const user = await authed(request, env, true);
  if (isResponse(user)) return user;
  const denied = ownerOnly(user);
  if (denied) return denied;
  const problem = paypalServerProblem(env);
  if (problem) return fail(503, problem);
  const body = await readJson(request);
  if (isResponse(body)) return body;
  const before = await credentialsSummary(env, user.companyId);
  const input = validateCredentialsInput(env, body, before.configured);
  if (input.error) return fail(400, input.error);
  try {
    await saveCredentials(env, user.companyId, input, Date.now());
  } catch (error) {
    return paypalFail(error);
  }
  const after = await credentialsSummary(env, user.companyId);
  await writeAudit(env, user.userId, "paypal.credentials_saved", "company", user.companyId, { mode: after.mode, secretChanged: !!input.secret, webhookId: !!after.webhookId });
  return json({ ok: true, paypal: paypalSettingsJson(env, after, request) });
}
__name(putPayPalCredentials, "putPayPalCredentials");
async function deletePayPalCredentials(request, env) {
  const user = await authed(request, env, true);
  if (isResponse(user)) return user;
  const denied = ownerOnly(user);
  if (denied) return denied;
  await removeCredentials(env, user.companyId);
  await writeAudit(env, user.userId, "paypal.credentials_removed", "company", user.companyId, {});
  return json({ ok: true, paypal: paypalSettingsJson(env, await credentialsSummary(env, user.companyId), request) });
}
__name(deletePayPalCredentials, "deletePayPalCredentials");
async function testPayPalCredentials(request, env) {
  const user = await authed(request, env, true);
  if (isResponse(user)) return user;
  const denied = ownerOnly(user);
  if (denied) return denied;
  const problem = paypalServerProblem(env);
  if (problem) return fail(503, problem);
  try {
    const creds = await loadPayPalCredentials(env, user.companyId);
    if (!creds) return fail(400, "Save your PayPal Client ID and Secret first.");
    await testConnection(env, creds);
  } catch (error) {
    return paypalFail(error);
  }
  return json({ ok: true, connected: true, mock: paypalServerMode(env) === "mock" });
}
__name(testPayPalCredentials, "testPayPalCredentials");
var PAYPAL_SENT_STATUSES = new Set(["SENT", "SCHEDULED", "UNPAID", "PAYMENT_PENDING", "PARTIALLY_PAID", "PAID", "MARKED_AS_PAID", "CANCELLED", "REFUNDED", "PARTIALLY_REFUNDED", "MARKED_AS_REFUNDED"]);
function invoicePayPalJson(env, row) {
  const status = row.paypal_status || "";
  return {
    available: paypalServerMode(env) !== "off" && !paypalServerProblem(env) && !!row.paypal_app_mode,
    mock: paypalServerMode(env) === "mock",
    invoiceId: row.paypal_invoice_id || "",
    mode: row.paypal_mode || "",
    status,
    statusLabel: PAYPAL_STATUS_LABELS[status] || status,
    sent: !!row.paypal_invoice_id && PAYPAL_SENT_STATUSES.has(status),
    payerUrl: safePayerUrl(row.paypal_payer_url),
    sentAt: row.paypal_sent_at || null,
    refunded: Number(row.paypal_refunded || 0) === 1
  };
}
__name(invoicePayPalJson, "invoicePayPalJson");
// Explicit owner tap: create a PayPal draft from this Nudge invoice and send it to the rider's email.
async function sendPayPalInvoice(request, env, id) {
  const user = await authed(request, env, true);
  if (isResponse(user)) return user;
  const denied = ownerOnly(user);
  if (denied) return denied;
  const problem = paypalServerProblem(env);
  if (problem) return fail(503, problem);
  const row = await env.DB.prepare(
    `SELECT i.id, i.ride_id, i.number, i.amount_cents, i.issued_on, i.bill_name, i.bill_email, i.trip_json, i.paypal_invoice_id, i.paypal_status,
            s.business_name, s.terms, r.payment AS ride_payment, r.client_id
     FROM invoices i JOIN invoice_settings s ON s.company_id = i.company_id
     LEFT JOIN rides r ON r.company_id = i.company_id AND r.id = i.ride_id
     WHERE i.company_id = ? AND i.id = ?`
  ).bind(user.companyId, id).first();
  if (!row) return fail(404, "Invoice not found.");
  if (row.paypal_invoice_id && PAYPAL_SENT_STATUSES.has(row.paypal_status || "")) return getInvoice(request, env, id);
  if (row.ride_payment === "paid") return fail(409, "This ride is already marked paid.");
  let email = validRiderEmail(row.bill_email);
  if (!email && row.client_id) {
    const client = await ownedClient(env, user.companyId, row.client_id);
    email = validRiderEmail(client && client.email);
    if (email) await env.DB.prepare("UPDATE invoices SET bill_email = ? WHERE company_id = ? AND id = ?").bind(email, user.companyId, id).run();
  }
  if (!email) return fail(400, "Add the rider's email to this client to send a PayPal invoice.");
  try {
    const creds = await loadPayPalCredentials(env, user.companyId);
    if (!creds) return fail(400, "Connect your PayPal app in More first.");
    const draft = buildPayPalInvoice({
      number: row.number,
      amountCents: row.amount_cents,
      issuedOn: row.issued_on,
      billName: row.bill_name,
      billEmail: email,
      trip: JSON.parse(String(row.trip_json || "{}")),
      businessName: row.business_name,
      terms: row.terms
    });
    const onDraft = /* @__PURE__ */ __name(async (ppId, status) => {
      await env.DB.prepare("UPDATE invoices SET paypal_invoice_id = ?, paypal_mode = ?, paypal_status = ? WHERE company_id = ? AND id = ?").bind(ppId, creds.mode, status, user.companyId, id).run();
    }, "onDraft");
    const sent = await createAndSendInvoice(env, creds, id, draft, { existingId: row.paypal_invoice_id || "", onDraft });
    const now = Date.now();
    await env.DB.prepare(
      "UPDATE invoices SET paypal_invoice_id = ?, paypal_mode = ?, paypal_status = ?, paypal_payer_url = ?, paypal_sent_at = ?, paypal_checked_at = ? WHERE company_id = ? AND id = ?"
    ).bind(sent.id, creds.mode, sent.status, sent.payerUrl, now, now, user.companyId, id).run();
    await writeAudit(env, user.userId, "paypal.invoice_sent", "invoice", id, { paypalInvoiceId: sent.id, mode: creds.mode, mock: paypalServerMode(env) === "mock" });
  } catch (error) {
    return paypalFail(error);
  }
  return getInvoice(request, env, id);
}
__name(sendPayPalInvoice, "sendPayPalInvoice");
// Records PayPal's status on the Nudge invoice. Fully paid marks the ride paid; nothing here ever un-pays a ride.
async function applyPayPalStatus(env, companyId, invoiceId, rideId, paypalInvoice, now) {
  const outcome = payPalOutcome(paypalInvoice);
  if (!outcome.status) return "ignored: no status";
  await env.DB.prepare(
    "UPDATE invoices SET paypal_status = ?, paypal_checked_at = ?, paypal_refunded = CASE WHEN ? = 1 THEN 1 ELSE paypal_refunded END WHERE company_id = ? AND id = ?"
  ).bind(outcome.status, now, outcome.refunded ? 1 : 0, companyId, invoiceId).run();
  if (outcome.paid) {
    await env.DB.prepare("UPDATE rides SET payment = 'paid', updated_at = ? WHERE company_id = ? AND id = ? AND payment <> 'paid'").bind(now, companyId, rideId).run();
    return "paid";
  }
  if (outcome.refunded) return "refunded flag set";
  return "status " + outcome.status;
}
__name(applyPayPalStatus, "applyPayPalStatus");
async function paypalWebhook(request, env) {
  const raw = await request.text();
  if (raw.length > 5e5) return fail(413, "Too large.");
  if (paypalServerProblem(env)) return json({ received: true, ignored: "paypal invoicing off" });
  let event;
  try { event = JSON.parse(raw); } catch { return fail(400, "Bad payload."); }
  if (!event || typeof event.id !== "string" || !event.id || typeof event.event_type !== "string") return fail(400, "Bad payload.");
  if (!PAYPAL_WEBHOOK_EVENTS.includes(event.event_type)) return json({ received: true, ignored: "event type not handled" });
  const pp = eventInvoice(event);
  if (!pp) return json({ received: true, ignored: "no invoice" });
  const inv = await env.DB.prepare("SELECT id, company_id, ride_id FROM invoices WHERE paypal_invoice_id = ?").bind(pp.id).first();
  if (!inv) return json({ received: true, ignored: "unknown invoice" });
  const creds = await loadPayPalCredentials(env, inv.company_id);
  if (!creds || !creds.webhookId) return fail(400, "Webhook not set up for this account.");
  const verified = await verifyWebhook(env, creds, request.headers, event);
  if (!verified) return fail(400, "Invalid signature.");
  const now = Date.now();
  const claimed = await env.DB.prepare("INSERT OR IGNORE INTO paypal_events (id, event_type, resource_id, company_id, result, received_at) VALUES (?, ?, ?, ?, '', ?)").bind(event.id, event.event_type, pp.id, inv.company_id, now).run();
  if (!claimed.meta.changes) return json({ received: true, duplicate: true });
  let result;
  try {
    result = await applyPayPalStatus(env, inv.company_id, inv.id, inv.ride_id, pp, now);
  } catch (error) {
    await env.DB.prepare("DELETE FROM paypal_events WHERE id = ? AND result = ''").bind(event.id).run(); // let PayPal retry
    throw error;
  }
  await env.DB.prepare("UPDATE paypal_events SET result = ? WHERE id = ?").bind(result, event.id).run();
  return json({ received: true, result });
}
__name(paypalWebhook, "paypalWebhook");
// Owner taps "Check PayPal status": one GET from PayPal, same mapping as the webhook.
async function syncPayPalInvoice(request, env, id) {
  const user = await authed(request, env, true);
  if (isResponse(user)) return user;
  const denied = ownerOnly(user);
  if (denied) return denied;
  const problem = paypalServerProblem(env);
  if (problem) return fail(503, problem);
  const inv = await env.DB.prepare("SELECT id, ride_id, paypal_invoice_id FROM invoices WHERE company_id = ? AND id = ?").bind(user.companyId, id).first();
  if (!inv) return fail(404, "Invoice not found.");
  if (!inv.paypal_invoice_id) return fail(409, "This invoice hasn't been sent with PayPal.");
  try {
    const creds = await loadPayPalCredentials(env, user.companyId);
    if (!creds) return fail(400, "Connect your PayPal app in More first.");
    const pp = await fetchPayPalInvoice(env, creds, inv.paypal_invoice_id);
    await applyPayPalStatus(env, user.companyId, inv.id, inv.ride_id, pp, Date.now());
  } catch (error) {
    return paypalFail(error);
  }
  return getInvoice(request, env, id);
}
__name(syncPayPalInvoice, "syncPayPalInvoice");
// Backup for missed webhooks, on the existing 5-minute cron: re-check a few open PayPal invoices, each at most every 30 minutes.
async function runPayPalChecks(env, nowMs) {
  if (paypalServerProblem(env)) return { checked: 0, skipped: "off" };
  const now = nowMs || Date.now();
  const marks = PAYPAL_OPEN_STATUSES.map(() => "?").join(", ");
  const rows = await env.DB.prepare(
    `SELECT id, company_id, ride_id, paypal_invoice_id FROM invoices
     WHERE paypal_invoice_id IS NOT NULL AND paypal_status IN (${marks}) AND (paypal_checked_at IS NULL OR paypal_checked_at < ?)
     ORDER BY paypal_checked_at LIMIT 10`
  ).bind(...PAYPAL_OPEN_STATUSES, now - 30 * 60 * 1e3).all();
  const credsByCompany = new Map();
  let checked = 0, paid = 0, errors = 0;
  for (const row of rows.results || []) {
    try {
      if (!credsByCompany.has(row.company_id)) credsByCompany.set(row.company_id, await loadPayPalCredentials(env, row.company_id));
      const creds = credsByCompany.get(row.company_id);
      if (!creds) {
        await env.DB.prepare("UPDATE invoices SET paypal_checked_at = ? WHERE id = ?").bind(now, row.id).run();
        continue;
      }
      const pp = await fetchPayPalInvoice(env, creds, row.paypal_invoice_id);
      const result = await applyPayPalStatus(env, row.company_id, row.id, row.ride_id, pp, now);
      checked++;
      if (result === "paid") paid++;
    } catch {
      errors++;
      await env.DB.prepare("UPDATE invoices SET paypal_checked_at = ? WHERE id = ?").bind(now, row.id).run();
    }
  }
  return { checked, paid, errors };
}
__name(runPayPalChecks, "runPayPalChecks");
const DRIVER_ROWS = `SELECT u.id, u.email, m.role,
  d.name AS driver_name, d.vehicle, d.plate, d.login AS driver_login,
  CASE WHEN d.login = 'passcode' AND d.passcode_hash <> '' THEN 1 ELSE 0 END AS passcode_set
  FROM memberships m
  JOIN users u ON u.id = m.user_id
  LEFT JOIN drivers d ON d.user_id = u.id AND d.company_id = m.company_id
  WHERE m.company_id = ? AND d.deleted_at IS NULL`;
function driverJson(row) {
  const login = row.driver_login || "";
  const email = isRosterEmail(row.email) || login === "passcode" ? "" : row.email || "";
  return {
    id: row.id,
    name: row.driver_name || "",
    vehicle: row.vehicle || "",
    plate: row.plate || "",
    role: row.role,
    email,
    login: login || (email ? "email" : ""),
    passcodeSet: Number(row.passcode_set) === 1
  };
}
__name(driverJson, "driverJson");
function fleetDrivers(user, action) {
  const denied = ownerOnly(user);
  if (denied) return denied;
  if (user.accountKind !== "fleet") {
    return fail(403, action === "add" ? "An individual account cannot add drivers." : "An individual account cannot change drivers.");
  }
  return null;
}
__name(fleetDrivers, "fleetDrivers");
async function nameTaken(env, companyId, name, exceptId) {
  const row = await env.DB.prepare(
    "SELECT user_id FROM drivers WHERE company_id = ? AND name = ? COLLATE NOCASE AND user_id <> ? AND deleted_at IS NULL"
  ).bind(companyId, name, exceptId || "").first();
  return !!row;
}
__name(nameTaken, "nameTaken");
function duplicateDriver(error) {
  return error instanceof Error && /UNIQUE/i.test(error.message);
}
__name(duplicateDriver, "duplicateDriver");
async function loadDriver(env, companyId, userId) {
  return env.DB.prepare(`${DRIVER_ROWS} AND u.id = ?`).bind(companyId, userId).first();
}
__name(loadDriver, "loadDriver");
async function listDrivers(request, env) {
  const user = await authed(request, env, false);
  if (isResponse(user)) return user;
  const denied = ownerOnly(user);
  if (denied) return denied;
  const rows = await env.DB.prepare(
    `${DRIVER_ROWS} ORDER BY CASE m.role WHEN 'owner' THEN 0 ELSE 1 END, COALESCE(NULLIF(d.name, ''), u.email) COLLATE NOCASE`
  ).bind(user.companyId).all();
  return json({ ok: true, drivers: (rows.results || []).map(driverJson) });
}
__name(listDrivers, "listDrivers");
async function createDriver(request, env) {
  const user = await authed(request, env, true);
  if (isResponse(user)) return user;
  const denied = fleetDrivers(user, "add");
  if (denied) return denied;
  const body = await readJson(request);
  if (isResponse(body)) return body;
  const fields = driverFields(body);
  if (fields.error) return fail(400, fields.error);
  if (await nameTaken(env, user.companyId, fields.name, "")) return fail(409, "A driver with that name is already on this fleet.");
  const userId = crypto.randomUUID();
  const now = Date.now();
  const secret = await hashPassword(randomToken() + randomToken());
  try {
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO users (id, company_id, email, password_hash, password_salt, password_iterations, password_kdf, created_at, password_changed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
      ).bind(userId, user.companyId, rosterEmailFor(userId), secret.hash, secret.salt, secret.iterations, PASSWORD_KDF, now, now),
      env.DB.prepare("INSERT INTO memberships (company_id, user_id, role, created_at) VALUES (?, ?, 'driver', ?)").bind(user.companyId, userId, now),
      env.DB.prepare(
        `INSERT INTO drivers (user_id, company_id, name, vehicle, plate, login, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'passcode', ?, ?)`
      ).bind(userId, user.companyId, fields.name, fields.vehicle, fields.plate, now, now)
    ]);
  } catch (error) {
    if (duplicateDriver(error)) return fail(409, "A driver with that name is already on this fleet.");
    throw error;
  }
  const row = await loadDriver(env, user.companyId, userId);
  return json({ ok: true, driver: row ? driverJson(row) : null }, 201);
}
__name(createDriver, "createDriver");
async function updateDriver(request, env, id) {
  const user = await authed(request, env, true);
  if (isResponse(user)) return user;
  const denied = fleetDrivers(user, "change");
  if (denied) return denied;
  const existing = await loadDriver(env, user.companyId, id);
  if (!existing || existing.role !== "driver") return fail(404, "Driver not found.");
  const body = await readJson(request);
  if (isResponse(body)) return body;
  const fields = driverFields({
    name: body.name,
    vehicle: body.vehicle === void 0 ? existing.vehicle || "" : body.vehicle,
    plate: body.plate === void 0 ? existing.plate || "" : body.plate
  });
  if (fields.error) return fail(400, fields.error);
  if (await nameTaken(env, user.companyId, fields.name, id)) return fail(409, "A driver with that name is already on this fleet.");
  const now = Date.now();
  try {
    if (existing.driver_login) {
      await env.DB.prepare(
        "UPDATE drivers SET name = ?, vehicle = ?, plate = ?, updated_at = ? WHERE user_id = ? AND company_id = ?"
      ).bind(fields.name, fields.vehicle, fields.plate, now, id, user.companyId).run();
    } else {
      await env.DB.prepare(
        `INSERT INTO drivers (user_id, company_id, name, vehicle, plate, login, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'email', ?, ?)`
      ).bind(id, user.companyId, fields.name, fields.vehicle, fields.plate, now, now).run();
    }
  } catch (error) {
    if (duplicateDriver(error)) return fail(409, "A driver with that name is already on this fleet.");
    throw error;
  }
  const row = await loadDriver(env, user.companyId, id);
  return json({ ok: true, driver: row ? driverJson(row) : null });
}
__name(updateDriver, "updateDriver");
async function passcodeDriver(request, env, id) {
  const user = await authed(request, env, true);
  if (isResponse(user)) return user;
  const denied = fleetDrivers(user, "change");
  if (denied) return denied;
  const existing = await loadDriver(env, user.companyId, id);
  if (!existing || existing.role !== "driver") return fail(404, "Driver not found.");
  if (existing.driver_login !== "passcode") return fail(409, "This driver signs in with email and a password.");
  return { user, existing };
}
__name(passcodeDriver, "passcodeDriver");
async function setDriverPasscode(request, env, id) {
  const gate = await passcodeDriver(request, env, id);
  if (isResponse(gate)) return gate;
  const body = await readJson(request);
  if (isResponse(body)) return body;
  const passcode = typeof body.passcode === "string" ? body.passcode.trim() : "";
  const problem = passcodeProblem(passcode, gate.existing.driver_name);
  if (problem) return fail(400, problem);
  const hashed = await hashPassword(passcode);
  const now = Date.now();
  await env.DB.prepare(
    `UPDATE drivers SET passcode_hash = ?, passcode_salt = ?, passcode_iterations = ?, passcode_kdf = ?, updated_at = ?
     WHERE user_id = ? AND company_id = ? AND login = 'passcode'`
  ).bind(hashed.hash, hashed.salt, hashed.iterations, hashed.kdf, now, id, gate.user.companyId).run();
  await revokeAll(env, id);
  const row = await loadDriver(env, gate.user.companyId, id);
  return json({ ok: true, driver: row ? driverJson(row) : null });
}
__name(setDriverPasscode, "setDriverPasscode");
async function clearDriverPasscode(request, env, id) {
  const gate = await passcodeDriver(request, env, id);
  if (isResponse(gate)) return gate;
  const now = Date.now();
  await env.DB.prepare(
    `UPDATE drivers SET passcode_hash = '', passcode_salt = '', passcode_iterations = 0, passcode_kdf = '', updated_at = ?
     WHERE user_id = ? AND company_id = ? AND login = 'passcode'`
  ).bind(now, id, gate.user.companyId).run();
  await revokeAll(env, id);
  const row = await loadDriver(env, gate.user.companyId, id);
  return json({ ok: true, driver: row ? driverJson(row) : null });
}
__name(clearDriverPasscode, "clearDriverPasscode");
async function deleteDriver(request, env, id) {
  const user = await authed(request, env, true);
  if (isResponse(user)) return user;
  const denied = fleetDrivers(user, "change");
  if (denied) return denied;
  const existing = await loadDriver(env, user.companyId, id);
  if (!existing || existing.role !== "driver") return fail(404, "Driver not found.");
  const now = Date.now();
  const name = existing.driver_name || str(existing.email, 80) || "Driver";
  const statements = [];
  if (existing.driver_login) {
    statements.push(env.DB.prepare(
      `UPDATE drivers SET deleted_at = ?, passcode_hash = '', passcode_salt = '', passcode_iterations = 0, passcode_kdf = '', updated_at = ?
       WHERE user_id = ? AND company_id = ? AND deleted_at IS NULL`
    ).bind(now, now, id, user.companyId));
  } else {
    statements.push(env.DB.prepare(
      `INSERT INTO drivers (user_id, company_id, name, vehicle, plate, login, deleted_at, created_at, updated_at)
       VALUES (?, ?, ?, '', '', 'email', ?, ?, ?)`
    ).bind(id, user.companyId, name, now, now, now));
  }
  // Upcoming work must not stay with someone who can no longer sign in.
  // Completed and cancelled rides keep driver_user_id so the name stays on the record.
  statements.push(env.DB.prepare(
    `UPDATE rides SET driver_user_id = NULL, updated_at = ?
     WHERE company_id = ? AND driver_user_id = ? AND status NOT IN ('completed', 'cancelled')`
  ).bind(now, user.companyId, id));
  statements.push(env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(id));
  statements.push(env.DB.prepare(
    `UPDATE driver_locations SET sharing = 0, lat = NULL, lng = NULL, acc = NULL, fix_at = NULL, saved_at = NULL, updated_at = ?
     WHERE user_id = ? AND company_id = ?`
  ).bind(now, id, user.companyId));
  statements.push(env.DB.prepare(
    "UPDATE location_links SET revoked_at = ? WHERE company_id = ? AND user_id = ? AND revoked_at IS NULL"
  ).bind(now, user.companyId, id));
  statements.push(env.DB.prepare("DELETE FROM push_subscriptions WHERE company_id = ? AND user_id = ?").bind(user.companyId, id));
  const results = await env.DB.batch(statements);
  const unassigned = results[1] && results[1].meta ? results[1].meta.changes || 0 : 0;
  // Migration 0021: nobody keeps a removed driver as their preferred driver. Separate from the batch so
  // removing a driver still works on a database that has not had 0021 applied yet.
  try {
    await env.DB.prepare("UPDATE clients SET preferred_driver_user_id = NULL WHERE company_id = ? AND preferred_driver_user_id = ?").bind(user.companyId, id).run();
  } catch (error) {
    if (!/no such column|preferred_driver/i.test(error instanceof Error ? error.message + " " + String(error.cause || "") : String(error))) throw error;
  }
  return json({ ok: true, unassignedRides: unassigned });
}
__name(deleteDriver, "deleteDriver");
async function getSettings(request, env) {
  const user = await authed(request, env, false);
  if (isResponse(user)) return user;
  const denied = ownerOnly(user);
  if (denied) return denied;
  const row = await loadSettings(env, user.companyId);
  if (!row) return fail(404, "Settings not found.");
  const bookingSlug = await ensureBookingSlug(env, user.companyId);
  return json({ ok: true, settings: { ...settingsJson(row), bookingSlug, bookingPath: bookingSlug ? "/book/" + bookingSlug + "/" : "" } });
}
__name(getSettings, "getSettings");
async function putSettings(request, env) {
  const user = await authed(request, env, true);
  if (isResponse(user)) return user;
  const denied = ownerOnly(user);
  if (denied) return denied;
  const existing = await loadSettings(env, user.companyId);
  if (!existing) return fail(404, "Settings not found.");
  const body = await readJson(request);
  if (isResponse(body)) return body;
  const businessName = str(body.businessName ?? existing.business_name, 80);
  const address = str(body.address ?? existing.address, 200);
  const phone = str(body.phone ?? existing.phone, 40);
  const emailRaw = body.email === void 0 ? existing.email : body.email;
  const email = emailRaw ? normEmail(emailRaw) : "";
  const website = str(body.website ?? existing.website, 120);
  const paymentInstructions = str(body.paymentInstructions ?? existing.payment_instructions, 500);
  const gratuityNote = str(body.gratuityNote ?? existing.gratuity_note, 160) || "Price does not include gratuity.";
  const terms = str(body.terms ?? existing.terms, 300) || "Due on receipt.";
  const prefix = str(body.prefix ?? existing.prefix, 8);
  let nextNumber = existing.next_number;
  if (body.nextNumber !== void 0) {
    const n = Number(body.nextNumber);
    if (!Number.isInteger(n) || n < 1 || n > 99999999) return fail(400, "The next invoice number must be a whole number.");
    nextNumber = n;
  }
  if (emailRaw && !email) return fail(400, "Enter a valid business email, or leave it blank.");
  let themeColor = existing.theme_color || "";
  if (body.themeColor !== undefined) {
    const normalized = normalizeThemeHex(body.themeColor);
    if (normalized === null) return fail(400, "Enter a color as a 6-digit hex code, like #0b0b0b.");
    themeColor = normalized;
  }
  let logo = existing.logo_data_url;
  if (body.logoDataUrl !== void 0) {
    if (body.logoDataUrl === "") logo = "";
    else if (typeof body.logoDataUrl !== "string" || body.logoDataUrl.length > 18e4 || !LOGO_RE.test(body.logoDataUrl)) {
      return fail(400, "The logo must be a PNG, JPG, or WebP image under about 120 KB.");
    } else logo = body.logoDataUrl;
  }
  let paymentMethods = parseStoredPaymentMethods(existing.payment_methods_json);
  if (body.paymentMethods !== void 0) {
    const checked = validatePaymentMethods(body.paymentMethods);
    if (checked.error) return fail(400, checked.error);
    paymentMethods = checked.methods;
  }
  let reviewUrl = null;
  if (body.reviewUrl !== void 0) {
    if (!("review_url" in existing)) return fail(409, "Saving a review link needs a database update first. Ask your Nudge Dispatch contact.");
    const checked = readReviewUrl(body.reviewUrl);
    if (checked.error) return fail(400, checked.error);
    reviewUrl = checked.url;
  }
  const now = Date.now();
  await env.DB.prepare(
    `UPDATE invoice_settings SET business_name = ?, address = ?, phone = ?, email = ?, website = ?, payment_instructions = ?,
      gratuity_note = ?, terms = ?, prefix = ?, next_number = ?, logo_data_url = ?, theme_color = ?, payment_methods_json = ?, updated_at = ? WHERE company_id = ?`
  ).bind(businessName, address, phone, email, website, paymentInstructions, gratuityNote, terms, prefix, nextNumber, logo, themeColor, JSON.stringify(paymentMethods), now, user.companyId).run();
  if (reviewUrl !== null) await env.DB.prepare("UPDATE invoice_settings SET review_url = ? WHERE company_id = ?").bind(reviewUrl, user.companyId).run();
  const row = await loadSettings(env, user.companyId);
  const bookingSlug = await ensureBookingSlug(env, user.companyId);
  return json({ ok: true, settings: row ? { ...settingsJson(row), bookingSlug, bookingPath: bookingSlug ? "/book/" + bookingSlug + "/" : "" } : null });
}
__name(putSettings, "putSettings");
function locationView(row, now) {
  if (!row || !row.sharing) return { sharing: false, fresh: false, stale: false, fixAt: null, lat: null, lng: null, acc: null };
  const age = row.fix_at === null ? Number.POSITIVE_INFINITY : now - row.fix_at;
  if (age > LOC_TTL_MS) return { sharing: true, fresh: false, stale: true, fixAt: null, lat: null, lng: null, acc: null };
  return {
    sharing: true,
    fresh: true,
    stale: age > LOC_STALE_MS,
    fixAt: row.fix_at,
    lat: row.lat,
    lng: row.lng,
    acc: row.acc
  };
}
__name(locationView, "locationView");
async function ownLocation(env, companyId, rideId, userId) {
  return env.DB.prepare(
    `SELECT user_id, company_id, ride_id, sharing, lat, lng, acc, fix_at, saved_at, updated_at
     FROM driver_locations WHERE company_id = ? AND ride_id = ? AND user_id = ?`
  ).bind(companyId, rideId, userId).first();
}
__name(ownLocation, "ownLocation");
async function stopSharing(env, userId, companyId) {
  const now = Date.now();
  await env.DB.prepare(
    `UPDATE driver_locations SET sharing = 0, lat = NULL, lng = NULL, acc = NULL, fix_at = NULL, saved_at = NULL, updated_at = ?
     WHERE user_id = ? AND company_id = ?`
  ).bind(now, userId, companyId).run();
}
__name(stopSharing, "stopSharing");
function requestedRideId(request, body) {
  const fromBody = body && typeof body.rideId === "string" ? body.rideId : "";
  const fromQuery = new URL(request.url).searchParams.get("rideId") || "";
  return fromBody || fromQuery;
}
__name(requestedRideId, "requestedRideId");
async function getLocation(request, env) {
  const user = await authed(request, env, false);
  if (isResponse(user)) return user;
  const ride = await ownedRide(env, user, requestedRideId(request));
  if (!ride) return fail(404, "Ride not found.");
  const now = Date.now();
  const row = await ownLocation(env, user.companyId, ride.id, user.userId);
  const links = await env.DB.prepare(
    "SELECT id, ride_id, expires_at, revoked_at, created_at FROM location_links WHERE company_id = ? AND ride_id = ? AND user_id = ? ORDER BY created_at DESC LIMIT 20"
  ).bind(user.companyId, ride.id, user.userId).all();
  return json({
    ok: true,
    location: locationView(row, now),
    links: (links.results || []).map((link) => ({ id: link.id, rideId: link.ride_id, expiresAt: link.expires_at, revokedAt: link.revoked_at, createdAt: link.created_at }))
  });
}
__name(getLocation, "getLocation");
async function setSharing(request, env) {
  const user = await authed(request, env, true);
  if (isResponse(user)) return user;
  const body = await readJson(request);
  if (isResponse(body)) return body;
  if (body.on !== true && body.on !== false) return fail(400, "Say whether location sharing is on.");
  const ride = await ownedRide(env, user, requestedRideId(request, body));
  if (!ride) return fail(404, "Ride not found.");
  const now = Date.now();
  if (!body.on) {
    await env.DB.prepare(
      `UPDATE driver_locations SET sharing = 0, lat = NULL, lng = NULL, acc = NULL, fix_at = NULL, saved_at = NULL, updated_at = ?
       WHERE company_id = ? AND ride_id = ? AND user_id = ?`
    ).bind(now, user.companyId, ride.id, user.userId).run();
  } else {
    await env.DB.prepare(
      `INSERT INTO driver_locations (company_id, ride_id, user_id, sharing, lat, lng, acc, fix_at, saved_at, updated_at)
       VALUES (?, ?, ?, 1, NULL, NULL, NULL, NULL, NULL, ?)
       ON CONFLICT(company_id, ride_id) DO UPDATE SET user_id = excluded.user_id, sharing = 1, updated_at = excluded.updated_at
       WHERE driver_locations.company_id = excluded.company_id AND driver_locations.ride_id = excluded.ride_id`
    ).bind(user.companyId, ride.id, user.userId, now).run();
  }
  const row = await ownLocation(env, user.companyId, ride.id, user.userId);
  return json({ ok: true, location: locationView(row, now) });
}
__name(setSharing, "setSharing");
async function postLocation(request, env) {
  const user = await authed(request, env, true);
  if (isResponse(user)) return user;
  const body = await readJson(request);
  if (isResponse(body)) return body;
  const ride = await ownedRide(env, user, requestedRideId(request, body));
  if (!ride) return fail(404, "Ride not found.");
  const now = Date.now();
  const current = await ownLocation(env, user.companyId, ride.id, user.userId);
  if (!current || !current.sharing) return fail(409, "Turn location sharing on before sending a position.");
  const fix = cleanFix(body, now);
  if (!fix) return fail(400, "That location fix cannot be used.");
  const prev = current.fix_at !== null && current.saved_at !== null && current.lat !== null && current.lng !== null ? { lat: current.lat, lng: current.lng, fixAt: current.fix_at, savedAt: current.saved_at } : null;
  if (!shouldWriteLocation(prev, fix, now)) {
    return json({ ok: true, saved: false, location: locationView(current, now) });
  }
  await env.DB.prepare(
    `UPDATE driver_locations SET lat = ?, lng = ?, acc = ?, fix_at = ?, saved_at = ?, updated_at = ?
     WHERE company_id = ? AND ride_id = ? AND user_id = ? AND sharing = 1`
  ).bind(fix.lat, fix.lng, fix.acc, fix.fixAt, now, now, user.companyId, ride.id, user.userId).run();
  const row = await ownLocation(env, user.companyId, ride.id, user.userId);
  return json({ ok: true, saved: true, location: locationView(row, now) });
}
__name(postLocation, "postLocation");
async function createLocationLink(request, env) {
  const user = await authed(request, env, true);
  if (isResponse(user)) return user;
  const body = await readJson(request);
  if (isResponse(body)) return body;
  const ride = await ownedRide(env, user, requestedRideId(request, body));
  if (!ride) return fail(404, "Ride not found.");
  const token = randomToken();
  const now = Date.now();
  const id = crypto.randomUUID();
  const expiresAt = now + LOCATION_LINK_MS;
  await env.DB.prepare(
    "INSERT INTO location_links (id, company_id, ride_id, user_id, token_hash, expires_at, revoked_at, created_at) VALUES (?, ?, ?, ?, ?, ?, NULL, ?)"
  ).bind(id, user.companyId, ride.id, user.userId, await sha256Hex(token), expiresAt, now).run();
  return json({ ok: true, link: { id, rideId: ride.id, token, expiresAt, path: "/#/where/" + token } }, 201);
}
__name(createLocationLink, "createLocationLink");
async function revokeLocationLink(request, env, id) {
  const user = await authed(request, env, true);
  if (isResponse(user)) return user;
  const now = Date.now();
  const result = await env.DB.prepare(
    "UPDATE location_links SET revoked_at = ? WHERE id = ? AND company_id = ? AND user_id = ? AND revoked_at IS NULL"
  ).bind(now, id, user.companyId, user.userId).run();
  if (!result.meta.changes) return fail(404, "Link not found.");
  return json({ ok: true });
}
__name(revokeLocationLink, "revokeLocationLink");
async function viewLocation(env, token) {
  const now = Date.now();
  const link = await env.DB.prepare(
    `SELECT l.company_id, l.user_id, l.ride_id, l.expires_at, l.revoked_at
     FROM location_links l
     JOIN rides r ON r.id = l.ride_id AND r.company_id = l.company_id
     WHERE l.token_hash = ?`
  ).bind(await sha256Hex(token)).first();
  if (!link || link.revoked_at !== null || link.expires_at <= now) return fail(404, "This location link is not active.");
  const row = await ownLocation(env, link.company_id, link.ride_id, link.user_id);
  return json({ ok: true, location: locationView(row, now) });
}
__name(viewLocation, "viewLocation");

// ---- Driver ride alerts: Web Push (draft Nov 19, 2026; see app/push.js, migrations/0017) ----
// A push never blocks or fails the request that caused it: it runs in ctx.waitUntil after the response.
var REQUEST_CTX = new WeakMap();
function inBackground(request, task) {
  const p = Promise.resolve().then(task).catch((error) => {
    console.log(JSON.stringify({ level: "error", msg: "push", name: error instanceof Error ? error.name : "Error" }));
  });
  const ctx = request ? REQUEST_CTX.get(request) : null;
  if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(p);
  return p;
}
__name(inBackground, "inBackground");
var PUSH_MAX_DEVICES = 10;
var PUSH_MAX_FAILS = 20;
// FCM can answer 410 for a few seconds right after a browser subscribes, before the new token propagates.
// A brand-new subscription is only counted as a failure then; after this window 404/410 deletes it.
var PUSH_NEW_GRACE_MS = 10 * 60 * 1e3;
async function pushToUser(env, companyId, userId, payload, opts) {
  const out = { devices: 0, sent: 0, failed: 0, removed: 0 };
  if (!vapidConfigured(env) || !userId) return out;
  const rows = (await env.DB.prepare(
    "SELECT id, endpoint, p256dh, auth, fail_count, created_at FROM push_subscriptions WHERE company_id = ? AND user_id = ? ORDER BY created_at DESC LIMIT ?"
  ).bind(companyId, userId, PUSH_MAX_DEVICES).all()).results || [];
  out.devices = rows.length;
  await Promise.all(rows.map(async (sub) => {
    if (endpointProblem(env, sub.endpoint)) {
      await env.DB.prepare("DELETE FROM push_subscriptions WHERE id = ?").bind(sub.id).run();
      out.removed++;
      return;
    }
    const result = await sendPush(env, sub, payload, opts);
    if (result.ok) {
      out.sent++;
      await env.DB.prepare("UPDATE push_subscriptions SET last_ok = ?, fail_count = 0 WHERE id = ?").bind(Date.now(), sub.id).run();
    } else if ((result.gone && Date.now() - (sub.created_at || 0) > PUSH_NEW_GRACE_MS) || (sub.fail_count || 0) + 1 >= PUSH_MAX_FAILS) {
      out.removed++;
      await env.DB.prepare("DELETE FROM push_subscriptions WHERE id = ?").bind(sub.id).run();
    } else {
      out.failed++;
      await env.DB.prepare("UPDATE push_subscriptions SET fail_count = fail_count + 1 WHERE id = ?").bind(sub.id).run();
    }
  }));
  console.log(JSON.stringify({ level: "info", msg: "push", kind: payload.kind, ...out }));
  return out;
}
__name(pushToUser, "pushToUser");
async function notifyRideDriver(env, companyId, rideId, driverId, kind) {
  const ride = await env.DB.prepare("SELECT id, pickup_date, pickup_time, pickup, status, driver_user_id FROM rides WHERE company_id = ? AND id = ?").bind(companyId, rideId).first();
  if (!ride) return null;
  // Only alert for an assignment that is still true when the background task runs.
  if (kind === "assigned" && (ride.driver_user_id !== driverId || ride.status === "completed" || ride.status === "cancelled")) return null;
  const company = await env.DB.prepare("SELECT name FROM companies WHERE id = ?").bind(companyId).first();
  const payload = rideAlertPayload(kind, ride, company ? company.name : "");
  return pushToUser(env, companyId, driverId, payload, {
    ttl: kind === "assigned" ? 6 * 60 * 60 : 60 * 60,
    urgency: kind === "assigned" ? "high" : "normal",
    topic: String(rideId).replace(/-/g, "").slice(0, 32),
  });
}
__name(notifyRideDriver, "notifyRideDriver");
// ---- Owner calendar feed (batch E, migration 0029_calendar_feed) ----
// /cal/<token>.ics is read only and needs no login: the unguessable token is the credential (256 random bits, stored
// only as a hash). It lists the company's confirmed rides with first name + last initial, never a phone or email.
var calendarFeedCache = { ok: false, at: 0 };
async function hasCalendarFeedTable(env) {
  if (calendarFeedCache.ok) return true;
  if (Date.now() - calendarFeedCache.at < 30e3) return false;
  calendarFeedCache.at = Date.now();
  try {
    await env.DB.prepare("SELECT id FROM calendar_feed_tokens LIMIT 1").first();
    calendarFeedCache.ok = true;
    return true;
  } catch {
    return false;
  }
}
__name(hasCalendarFeedTable, "hasCalendarFeedTable");
async function calendarFeedStatus(request, env) {
  const user = await authed(request, env, false);
  if (isResponse(user)) return user;
  const denied = ownerOnly(user);
  if (denied) return denied;
  if (!await hasCalendarFeedTable(env)) return json({ ok: true, ready: false, active: false });
  const row = await env.DB.prepare("SELECT created_at, last_used_at FROM calendar_feed_tokens WHERE company_id = ? AND user_id = ? AND revoked_at IS NULL").bind(user.companyId, user.userId).first();
  return json({ ok: true, ready: true, active: !!row, createdAt: row ? row.created_at : null, lastUsedAt: row ? row.last_used_at : null });
}
__name(calendarFeedStatus, "calendarFeedStatus");
// Create or replace this owner's link. The old one stops working at once. The new link is returned here and never again.
async function calendarFeedCreate(request, env) {
  const user = await authed(request, env, true);
  if (isResponse(user)) return user;
  const denied = ownerOnly(user);
  if (denied) return denied;
  if (!await hasCalendarFeedTable(env)) return fail(409, "The calendar link needs a database update first. Ask your Nudge Dispatch contact.");
  if (!await limitHit(env, "calfeed:" + user.userId, 10, 60 * 60 * 1e3)) return fail(429, "Too many new links. Try again in an hour.");
  const token = randomToken();
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare("UPDATE calendar_feed_tokens SET revoked_at = ? WHERE company_id = ? AND user_id = ? AND revoked_at IS NULL").bind(now, user.companyId, user.userId),
    env.DB.prepare("INSERT INTO calendar_feed_tokens (id, company_id, user_id, token_hash, created_at) VALUES (?, ?, ?, ?, ?)").bind(crypto.randomUUID(), user.companyId, user.userId, await sha256Hex("calfeed:" + token), now)
  ]);
  await writeAudit(env, user.userId, "calendar_feed.create", "company", user.companyId, {});
  const origin = new URL(request.url).origin;
  return json({ ok: true, active: true, createdAt: now, url: origin + "/cal/" + token + ".ics" }, 201, { "cache-control": "no-store" });
}
__name(calendarFeedCreate, "calendarFeedCreate");
async function calendarFeedRevoke(request, env) {
  const user = await authed(request, env, true);
  if (isResponse(user)) return user;
  const denied = ownerOnly(user);
  if (denied) return denied;
  if (!await hasCalendarFeedTable(env)) return json({ ok: true, active: false });
  await env.DB.prepare("UPDATE calendar_feed_tokens SET revoked_at = ? WHERE company_id = ? AND user_id = ? AND revoked_at IS NULL").bind(Date.now(), user.companyId, user.userId).run();
  await writeAudit(env, user.userId, "calendar_feed.revoke", "company", user.companyId, {});
  return json({ ok: true, active: false });
}
__name(calendarFeedRevoke, "calendarFeedRevoke");
function feedNotFound() {
  return new Response("Not found", { status: 404, headers: securityHeaders("text/plain; charset=utf-8", "no-store", { "x-robots-tag": "noindex, nofollow" }) });
}
__name(feedNotFound, "feedNotFound");
async function serveCalendarFeed(request, env, token) {
  if (request.method !== "GET" && request.method !== "HEAD") return new Response("Method not allowed", { status: 405, headers: securityHeaders("text/plain; charset=utf-8", "no-store") });
  if (!FEED_TOKEN_RE.test(token) || !await hasCalendarFeedTable(env)) return feedNotFound();
  if (!await rateLimitAllow(env, "calfeed-ip:" + await sha256Hex("calfeed-ip:" + clientIp(request)), 15 * 60 * 1e3, 120)) {
    return new Response("Too many requests", { status: 429, headers: securityHeaders("text/plain; charset=utf-8", "no-store", { "retry-after": "900" }) });
  }
  const hash = await sha256Hex("calfeed:" + token);
  const link = await env.DB.prepare(
    `SELECT t.id, t.company_id, t.last_used_at, c.name AS company_name, c.status AS company_status, s.business_name
     FROM calendar_feed_tokens t
     JOIN memberships m ON m.company_id = t.company_id AND m.user_id = t.user_id AND m.role = 'owner'
     JOIN companies c ON c.id = t.company_id
     LEFT JOIN invoice_settings s ON s.company_id = t.company_id
     WHERE t.token_hash = ? AND t.revoked_at IS NULL`
  ).bind(hash).first();
  if (!link || link.company_status === "suspended") return feedNotFound();
  const now = Date.now();
  if (!link.last_used_at || now - link.last_used_at > 60 * 60 * 1e3) {
    await env.DB.prepare("UPDATE calendar_feed_tokens SET last_used_at = ? WHERE id = ?").bind(now, link.id).run();
  }
  const from = addDays(todayInZone(now), -FEED_DAYS_BACK);
  const to = addDays(todayInZone(now), FEED_DAYS_AHEAD);
  const rows = await env.DB.prepare(
    `SELECT r.id, r.pickup_date, r.pickup_time, r.pickup, r.dropoff, r.passengers, r.flight, r.trip_type, r.hours, r.stops_json,
            r.return_date, r.return_time, r.updated_at, c.name AS client_name, d.name AS driver_name
     FROM rides r JOIN clients c ON c.id = r.client_id AND c.company_id = r.company_id
     LEFT JOIN drivers d ON d.user_id = r.driver_user_id AND d.company_id = r.company_id
     WHERE r.company_id = ? AND r.pickup_date >= ? AND r.pickup_date <= ? AND r.status <> 'cancelled' AND COALESCE(r.approval, '') NOT IN ('requested', 'declined')
     ORDER BY r.pickup_date, r.pickup_time LIMIT ?`
  ).bind(link.company_id, from, to, FEED_MAX_RIDES).all();
  const body = buildFeed({ companyName: link.business_name || link.company_name || "", rides: rows.results || [], origin: new URL(request.url).origin, nowMs: now });
  return new Response(request.method === "HEAD" ? null : body, {
    status: 200,
    headers: { "content-type": "text/calendar; charset=utf-8", "cache-control": "private, no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "x-robots-tag": "noindex, nofollow", "content-disposition": 'inline; filename="rides.ics"' }
  });
}
__name(serveCalendarFeed, "serveCalendarFeed");
// Batch E: a new booking-page request alerts the company owners who turned alerts on. The lock screen shows the pickup
// time and area only: no rider name, phone, email or address. No push keys or no subscribed owner means nothing happens.
async function notifyOwnersNewRequest(env, companyId, rideId) {
  if (!vapidConfigured(env)) return null;
  const ride = await env.DB.prepare("SELECT id, pickup_date, pickup_time, pickup, status, approval FROM rides WHERE company_id = ? AND id = ?").bind(companyId, rideId).first();
  if (!ride || ride.approval !== "requested") return null;
  const owners = (await env.DB.prepare(
    "SELECT DISTINCT m.user_id FROM memberships m JOIN push_subscriptions p ON p.company_id = m.company_id AND p.user_id = m.user_id WHERE m.company_id = ? AND m.role = 'owner'"
  ).bind(companyId).all()).results || [];
  if (!owners.length) return null;
  const company = await env.DB.prepare("SELECT name FROM companies WHERE id = ?").bind(companyId).first();
  const payload = rideAlertPayload("request", ride, company ? company.name : "");
  const results = [];
  for (const row of owners) {
    results.push(await pushToUser(env, companyId, row.user_id, payload, { ttl: 6 * 60 * 60, urgency: "high", topic: String(rideId).replace(/-/g, "").slice(0, 32) }));
  }
  return results;
}
__name(notifyOwnersNewRequest, "notifyOwnersNewRequest");
// Ride confirmation replies: the same owner push alerts as new booking requests (owners who turned them on).
async function notifyOwnersRide(env, companyId, rideId, kind) {
  if (!vapidConfigured(env)) return null;
  const ride = await env.DB.prepare("SELECT id, pickup_date, pickup_time, pickup, status, approval FROM rides WHERE company_id = ? AND id = ?").bind(companyId, rideId).first();
  if (!ride || ride.status !== "scheduled") return null;
  const owners = (await env.DB.prepare(
    "SELECT DISTINCT m.user_id FROM memberships m JOIN push_subscriptions p ON p.company_id = m.company_id AND p.user_id = m.user_id WHERE m.company_id = ? AND m.role = 'owner'"
  ).bind(companyId).all()).results || [];
  if (!owners.length) return null;
  const company = await env.DB.prepare("SELECT name FROM companies WHERE id = ?").bind(companyId).first();
  const payload = rideAlertPayload(kind, ride, company ? company.name : "");
  const results = [];
  for (const row of owners) results.push(await pushToUser(env, companyId, row.user_id, payload, { ttl: 6 * 60 * 60, urgency: "high", topic: String(rideId).replace(/-/g, "").slice(0, 32) }));
  return results;
}
__name(notifyOwnersRide, "notifyOwnersRide");
function queueRideAlert(request, env, user, rideId, driverId, kind) {
  // Trip report (migration 0025): every assignment also writes a point-in-time trip record, even when push is off.
  if (kind === "assigned" && driverId && user) inBackground(request, () => snapshotRide(env, user, rideId, "assigned"));
  if (!driverId || !user || !vapidConfigured(env)) return null;
  if (driverId === user.userId) return null;
  return inBackground(request, () => notifyRideDriver(env, user.companyId, rideId, driverId, kind));
}
__name(queueRideAlert, "queueRideAlert");
// Drivers get assignment alerts; owners can opt in to new booking request alerts (batch E). Each phone chooses by subscribing.
function alertUserOnly(user) {
  return user.role === "driver" || user.role === "owner" ? null : fail(403, "Alerts are for drivers and owners.");
}
__name(alertUserOnly, "alertUserOnly");
async function pushConfig(request, env) {
  const user = await authed(request, env, false);
  if (isResponse(user)) return user;
  const enabled = vapidConfigured(env) && (user.role === "driver" || user.role === "owner");
  let devices = 0;
  if (enabled) {
    const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM push_subscriptions WHERE company_id = ? AND user_id = ?").bind(user.companyId, user.userId).first();
    devices = row ? row.n : 0;
  }
  return json({ ok: true, enabled, publicKey: enabled ? env.VAPID_PUBLIC_KEY : "", devices, role: user.role });
}
__name(pushConfig, "pushConfig");
async function pushSubscribe(request, env) {
  const user = await authed(request, env, true);
  if (isResponse(user)) return user;
  const denied = alertUserOnly(user);
  if (denied) return denied;
  if (!vapidConfigured(env)) return fail(503, "Ride alerts are not set up yet.");
  const body = await readJson(request);
  if (isResponse(body)) return body;
  const endpoint = typeof body.endpoint === "string" ? body.endpoint.trim() : "";
  const keys = body.keys && typeof body.keys === "object" ? body.keys : {};
  const p256dh = typeof keys.p256dh === "string" ? keys.p256dh.trim() : "";
  const auth = typeof keys.auth === "string" ? keys.auth.trim() : "";
  if (endpointProblem(env, endpoint)) return fail(400, "This browser's alert service is not supported. Try Chrome, Safari, Edge, or Firefox.");
  if (subscriptionKeysProblem(p256dh, auth)) return fail(400, "That alert subscription is not valid. Turn alerts off and on again.");
  const platform = str(body.platform, 20).toLowerCase().replace(/[^a-z]/g, "");
  const now = Date.now();
  await env.DB.prepare(
    `INSERT INTO push_subscriptions (id, company_id, user_id, endpoint, p256dh, auth, platform, created_at, last_ok, fail_count)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, 0)
     ON CONFLICT(endpoint) DO UPDATE SET company_id = excluded.company_id, user_id = excluded.user_id, p256dh = excluded.p256dh,
       auth = excluded.auth, platform = excluded.platform, created_at = excluded.created_at, fail_count = 0`
  ).bind(crypto.randomUUID(), user.companyId, user.userId, endpoint, p256dh, auth, platform, now).run();
  // Keep the newest few devices per driver.
  await env.DB.prepare(
    `DELETE FROM push_subscriptions WHERE company_id = ? AND user_id = ? AND id NOT IN
       (SELECT id FROM push_subscriptions WHERE company_id = ? AND user_id = ? ORDER BY created_at DESC LIMIT ?)`
  ).bind(user.companyId, user.userId, user.companyId, user.userId, PUSH_MAX_DEVICES).run();
  const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM push_subscriptions WHERE company_id = ? AND user_id = ?").bind(user.companyId, user.userId).first();
  return json({ ok: true, devices: row ? row.n : 1 }, 201);
}
__name(pushSubscribe, "pushSubscribe");
async function pushUnsubscribe(request, env) {
  const user = await authed(request, env, true);
  if (isResponse(user)) return user;
  const body = await readJson(request);
  if (isResponse(body)) return body;
  const endpoint = typeof body.endpoint === "string" ? body.endpoint.trim() : "";
  if (!endpoint) return fail(400, "Missing endpoint.");
  await env.DB.prepare("DELETE FROM push_subscriptions WHERE company_id = ? AND user_id = ? AND endpoint = ?").bind(user.companyId, user.userId, endpoint).run();
  return json({ ok: true });
}
__name(pushUnsubscribe, "pushUnsubscribe");
async function pushTest(request, env) {
  const user = await authed(request, env, true);
  if (isResponse(user)) return user;
  const denied = alertUserOnly(user);
  if (denied) return denied;
  if (!vapidConfigured(env)) return fail(503, "Ride alerts are not set up yet.");
  if (!await limitHit(env, "pushtest:" + user.userId, 6, 10 * 60 * 1e3)) return fail(429, "Too many test alerts. Try again in a few minutes.");
  const result = await pushToUser(env, user.companyId, user.userId, rideAlertPayload("test", {}), { ttl: 120, urgency: "high", topic: "" });
  if (!result.devices) return fail(409, "Turn on ride alerts on this phone first.");
  return json({ ok: true, ...result });
}
__name(pushTest, "pushTest");

function base64Bytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// src/shell.ts
import { cbSearch, cbSend, cbList, cbGet, cbCancel, ownerInbox, ownerAccept, ownerDecline, runCbExpiry } from "./concierge-booking-api.js";
import { makeCbExtras, cbFavorites, cbFavoriteAdd, cbFavoriteRemove, cbEarnings, ownerCbEarnings } from "./concierge-extras-api.js";
import indexHtml from "./index.html";
import appCss from "./app.css";
import appJsMain from "./client-app.txt";
import passwordEyeJs from "./client-password-eye.txt";
import tripReportJs from "./client-trip-report.txt";
import conciergeOwnerJs from "./client-concierge-owner.txt";
import conciergeAdminJs from "./client-concierge-admin.txt";
import signupHtml from "./signup.html";
import signupJs from "./client-signup.txt";
import swJs from "./client-sw.txt";
import robotsTxt from "./robots.txt";
import manifest from "./manifest.webmanifest";
import wordmark from "./brand/wordmark.svg";
import wordmarkOnDark from "./brand/wordmark-on-dark.svg";
import mark from "./brand/mark.svg";
import appleTouch from "./icons/apple-touch-icon.png";
import icon192 from "./icons/icon-192.png";
import icon512 from "./icons/icon-512.png";
import icon192Maskable from "./icons/icon-192-maskable.png";
import icon512Maskable from "./icons/icon-512-maskable.png";
import bookHtml from "./book.html";
import receiptHtml from "./receipt.html";
import receiptJs from "./client-receipt.txt";
import confirmHtml from "./confirm.html";
import confirmJs from "./client-confirm.txt";
import { makeRideReminders } from "./ride-reminders-api.js";
import { nearestSameNamePlace, isBarePlaceName, lookupPoint, suggestPlacesWithIds, orderSuggestionsNearBase, igMapsHeaders } from "./geocode.js";
import bookJsMain from "./client-book.txt";
import bookCanvasJs from "./client-book-canvas.txt";
import bookSwJs from "./client-book-sw.txt";
import assistedBookJs from "./client-assisted.txt";
import assistedBookCss from "./assisted-book.css";
import { composeLogoIcon } from "./icon-compose.js";
import { RIDES_TAB_LIMIT, RIDES_ALL_PAGE, ridesTab, findDriverOverlap, conflictMessage, readBags, readSource, newPasswordProblem } from "./ride-tools.js";
import bookQrJs from "./client-book-qr.txt";
import bookQrSwJs from "./client-book-qr-sw.txt";
import bookQrCss from "./book-qr.css";
import { bookingUrlFor, qrSvg, qrPng, qrManifest, qrPageHtml, qrUnavailableHtml } from "./booking-qr.js";
import { readAnalyticsId, storedAnalyticsId, allowAnalyticsCsp, withAnalyticsHtml, analyticsLoaderJs } from "./analytics-tag.js";
import { validateRateSheet, sheetForEditor, publicSheetInfo, computeQuote, needsDistance, formatCents, TRIP_TYPES, TRIP_LABELS } from "./quote-engine.js";
import { trialState, trialBanner, trialBlockedMessage, applyTrialChange, trialJson, TRIAL_RIDE_LIMIT, TRIAL_TIME_LIMIT_DAYS, TRIAL_CANCEL_MODE, TRIAL_STRIPE_HORIZON_DAYS, CANCEL_REASONS, canCancelTrial, canCancelPaid, trialCancelColumns, cancelFeedback, stripeTrialEnd, isAutoTrial, moveBackToTrial, trialCompletedRideSql } from "./trial.js";
import { shouldSplitRoundTrip, splitRoundTripFareCents, roundTripGroupId, flipAirport, isSplitLeg } from "./round-trip-legs.js";
import {
  BOOKING_ID_RE, bookingIdFor, readOnCallFlag, readMirrorStopsFlag, wantsTwoLegBooking, buildLeg2Defaults,
  legLifecycleStatus, deriveBookingStatus, shouldSurfaceLegInDriverView, readMoneyCents
} from "./round-trip-bookings.js";
import { billingAccess, billingBanner, lockedView, lockedMessage } from "./access.js";
import { normPlan, planOf, kindForPlan, smsAllowed, smsOn, billingJson, payingNow, smsEnableProblem, SMS_NOT_PAYING_NOTE, SMS_FREE_ACCOUNT_NOTE, stripe, stripeKeyProblem, stripeKeyClass, stripeKeyMode, stripeWebhookMode, billingConnection, StripeError, pricesByLookup, pricesWithProducts, smsSetupPromoCode, isCardPaymentMethod, cardOnlyPaymentConfig, findPromotion, couponCoversProduct, smsSetupInvoiceItem, normSetupFee, setupFeeOf, setupFeeFromBody, setupPromoCode, cardSummary, paymentMethodJson, subscriptionPlanItems, smsLookupKeys, reportSmsUsage, LOOKUP, SMS_METER_EVENT, SMS_PRICE_TEXT, SMS_COMING_SOON, PLAN_LABELS } from "./billing.js";
import { assistedActive, assistedChatOrigin, assistedEnableProblem, assistedJson, assistedLinePaidThrough, assistedPaid, assistedPriceId, grantOf, parseAssistedConfig, sanitizeAssistedConfig, ASSISTED_BOOKING_GRANTS, ASSISTED_UNAVAILABLE_NOTE } from "./assisted-booking.js";
import { verifyStripeSignature, HANDLED_EVENTS, subStatusToBilling, refsOf, paidThroughMs, webhookLivemodeDecision } from "./stripe_webhook.js";
import { usCanadaE164, onMyWayMessage, arrivedMessage, sendBlandSms, textingProblem, recipientProblem, smsMode } from "./sms.js";
import { meetingPointForArrived } from "./progress-nav.js";
import { readAddons, storedAddons, addonTotalCents, addonTextLines, qrSvgOf, invoiceLinkMessage, reviewMessage, readReviewUrl, buildInvoicePdf } from "./invoice-extras.js";
import { buildFeed, FEED_TOKEN_RE, FEED_DAYS_BACK, FEED_DAYS_AHEAD, FEED_MAX_RIDES } from "./calendar-feed.js";
import { readSchedule, parseDayList, matchDate, pendingOccurrences, describeSchedule, monthEndNote, todayInZone, addDays, shortDate, MAX_LOOKAHEAD_DAYS } from "./schedules.js";
import { bookingShortName, applyBookingPageHtml } from "./booking-shell.js";
import { publicWebsiteUrl } from "./public-website.js";
import { isListedPlatformAdmin } from "./platform-admin.js";
import { BOOKING_SLUG_RE, BOOKING_RESERVED, slugBase as slugBaseFromName, slugProblem, normalizeSlug } from "./slug.js";
import { normalizeThemeHex, themeVars, themeCss } from "./theme.js";
import { parseBrand, brandCss, brandQrCss, brandChrome, brandColorScheme, brandRenders, brandJson, brandContrastProblems, deriveBrand, simpleOf, pairOf, FONT_PAIRS, BRAND_FONT_PATH } from "./brand.js";
import { BRAND_FONT_FILES } from "./fonts/brand-fonts.js";
import { suggestBrand, SuggestError } from "./brand-suggest.js";
import { sendPush, vapidConfigured, endpointProblem, subscriptionKeysProblem, rideAlertPayload } from "./push.js";
import { RIDE_ALERT_MP3_B64, RIDE_ALERT_OGG_B64 } from "./sounds/ride-alert-audio.js";
import { PayPalError, paypalServerMode, paypalServerProblem, allowedAppModes, validateCredentialsInput, credentialsSummary, saveCredentials, removeCredentials, loadPayPalCredentials, testConnection, PAYPAL_WEBHOOK_EVENTS, buildPayPalInvoice, createAndSendInvoice, validRiderEmail, safePayerUrl, PAYPAL_STATUS_LABELS, PAYPAL_OPEN_STATUSES, payPalOutcome, eventInvoice, verifyWebhook, fetchPayPalInvoice } from "./paypal.js";
import { SAAS_NOTICE_VERSION, SAAS_NOTICE_AUDIT_ACTION, PUBLIC_BILLING_PLAN, SIGNUP_TERMS_VERSION, TERMS_CONSENT_ERROR, SIGNUP_TTL_MS, SIGNUP_RATE_WINDOW_MS, SIGNUP_POST_MAX, SIGNUP_SLUG_MAX, signupPublicConfig, signupFieldProblems, signupWantsSms, suggestedSlug, checkoutParams, trialSubscriptionParams, isSignupCheckout, signupSessionProblem, verifyTurnstile, normSignupEmail, normalizeSignupPhone, bookingPreviewUrl } from "./signup.js";
import { driverFields, passcodeProblem, isRosterEmail, rosterEmailFor } from "./drivers.js";
import { validateAirportConfig, validateCapacities, publicAirportInfo, readAirportChoice, airportSummary, riderMeetingNote, parseStoredAirport, fleetClasses, bookableVehicles, vehiclesForPassengers, vehicleForPassengers, seatsFor, vehicleClassOf, presetConfig, DEFAULT_CAPACITIES } from "./airport-booking.js";
import { validatePaymentMethods, parseStoredPaymentMethods, payOptions, payLines } from "./payment-methods.js";
import { tripPoints, freshDriverFix, staticMapQuery, mapCacheId, isImageResponse } from "./ride-map.js";
import { readStops, stopsToStored, parseStoredStops, stopLines, stopsCell, STOPS_PRICE_MESSAGE } from "./stops.js";
import { adminMe as cadMe, adminOverview as cadOverview, adminHotelCreate as cadHotelCreate, adminHotelUpdate as cadHotelUpdate, adminHotelStatus as cadHotelStatus, adminConciergeCreate as cadConciergeCreate, adminConciergeInvite as cadConciergeInvite, adminConciergeCancel as cadConciergeCancel, adminConciergeStatus as cadConciergeStatus, adminRequests as cadRequests, adminPlaces as cadPlaces } from "./concierge-admin-api.js";
import { cbReady, cbStatus, cbLogin, cbLogout, cbMe, cbSetup, adminCbHotel, adminCbConcierge, adminCbConciergeStatus, adminCbSettings, getCbNetwork, putCbNetwork } from "./concierge-api.js";
import conciergeHtml from "./concierge.html";
import conciergeJs from "./client-concierge.txt";
import conciergeCss from "./concierge.css";
import conciergeManifest from "./concierge.webmanifest";
import { snapshotRide, recordRideStep, tripReport, tripReportExport, dutyMine, dutyTap, dutyCorrect } from "./trip-report-api.js";
import { driverAssignBlock, myDocs, uploadMyDoc, docFile, ownerDocs, ownerDocsBadge, reviewDoc, setDocsRequired, platformDocs, platformCompanyDocs, platformDocFile, platformDocAudit, getTripLog, postTripLog, platformTripLog, logProgress } from "./driver-docs-api.js";
import { flightProvider, fetchFlightSnapshot, flightAlerts, flightRules, normalizeFlight, shouldWatch } from "./flight-alerts.js";
var CSP = "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; manifest-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
var CSP_SIGNUP = "default-src 'self'; img-src 'self' data: https://challenges.cloudflare.com; style-src 'self' https://challenges.cloudflare.com; script-src 'self' https://challenges.cloudflare.com; connect-src 'self' https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com; manifest-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self' https://checkout.stripe.com";
// The booking script is the page script plus the canvas painter that keeps filled buttons and chips
// from being recolored by Samsung Internet "dark sites" (see client-book-canvas.txt).
const bookJs = bookJsMain + "\n;\n" + bookCanvasJs;
// The page script plus the trip report screens (client-trip-report.txt), served together as /app.js.
// ...plus the concierge network card and concierge requests (client-concierge-owner.txt).
const appJs = passwordEyeJs + "\n;\n" + appJsMain + "\n;\n" + tripReportJs + "\n;\n" + conciergeOwnerJs + "\n;\n" + conciergeAdminJs;
var FILES = {
  "/": { body: indexHtml, type: "text/html; charset=utf-8", cache: "no-cache" },
  "/index.html": { body: indexHtml, type: "text/html; charset=utf-8", cache: "no-cache" },
  "/app.css": { body: appCss, type: "text/css; charset=utf-8", cache: "public, max-age=300" },
  "/app.js": { body: appJs, type: "text/javascript; charset=utf-8", cache: "no-cache" },
  "/sw.js": { body: swJs, type: "text/javascript; charset=utf-8", cache: "no-cache" },
  "/sounds/ride-alert.mp3": { body: base64Bytes(RIDE_ALERT_MP3_B64), type: "audio/mpeg", cache: "public, max-age=86400" },
  "/sounds/ride-alert.ogg": { body: base64Bytes(RIDE_ALERT_OGG_B64), type: "audio/ogg", cache: "public, max-age=86400" },
  "/robots.txt": { body: robotsTxt, type: "text/plain; charset=utf-8", cache: "public, max-age=300" },
  "/manifest.webmanifest": { body: manifest, type: "application/manifest+json", cache: "public, max-age=300" },
  "/brand/wordmark.svg": { body: wordmark, type: "image/svg+xml", cache: "public, max-age=300" },
  "/brand/wordmark-on-dark.svg": { body: wordmarkOnDark, type: "image/svg+xml", cache: "public, max-age=300" },
  "/brand/mark.svg": { body: mark, type: "image/svg+xml", cache: "public, max-age=300" },
  "/icons/apple-touch-icon.png": { body: appleTouch, type: "image/png", cache: "public, max-age=300" },
  "/icons/icon-192.png": { body: icon192, type: "image/png", cache: "public, max-age=300" },
  "/icons/icon-512.png": { body: icon512, type: "image/png", cache: "public, max-age=300" },
  "/icons/icon-192-maskable.png": { body: icon192Maskable, type: "image/png", cache: "public, max-age=300" },
  "/icons/icon-512-maskable.png": { body: icon512Maskable, type: "image/png", cache: "public, max-age=300" },
  "/book.js": { body: bookJs, type: "text/javascript; charset=utf-8", cache: "no-store" },
  "/assisted-book.js": { body: assistedBookJs, type: "text/javascript; charset=utf-8", cache: "no-cache" },
  "/assisted-book.css": { body: assistedBookCss, type: "text/css; charset=utf-8", cache: "no-cache" },
  "/book-qr.js": { body: bookQrJs, type: "text/javascript; charset=utf-8", cache: "no-cache" },
  "/book-qr.css": { body: bookQrCss, type: "text/css; charset=utf-8", cache: "no-cache" },
  "/receipt.js": { body: receiptJs, type: "text/javascript; charset=utf-8", cache: "no-cache" },
  "/confirm.js": { body: confirmJs, type: "text/javascript; charset=utf-8", cache: "no-cache" },
  "/signup.js": { body: passwordEyeJs + "\n;\n" + signupJs, type: "text/javascript; charset=utf-8", cache: "no-cache" },
  // Concierge app (one shared app with its own sign-in). Same strict CSP as the owner app.
  "/concierge": { body: conciergeHtml, type: "text/html; charset=utf-8", cache: "no-cache" },
  "/concierge.js": { body: passwordEyeJs + "\n;\n" + conciergeJs, type: "text/javascript; charset=utf-8", cache: "no-cache" },
  "/concierge.css": { body: conciergeCss, type: "text/css; charset=utf-8", cache: "no-cache" },
  "/concierge.webmanifest": { body: conciergeManifest, type: "application/manifest+json", cache: "public, max-age=300" }
};
function assetTag(s) {
  let h = 0;
  const text = String(s);
  for (let i = 0; i < text.length; i++) h = Math.imul(31, h) + text.charCodeAt(i) | 0;
  return (h >>> 0).toString(36);
}
__name(assetTag, "assetTag");
var BOOK_JS_SRC = "/book.js?v=" + assetTag(bookJs);
// Booking pages that paint their filled buttons and lines in canvas (Samsung Internet dark sites turns CSS gold brown).
// Opt-in per tenant slug; every other tenant's page is byte-for-byte what it was (no meta, so the painter is inert).
const CANVAS_FILL_SLUGS = new Set(["tgs"]);
function bookPageHtml(companyName, themeColor, chatOrigin, colorScheme, slug, analyticsId = "") {
  const html = applyBookingPageHtml(bookHtml, { jsSrc: BOOK_JS_SRC, companyName, themeColor, colorScheme, canvasFills: CANVAS_FILL_SLUGS.has(slug) });
  // Only a page whose company has assisted booking on (and paid) may talk to the chat Worker, and only to that one origin.
  const withChat = chatOrigin ? html.replace("connect-src 'self';", "connect-src 'self' " + chatOrigin + ";") : html;
  // Only a company that saved an analytics id gets Google's hosts in its booking page policy (applied after the chat origin above).
  return withAnalyticsHtml(withChat, analyticsId);
}
__name(bookPageHtml, "bookPageHtml");
function bookServiceWorker() {
  return bookSwJs.replaceAll('"/book.js"', '"' + BOOK_JS_SRC + '"');
}
__name(bookServiceWorker, "bookServiceWorker");
function bookingPageMatch(pathname) {
  const match = /^\/book\/([^/]+)(\/.*)?$/.exec(pathname);
  if (!match) return null;
  if (!BOOKING_SLUG_RE.test(match[1])) return null;
  return { slug: match[1], rest: match[2] || "" };
}
__name(bookingPageMatch, "bookingPageMatch");
async function serveBookingManifest(env, slug) {
  const company = await publicBookingCompany(env, slug);
  if (!company) return new Response("Not found", { status: 404, headers: securityHeaders("text/plain; charset=utf-8", "no-store") });
  const companyName = publicCompanyName(company);
  const base = "/book/" + slug + "/";
  const brandNow = await renderedBrand(env, company);
  const chrome = brandNow ? brandChrome(brandNow) : null;
  const body = JSON.stringify({
    id: base,
    name: companyName + " \u2014 Book a ride",
    short_name: bookingShortName(companyName),
    description: "Request a ride with " + companyName.replace(/\.+$/, "") + ".",
    start_url: base,
    scope: base,
    display: "standalone",
    background_color: chrome ? chrome.background : themeVars(company.theme_color || "").background,
    theme_color: chrome ? chrome.header : themeVars(company.theme_color || "").background,
    icons: [
      { src: base + "icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: base + "icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: base + "icon-192-maskable.png", sizes: "192x192", type: "image/png", purpose: "maskable" },
      { src: base + "icon-512-maskable.png", sizes: "512x512", type: "image/png", purpose: "maskable" }
    ]
  });
  return new Response(body, { status: 200, headers: securityHeaders("application/manifest+json", "no-store") });
}
__name(serveBookingManifest, "serveBookingManifest");
async function serveBookingIcon(env, slug, spec) {
  const company = await publicBookingCompany(env, slug);
  if (!company) return new Response("Not found", { status: 404, headers: securityHeaders("text/plain; charset=utf-8", "no-store") });
  let body = spec.fallback;
  if (company.logo_data_url) {
    try {
      const composed = await composeLogoIcon(company.logo_data_url, spec.size, spec.maskable);
      if (composed) body = composed;
    } catch {
    }
  }
  return new Response(body, { status: 200, headers: securityHeaders("image/png", "public, max-age=300") });
}
__name(serveBookingIcon, "serveBookingIcon");
var BOOK_QR_TAG = assetTag(bookQrJs + bookQrCss);
function qrNotFound() {
  return new Response(qrUnavailableHtml(), { status: 404, headers: securityHeaders("text/html; charset=utf-8", "no-store") });
}
__name(qrNotFound, "qrNotFound");
async function serveBookingQr(env, slug, rest, url) {
  if (rest === "/qr") {
    return new Response(null, { status: 308, headers: securityHeaders("text/plain; charset=utf-8", "no-store", { Location: "/book/" + slug + "/qr/" + url.search }) });
  }
  // Unknown and suspended companies get the same 404 (their booking page shows "not available").
  const company = await publicBookingCompany(env, slug);
  if (!company) return rest === "/qr/" ? qrNotFound() : new Response("Not found", { status: 404, headers: securityHeaders("text/plain; charset=utf-8", "no-store") });
  const companyName = publicCompanyName(company);
  const bookingUrl = bookingUrlFor(url.origin, slug);
  const logoDataUrl = company.logo_data_url || "";
  if (rest === "/qr/") {
    const qrBrand = await renderedBrand(env, company);
    const html = qrPageHtml({ slug, companyName, bookingUrl, logoDataUrl, themeColor: company.theme_color || "", assetTag: BOOK_QR_TAG, brandChrome: qrBrand ? brandChrome(qrBrand) : null });
    return new Response(html, { status: 200, headers: securityHeaders("text/html; charset=utf-8", "no-store") });
  }
  if (rest === "/qr.svg") {
    return new Response(qrSvg(bookingUrl, { logoDataUrl, title: companyName + " booking link: " + bookingUrl }), { status: 200, headers: securityHeaders("image/svg+xml; charset=utf-8", "public, max-age=300") });
  }
  if (rest === "/qr.png") {
    const png = await qrPng(bookingUrl, { logoDataUrl });
    return new Response(png, { status: 200, headers: securityHeaders("image/png", "public, max-age=300") });
  }
  if (rest === "/qr/theme.css") {
    const qrBrand = await renderedBrand(env, company);
    return new Response(qrBrand ? brandQrCss(qrBrand) : "", { status: 200, headers: securityHeaders("text/css; charset=utf-8", "no-store") });
  }
  if (rest === "/qr/manifest.webmanifest") {
    const qrBrand = await renderedBrand(env, company);
    return new Response(JSON.stringify(qrManifest(slug, companyName, company.theme_color || "", qrBrand ? brandChrome(qrBrand) : null)), { status: 200, headers: securityHeaders("application/manifest+json", "no-store") });
  }
  return new Response(bookQrSwJs, { status: 200, headers: securityHeaders("text/javascript; charset=utf-8", "no-store") });
}
__name(serveBookingQr, "serveBookingQr");
async function serveBookingAsset(request, env, slug, rest, url) {
  const method = request.method;
  if (method !== "GET" && method !== "HEAD") {
    return new Response("Method not allowed", { status: 405, headers: securityHeaders("text/plain; charset=utf-8", "no-store") });
  }
  if (rest === "") {
    const location = "/book/" + slug + "/" + url.search;
    return new Response(null, { status: 308, headers: securityHeaders("text/plain; charset=utf-8", "no-store", { Location: location }) });
  }
  if (rest === "/") {
    const company = await publicBookingCompany(env, slug);
    const companyName = company ? publicCompanyName(company) : "";
    const brand = await renderedBrand(env, company);
    const chatOrigin = company && assistedActive(company) ? assistedChatOrigin(env) : "";
    const analyticsId = company ? (await loadAnalyticsId(env, company.id)).id : "";
    const pageCsp = chatOrigin ? CSP.replace("connect-src 'self';", "connect-src 'self' " + chatOrigin + ";") : void 0;
    return new Response(bookPageHtml(companyName, brand ? brandChrome(brand).header : company && company.theme_color, chatOrigin, brandColorScheme(brand), slug, analyticsId), { status: 200, headers: securityHeaders("text/html; charset=utf-8", "no-store", null, analyticsId ? allowAnalyticsCsp(pageCsp || CSP) : pageCsp) });
  }
  if (rest === "/analytics.js") {
    const company = await publicBookingCompany(env, slug);
    const analyticsId = company ? (await loadAnalyticsId(env, company.id)).id : "";
    if (!analyticsId) return new Response("Not found", { status: 404, headers: securityHeaders("text/plain; charset=utf-8", "no-store") });
    return new Response(analyticsLoaderJs(analyticsId), { status: 200, headers: securityHeaders("text/javascript; charset=utf-8", "no-store") });
  }
  if (rest === "/theme.css") {
    const company = await publicBookingCompany(env, slug);
    const brand = await renderedBrand(env, company);
    const css = company ? (brand ? brandCss(brand) : themeCss(company.theme_color || "")) : "";
    return new Response(css, { status: 200, headers: securityHeaders("text/css; charset=utf-8", "no-store") });
  }
  if (rest === "/manifest.webmanifest") return serveBookingManifest(env, slug);
  if (rest === "/qr" || rest === "/qr/" || rest === "/qr.png" || rest === "/qr.svg" || rest === "/qr/manifest.webmanifest" || rest === "/qr/sw.js" || rest === "/qr/theme.css") {
    return serveBookingQr(env, slug, rest, url);
  }
  if (rest === "/sw.js") {
    const company = await publicBookingCompany(env, slug);
    if (!company) return new Response("Not found", { status: 404, headers: securityHeaders("text/plain; charset=utf-8", "no-store") });
    return new Response(bookServiceWorker(), { status: 200, headers: securityHeaders("text/javascript; charset=utf-8", "no-store") });
  }
  const icons = {
    "/icon-192.png": { size: 192, maskable: false, fallback: icon192 },
    "/icon-512.png": { size: 512, maskable: false, fallback: icon512 },
    "/icon-192-maskable.png": { size: 192, maskable: true, fallback: icon192Maskable },
    "/icon-512-maskable.png": { size: 512, maskable: true, fallback: icon512Maskable },
    "/apple-touch-icon.png": { size: 180, maskable: false, fallback: appleTouch }
  };
  if (icons[rest]) return serveBookingIcon(env, slug, icons[rest]);
  return new Response("Not found", { status: 404, headers: securityHeaders("text/plain; charset=utf-8", "no-store") });
}
__name(serveBookingAsset, "serveBookingAsset");
async function serveShell(request, env) {
  const url = new URL(request.url);
  const book = bookingPageMatch(url.pathname);
  if (book) return serveBookingAsset(request, env, book.slug, book.rest, url);
  if (url.pathname.startsWith(BRAND_FONT_PATH)) return serveBrandFont(url.pathname.slice(BRAND_FONT_PATH.length));
  let path = url.pathname;
  if (path.length > 1 && path.endsWith("/")) path = path.slice(0, -1);
  if (/^\/c\/[A-Za-z0-9_-]{1,64}$/.test(path)) {
    return new Response(confirmHtml, { status: 200, headers: securityHeaders("text/html; charset=utf-8", "no-store", { "x-robots-tag": "noindex, nofollow" }) });
  }
  if (/^\/r\/[A-Za-z0-9_-]{1,64}$/.test(path)) {
    return new Response(receiptHtml, { status: 200, headers: securityHeaders("text/html; charset=utf-8", "no-store", { "x-robots-tag": "noindex, nofollow" }) });
  }
  if (path === "/signup" || path === "/signup/complete") {
    return new Response(signupHtml, { status: 200, headers: securityHeaders("text/html; charset=utf-8", "no-cache", null, CSP_SIGNUP) });
  }
  const file = FILES[path] || (!path.includes(".") ? FILES["/index.html"] : void 0);
  if (!file) return new Response("Not found", { status: 404, headers: securityHeaders("text/plain; charset=utf-8", "no-store") });
  return new Response(file.body, { status: 200, headers: securityHeaders(file.type, file.cache) });
}
__name(serveShell, "serveShell");
var brandFontCache = new Map();
function serveBrandFont(name) {
  const b64 = Object.prototype.hasOwnProperty.call(BRAND_FONT_FILES, name) ? BRAND_FONT_FILES[name] : null;
  if (!b64) return new Response("Not found", { status: 404, headers: securityHeaders("text/plain; charset=utf-8", "no-store") });
  let bytes = brandFontCache.get(name);
  if (!bytes) {
    bytes = Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));
    brandFontCache.set(name, bytes);
  }
  return new Response(bytes, { status: 200, headers: securityHeaders("font/woff2", "public, max-age=31536000, immutable") });
}
__name(serveBrandFont, "serveBrandFont");
function securityHeaders(type, cache, extra, csp) {
  const headers = new Headers({
    "content-type": type,
    "cache-control": cache,
    "content-security-policy": csp || CSP,
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "x-frame-options": "DENY",
    "permissions-policy": "geolocation=(self), camera=(), microphone=(), payment=()"
  });
  if (extra) {
    for (const [key, value] of Object.entries(extra)) headers.set(key, value);
  }
  return headers;
}
__name(securityHeaders, "securityHeaders");

// src/index.ts
var index_default = {
  async fetch(request, env, ctx) {
    if (ctx) REQUEST_CTX.set(request, ctx);
    const url = new URL(request.url);
    if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
      if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
      return handleApi(request, env);
    }
    const cal = /^\/cal\/([A-Za-z0-9_-]{1,64})\.ics$/.exec(url.pathname);
    if (cal) return serveCalendarFeed(request, env, cal[1]);
    return serveShell(request, env);
  },
  async scheduled(controller, env, ctx) {
    ctx.waitUntil(runFlightChecks(env).then((r) => console.log(JSON.stringify({ level: "info", msg: "flight checks", ...r }))).catch((error) => console.log(JSON.stringify({ level: "error", msg: "flight checks", name: error instanceof Error ? error.name : "Error" }))));
    ctx.waitUntil(runCbExpiry(env).then((r) => console.log(JSON.stringify({ level: "info", msg: "concierge expiry", ...r }))).catch((error) => console.log(JSON.stringify({ level: "error", msg: "concierge expiry", name: error instanceof Error ? error.name : "Error" }))));
    ctx.waitUntil(RR.run(env, rideMessagesNow(env)).then((r) => console.log(JSON.stringify({ level: "info", msg: "ride messages", ...r }))).catch((error) => console.log(JSON.stringify({ level: "error", msg: "ride messages", name: error instanceof Error ? error.name : "Error" }))));
    ctx.waitUntil(runPayPalChecks(env).then((r) => console.log(JSON.stringify({ level: "info", msg: "paypal checks", ...r }))).catch((error) => console.log(JSON.stringify({ level: "error", msg: "paypal checks", name: error instanceof Error ? error.name : "Error" }))));
  }
};
export {
  index_default as default
};
//# sourceMappingURL=index.js.map
