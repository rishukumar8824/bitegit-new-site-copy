'use strict';

// Counts the work that must not be cut off half way (anything that writes, above all money moves), so a
// restart can wait for it to finish.
function createActiveWork({ now = Date.now, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) } = {}) {
  let running = 0;

  function begin() {
    running += 1;
    let ended = false;
    return () => {
      if (!ended) {
        ended = true;
        running -= 1;
      }
    };
  }

  function track(promise) {
    const end = begin();
    return Promise.resolve(promise).finally(end);
  }

  // A request counts until its answer is written. One that the visitor abandons is still being worked
  // on, so only 'finish' (or the whole-shutdown limit) ends it.
  function middleware(req, res, next) {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
    const end = begin();
    res.on('finish', end);
    // never let a request that is never answered hold a restart for ever
    const giveUp = setTimeout(end, 120000);
    if (typeof giveUp.unref === 'function') giveUp.unref();
    res.on('finish', () => clearTimeout(giveUp));
    return next();
  }

  // Resolves true when nothing is left running, false if the limit passed first.
  async function idle(limitMs) {
    const until = now() + limitMs;
    while (running > 0 && now() < until) await sleep(100);
    return running === 0;
  }

  return { begin, track, middleware, idle, count: () => running };
}

module.exports = { createActiveWork };
