'use strict';

// Remembers an expensive answer for a few seconds, so many visitors asking at once share one database
// read. A load that hangs is given up on, and a failed load is never remembered.
function createShortCache({ ttlMs, timeoutMs = 20000, maxEntries = 100, now = Date.now } = {}) {
  const entries = new Map();

  function withTimeout(promise) {
    let timer;
    const limit = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Timed out after ${timeoutMs} ms.`)), timeoutMs);
    });
    return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
  }

  function get(key, load) {
    const hit = entries.get(key);
    if (hit && (hit.loading || now() - hit.loadedAt < ttlMs)) return hit.promise;

    const entry = { loading: true, loadedAt: 0, promise: null };
    entry.promise = withTimeout(Promise.resolve().then(load)).then(
      (value) => {
        entry.loading = false;
        entry.loadedAt = now();
        return value;
      },
      (error) => {
        if (entries.get(key) === entry) entries.delete(key);
        throw error;
      }
    );
    entries.delete(key);
    entries.set(key, entry);
    // oldest first, so odd query strings cannot grow this without limit
    while (entries.size > maxEntries) entries.delete(entries.keys().next().value);
    return entry.promise;
  }

  return { get, clear: () => entries.clear(), size: () => entries.size };
}

module.exports = { createShortCache };
