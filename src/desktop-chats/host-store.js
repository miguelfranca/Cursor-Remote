import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";

const DEFAULT_SESSIONS_DIR = join(homedir(), ".grok", "agent-host-daemon", "sessions");
const HOST_DAEMON_BINARY = "grok-agents";

export function hostSessionsDir() {
  return DEFAULT_SESSIONS_DIR;
}

export function isAgentHostRunning({ processRoot = "/proc" } = {}) {
  return agentHostPids({ processRoot }).length > 0;
}

export function agentHostPids({ processRoot = "/proc" } = {}) {
  const pids = [];
  for (const entry of readdirSync(processRoot)) {
    if (!/^\d+$/.test(entry)) continue;
    const command = readCommand(join(processRoot, entry, "cmdline"));
    if (command && basename(command) === HOST_DAEMON_BINARY) pids.push(Number(entry));
  }
  return pids;
}

export function retireHostSession(chatId, { sessionsDir = DEFAULT_SESSIONS_DIR } = {}) {
  if (!chatId) return false;
  const directory = join(sessionsDir, chatId);
  if (!existsSync(directory)) return false;
  rmSync(directory, { recursive: true, force: true });
  return true;
}

function readCommand(file) {
  try {
    return readFileSync(file, "utf8").split("\0").filter(Boolean)[0] ?? "";
  } catch {
    return "";
  }
}
