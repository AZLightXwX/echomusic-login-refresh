const STATE_KEY = "elr_state";
const SETTINGS_KEY = "elr_settings";
const DEVICE_KEY = "elr_device";
const HISTORY_LIMIT = 30;

const KG = {
  appId: 3116,
  clientVer: 11440,
  signSecret: "LnT6xpN3khm36zse0QzvmgTZ3waWdRSA",
  loginUrl: "http://login.user.kugou.com",
  loginPath: "/v5/login_by_token",
  userAgent: "Android15-1070-11083-46-0-DiscoveryDRADProtocol-wifi",
  liteAesKey: "c24f74ca2820225badc01946dba4fdf7",
  liteAesIv: "adc01946dba4fdf7",
  t2Key: "fd14b35e3f81af3817a20ae7adae7020",
  t2Iv: "17a20ae7adae7020",
  t1Key: "5e4ef500e9597fe004bd09a46d8add98",
  t1Iv: "04bd09a46d8add98",
  t2Magic: "0f607264fc6318a92b9e13c65db7cd3c",
  t3: "MCwwLDAsMCwwLDAsMCwwLDA=",
  mac: "02:00:00:00:00:00",
  rsaN: "c40a2d0da76511f3bb1cc2bbd3afbd8bea83b4d6b05b6c13eb8920c53f1af7679b32ba0d0edb843240ef1b836efed3ee240734c14c1399fd6594d16af22f52525d14d72e0155c6dcc8638d4f7bb94f3a0b1f4c29f991972f2a160a25eb0a9e724336be7f69bbd319ffab1c6dd8470b021dc434f3faba89f4a2a01b33bdbdd08b",
  rsaE: "010001",
};

const DEFAULT_SETTINGS = {
  autoRefresh: true,
  checkIntervalMin: 30,
  refreshAheadHours: 72,
  minGapHours: 24,
  assumeValidityDays: 14,
  notify: true,
};

const DEFAULT_STATE = {
  loginSeen: false,
  userid: "",
  dfid: "",
  deviceIdentity: null,
  lastWriteback: null,
  lastAuthAt: 0,
  lastRefreshAt: 0,
  lastRefreshSource: "",
  lastRefreshStrategy: "",
  lastRefreshOk: null,
  lastRefreshMsg: "",
  lastRefreshResponse: null,
  lastErrorCode: null,
  lastErrorAt: 0,
  expiresAt: 0,
  expiresExact: false,
  piniaAvailable: false,
  lastAttempts: [],
  interceptActive: false,
  requestsObserved: 0,
  lastReqAt: 0,
  lastReqUrl: "",
  authHeaderSeen: false,
  authSample: "",
  authParseOk: null,
  history: [],
};

let ctx = null;
let settings = { ...DEFAULT_SETTINGS };
let state = { ...DEFAULT_STATE };
let refreshing = false;
let checkTimer = null;
let stateSaveTimer = null;
let uiNotifyTimer = null;
const listeners = new Set();

function clampNum(v, fallback, min, max) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function merge(base, patch) {
  const out = { ...base };
  if (patch && typeof patch === "object") {
    for (const k of Object.keys(base)) {
      if (patch[k] !== undefined && patch[k] !== null) out[k] = patch[k];
    }
  }
  return out;
}

async function safeGet(key) {
  try {
    const v = await ctx.storage.get(key);
    if (v && typeof v === "object") return v;
    if (typeof v === "string") {
      try { return JSON.parse(v); } catch { return null; }
    }
    return null;
  } catch {
    return null;
  }
}

async function persistSettings() {
  try { await ctx.storage.set(SETTINGS_KEY, { ...settings }); } catch { }
}

function scheduleStateSave() {
  if (stateSaveTimer) return;
  stateSaveTimer = setTimeout(async () => {
    stateSaveTimer = null;
    try { await ctx.storage.set(STATE_KEY, { ...state }); } catch { }
  }, 3000);
}

async function flushStateSave() {
  if (stateSaveTimer) {
    clearTimeout(stateSaveTimer);
    stateSaveTimer = null;
  }
  if (!ctx) return;
  try { await ctx.storage.set(STATE_KEY, { ...state }); } catch { }
}

function getSnapshot() {
  return {
    settings: { ...settings },
    state: {
      ...state,
      history: state.history.slice(0, HISTORY_LIMIT),
    },
    refreshing,
    now: Date.now(),
    strategies: listStrategyNames(),
  };
}

function notifyUI() {
  if (uiNotifyTimer) {
    clearTimeout(uiNotifyTimer);
    uiNotifyTimer = null;
  }
  const snap = getSnapshot();
  for (const fn of listeners) {
    try { fn(snap); } catch { }
  }
}

function notifyUIThrottled() {
  if (uiNotifyTimer) return;
  uiNotifyTimer = setTimeout(() => {
    uiNotifyTimer = null;
    notifyUI();
  }, 5000);
}

function addLog(source, ok, msg) {
  state.history = [
    { t: Date.now(), source, ok, msg: String(msg || "").slice(0, 200) },
    ...(Array.isArray(state.history) ? state.history : []),
  ].slice(0, HISTORY_LIMIT);
}

const SOURCE_LABELS = {
  startup: "启动检查",
  auto: "自动刷新",
  manual: "手动刷新",
};

function toast(kind, msg) {
  const t = ctx && ctx.toast;
  if (!t || typeof t[kind] !== "function") {
    console.log(`[login-refresher] ${msg}`);
    return;
  }
  try { t[kind](msg); } catch { }
}

function bytesToHex(u8) {
  let out = "";
  for (let i = 0; i < u8.length; i += 1) out += u8[i].toString(16).padStart(2, "0");
  return out;
}

