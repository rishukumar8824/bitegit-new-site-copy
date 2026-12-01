'use strict';

// An order document carries its whole chat, photos included, and several screens ask for it every few
// seconds. The chat is kept here and read from the database again only when it has changed. Everything
// else about the order is read fresh each time.

// Worked out inside the database, so that finding out whether a chat changed costs a few bytes.
const CHAT_VERSION = {
  _chatCount: { $size: { $ifNull: ['$messages', []] } },
  _chatLast: { $arrayElemAt: [{ $ifNull: ['$messages', []] }, -1] }
};

function versionOf(updatedAt, count, last) {
  return JSON.stringify([updatedAt ?? null, count, last?.id ?? null, last?.createdAt ?? null]);
}

function sizeOf(messages) {
  return messages.reduce(
    (total, message) => total + 200 + String(message?.text || '').length + String(message?.imageBase64 || '').length,
    0
  );
}

function createOrderChatCache(p2pOrders, { maxBytes = 32 * 1024 * 1024 } = {}) {
  const chats = new Map(); // order id -> { version, messages, bytes }, least recently used first
  let held = 0;

  function drop(id) {
    const entry = chats.get(id);
    if (!entry) return;
    held -= entry.bytes;
    chats.delete(id);
  }

  function keep(id, version, messages) {
    drop(id);
    const bytes = sizeOf(messages);
    if (bytes > maxBytes) return;
    chats.set(id, { version, messages, bytes });
    held += bytes;
    for (const oldest of chats.keys()) {
      if (held <= maxBytes) break;
      drop(oldest);
    }
  }

  // The matching orders, each with its messages, in the order the stages give them.
  async function find(stages, options = {}) {
    const rows = await p2pOrders.aggregate(
      [
        ...stages,
        { $addFields: CHAT_VERSION },
        { $addFields: { _chatLast: { id: '$_chatLast.id', createdAt: '$_chatLast.createdAt' } } },
        { $project: { messages: 0 } }
      ],
      options
    ).toArray();

    const changed = [];
    const orders = rows.map((row) => {
      const { _id, _chatCount, _chatLast, ...order } = row;
      const entry = chats.get(order.id);
      if (_chatCount === 0) {
        order.messages = [];
      } else if (entry && entry.version === versionOf(order.updatedAt, _chatCount, _chatLast)) {
        chats.delete(order.id);
        chats.set(order.id, entry);
        order.messages = entry.messages.slice();
      } else {
        changed.push(order);
      }
      return order;
    });

    await Promise.all(changed.map(async (order) => {
      const stored = await p2pOrders.findOne({ id: order.id }, { projection: { _id: 0, updatedAt: 1, messages: 1 } });
      const messages = Array.isArray(stored?.messages) ? stored.messages : [];
      // labelled with what was actually read, which may be newer than the row above
      if (stored) keep(order.id, versionOf(stored.updatedAt, messages.length, messages[messages.length - 1]), messages);
      order.messages = messages.slice();
    }));

    return orders;
  }

  return { find, heldBytes: () => held };
}

// One cache per collection, so the server and the admin store do not hold the same chats twice.
const caches = new WeakMap();

function orderChatCacheFor(p2pOrders) {
  if (!caches.has(p2pOrders)) caches.set(p2pOrders, createOrderChatCache(p2pOrders));
  return caches.get(p2pOrders);
}

module.exports = { createOrderChatCache, orderChatCacheFor };
