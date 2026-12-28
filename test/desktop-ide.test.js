import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createDesktopIde } from "../src/desktop-ide.js";

test("a graceful close asks only the main desktop IDE process for this profile", () => {
  const root = mkdtempSync(join(tmpdir(), "desktop-ide-"));
  const profile = join(root, "profile");
  mkdirSync(join(root, "11"));
  mkdirSync(join(root, "12"));
  mkdirSync(join(root, "13"));
  writeFileSync(join(root, "11", "cmdline"), `/usr/share/cursor/grokbuild\0--user-data-dir\0${profile}\0`);
  writeFileSync(join(root, "11", "environ"), "DISPLAY=:1\0XAUTHORITY=/tmp/xauth\0");
  writeFileSync(join(root, "12", "cmdline"), `/usr/share/cursor/grokbuild\0--type=zygote\0--user-data-dir\0${profile}\0`);
  writeFileSync(join(root, "13", "cmdline"), `/usr/share/cursor/grokbuild\0--user-data-dir\0${join(root, "other")}\0`);
  const killed = [];
  const ide = createDesktopIde({
    storeFile: join(profile, "User", "globalStorage", "state.vscdb"),
    processRoot: root,
    defaultProfile: profile,
    kill: (pid, signal) => killed.push([pid, signal]),
  });
  assert.deepEqual(ide.requestClose(), { DISPLAY: ":1", WAYLAND_DISPLAY: undefined, XAUTHORITY: "/tmp/xauth" });
  assert.deepEqual(killed, [[11, "SIGTERM"]]);
});

test("close waits for the desktop IDE window, not a leftover host daemon", async () => {
  const root = mkdtempSync(join(tmpdir(), "desktop-ide-"));
  const profile = join(root, "profile");
  mkdirSync(join(root, "21"));
  writeFileSync(join(root, "21", "cmdline"), "/home/miguel/.grok/bin/grok-agents\0");
  const ide = createDesktopIde({
    storeFile: join(profile, "User", "globalStorage", "state.vscdb"),
    processRoot: root,
    defaultProfile: profile,
    now: (() => {
      let now = 0;
      return () => {
        now += 1000;
        return now;
      };
    })(),
    sleep: async () => {},
  });
  assert.equal(ide.windowRunning(), false);
  assert.equal(ide.hostRunning(), true);
  assert.equal(await ide.waitUntilClosed(), true);
});

test("a leftover host daemon is asked to quit before the chats are written", async () => {
  const root = mkdtempSync(join(tmpdir(), "desktop-ide-"));
  const profile = join(root, "profile");
  mkdirSync(join(root, "21"));
  writeFileSync(join(root, "21", "cmdline"), "/home/miguel/.grok/bin/grok-agents\0");
  const killed = [];
  const ide = createDesktopIde({
    storeFile: join(profile, "User", "globalStorage", "state.vscdb"),
    processRoot: root,
    defaultProfile: profile,
    kill: (pid, signal) => {
      killed.push([pid, signal]);
      rmSync(join(root, String(pid)), { recursive: true, force: true });
    },
    now: (() => {
      let now = 0;
      return () => {
        now += 1000;
        return now;
      };
    })(),
    sleep: async () => {},
  });
  assert.equal(await ide.waitUntilWritable(), true);
  assert.deepEqual(killed, [[21, "SIGTERM"]]);
});
