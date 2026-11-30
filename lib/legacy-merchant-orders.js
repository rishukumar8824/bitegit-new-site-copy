// Completed orders recorded by the previous Bitcovex database before it was suspended.
//
// Source: API responses of that site saved on 17 Nov 2026 (bitcovex-chrome-cache-backup).
// Each ad carried an `orders` counter that went up when an order on it was released; the
// numbers below are those counters added up per account. `until` is when the record was
// taken, so only orders created after it are counted on top.
//
// Add or change an account only from a record of its orders (for example a restored
// database), never with a number chosen by hand.
const LEGACY_COMPLETED_ORDERS = new Map([
  ['usr_a1a661bb9a8361e7', { completed: 22, until: new Date('2026-10-30T03:39:08Z') }], // INDIANMARCHANT: ads 1031 (5), 1075 (17)
  ['usr_18deba784a494c42', { completed: 21, until: new Date('2026-10-30T03:39:08Z') }], // MUNATREDAR: ad 1057
  ['usr_8afdbabb4537b695', { completed: 15, until: new Date('2026-10-30T03:39:08Z') }], // PARKASHTRUSDTSELLER: ads 1015 (2), 1024 (3), 1062 (10)
  ['usr_8f9be18079778910', { completed: 1, until: new Date('2026-10-30T03:39:08Z') }], // INDIANONLY: ad 1025
  ['usr_dda81380f2a5ad59', { completed: 1, until: new Date('2026-10-17T07:25:48Z') }] // sefosaw237: ad 1042
]);

module.exports = { LEGACY_COMPLETED_ORDERS };
