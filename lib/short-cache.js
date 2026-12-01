'use strict';

// Remembers an expensive answer. While it is fresh it is returned as it is; for a while after that it is
// still returned at once and a new one is read behind it. Visitors asking together share one read, a read
// that hangs is given up on, and a failed read never replaces a good answer.
function createShortCache({ ttlMs, staleMs = 0, timeoutMs = 45000, maxEntries = 100, now = Date.now } = {}) {
  const entries = new Map();

  function withTimeout(promise) {
    let timer;
    const limit = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Timed out after ${timeoutMs} ms.`)), timeoutMs);
    });
    return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
  }

  function entryFor(key) {
    let entry = entries.get(key);
    if (!entry) {
      entry = { hasValue: false, value: undefined, loadedAt: 0, loading: null };
      entries.set(key, entry);
      // oldest first, so odd query strings cannot grow this without limit
      while (entries.size > maxEntries) entries.delete(entries.keys().next().value);
    }
    return entry;
  }

  function read(key, entry, load) {
    if (entry.loading) return entry.loading;
    entry.loading = withTimeout(Promise.resolve().then(load)).then(
      (value) => {
        // after clear() this entry is no longer in the map, so an older read cannot come back
        Object.assign(entry, { hasValue: true, value, loadedAt: now(), loading: null });
        return value;
      },
      (error) => {
        entry.loading = null;
        if (!entry.hasValue && entries.get(key) === entry) entries.delete(key);
        throw error;
      }
    );
    return entry.loading;
  }

  function get(key, load) {
    const entry = entryFor(key);
    if (entry.hasValue) {
      const age = now() - entry.loadedAt;
      if (age < ttlMs) return Promise.resolve(entry.value);
      if (age < ttlMs + staleMs) {
        read(key, entry, load).catch((error) => console.error(`[short-cache] ${key}:`, error.message));
        return Promise.resolve(entry.value);
      }
    }
    return read(key, entry, load);
  }

  // Reads again now, whatever the age, while callers keep getting the answer already held.
  const refresh = (key, load) => read(key, entryFor(key), load);

  return { get, refresh, clear: () => entries.clear(), size: () => entries.size };
}

module.exports = { createShortCache };