function hexToBytes(hex) {
  const clean = String(hex).replace(/[^0-9a-fA-F]/g, "");
  const out = new Uint8Array(clean.length >> 1);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function utf8Bytes(value) {
  const encoded = encodeURIComponent(String(value));
  const bytes = [];
  for (let index = 0; index < encoded.length; index += 1) {
    if (encoded[index] === "%") {
      bytes.push(parseInt(encoded.slice(index + 1, index + 3), 16));
      index += 2;
    } else {
      bytes.push(encoded.charCodeAt(index));
    }
  }
  return bytes;
}

function md5(value) {
  const input = utf8Bytes(value);
  const wordCount = (((input.length + 8) >> 6) + 1) * 16;
  const words = new Uint32Array(wordCount);
  for (let index = 0; index < input.length; index += 1) {
    words[index >> 2] |= input[index] << ((index & 3) * 8);
  }
  words[input.length >> 2] |= 0x80 << ((input.length & 3) * 8);
  const bitLength = input.length * 8;
  words[wordCount - 2] = bitLength >>> 0;
  words[wordCount - 1] = Math.floor(bitLength / 0x100000000) >>> 0;
  const shifts = [
    7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
    5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
    4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
    6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
  ];
  const constants = [];
  for (let index = 0; index < 64; index += 1) {
    constants[index] = Math.floor(Math.abs(Math.sin(index + 1)) * 0x100000000) >>> 0;
  }
  let a0 = 0x67452301;
  let b0 = 0xefcdab89;
  let c0 = 0x98badcfe;
  let d0 = 0x10325476;
  const rotateLeft = (number, amount) => (number << amount) | (number >>> (32 - amount));
  for (let offset = 0; offset < words.length; offset += 16) {
    let a = a0;
    let b = b0;
    let c = c0;
    let d = d0;
    for (let index = 0; index < 64; index += 1) {
      let fn;
      let wordIndex;
      if (index < 16) {
        fn = (b & c) | (~b & d);
        wordIndex = index;
      } else if (index < 32) {
        fn = (d & b) | (~d & c);
        wordIndex = (5 * index + 1) % 16;
      } else if (index < 48) {
        fn = b ^ c ^ d;
        wordIndex = (3 * index + 5) % 16;
      } else {
        fn = c ^ (b | ~d);
        wordIndex = (7 * index) % 16;
      }
      const next = (a + fn + constants[index] + words[offset + wordIndex]) >>> 0;
      a = d;
      d = c;
      c = b;
      b = (b + rotateLeft(next, shifts[index])) >>> 0;
    }
    a0 = (a0 + a) >>> 0;
    b0 = (b0 + b) >>> 0;
    c0 = (c0 + c) >>> 0;
    d0 = (d0 + d) >>> 0;
  }
  const hex = (number) => {
    let result = "";
    for (let index = 0; index < 4; index += 1) {
      result += ((number >>> (index * 8)) & 0xff).toString(16).padStart(2, "0");
    }
    return result;
  };
  return hex(a0) + hex(b0) + hex(c0) + hex(d0);
}

function modPowBigInt(base, exp, mod) {
  let result = 1n;
  let b = base % mod;
  let e = exp;
  while (e > 0n) {
    if (e & 1n) result = (result * b) % mod;
    b = (b * b) % mod;
    e >>= 1n;
  }
  return result;
}

function rsaRawEncryptHex(bytes) {
  const keyLen = 128;
  if (bytes.length > keyLen) throw new Error("RSA 明文超过 128 字节");
  const padded = bytesToHex(bytes).padEnd(keyLen * 2, "0");
  const m = BigInt(`0x${padded}`);
  return modPowBigInt(m, BigInt(`0x${KG.rsaE}`), BigInt(`0x${KG.rsaN}`)).toString(16).padStart(keyLen * 2, "0");
}

function subtleCrypto() {
  const c = typeof crypto !== "undefined" ? crypto : null;
  if (!c || !c.subtle || typeof c.subtle.importKey !== "function") return null;
  return c.subtle;
}

async function aesCbcEncryptHex(text, keyStr, ivStr) {
  const subtle = subtleCrypto();
  if (!subtle) throw new Error("WebCrypto 不可用");
  const enc = new TextEncoder();
  const key = await subtle.importKey("raw", enc.encode(keyStr), "AES-CBC", false, ["encrypt"]);
  const out = await subtle.encrypt({ name: "AES-CBC", iv: enc.encode(ivStr) }, key, enc.encode(text));
  return bytesToHex(new Uint8Array(out));
}

async function aesCbcDecryptText(hex, keyStr, ivStr) {
  const subtle = subtleCrypto();
  if (!subtle) throw new Error("WebCrypto 不可用");
  const enc = new TextEncoder();
  const key = await subtle.importKey("raw", enc.encode(keyStr), "AES-CBC", false, ["decrypt"]);
  const out = await subtle.decrypt({ name: "AES-CBC", iv: enc.encode(ivStr) }, key, hexToBytes(hex));
  return new TextDecoder().decode(out);
}

function randomString(length) {
  const chars = "abcdefghijklmnopqrstuvwxyz0123456789";
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  let out = "";
  for (let i = 0; i < length; i += 1) out += chars[bytes[i] % chars.length];
  return out;
}

function uuidV4() {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = bytesToHex(b);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

function calculateMid(str) {
  return BigInt(`0x${md5(str)}`).toString();
}

function isHex32(value) {
  return typeof value === "string" && /^[0-9a-fA-F]{32}$/.test(value);
}

function isMidLike(value) {
  return typeof value === "string" && /^\d{16,64}$/.test(value);
}

function isMacLike(value) {
  return typeof value === "string" && /^([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$/.test(value);
}

function scanDeviceField(rootState, keyNames, validate, depth = 0, visited = new Set()) {
  if (!rootState || typeof rootState !== "object" || depth > 6 || visited.has(rootState)) return null;
  visited.add(rootState);
  for (const key of keyNames) {
    const raw = rootState[key];
    const value = raw && typeof raw === "object" && "value" in raw ? raw.value : raw;
    if (value !== undefined && value !== null && value !== "" && validate(String(value))) {
      return String(value);
    }
  }
  for (const k of Object.keys(rootState)) {
    let child;
    try { child = rootState[k]; } catch { continue; }
    if (!child || typeof child !== "object") continue;
    const found = scanDeviceField(child, keyNames, validate, depth + 1, visited);
    if (found) return found;
  }
  return null;
}

function scanLocalStorageDevice(keyNames, validate) {
  try {
    const ls = typeof localStorage !== "undefined" ? localStorage : null;
    if (!ls) return null;
    const total = Math.min(ls.length, 500);
    for (let i = 0; i < total; i += 1) {
      const key = ls.key(i);
      if (!key) continue;
      let value = null;
      try { value = ls.getItem(key); } catch { continue; }
      if (!value || value.length > 200000) continue;
      let parsed = value;
      if (value.trim().startsWith("{") || value.trim().startsWith("[")) {
        try { parsed = JSON.parse(value); } catch { parsed = value; }
      }
      if (typeof parsed === "string") {
        if (validate(parsed)) return parsed;
        continue;
      }
      const found = scanDeviceField(parsed, keyNames, validate, 0, new Set());
      if (found) return found;
    }
  } catch { }
  return null;
}

function readHostDeviceIdentity(c) {
  const host = c || ctx;
  const rootState = readPiniaState(host) || {};
  const deviceNode = rootState.device || rootState.deviceStore || null;
  const fromDevice = (keyNames, validate) =>
    deviceNode ? scanDeviceField(deviceNode, keyNames, validate, 0, new Set()) : null;
  const fromGlobal = (keyNames, validate) =>
    scanDeviceField(rootState, keyNames, validate, 0, new Set()) ||
    scanLocalStorageDevice(keyNames, validate);
  const pick = (keyNames, validate) => fromDevice(keyNames, validate) || fromGlobal(keyNames, validate);
  const identity = {
    guid: pick(["KUGOU_API_GUID", "guid"], isHex32),
    mid: pick(["KUGOU_API_MID", "mid"], isMidLike),
    mac: pick(["KUGOU_API_MAC", "mac"], isMacLike),
    dev: pick(["KUGOU_API_DEV", "serverDev", "device_model", "dev"], (v) => v.length >= 2 && v.length <= 64),
    dfid: pick(["dfid"], (v) => v.length >= 4 && v.length <= 64),
  };
  identity.complete = Boolean(identity.guid);
  return identity;
}

async function getDeviceIdentity() {
  const host = readHostDeviceIdentity(ctx);
  let saved = await safeGet(DEVICE_KEY);
  if (!saved || typeof saved !== "object") saved = {};
  const hostPair = isHex32(host.guid) && isMidLike(host.mid);
  const savedPair = isHex32(saved.guid) && isMidLike(saved.mid);
  let guid;
  let mid;
  let source;
  if (hostPair) {
    guid = host.guid;
    mid = host.mid;
    source = "host";
  } else if (savedPair) {
    guid = saved.guid;
    mid = saved.mid;
    source = "saved";
  } else {
    guid = md5(uuidV4());
    mid = calculateMid(guid);
    source = "generated";
  }
  const identity = {
    guid,
    mid,
    mac: host.mac || (isMacLike(saved.mac) ? saved.mac : KG.mac),
    dev: host.dev || saved.dev || "EchoMusic",
    dfid: host.dfid || (saved.dfid && String(saved.dfid).length >= 4 ? saved.dfid : "-"),
    source,
  };
  try { await ctx.storage.set(DEVICE_KEY, identity); } catch { }
  return identity;
}

function stringifyParam(value) {
  return value !== null && typeof value === "object" ? JSON.stringify(value) : String(value);
}

function queryString(params) {
  return Object.keys(params)
    .map((key) => `${encodeURIComponent(key)}=${encodeURIComponent(stringifyParam(params[key]))}`)
    .join("&");
}

function signature(params, body) {
  const canonical = Object.keys(params)
    .sort()
    .map((key) => `${key}=${stringifyParam(params[key])}`)
    .join("");
  return md5(`${KG.signSecret}${canonical}${body || ""}${KG.signSecret}`);
}

function unwrapRef(value) {
  return value && typeof value === "object" && "value" in value ? unwrapRef(value.value) : value;
}

function looksLikeToken(value) {
  return typeof value === "string" && value.length >= 16 && /^[A-Za-z0-9_\-.]+$/.test(value);
}

function findAuthEntry(obj, keyNames, depth = 0, visited = new Set()) {
  const source = obj;
  if (!source || typeof source !== "object" || depth > 6 || visited.has(source)) return null;
  visited.add(source);
  for (const key of keyNames) {
    const raw = source[key];
    if (raw === undefined || raw === null || raw === "") continue;
    const value = unwrapRef(raw);
    if (looksLikeToken(value) || /^\d{1,20}$/.test(String(value))) {
      return { container: source, key, value, path: String(key) };
    }
  }
  for (const k of Object.keys(source)) {
    let child;
    try { child = source[k]; } catch { continue; }
    if (!child || typeof child !== "object") continue;
    const found = findAuthEntry(child, keyNames, depth + 1, visited);
    if (found) return { ...found, path: `${k}.${found.path}` };
  }
  return null;
}

function readPiniaState(c) {
  const pinia = c && c.pinia;
  if (!pinia) return null;
  try {
    return (pinia.state && pinia.state.value) || pinia.state || null;
  } catch {
    return null;
  }
}

function readAuth(c) {
  const rootState = readPiniaState(c) || {};
  const user = rootState.user || rootState.userStore || rootState.account || {};
  const device = rootState.device || rootState.deviceStore || {};
  const info = user.info || user.userInfo || user.account || user;
  const deviceInfo = device.info || device.device || device;
  let tokenEntry = findAuthEntry(info, ["token", "kgToken", "kg_token"]);
  if (!tokenEntry) tokenEntry = findAuthEntry(rootState, ["token", "kgToken", "kg_token"]);
  let useridEntry = findAuthEntry(info, ["userid", "userId", "uid"]);
  if (!useridEntry) useridEntry = findAuthEntry(rootState, ["userid", "userId", "uid"]);
  const dfidEntry = findAuthEntry(deviceInfo, ["dfid", "dfidValue"]) || findAuthEntry(rootState, ["dfid"]);
  const token = tokenEntry ? String(unwrapRef(tokenEntry.value)) : "";
  const userid = useridEntry ? String(unwrapRef(useridEntry.value)) : "";
  const dfid = dfidEntry ? String(unwrapRef(dfidEntry.value)) || "-" : "-";
  return {
    ok: Boolean(token && userid),
    token,
    userid,
    dfid,
    tokenEntry,
    useridEntry,
  };
}

function detectLogin(c) {
  const host = c || ctx;
  if (!host) return null;
  const auth = readAuth(host);
  state.piniaAvailable = Boolean(readPiniaState(host));
  state.loginSeen = auth.ok;
  if (auth.userid) state.userid = auth.userid;
  if (auth.dfid && auth.dfid !== "-") state.dfid = auth.dfid;
  if (auth.ok) state.lastAuthAt = Date.now();
  return auth;
}

function writebackToken(c, tokenEntry, newToken) {
  try {
    const target = tokenEntry || (readAuth(c) || {}).tokenEntry;
    if (!target || !target.container) return false;
    const cur = target.container[target.key];
    if (cur && typeof cur === "object" && "value" in cur) {
      cur.value = newToken;
    } else {
      target.container[target.key] = newToken;
    }
    return true;
  } catch {
    return false;
  }
}

function tryDecode(text) {
  let cur = text;
  for (let i = 0; i < 2; i += 1) {
    if (!/%[0-9a-fA-F]{2}/.test(cur)) break;
    try {
      cur = decodeURIComponent(cur);
    } catch {
      break;
    }
  }
  return cur;
}

function extractTokenMap(text) {
  const map = {};
  for (const part of String(text).split(/[;,\n\r]+/)) {
    const i = part.indexOf("=");
    if (i <= 0) continue;
    map[part.slice(0, i).trim().toLowerCase()] = part.slice(i + 1).trim();
  }
  return map;
}

function parseAuthValue(value) {
  if (!value || typeof value !== "string") return null;
  const attempts = new Set([value, tryDecode(value)]);
  for (const text of attempts) {
    const trimmed = text.trim();
    if (trimmed.startsWith("{")) {
      try {
        const obj = JSON.parse(trimmed);
        if (obj && typeof obj === "object" && (obj.token || obj.kugou_token)) {
          return {
            token: obj.token || obj.kugou_token,
            userid: String(obj.userid || obj.user_id || obj.uid || ""),
          };
        }
      } catch { }
    }
    const map = extractTokenMap(text);
    const token = map.token || map.kugou_token;
    if (token) {
      return { token, userid: map.userid || map.user_id || map.uid || "" };
    }
  }
  const tm = /token["'\s]*[=:]\s*["']?([A-Za-z0-9_\-.]{8,})/i.exec(value);
  if (tm) {
    const um = /userid["'\s]*[=:]\s*["']?(\d+)/i.exec(value);
    return { token: tm[1], userid: um ? um[1] : "" };
  }
  return null;
}

function collectAuthCandidates(req) {
  const out = [];
  const headers = req.headers || {};
  for (const key of Object.keys(headers)) {
    if (!/auth|cookie|token/i.test(key)) continue;
    const v = headers[key];
    if (Array.isArray(v)) {
      for (const item of v) if (typeof item === "string") out.push(item);
    } else if (typeof v === "string") {
      out.push(v);
    }
  }
  const params = req.params || {};
  if (typeof params.cookie === "string") out.push(params.cookie);
  else if (params.cookie && typeof params.cookie === "object") out.push(JSON.stringify(params.cookie));
  if (typeof params.token === "string" && params.token) {
    out.push(`token=${params.token};userid=${params.userid ?? ""}`);
  }
  const data = req.data || {};
  if (typeof data.cookie === "string") out.push(data.cookie);
  else if (data.cookie && typeof data.cookie === "object") out.push(JSON.stringify(data.cookie));
  return out.filter(Boolean).slice(0, 8);
}

function maskAuthSample(text) {
  const parsed = parseAuthValue(text);
  if (parsed) {
    const head = `token=${parsed.token.slice(0, 4)}****(len ${parsed.token.length})`;
    return parsed.userid ? `${head};userid=${parsed.userid}` : head;
  }
  return String(text)
    .slice(0, 60)
    .replace(/[A-Za-z0-9_\-]{12,}/g, (m) => `${m.slice(0, 4)}****`);
}

function observeAuth(req) {
  if (!req) return;
  state.requestsObserved += 1;
  state.lastReqAt = Date.now();
  if (typeof req.url === "string") {
    state.lastReqUrl = req.url.split("?")[0].slice(0, 80);
  }
  const candidates = collectAuthCandidates(req);
  let parsed = null;
  if (candidates.length) state.authHeaderSeen = true;
  for (const c of candidates) {
    parsed = parseAuthValue(c);
    if (parsed) {
      state.authSample = maskAuthSample(c);
      break;
    }
  }
  if (!parsed) {
    if (candidates.length) state.authParseOk = false;
    scheduleStateSave();
    notifyUIThrottled();
    return;
  }
  state.authParseOk = true;
  const changed = !state.loginSeen || (parsed.userid && parsed.userid !== state.userid);
  state.loginSeen = true;
  if (parsed.userid) state.userid = parsed.userid;
  state.lastAuthAt = Date.now();
  if (changed) {
    persistStateSoon();
  } else {
    scheduleStateSave();
    notifyUIThrottled();
  }
}

function persistStateSoon() {
  scheduleStateSave();
  notifyUI();
}

function findErrorCode(body) {
  if (!body || typeof body !== "object") return null;
  const candidates = [body, body.data];
  for (const obj of candidates) {
    if (!obj || typeof obj !== "object") continue;
    for (const key of ["error_code", "err_code", "errcode", "errno"]) {
      const v = obj[key];
      if (typeof v === "number") return v;
    }
  }
  return null;
}

function observeResponse(res) {
  const code = findErrorCode(res && res.body);
  if (code === null || code === 0) return;
  state.lastErrorCode = code;
  state.lastErrorAt = Date.now();
  scheduleStateSave();
}

function installObserver() {
  if (!ctx.server || typeof ctx.server.intercept !== "function") return;
  state.interceptActive = true;
  ctx.server.intercept(
    async (req, next) => {
      try { observeAuth(req); } catch { }
      const res = await next();
      try { observeResponse(res); } catch { }
      return res;
    },
    { name: "login-refresher-observer", priority: 100 },
  );
}

function listStrategyNames() {
  return [`direct${KG.loginPath}`, ...buildStrategies(ctx && ctx.kugou).map((s) => s.name)];
}

async function buildDiagnostics() {
  let auth = null;
  try { auth = readAuth(ctx); } catch { }
  let device = null;
  try { device = await getDeviceIdentity(); } catch { }
  return JSON.stringify(
    {
      plugin: "login-refresher",
      version: (ctx && ctx.manifest && ctx.manifest.version) || "",
      ua: typeof navigator !== "undefined" ? navigator.userAgent : "",
      piniaAvailable: state.piniaAvailable,
      interceptActive: state.interceptActive,
      requestsObserved: state.requestsObserved,
      lastReqUrl: state.lastReqUrl,
      lastReqAt: state.lastReqAt,
      authHeaderSeen: state.authHeaderSeen,
      authSample: state.authSample,
      authParseOk: state.authParseOk,
      loginSeen: state.loginSeen,
      auth: auth
        ? {
            ok: auth.ok,
            tokenMasked: auth.token ? `${auth.token.slice(0, 4)}****(len ${auth.token.length})` : "",
            useridMasked: auth.userid
              ? `${auth.userid.slice(0, 2)}****${auth.userid.slice(-2)}(len ${auth.userid.length})`
              : "",
            dfid: auth.dfid,
            tokenPath: auth.tokenEntry ? auth.tokenEntry.path : "",
          }
        : null,
      device,
      directEndpoint: `${KG.loginUrl}${KG.loginPath}`,
      lastAttempts: state.lastAttempts,
      lastWriteback: state.lastWriteback,
      lastRefreshOk: state.lastRefreshOk,
      lastRefreshStrategy: state.lastRefreshStrategy,
      lastRefreshMsg: state.lastRefreshMsg,
      lastRefreshResponse: state.lastRefreshResponse,
      lastErrorCode: state.lastErrorCode,
      expiresAt: state.expiresAt,
      expiresExact: state.expiresExact,
      autoSettings: { ...settings },
      strategies: listStrategyNames(),
    },
    null,
    2,
  );
}

function buildStrategies(k) {
  const list = [];
  const add = (name, fn) => {
    if (typeof fn === "function") list.push({ name, fn });
  };
  if (k && typeof k === "object") {
    if (k.login && typeof k.login === "object") {
      add("kugou.login.refresh()", () => k.login.refresh());
      add("kugou.login.token()", () => k.login.token());
      add("kugou.login.refreshToken()", () => k.login.refreshToken());
    }
    if (k.auth && typeof k.auth === "object") {
      add("kugou.auth.refreshToken()", () => k.auth.refreshToken());
    }
    if (k.user && typeof k.user === "object") {
      add("kugou.user.refreshToken()", () => k.user.refreshToken());
    }
    if (typeof k.request === "function") {
      add("kugou.request('/login/token')", () => k.request("/login/token", {}));
      add("kugou.request({url})", () => k.request({ url: "/login/token", params: {} }));
    }
    add("kugou.raw('/login/token')", () => k.raw && k.raw("/login/token"));
    add("kugou.invoke('/login/token')", () => k.invoke && k.invoke("/login/token"));
  }
  return list;
}

function unwrap(raw) {
  let cur = raw;
  for (let i = 0; i < 2 && cur && typeof cur === "object"; i += 1) {
    if (typeof cur.status === "number" && cur.body && typeof cur.body === "object" && !("error_code" in cur)) {
      cur = cur.body;
      continue;
    }
    break;
  }
  return cur;
}

function normalizeResponse(raw) {
  const candidate = unwrap(raw);
  if (!candidate || typeof candidate !== "object") return { kind: "unknown" };
  const hasShape =
    "error_code" in candidate ||
    "err_code" in candidate ||
    "errcode" in candidate ||
    "status" in candidate ||
    "data" in candidate;
  if (!hasShape) return { kind: "unknown" };
  const errorCode =
    typeof candidate.error_code === "number"
      ? candidate.error_code
      : typeof candidate.err_code === "number"
        ? candidate.err_code
        : typeof candidate.errcode === "number"
          ? candidate.errcode
          : null;
  const status = candidate.status;
  let ok;
  if (errorCode !== null) {
    ok = errorCode === 0;
  } else if (status === 1 || status === "1") {
    ok = true;
  } else if (status === 200) {
    ok = true;
  } else if (typeof status === "number") {
    ok = false;
  } else {
    ok = candidate.data !== undefined;
  }
  const errorMsg =
    candidate.error_msg ||
    candidate.errmsg ||
    candidate.err_msg ||
    candidate.message ||
    candidate.msg ||
    "";
  return { kind: "api", ok, errorCode, errorMsg: String(errorMsg), candidate };
}

const RELATIVE_KEY = /(^|_)(expires?_?in|ttl|lifetime|life_?time|valid_?duration|duration_?of_?validity)(_|$)/i;
const ABSOLUTE_KEY = /(expire[sd]?|expiry|expire_?at|expire_?time|expires?_?time|token_?expire|valid_?(until|before|to)|deadline|due_?time)(_|$)/i;

function toMs(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && /^-?\d+(\.\d+)?$/.test(value.trim())) return Number(value.trim());
  if (typeof value === "string") {
    const t = Date.parse(value);
    if (Number.isFinite(t)) return t;
  }
  return null;
}

function scanExpiry(node, depth, found) {
  if (!node || typeof node !== "object" || depth > 3) return;
  for (const key of Object.keys(node)) {
    const val = node[key];
    if (val === null || val === undefined) continue;
    if (typeof val === "object") {
      scanExpiry(val, depth + 1, found);
      continue;
    }
    const ms = toMs(val);
    if (ms === null) continue;
    if (RELATIVE_KEY.test(key) && ms >= 60 && ms <= 4e7) {
      found.relative = Math.max(found.relative || 0, ms);
    } else if (ABSOLUTE_KEY.test(key)) {
      let abs = ms;
      if (abs < 1e12) abs *= 1000;
      const now = Date.now();
      if (abs > now - 86400e3 && abs < now + 400 * 86400e3) {
        found.absolute = Math.max(found.absolute || 0, abs);
      }
    }
  }
}

function extractExpiresAt(candidate) {
  const found = {};
  scanExpiry(candidate && typeof candidate === "object" ? candidate : null, 0, found);
  if (found.absolute) return found.absolute;
  if (found.relative) return Date.now() + found.relative * 1000;
  return null;
}

const SENSITIVE_LONG = /token|cookie|auth|sign|secret|secu|userid|user_id|uid|username|user_name|nickname|nick_name|mobile|phone|email|birthday|avatar|headurl|dfid/i;
const SENSITIVE_SHORT = /(^|_)(t1|t2|t3|pic|ads|sex)($|_)/i;

function isSensitiveKey(key) {
  return SENSITIVE_LONG.test(key) || SENSITIVE_SHORT.test(key);
}

function maskDeep(node, depth) {
  if (node === null || node === undefined) return node;
  if (typeof node === "string") {
    return node.length > 160 ? `${node.slice(0, 160)}…` : node;
  }
  if (typeof node !== "object") return node;
  if (depth > 4) return "[deep]";
  if (Array.isArray(node)) {
    return node.slice(0, 20).map((x) => maskDeep(x, depth + 1));
  }
  const out = {};
  for (const k of Object.keys(node)) {
    const v = node[k];
    if (isSensitiveKey(k)) {
      if (typeof v === "string") {
        out[k] = v ? `${v.slice(0, 2)}****(len ${v.length})` : v;
      } else if (typeof v === "number") {
        out[k] = "***";
      } else {
        out[k] = maskDeep(v, depth + 1);
      }
    } else {
      out[k] = maskDeep(v, depth + 1);
    }
  }
  return out;
}

function recordRefreshResponse(candidate) {
  try {
    state.lastRefreshResponse = maskDeep(candidate, 0);
  } catch {
    state.lastRefreshResponse = null;
  }
  scheduleStateSave();
}

function resolveFetch() {
  if (ctx && ctx.net && typeof ctx.net.fetch === "function") return ctx.net.fetch.bind(ctx.net);
  if (typeof fetch === "function") return fetch;
  return null;
}

async function directRefresh() {
  const name = `direct${KG.loginPath}`;
  const auth = detectLogin(ctx);
  if (!auth || !auth.ok) {
    return { ok: false, strategy: name, message: "未从宿主读取到登录态（token/userid 缺失），请先在 EchoMusic 登录酷狗账号" };
  }
  const fetchImpl = resolveFetch();
  if (!fetchImpl) {
    return { ok: false, strategy: name, message: "无可用的网络请求方法（ctx.net.fetch / fetch 均不可用）" };
  }
  const identity = await getDeviceIdentity();
  state.deviceIdentity = { ...identity };
  const dateNow = Date.now();
  const clienttime = Math.floor(dateNow / 1000);
  const dfid = identity.dfid || auth.dfid || "-";
  const mid = identity.mid;
  const uuid = "-";
  const tempKey = randomString(16).toLowerCase();
  const aesKey = md5(tempKey);
  const aesIv = aesKey.slice(16);
  const p3 = await aesCbcEncryptHex(JSON.stringify({ clienttime, token: auth.token }), KG.liteAesKey, KG.liteAesIv);
  const paramsStr = await aesCbcEncryptHex("{}", aesKey, aesIv);
  const pk = rsaRawEncryptHex(new TextEncoder().encode(JSON.stringify({ clienttime_ms: dateNow, key: tempKey })));
  const t2 = await aesCbcEncryptHex(`${identity.guid}|${KG.t2Magic}|${identity.mac}|${identity.dev}|${dateNow}`, KG.t2Key, KG.t2Iv);
  const t1 = await aesCbcEncryptHex(`|${dateNow}`, KG.t1Key, KG.t1Iv);
  const dataMap = { dfid, p3, plat: 1, t1, t2, t3: KG.t3, pk, params: paramsStr, userid: auth.userid, clienttime_ms: dateNow, dev: identity.dev };
  const body = JSON.stringify(dataMap);
  const allParams = { dfid, mid, uuid, appid: KG.appId, clientver: KG.clientVer, userid: auth.userid, clienttime, token: auth.token };
  allParams.signature = signature(allParams, body);
  const url = `${KG.loginUrl}${KG.loginPath}?${queryString(allParams)}`;
  const response = await fetchImpl(url, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json; charset=utf-8",
      "User-Agent": KG.userAgent,
      dfid,
      mid,
      clienttime: String(clienttime),
      "kg-rc": "1",
      "kg-thash": "5d816a0",
      "kg-rec": "1",
      "kg-rf": "B9EDA08A64250DEFFBCADDEE00F8F25F",
    },
    body,
  });
  let payload = null;
  try {
    payload = await response.json();
  } catch {
    return { ok: false, strategy: name, message: `刷新接口返回无法解析（HTTP ${response && response.status}）` };
  }
  recordRefreshResponse(payload);
  const errorCode =
    payload && typeof payload === "object" && typeof payload.error_code === "number" ? payload.error_code : null;
  if (!payload || Number(payload.status) !== 1) {
    const msg = payload ? payload.error_msg || payload.msg || payload.message || "" : "";
    return {
      ok: false,
      strategy: name,
      errorCode,
      message: `刷新接口返回失败（status=${payload && payload.status}${errorCode !== null ? ` error_code=${errorCode}` : ""}${msg ? `：${msg}` : ""}）`,
    };
  }
  const data = { ...((payload && payload.data) || {}) };
  let decNote = "";
  if (data.secu_params) {
    try {
      const decText = await aesCbcDecryptText(String(data.secu_params), aesKey, aesIv);
      let decObj = null;
      try { decObj = JSON.parse(decText); } catch { decObj = null; }
      if (decObj && typeof decObj === "object") Object.assign(data, decObj);
      else if (decText) data.token = decText;
    } catch (e) {
      decNote = `；secu_params 解密失败：${(e && e.message) || e}`;
    }
  }
  const newToken = data.token ? String(data.token) : "";
  let writeback = false;
  if (newToken) writeback = writebackToken(ctx, auth.tokenEntry, newToken);
  state.lastWriteback = { t: Date.now(), ok: writeback };
  const expiresAt = extractExpiresAt({ data });
  const expText = expiresAt ? `，过期时间 ${formatDateTime(expiresAt)}` : "";
  const wbText = newToken ? (writeback ? "，新 token 已回写宿主" : "，新 token 未能回写宿主（宿主将继续使用旧 token）") : "，接口未返回新 token";
  return { ok: true, strategy: name, expiresAt, writeback, message: `刷新成功${expText}${wbText}${decNote}` };
}

async function invokeRefresh() {
  const attempts = [];
  state.lastAttempts = attempts;
  const directName = `direct${KG.loginPath}`;
  let directMsg = "";
  try {
    const result = await directRefresh();
    attempts.push({ name: result.strategy || directName, ok: result.ok, error: result.ok ? undefined : result.message });
    if (result.ok) return result;
    directMsg = result.message;
  } catch (e) {
    const msg = (e && e.message) || String(e);
    attempts.push({ name: directName, ok: false, error: msg });
    directMsg = msg;
  }
  const strategies = buildStrategies(ctx && ctx.kugou);
  let lastMsg = strategies.length ? "未知原因" : "宿主未暴露备用刷新入口";
  for (const s of strategies) {
    const rec = { name: s.name };
    try {
      const raw = await s.fn();
      const norm = normalizeResponse(raw);
      if (norm.kind === "api") {
        recordRefreshResponse(norm.candidate);
        rec.ok = norm.ok;
        attempts.push(rec);
        if (norm.ok) {
          const expiresAt = extractExpiresAt(norm.candidate);
          return {
            ok: true,
            strategy: s.name,
            expiresAt,
            message: expiresAt
              ? `刷新成功（${s.name}），过期时间 ${formatDateTime(expiresAt)}`
              : `刷新成功（${s.name}），接口未返回过期时间，按估算有效期处理`,
          };
        }
        return {
          ok: false,
          strategy: s.name,
          errorCode: norm.errorCode,
          message: `直连刷新失败：${directMsg}；备用入口被拒（${s.name}）${norm.errorCode !== null ? ` error_code=${norm.errorCode}` : ""}${norm.errorMsg ? `：${norm.errorMsg}` : ""}`,
        };
      }
      rec.error = "unrecognized-response";
      attempts.push(rec);
      lastMsg = "无法识别宿主返回结构";
      try { recordRefreshResponse(unwrap(raw)); } catch { }
    } catch (e) {
      rec.error = (e && e.message) || String(e);
      attempts.push(rec);
      lastMsg = rec.error;
    }
  }
  return { ok: false, strategy: "", message: `直连刷新失败：${directMsg}${strategies.length ? `；备用入口：${lastMsg}` : ""}` };
}

function remainingMs() {
  if (!state.expiresAt) return null;
  return state.expiresAt - Date.now();
}

async function doRefresh(source) {
  if (refreshing) return { ok: false, skipped: true, message: "已有刷新在进行中" };
  refreshing = true;
  notifyUI();
  try {
    const result = await invokeRefresh();
    const now = Date.now();
    state.lastRefreshAt = now;
    state.lastRefreshSource = SOURCE_LABELS[source] || source;
    state.lastRefreshStrategy = result.strategy || "";
    state.lastRefreshOk = result.ok;
    state.lastRefreshMsg = result.message;
    if (result.ok) {
      if (result.expiresAt) {
        state.expiresAt = result.expiresAt;
        state.expiresExact = true;
      } else {
        state.expiresAt = now + settings.assumeValidityDays * 86400e3;
        state.expiresExact = false;
      }
    }
    addLog(source, result.ok, result.message);
    await flushStateSave();
    notifyUI();
    const kind = result.ok ? "success" : "danger";
    if (result.ok || source !== "auto" || settings.notify) {
      toast(kind, `${SOURCE_LABELS[source] || source}：${result.message}`);
    }
    return result;
  } finally {
    refreshing = false;
    notifyUI();
  }
}

function evaluateGuards(source) {
  if (refreshing) return "busy";
  if (source === "manual") return null;
  if (!settings.autoRefresh) return "auto-disabled";
  const loggedIn = state.loginSeen || state.lastRefreshOk === true;
  if (!loggedIn) {
    if (state.piniaAvailable || state.interceptActive) return "logged-out";
  }
  const now = Date.now();
  if (state.lastRefreshAt && now - state.lastRefreshAt < settings.minGapHours * 3600e3) {
    return "cooldown";
  }
  if (state.expiresAt && state.expiresAt - now > settings.refreshAheadHours * 3600e3) {
    return "not-due";
  }
  return null;
}

async function evaluate(source) {
  if (!ctx) return { ok: false, skipped: true };
  try { detectLogin(ctx); } catch { }
  const blocked = evaluateGuards(source);
  if (blocked) return { ok: false, skipped: true, reason: blocked };
  return doRefresh(source);
}

function restartScheduler() {
  if (checkTimer) {
    clearInterval(checkTimer);
    checkTimer = null;
  }
  const minutes = clampNum(settings.checkIntervalMin, 30, 5, 1440);
  checkTimer = setInterval(() => {
    void evaluate("auto");
  }, minutes * 60e3);
}

function updateSettings(patch) {
  settings = merge(settings, patch);
  void persistSettings();
  if (patch.checkIntervalMin !== undefined) restartScheduler();
  notifyUI();
}

function formatDateTime(ts) {
  try {
    return new Date(ts).toLocaleString("zh-CN", { hour12: false });
  } catch {
    return new Date(ts).toISOString();
  }
}

function formatRemaining(ms) {
  if (ms === null) return "未知";
  if (ms <= 0) return "已过期";
  const totalMin = Math.floor(ms / 60e3);
  const days = Math.floor(totalMin / 1440);
  const hours = Math.floor((totalMin % 1440) / 60);
  const minutes = totalMin % 60;
  if (days > 0) return `${days} 天 ${hours} 小时`;
  if (hours > 0) return `${hours} 小时 ${minutes} 分`;
  const seconds = Math.floor((ms % 60e3) / 1000);
  return `${minutes} 分 ${seconds} 秒`;
}

function expiryStateClass() {
  const remain = remainingMs();
  if (remain === null) return "muted";
  if (remain <= 0) return "danger";
  if (remain <= 24 * 3600e3) return "warn";
  return "ok";
}

function statusInfo() {
  if (state.loginSeen) {
    return { text: `在线（宿主登录态直读${state.interceptActive ? " + 流量观测" : ""}）`, cls: "ok" };
  }
  if (state.lastRefreshOk === true) {
    return { text: "在线（此前刷新成功）", cls: "ok" };
  }
  if (state.lastRefreshOk === false) {
    return { text: "异常（上次刷新失败）", cls: "danger" };
  }
  if (state.piniaAvailable) {
    return { text: "离线（宿主未登录或读取不到凭证）", cls: "warn" };
  }
  if (state.interceptActive && state.requestsObserved > 0) {
    return { text: `离线或未携带凭证（已观测 ${state.requestsObserved} 条流量）`, cls: "warn" };
  }
  return { text: "未知（无法读取宿主登录态）", cls: "muted" };
}

function registerSettingsPanel() {
  if (!ctx.ui || typeof ctx.ui.settings !== "object" || typeof ctx.ui.settings.define !== "function") return;
  const { h, ref, onUnmounted } = ctx.vue;

  const snapRef = ref(getSnapshot());
  const tickRef = ref(Date.now());
  const onSnap = (snap) => {
    snapRef.value = snap;
  };
  listeners.add(onSnap);
  const tickTimer = setInterval(() => {
    tickRef.value = Date.now();
    try { detectLogin(ctx); } catch { }
    snapRef.value = getSnapshot();
  }, 1000);
  onUnmounted(() => {
    listeners.delete(onSnap);
    clearInterval(tickTimer);
  });

  const row = (label, valueNode, cls) =>
    h("div", { class: "elr-row" }, [
      h("span", { class: "elr-label" }, label),
      h("span", { class: `elr-value ${cls || ""}` }, valueNode),
    ]);

  const select = (label, key, options) => {
    const snap = snapRef.value;
    return h("label", { class: "elr-row elr-row--control" }, [
      h("span", { class: "elr-label" }, label),
      h(
        "select",
        {
          class: "elr-select",
          value: String(snap.settings[key]),
          onChange: (e) => updateSettings({ [key]: Number(e.target.value) }),
        },
        options.map((o) => h("option", { value: String(o.value), key: o.value }, o.label)),
      ),
    ]);
  };

  const toggle = (label, key, hint) => {
    const snap = snapRef.value;
    return h("label", { class: "elr-row elr-row--control" }, [
      h("span", { class: "elr-label" }, [
        label,
        hint ? h("span", { class: "elr-hint" }, hint) : null,
      ]),
      h("input", {
        type: "checkbox",
        class: "elr-switch",
        checked: Boolean(snap.settings[key]),
        onChange: (e) => updateSettings({ [key]: Boolean(e.target.checked) }),
      }),
    ]);
  };

  const Panel = {
    setup() {
      return () => {
        const snap = snapRef.value;
        const s = snap.state;
        tickRef.value;
        const remain = s.expiresAt ? s.expiresAt - Date.now() : null;
        const status = statusInfo();
        const expiryText = s.expiresAt
          ? `${formatDateTime(s.expiresAt)}（${s.expiresExact ? "接口精确值" : `估算，按 ${snap.settings.assumeValidityDays} 天有效期`}）`
          : "未知（尚未成功刷新）";
        return h("div", { class: "elr-page" }, [
          h("div", { class: "elr-card" }, [
            h("div", { class: "elr-card-title" }, "登录状态"),
            row("登录态", status.text, status.cls),
            s.userid ? row("用户 ID", String(s.userid), "mono") : null,
            s.lastAuthAt ? row("最近活动", formatDateTime(s.lastAuthAt), "muted") : null,
            row("过期时间", expiryText, expiryStateClass()),
            row("剩余有效期", formatRemaining(remain), expiryStateClass()),
            row(
              "上次刷新",
              s.lastRefreshAt
                ? `${formatDateTime(s.lastRefreshAt)} · ${s.lastRefreshSource || "—"} · ${s.lastRefreshOk === true ? "成功" : s.lastRefreshOk === false ? "失败" : "—"}`
                : "从未刷新",
              s.lastRefreshOk === false ? "danger" : "muted",
            ),
            s.lastRefreshMsg
              ? h("div", { class: `elr-msg ${s.lastRefreshOk === false ? "danger" : ""}` }, s.lastRefreshMsg)
              : null,
            h("div", { class: "elr-actions" }, [
              h(
                "button",
                {
                  class: "elr-btn elr-btn--primary",
                  disabled: snap.refreshing,
                  onClick: () => void evaluate("manual"),
                },
                snap.refreshing ? "刷新中…" : "立即刷新",
              ),
            ]),
          ]),
          h("div", { class: "elr-card" }, [
            h("div", { class: "elr-card-title" }, "诊断"),
            row(
              "登录态来源",
              s.piniaAvailable ? "宿主 Pinia 直读" : state.interceptActive ? "流量观测" : "不可用",
              s.piniaAvailable ? "ok" : "warn",
            ),
            s.dfid ? row("设备 dfid", String(s.dfid).slice(0, 10) + (String(s.dfid).length > 10 ? "…" : ""), "mono") : null,
            s.deviceIdentity
              ? row(
                "设备身份",
                `${s.deviceIdentity.source === "host" ? "宿主直读" : "回退生成"} · guid=${String(s.deviceIdentity.guid).slice(0, 8)}… · mid=${String(s.deviceIdentity.mid).slice(0, 12)}… · dev=${s.deviceIdentity.dev}`,
                "mono",
              )
              : null,
            row("刷新入口", "直连 login_by_token + 宿主桥接探测", "muted"),
            s.lastWriteback
              ? row("上次 token 回写", s.lastWriteback.ok ? "已回写宿主" : "未回写（宿主仍用旧 token）", s.lastWriteback.ok ? "ok" : "warn")
              : null,
            h("div", { class: "elr-actions" }, [
              h(
                "button",
                {
                  class: "elr-btn",
                  onClick: async () => {
                    try {
                      const text = await buildDiagnostics();
                      await navigator.clipboard.writeText(text);
                      toast("success", "诊断信息已复制（已脱敏）");
                    } catch {
                      toast("danger", "复制失败，请手动截图诊断卡片");
                    }
                  },
                },
                "复制诊断信息",
              ),
              h("span", { class: "elr-hint" }, "包含脱敏的刷新响应体与各入口尝试记录，可发给开发者排查"),
            ]),
          ]),
          h("div", { class: "elr-card" }, [
            h("div", { class: "elr-card-title" }, "自动刷新"),
            toggle("启用自动刷新", "autoRefresh"),
            select("检查间隔", "checkIntervalMin", [
              { value: 15, label: "15 分钟" },
              { value: 30, label: "30 分钟" },
              { value: 60, label: "1 小时" },
              { value: 180, label: "3 小时" },
              { value: 360, label: "6 小时" },
              { value: 720, label: "12 小时" },
            ]),
            select("临期阈值（剩余少于该时长才刷新）", "refreshAheadHours", [
              { value: 24, label: "24 小时" },
              { value: 48, label: "48 小时" },
              { value: 72, label: "3 天" },
              { value: 168, label: "7 天" },
            ]),
            select("冷却期（两次刷新最小间隔）", "minGapHours", [
              { value: 12, label: "12 小时" },
              { value: 24, label: "24 小时" },
              { value: 48, label: "2 天" },
              { value: 72, label: "3 天" },
            ]),
            select("估算有效期（接口未返回时）", "assumeValidityDays", [
              { value: 7, label: "7 天" },
              { value: 14, label: "14 天" },
              { value: 30, label: "30 天" },
            ]),
            toggle("自动刷新结果弹窗提醒", "notify"),
            h("div", { class: "elr-hint-block" }, [
              `当前可用刷新入口：${snap.strategies.length ? snap.strategies.join("、") : "未检测到（将保持被动观测）"}`,
            ]),
          ]),
          h("div", { class: "elr-card" }, [
            h("div", { class: "elr-card-title" }, "刷新历史"),
            s.history.length
              ? h(
                "ul",
                { class: "elr-log" },
                s.history.map((it, i) =>
                  h("li", { class: it.ok ? "" : "danger", key: i }, [
                    h("span", { class: "elr-log-time" }, formatDateTime(it.t)),
                    h("span", { class: "elr-log-src" }, SOURCE_LABELS[it.source] || it.source),
                    h("span", { class: "elr-log-msg" }, it.msg),
                  ]),
                ),
              )
              : h("div", { class: "elr-muted" }, "暂无记录"),
          ]),
        ]);
      };
    },
  };

  ctx.ui.settings.define({
    title: "登录保活",
    component: Panel,
  });
}

function registerEntrypoints() {
  if (ctx.ui && typeof ctx.ui.titlebar === "object" && typeof ctx.ui.titlebar.register === "function") {
    ctx.ui.titlebar.register({
      id: "login-refresh-now",
      title: "刷新登录",
      icon: "🔐",
      tooltip: "立即刷新酷狗登录状态",
      defaultPlacement: "more",
      onClick: () => void evaluate("manual"),
    });
  }
  if (typeof ctx.commands === "object" && typeof ctx.commands.register === "function") {
    ctx.commands.register("refresh-now", () => evaluate("manual"), { title: "立即刷新登录状态" });
  }
}

export async function activate(c) {
  ctx = c;
  const savedSettings = await safeGet(SETTINGS_KEY);
  settings = merge(DEFAULT_SETTINGS, savedSettings);
  const savedState = await safeGet(STATE_KEY);
  state = merge(DEFAULT_STATE, savedState);
  if (!Array.isArray(state.history)) state.history = [];

  installObserver();
  registerSettingsPanel();
  registerEntrypoints();
  restartScheduler();

  ctx.dispose(() => {
    cleanup();
  });

  void evaluate("startup");
  console.log(`[login-refresher] 已启用，可用刷新入口：${listStrategyNames().join("、") || "无"}`);
}

export function deactivate() {
  cleanup();
}

function cleanup() {
  if (checkTimer) {
    clearInterval(checkTimer);
    checkTimer = null;
  }
  if (stateSaveTimer) {
    clearTimeout(stateSaveTimer);
    stateSaveTimer = null;
  }
  if (uiNotifyTimer) {
    clearTimeout(uiNotifyTimer);
    uiNotifyTimer = null;
  }
  listeners.clear();
  const host = ctx;
  ctx = null;
  if (host && host.storage) {
    try { void Promise.resolve(host.storage.set(STATE_KEY, { ...state })).catch(() => { }); } catch { }
  }
}
