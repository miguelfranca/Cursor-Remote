import assert from "node:assert/strict";
import test from "node:test";
import { runSendToPc, sendToPcOffered } from "../src/send-to-pc.js";

test("Send to PC is offered only while the desktop IDE is open, idle, and something is waiting", () => {
  assert.equal(sendToPcOffered({ ideRunning: true, anyRun: false, waiting: true }), true);
  assert.equal(sendToPcOffered({ ideRunning: false, anyRun: false, waiting: true }), false);
  assert.equal(sendToPcOffered({ ideRunning: true, anyRun: true, waiting: true }), false);
  assert.equal(sendToPcOffered({ ideRunning: true, anyRun: false, waiting: false }), false);
});

test("Send to PC writes only after the desktop IDE has closed, then opens it again", async () => {
  const steps = [];
  let busy = true;
  const result = await runSendToPc({
    busy: () => busy,
    requestClose: () => {
      steps.push("close");
      busy = false;
      return { DISPLAY: ":1" };
    },
    waitUntilClosed: async () => {
      steps.push("wait-closed");
      return true;
    },
    write: () => steps.push("write"),
    open: async (env) => {
      steps.push(`open:${env.DISPLAY}`);
      busy = true;
      return true;
    },
  });
  assert.deepEqual(steps, ["close", "wait-closed", "write", "open::1"]);
  assert.equal(result.notice, "PC chats are updated.");
  assert.equal(result.temporary, true);
});

test("Send to PC does not write or force a close when the desktop IDE stays open", async () => {
  const steps = [];
  const result = await runSendToPc({
    busy: () => true,
    requestClose: () => {
      steps.push("close");
      return {};
    },
    waitUntilClosed: async () => false,
    write: () => steps.push("write"),
    open: async () => {
      steps.push("open");
      return true;
    },
  });
  assert.deepEqual(steps, ["close"]);
  assert.equal(result.ok, false);
  assert.match(result.notice, /did not close/);
});

test("Send to PC opens the desktop IDE again even when the chats cannot be written yet", async () => {
  const steps = [];
  let busy = true;
  const result = await runSendToPc({
    busy: () => busy,
    requestClose: () => {
      steps.push("close");
      busy = false;
      return {};
    },
    waitUntilClosed: async () => {
      steps.push("wait-closed");
      return true;
    },
    waitUntilWritable: async () => {
      steps.push("wait-writable");
      return false;
    },
    write: () => steps.push("write"),
    open: async () => {
      steps.push("open");
      return true;
    },
  });
  assert.deepEqual(steps, ["close", "wait-closed", "wait-writable", "open"]);
  assert.equal(result.ok, false);
  assert.match(result.notice, /still waiting/);
});

test("Send to PC keeps the written chats when the desktop IDE does not open again", async () => {
  let busy = true;
  const result = await runSendToPc({
    busy: () => busy,
    requestClose: () => {
      busy = false;
      return {};
    },
    waitUntilClosed: async () => true,
    write: () => {},
    open: async () => false,
  });
  assert.equal(result.ok, true);
  assert.match(result.notice, /did not open again/);
});
