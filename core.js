/* Shared URL validation and media recovery utilities. */
(() => {
  "use strict";
  const DID = /^did:plc:[a-z2-7]{24}$/;
  const CID = /^bafkrei[a-z2-7]{52}$/;
  const PRESETS = new Set(["avatar", "avatar_thumbnail", "banner", "feed_thumbnail", "feed_fullsize"]);
  const MAX_BYTES = 20 * 1024 * 1024;
  const BASE32 = "abcdefghijklmnopqrstuvwxyz234567";

  function parseCdnUrl(value) {
    try {
      const url = new URL(value);
      if (url.origin !== "https://cdn.bsky.app" || url.username || url.password) return null;
      const [, root, preset, encoding, encodedDid, encodedBlob, ...rest] = url.pathname.split("/");
      if (root !== "img" || !PRESETS.has(preset) || encoding !== "plain" || rest.length) return null;
      const did = decodeURIComponent(encodedDid || "");
      const [cid, format, ...extra] = decodeURIComponent(encodedBlob || "").split("@");
      if (!DID.test(did) || !CID.test(cid) || extra.length ||
          (format !== undefined && !["jpeg", "png", "webp", "avif"].includes(format))) return null;
      return { did, cid, preset, url: url.href };
    } catch { return null; }
  }

  function pdsOrigin(document, did) {
    if (document?.id !== did || !Array.isArray(document.service)) throw new Error("Invalid DID document.");
    const service = document.service.find(s => s &&
      (s.id === "#atproto_pds" || s.id === did + "#atproto_pds") &&
      s.type === "AtprotoPersonalDataServer");
    let url;
    try { url = new URL(service?.serviceEndpoint); } catch { throw new Error("PDS not found."); }
    if (url.protocol !== "https:" || url.port || url.username || url.password ||
        url.pathname !== "/" || url.search || url.hash ||
        !/^(?:[a-z0-9-]+\.)+host\.bsky\.network$/.test(url.hostname)) {
      throw new Error("This PDS is not supported by this version.");
    }
    return url.origin;
  }

  function blobUrl(origin, did, cid) {
    if (!DID.test(did) || !CID.test(cid)) throw new Error("Invalid blob reference.");
    const url = new URL("/xrpc/com.atproto.sync.getBlob", origin);
    url.searchParams.set("did", did);
    url.searchParams.set("cid", cid);
    return url.href;
  }

  function decodeBase32(value) {
    let bits = 0, acc = 0;
    const out = [];
    for (const char of value) {
      const digit = BASE32.indexOf(char);
      if (digit < 0) throw new Error("Invalid CID.");
      acc = (acc << 5) | digit;
      bits += 5;
      if (bits >= 8) { bits -= 8; out.push((acc >> bits) & 255); }
    }
    if (bits && (acc & ((1 << bits) - 1))) throw new Error("Invalid CID padding.");
    return Uint8Array.from(out);
  }

  async function verifyCid(bytes, cid) {
    if (!CID.test(cid)) return false;
    const raw = decodeBase32(cid.slice(1));
    if (raw.length !== 36 || raw[0] !== 1 || raw[1] !== 0x55 ||
        raw[2] !== 0x12 || raw[3] !== 32) return false;
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    return digest.every((byte, i) => byte === raw[i + 4]);
  }

  function imageType(bytes) {
    const b = new Uint8Array(bytes);
    const is = (offset, ...expected) => expected.every((v, i) => b[offset + i] === v);
    if (is(0, 0xff, 0xd8, 0xff)) return "image/jpeg";
    if (is(0, 137, 80, 78, 71, 13, 10, 26, 10)) return "image/png";
    if (is(0, 71, 73, 70, 56, 55, 97) || is(0, 71, 73, 70, 56, 57, 97)) return "image/gif";
    if (is(0, 82, 73, 70, 70) && is(8, 87, 69, 66, 80)) return "image/webp";
    if (is(4, 102, 116, 121, 112) &&
        (is(8, 97, 118, 105, 102) || is(8, 97, 118, 105, 115))) return "image/avif";
    return null;
  }

  function toDataUrl(bytes, mime) {
    const view = new Uint8Array(bytes);
    let binary = "";
    for (let i = 0; i < view.length; i += 0x4000) {
      binary += String.fromCharCode(...view.subarray(i, i + 0x4000));
    }
    return "data:" + mime + ";base64," + btoa(binary);
  }

  // Bounded read protects against oversized/incorrect Content-Length and streaming responses.
  async function readLimited(response, limit) {
    const declared = Number(response.headers.get("content-length") || 0);
    if (declared > limit) { await response.body?.cancel(); throw new Error("Response is too large."); }
    if (!response.body) throw new Error("Empty response.");
    const reader = response.body.getReader();
    const chunks = [];
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > limit) { await reader.cancel(); throw new Error("Response is too large."); }
        chunks.push(value);
      }
    } finally { reader.releaseLock(); }
    const result = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.byteLength; }
    return result;
  }

  function summarize(records) {
    const result = { failed: records.length, replaced: 0, pending: 0, unrecovered: 0 };
    for (const entry of records) {
      if (entry.status === "replaced") result.replaced++;
      else if (entry.status === "pending") result.pending++;
      else result.unrecovered++;
    }
    return result;
  }

  const core = { parseCdnUrl, pdsOrigin, blobUrl, verifyCid, imageType, toDataUrl, readLimited, summarize, MAX_BYTES };
  globalThis.BlueskyEnhancerCore = core;
  if (typeof module !== "undefined" && module.exports) module.exports = core;
})();
