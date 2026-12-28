import assert from "node:assert/strict";
import test from "node:test";
import { createWaitQueue } from "../src/wait-queue.js";

test("a later pending command stays behind the one already waiting", () => {
  const waits = createWaitQueue();
  const first = { id: "a" };
  const second = { id: "b" };
  waits.add("session", first);
  waits.add("session", second);
  assert.equal(waits.current("session"), first);
  assert.equal(waits.list("session").length, 2);
  assert.equal(waits.take("session"), first);
  assert.equal(waits.current("session"), second);
  assert.equal(waits.has("session"), true);
  assert.equal(waits.take("session"), second);
  assert.equal(waits.has("session"), false);
});

test("stopping a run takes every command still waiting", () => {
  const waits = createWaitQueue();
  waits.add("session", { id: "a" });
  waits.add("session", { id: "b" });
  assert.deepEqual(waits.takeAll("session").map((item) => item.id), ["a", "b"]);
  assert.equal(waits.has("session"), false);
});
