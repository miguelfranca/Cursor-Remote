import { spawn } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { isDesktopIdeRunning, isIdeBinary, profileArgument, profileOfStore, readCommandLine } from "./desktop-chats/ide-running.js";
import { agentHostPids, isAgentHostRunning } from "./desktop-chats/host-store.js";

const CLOSE_WAIT_MS = 20000;
const OPEN_WAIT_MS = 20000;

export function createDesktopIde({
  storeFile,
  processRoot = "/proc",
  defaultProfile = join(homedir(), ".config", "Cursor"),
  cursorBin = "cursor",
  now = () => Date.now(),
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  kill = (pid, signal) => process.kill(pid, signal),
  launch = launchCursor,
} = {}) {
  const profile = storeFile ? profileOfStore(storeFile) : defaultProfile;

  function windowRunning() {
    return isDesktopIdeRunning(profile, { processRoot, defaultProfile });
  }

  function hostRunning() {
    return isAgentHostRunning({ processRoot });
  }

  function running() {
    return windowRunning() || hostRunning();
  }

  function mainPids() {
    const wanted = resolve(profile);
    const pids = [];
    for (const entry of readdirSync(processRoot)) {
      if (!/^\d+$/.test(entry)) continue;
      const commandLine = readCommandLine(join(processRoot, entry, "cmdline"));
      if (!commandLine.length || !isMainIde(commandLine)) continue;
      const owned = profileArgument(commandLine) ?? defaultProfile;
      if (owned && resolve(owned) === wanted) pids.push(Number(entry));
    }
    return pids;
  }

  function displayEnv() {
    for (const pid of mainPids()) {
      const env = readEnviron(join(processRoot, String(pid), "environ"));
      if (env.DISPLAY || env.WAYLAND_DISPLAY) return env;
    }
    return {};
  }

  function requestClose() {
    const env = displayEnv();
    for (const pid of mainPids()) {
      try {
        kill(pid, "SIGTERM");
      } catch {
        // The process may already have exited.
      }
    }
    return env;
  }

  function requestHostClose() {
    for (const pid of agentHostPids({ processRoot })) {
      try {
        kill(pid, "SIGTERM");
      } catch {
        // The process may already have exited.
      }
    }
  }

  async function waitUntil(predicate, timeoutMs) {
    const start = now();
    while (now() - start < timeoutMs) {
      if (predicate()) return true;
      await sleep(250);
    }
    return predicate();
  }

  async function waitUntilClosed() {
    return waitUntil(() => !windowRunning(), CLOSE_WAIT_MS);
  }

  async function waitUntilWritable() {
    if (hostRunning()) requestHostClose();
    return waitUntil(() => !running(), CLOSE_WAIT_MS);
  }

  async function open(displayEnv = {}) {
    launch(cursorBin, { ...process.env, ...displayEnv });
    return waitUntil(() => windowRunning(), OPEN_WAIT_MS);
  }

  return {
    windowRunning,
    hostRunning,
    requestClose,
    waitUntilClosed,
    waitUntilWritable,
    open,
  };
}

function isMainIde(commandLine) {
  return isIdeBinary(commandLine[0]) && !commandLine.some((argument) => argument.startsWith("--type="));
}

function launchCursor(cursorBin, env) {
  // Start outside the client service so a client restart cannot close the IDE.
  const child = spawn("systemd-run", ["--user", "--scope", "--collect", "--quiet", "--", cursorBin], {
    detached: true,
    stdio: "ignore",
    env,
  });
  child.unref();
}

function readEnviron(file) {
  try {
    const env = {};
    for (const entry of readFileSync(file, "utf8").split("\0")) {
      const split = entry.indexOf("=");
      if (split > 0) env[entry.slice(0, split)] = entry.slice(split + 1);
    }
    return {
      DISPLAY: env.DISPLAY,
      WAYLAND_DISPLAY: env.WAYLAND_DISPLAY,
      XAUTHORITY: env.XAUTHORITY,
    };
  } catch {
    return {};
  }
}
