const test = require("node:test");
const assert = require("node:assert/strict");
const { create } = require("../media-cache.js");
const { createMockIndexedDB } = require("./mock-indexeddb.cjs");

const bytes = size => Uint8Array.from({ length: size }, (_, i) => i);

test("persistent cache retains original binary data across new cache instances", async () => {
  const idb = createMockIndexedDB();
  const first = create(idb, { maxBytes: 100 });
  assert.equal(await first.put("cid-a", bytes(42)), true);
  const reopened = create(idb, { maxBytes: 100 });
  assert.deepEqual(await reopened.get("cid-a"), bytes(42));
  assert.deepEqual(await reopened.summary(), {bytes: 42, count: 1, maxBytes: 100, maxEntries: 10000});
});

test("LRU eviction accounts for exact bytes and touches cached entries", async () => {
  let time = 0;
  const cache = create(createMockIndexedDB(), { maxBytes: 9, now: () => ++time });
  await cache.put("a", bytes(3));
  await cache.put("b", bytes(3));
  await cache.get("a");
  await cache.put("c", bytes(4));
  assert.equal(await cache.get("b"), null);
  assert.deepEqual(await cache.get("a"), bytes(3));
  assert.deepEqual(await cache.get("c"), bytes(4));
  assert.deepEqual(await cache.summary(), {bytes: 7, count: 2, maxBytes: 9, maxEntries: 10000});
});

test("deduplicate the CID, replace size accounting, and evict by entry limit", async () => {
  let time = 0;
  const cache = create(createMockIndexedDB(), { maxBytes: 100, maxEntries: 2, now: () => ++time });
  await cache.put("a", bytes(6));
  await cache.put("a", bytes(4));
  assert.equal((await cache.summary()).count, 1);
  assert.equal((await cache.summary()).bytes, 4);
  await cache.put("b", bytes(3));
  await cache.put("c", bytes(4));
  assert.equal(await cache.get("a"), null);
  assert.equal((await cache.summary()).bytes, 7);
  assert.equal((await cache.summary()).count, 2);
});

test("clear removes persisted bytes and rejects writes from older download epochs", async () => {
  const idb = createMockIndexedDB();
  const cache = create(idb, { maxBytes: 100 });
  await cache.put("a", bytes(4));
  const epoch = cache.epoch;
  await cache.clear();
  assert.equal(await cache.put("b", bytes(4), epoch), false);
  assert.equal(await create(idb).get("a"), null);
  assert.equal((await cache.summary()).count, 0);
  assert.equal((await cache.summary()).bytes, 0);
  await cache.put("c", bytes(4));
  assert.equal((await cache.summary()).count, 1);
});

test("concurrent insertions are serialized, and oversize objects are not stored", async () => {
  const cache = create(createMockIndexedDB(), { maxBytes: 9 });
  await Promise.all([cache.put("a", bytes(5)), cache.put("b", bytes(5)), cache.put("c", bytes(5))]);
  assert.equal((await cache.summary()).count, 1);
  assert.equal((await cache.summary()).bytes, 5);
  assert.equal(await cache.put("large", bytes(10)), false);
  assert.equal((await cache.summary()).bytes, 5);
});
