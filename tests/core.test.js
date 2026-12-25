const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const core = require("../core.js");

const did = "did:plc:3bclvyfokc6ft3pywudjpfg2";
const cid = "bafkreieocpgvas5vao7hkkfzasbc32u2fkr4nuothmo2r6vpgbgj3ppjx4";
const url = "https://cdn.bsky.app/img/avatar_thumbnail/plain/" + did + "/" + cid;
const origin = "https://ganoderma.us-west.host.bsky.network";

test("parses supplied failed image URL and format variants", () => {
  assert.deepEqual(core.parseCdnUrl(url), { did, cid, preset: "avatar_thumbnail", url });
  assert.equal(core.parseCdnUrl(url + "@jpeg").cid, cid);
  assert.equal(core.parseCdnUrl(url.replace(did, encodeURIComponent(did))).did, did);
});
test("rejects foreign, credentialed, non-HTTPS and unsupported image URLs", () => {
  for (const u of [url.replace("cdn.bsky.app", "cdn.bsky.app.evil.test"),
    url.replace("https:", "http:"), url.replace("https://", "https://user@"),
    url.replace("avatar_thumbnail", "video"), url + "/extra", url + "@svg",
    url.replace(did, "did:web:example.com"), url.replace(cid, "not-a-cid")]) {
    assert.equal(core.parseCdnUrl(u), null, u);
  }
});
function doc(endpoint, id = did) {
  return { id, service: [{ id: "#atproto_pds", type: "AtprotoPersonalDataServer", serviceEndpoint: endpoint }] };
}
test("resolves matching DID document and constructs a getBlob URL", () => {
  assert.equal(core.pdsOrigin(doc(origin), did), origin);
  const full = new URL(core.blobUrl(origin, did, cid));
  assert.equal(full.origin, origin);
  assert.equal(full.pathname, "/xrpc/com.atproto.sync.getBlob");
  assert.equal(full.searchParams.get("did"), did);
  assert.equal(full.searchParams.get("cid"), cid);
});
test("rejects mismatched DID, arbitrary private/external hosts or unsafe endpoints", () => {
  for (const endpoint of ["https://127.0.0.1", "https://example.com", origin + ".evil.test",
    origin + "/x", origin + ":8080", origin + "?a=1", origin + "#x",
    origin.replace("https://", "https://user@"), origin.replace("https:", "http:")]) {
    assert.throws(() => core.pdsOrigin(doc(endpoint), did), endpoint);
  }
  assert.throws(() => core.pdsOrigin(doc(origin, "wrong-id"), did));
});
function rawCid(bytes) {
  const b = Buffer.concat([Buffer.from([1, 0x55, 0x12, 0x20]), createHash("sha256").update(bytes).digest()]);
  let bits = 0, acc = 0, result = "b";
  for (const byte of b) {
    acc = (acc << 8) | byte; bits += 8;
    while (bits >= 5) { bits -= 5; result += "abcdefghijklmnopqrstuvwxyz234567"[(acc >> bits) & 31]; }
  }
  if (bits) result += "abcdefghijklmnopqrstuvwxyz234567"[(acc << (5 - bits)) & 31];
  return result;
}
test("validates CID against original bytes and rejects altered image", async () => {
  const bytes = Uint8Array.of(255, 216, 255, 0, 1);
  const key = rawCid(bytes);
  assert.equal(await core.verifyCid(bytes, key), true);
  assert.equal(await core.verifyCid(Uint8Array.of(255, 216, 255, 0, 2), key), false);
});
test("identifies raster images and rejects HTML and SVG", () => {
  assert.equal(core.imageType(Uint8Array.of(255, 216, 255)), "image/jpeg");
  assert.equal(core.imageType(Uint8Array.of(137,80,78,71,13,10,26,10)), "image/png");
  assert.equal(core.imageType(Buffer.from("GIF89a")), "image/gif");
  assert.equal(core.imageType(Buffer.from("RIFF0000WEBP")), "image/webp");
  assert.equal(core.imageType(Buffer.from("0000ftypavif")), "image/avif");
  assert.equal(core.imageType(Buffer.from("<svg>")), null);
  assert.equal(core.imageType(Buffer.from("<html>403</html>")), null);
  assert.equal(core.toDataUrl(Uint8Array.of(255,216,255), "image/jpeg"), "data:image/jpeg;base64,/9j/");
});
test("enforces response limits before and during download", async () => {
  assert.deepEqual(await core.readLimited(new Response(Uint8Array.of(1,2)), 2), Uint8Array.of(1,2));
  await assert.rejects(() => core.readLimited(new Response("abc", { headers: { "content-length": "3" } }), 2));
  await assert.rejects(() => core.readLimited(new Response("abc"), 2));
});
test("summary distinguishes confirmed replacements, pending and unrecovered", () => {
  assert.deepEqual(core.summarize([{status: "pending"}, {status: "replaced"}, {status: "unrecovered"}]),
    { failed: 3, replaced: 1, pending: 1, unrecovered: 1 });
});
