/*
 * Minimal asynchronous IndexedDB test double for Node's offline suite.
 * Native browser persistence is exercised separately in browser-smoke.cjs.
 */
function createMockIndexedDB() {
  const databases = new Map();

  function makeDatabase() {
    const schemas = new Map();
    const waiting = [];
    let active = null;

    function startNext() {
      if (active || !waiting.length) return;
      active = waiting.shift();
      active.start();
    }

    return {
      createObjectStore(name, options = {}) {
        schemas.set(name, { keyPath: options.keyPath, records: new Map() });
      },
      close() {},
      transaction(names, mode) {
        let working;
        let running = false;
        let finished = false;
        let scheduled = false;
        const requests = [];
        const tx = {
          error: null,
          start() {
            if (finished) return;
            running = true;
            working = new Map(names.map(name => {
              const schema = schemas.get(name);
              return [name, {
                keyPath: schema.keyPath,
                records: new Map([...schema.records].map(([key, value]) => [key, structuredClone(value)]))
              }];
            }));
            pump();
          },
          abort() {
            if (finished) throw Error("Transaction is inactive.");
            finished = true;
            if (active === tx) active = null;
            setImmediate(() => tx.onabort?.());
            startNext();
          },
          objectStore(name) {
            function enqueue(operation) {
              if (finished) throw Error("Transaction is inactive.");
              const req = {};
              requests.push({ req, operation: () => operation(working.get(name)) });
              pump();
              return req;
            }
            return {
              get: key => enqueue(store => structuredClone(store.records.get(key))),
              getAll: () => enqueue(store => [...store.records.values()].map(value => structuredClone(value))),
              put: (value, key) => enqueue(store => {
                if (mode !== "readwrite") throw Error("Read-only transaction.");
                const recordKey = key ?? value[store.keyPath];
                store.records.set(recordKey, structuredClone(value));
                return recordKey;
              }),
              delete: key => enqueue(store => { store.records.delete(key); }),
              clear: () => enqueue(store => { store.records.clear(); })
            };
          }
        };
        function pump() {
          if (!running || finished || scheduled) return;
          scheduled = true;
          setImmediate(() => {
            scheduled = false;
            if (finished) return;
            const next = requests.shift();
            if (next) {
              try {
                next.req.result = next.operation();
                next.req.onsuccess?.();
              } catch (error) {
                next.req.error = error;
                tx.error = error;
                next.req.onerror?.();
                tx.abort();
                return;
              }
              pump();
            } else {
              finished = true;
              if (mode === "readwrite") {
                for (const [name, store] of working) schemas.set(name, store);
              }
              active = null;
              tx.oncomplete?.();
              startNext();
            }
          });
        }
        waiting.push(tx);
        startNext();
        return tx;
      }
    };
  }

  return {
    open(name) {
      const request = {};
      setImmediate(() => {
        if (!databases.has(name)) {
          databases.set(name, makeDatabase());
          request.result = databases.get(name);
          request.onupgradeneeded?.();
        } else request.result = databases.get(name);
        request.onsuccess?.();
      });
      return request;
    }
  };
}

module.exports = { createMockIndexedDB };
