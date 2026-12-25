/* Persistent, extension-private cache of verified original media bytes. */
(() => {
  "use strict";
  const DB_NAME = "bluesky-enhancer-media";
  const MAX_BYTES = 500 * 1024 * 1024;
  const MAX_ENTRIES = 10000;
  const EMPTY = { bytes: 0, count: 0 };
  const STORES = ["media", "entries", "stats"];

  const result = request => new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("IndexedDB request failed."));
  });

  function create(indexedDB, { maxBytes = MAX_BYTES, maxEntries = MAX_ENTRIES, now = Date.now } = {}) {
    let opening;
    let epoch = 0;

    function open() {
      if (!indexedDB) return Promise.reject(new Error("IndexedDB is unavailable."));
      if (opening) return opening;
      opening = new Promise((resolve, reject) => {
        let blocked = false;
        const request = indexedDB.open(DB_NAME, 1);
        request.onupgradeneeded = () => {
          const db = request.result;
          db.createObjectStore("media");
          db.createObjectStore("entries", { keyPath: "cid" });
          db.createObjectStore("stats");
        };
        request.onblocked = () => {
          blocked = true;
          reject(new Error("Media database is blocked by another connection."));
        };
        request.onerror = () => reject(request.error || new Error("Cannot open media database."));
        request.onsuccess = () => {
          const db = request.result;
          if (blocked) { db.close(); return; }
          db.onversionchange = () => { db.close(); opening = undefined; };
          db.onclose = () => { opening = undefined; };
          resolve(db);
        };
      });
      opening.catch(() => { opening = undefined; });
      return opening;
    }

    async function transaction(mode, action, expectedEpoch) {
      const db = await open();
      if (expectedEpoch !== undefined && expectedEpoch !== epoch) return false;
      const tx = db.transaction(STORES, mode);
      const done = new Promise((resolve, reject) => {
        tx.oncomplete = resolve;
        tx.onabort = () => reject(tx.error || new Error("Media database transaction aborted."));
      });
      // A request may fail before the action reaches its await on completion.
      void done.catch(() => {});
      try {
        const value = await action({
          media: tx.objectStore("media"),
          entries: tx.objectStore("entries"),
          stats: tx.objectStore("stats")
        });
        await done;
        return value;
      } catch (error) {
        try { tx.abort(); } catch {}
        await done.catch(() => {});
        throw error;
      }
    }

    async function totals(stats) {
      return (await result(stats.get("usage"))) || { ...EMPTY };
    }

    async function get(cid) {
      return transaction("readwrite", async ({ media, entries }) => {
        const entry = await result(entries.get(cid));
        if (!entry) return null;
        const bytes = await result(media.get(cid));
        if (!bytes) return null;
        entry.lastAccess = now();
        await result(entries.put(entry));
        return bytes;
      });
    }

    async function put(cid, bytes, expectedEpoch = epoch) {
      const size = bytes.byteLength;
      if (!size || size > maxBytes || maxEntries < 1) return false;
      return transaction("readwrite", async ({ media, entries, stats }) => {
        const previous = await result(entries.get(cid));
        const usage = await totals(stats);
        const nextBytes = usage.bytes + size - (previous?.size || 0);
        const nextCount = usage.count + (previous ? 0 : 1);
        usage.bytes = nextBytes;
        usage.count = nextCount;

        // Only fetch small metadata (never all media) when eviction is needed.
        if (usage.bytes > maxBytes || usage.count > maxEntries) {
          const oldest = (await result(entries.getAll()))
            .sort((a, b) => a.lastAccess - b.lastAccess || a.cid.localeCompare(b.cid));
          for (const entry of oldest) {
            if (usage.bytes <= maxBytes && usage.count <= maxEntries) break;
            if (entry.cid === cid) continue;
            await result(media.delete(entry.cid));
            await result(entries.delete(entry.cid));
            usage.bytes -= entry.size;
            usage.count--;
          }
        }
        if (usage.bytes > maxBytes || usage.count > maxEntries) throw new Error("Media cache usage is inconsistent.");
        await result(media.put(bytes, cid));
        await result(entries.put({ cid, size, lastAccess: now() }));
        await result(stats.put(usage, "usage"));
        return true;
      }, expectedEpoch);
    }

    async function remove(cid, expectedEpoch = epoch) {
      return transaction("readwrite", async ({ media, entries, stats }) => {
        const entry = await result(entries.get(cid));
        if (!entry) return;
        const usage = await totals(stats);
        await result(media.delete(cid));
        await result(entries.delete(cid));
        usage.bytes = Math.max(0, usage.bytes - entry.size);
        usage.count = Math.max(0, usage.count - 1);
        await result(stats.put(usage, "usage"));
      }, expectedEpoch);
    }

    function summary() {
      return transaction("readonly", async ({ stats }) => ({
        ...await totals(stats), maxBytes, maxEntries
      }));
    }

    function clear() {
      // Ignore writes from downloads that started before the user cleared.
      epoch++;
      return transaction("readwrite", async ({ media, entries, stats }) => {
        await result(media.clear());
        await result(entries.clear());
        await result(stats.clear());
        return { ...EMPTY, maxBytes, maxEntries };
      });
    }

    return { get, put, remove, summary, clear, get epoch() { return epoch; } };
  }

  globalThis.BlueskyMediaCache = { create, MAX_BYTES, MAX_ENTRIES };
  if (typeof module !== "undefined" && module.exports) module.exports = globalThis.BlueskyMediaCache;
})();
