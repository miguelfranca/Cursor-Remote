export function createWaitQueue() {
  const waits = new Map();

  function list(sessionId) {
    return waits.get(sessionId) ?? [];
  }

  function current(sessionId) {
    return list(sessionId)[0] ?? null;
  }

  function has(sessionId) {
    return list(sessionId).length > 0;
  }

  function add(sessionId, waiter) {
    const queue = list(sessionId);
    queue.push(waiter);
    waits.set(sessionId, queue);
  }

  function take(sessionId, match) {
    const queue = list(sessionId);
    const index = match ? queue.findIndex(match) : 0;
    if (index < 0 || !queue[index]) return null;
    const [waiter] = queue.splice(index, 1);
    if (queue.length) waits.set(sessionId, queue);
    else waits.delete(sessionId);
    return waiter;
  }

  function takeAll(sessionId) {
    const queue = list(sessionId);
    waits.delete(sessionId);
    return queue;
  }

  function keys() {
    return [...waits.keys()];
  }

  return { list, current, has, add, take, takeAll, keys };
}
