import { createHash, randomUUID } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readFields } from "./protobuf.js";
import { attachEditPreview, desktopStep, subagentActivity } from "../work-log.js";

export const USER_BUBBLE = 1;
export const ASSISTANT_BUBBLE = 2;
const BACKGROUND_TASK_COMPLETION = 3;
const FILE_TOOL_ACTIONS = { editToolCall: "edit", deleteToolCall: "delete" };
const HEADER_CHUNK_PREFIX = "composerConvHeaders:";
const HEADER_CHUNK_PAD = 6;
const previewCache = new Map();
const readingChats = new Set();

export function openStore(storeFile, { readOnly }) {
  if (!existsSync(storeFile)) return null;
  return new DatabaseSync(storeFile, { readOnly, timeout: 5000 });
}

export function desktopWorkspaceId(directory) {
  const inode = statSync(directory, { bigint: true }).ino;
  return createHash("md5").update(`${directory}${inode}`).digest("hex");
}

export function listChatHeaders(database, directory) {
  let workspaceId;
  try {
    workspaceId = desktopWorkspaceId(directory);
  } catch {
    return [];
  }
  return database.prepare(
    `select composerId, lastUpdatedAt, value from composerHeaders
     where workspaceId = ? and isSubagent = 0 and isArchived = 0
     order by lastUpdatedAt desc`,
  ).all(workspaceId).flatMap((row) => {
    const header = parseJson(row.value);
    if (!header || header.isDraft) return [];
    return [{ id: row.composerId, title: header.name || "Untitled chat", updatedAt: Number(row.lastUpdatedAt) || 0 }];
  });
}

export function chatHeaderRow(database, chatId) {
  return database.prepare("select * from composerHeaders where composerId = ?").get(chatId) ?? null;
}

export function readValue(database, key) {
  return database.prepare("select value from cursorDiskKV where key = ?").get(key)?.value ?? null;
}

export function writeValue(database, key, value) {
  database.prepare("insert or replace into cursorDiskKV(key, value) values (?, ?)").run(key, value);
}

export function readRecord(database, chatId) {
  return parseJson(readValue(database, recordKey(chatId)));
}

export function recordKey(chatId) {
  return `composerData:${chatId}`;
}

export function bubbleKey(chatId, bubbleId) {
  return `bubbleId:${chatId}:${bubbleId}`;
}

export function readBubble(database, chatId, bubbleId) {
  return parseJson(readValue(database, bubbleKey(chatId, bubbleId)));
}

export function isAssistantText(bubble) {
  return bubble?.type === ASSISTANT_BUBBLE && Boolean(bubble.text) && !bubble.capabilityType;
}

export function isTypedUserMessage(bubble) {
  return bubble?.type === USER_BUBBLE && !bubble.isSimulatedMsg;
}

function fileToolAction(header) {
  if (!header.grouping?.toolDisplayPath) return null;
  return FILE_TOOL_ACTIONS[header.grouping.toolCallCase] ?? null;
}

export function conversationHeaders(database, chatId, record = readRecord(database, chatId)) {
  if (isHeaderLog(record?.headerLog)) return readHeaderLog(database, chatId, record.headerLog);
  return Array.isArray(record?.fullConversationHeadersOnly) ? record.fullConversationHeadersOnly : null;
}

export function writeConversationHeaders(database, chatId, record, headers) {
  if (!isHeaderLog(record.headerLog)) {
    record.fullConversationHeadersOnly = headers;
    return;
  }
  const chunkSize = record.headerLog.chunkSize;
  const chunkCount = Math.ceil(headers.length / chunkSize);
  const previousCount = record.headerLog.chunkCount;
  for (let index = 0; index < chunkCount; index += 1) {
    writeValue(database, headerChunkKey(chatId, index), JSON.stringify(headers.slice(index * chunkSize, (index + 1) * chunkSize)));
  }
  if (previousCount > chunkCount) {
    deleteValues(database, Array.from({ length: previousCount - chunkCount }, (_, offset) => headerChunkKey(chatId, chunkCount + offset)));
  }
  record.headerLog = { chunkSize, chunkCount, count: headers.length, generation: randomUUID() };
  record.fullConversationHeadersOnly = [];
}

export function readChat(database, chatId) {
  if (!chatId || readingChats.has(chatId)) return readingChats.has(chatId) ? { messages: [] } : null;
  readingChats.add(chatId);
  try {
    return readChatMessages(database, chatId);
  } finally {
    readingChats.delete(chatId);
  }
}

function readChatMessages(database, chatId) {
  const record = readRecord(database, chatId);
  const headers = conversationHeaders(database, chatId, record);
  if (!headers) return null;
  const createdFiles = new Set(Object.entries(record.originalFileStates ?? {})
    .filter(([, state]) => state?.isNewlyCreated)
    .map(([uri]) => uri));
  const wanted = headers.filter((header) =>
    header.type === USER_BUBBLE
    || header.type === ASSISTANT_BUBBLE,
  );
  const bubbles = readBubbles(database, chatId, wanted.map((header) => header.bubbleId));
  const messages = [];
  const editTimes = {};
  const editBaselines = {};
  const markedChanges = new Set();
  let answeringBackgroundTask = false;
  for (const header of headers) {
    const { bubbleId } = header;
    const bubble = bubbles.get(bubbleId);
    const step = desktopStep(header, bubble);
    const result = parseJson(bubble?.toolFormerData?.result);
    if (step) {
      if (step.kind === "edit" || step.kind === "delete") fillEditPreview(database, header, result, step);
      if (step.kind === "subagent") fillSubagentActivity(database, bubble, step);
      messages.push(step);
    }
    const toolAction = fileToolAction(header);
    if (toolAction) {
      const path = header.grouping.toolDisplayPath;
      editTimes[header.grouping.toolCallId] = Date.parse(header.createdAt) || 0;
      if (toolAction === "edit") {
        const before = contentText(database, result?.beforeContentId);
        if (before !== undefined) editBaselines[header.grouping.toolCallId] = before;
      }
      const action = toolAction === "edit" && createdFiles.has(pathToFileURL(path).href) ? "create" : toolAction;
      const marker = `${action}:${path}`;
      if (markedChanges.has(marker)) continue;
      markedChanges.add(marker);
      messages.push({ bubbleId, role: "change", path, action });
      continue;
    }
    if (bubble?.type === USER_BUBBLE) {
      answeringBackgroundTask = isBackgroundTaskCompletion(bubble);
      if (bubble.text && !answeringBackgroundTask) messages.push({ bubbleId, role: "user", text: bubble.text });
    } else if (isAssistantText(bubble) && !answeringBackgroundTask) {
      messages.push({ bubbleId, role: "assistant", text: bubble.text });
    }
  }
  return { messages, editTimes, createdFiles, editBaselines };
}

function fillSubagentActivity(database, bubble, step) {
  if (step.status !== "running" && step.status !== "waiting") {
    step.activity = subagentActivity(step.status);
    return;
  }
  const additional = parseJson(bubble?.toolFormerData?.additionalData) || bubble?.toolFormerData?.additionalData || {};
  const child = typeof additional.subagentComposerId === "string" ? readChat(database, additional.subagentComposerId) : null;
  const last = [...(child?.messages || [])].reverse().find((message) =>
    message.role === "step"
    && message.kind !== "think"
    && message.title
    && message.title !== "update_current_step",
  );
  step.activity = subagentActivity(step.status, last?.activity || last?.title);
}

function fillEditPreview(database, header, result, step) {
  const beforeId = result?.beforeContentId;
  const afterId = result?.afterContentId;
  const key = `${beforeId || ""}:${afterId || ""}`;
  const cached = beforeId || afterId ? previewCache.get(key) : null;
  if (cached) {
    if (cached.added != null) step.added = cached.added;
    if (cached.removed != null) step.removed = cached.removed;
    if (cached.lines) step.lines = cached.lines;
  } else {
    attachEditPreview(step, contentText(database, beforeId), contentText(database, afterId));
    if (beforeId || afterId) {
      if (previewCache.size > 400) previewCache.clear();
      previewCache.set(key, { added: step.added, removed: step.removed, lines: step.lines });
    }
  }
  const added = numberish(header.grouping?.editLinesAdded);
  const removed = numberish(header.grouping?.editLinesRemoved);
  if (added != null) step.added = added;
  if (removed != null) step.removed = removed;
}

function contentText(database, id) {
  if (typeof id !== "string") return undefined;
  const value = readValue(database, id);
  if (typeof value !== "string" && !Buffer.isBuffer(value)) return undefined;
  return String(value);
}

function numberish(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : undefined;
}

export function pendingRowKey(workspaceId, diffId) {
  return `inlineDiff:${workspaceId}:${diffId}`;
}

export function listPendingRows(database, workspaceId) {
  const prefix = pendingRowKey(workspaceId, "");
  return database.prepare("select key, value from cursorDiskKV where key >= ? and key < ?")
    .all(prefix, `${prefix.slice(0, -1)};`)
    .flatMap((row) => {
      const diff = parseJson(row.value);
      const path = diff?.uri?.fsPath ?? (diff?.uri?.external?.startsWith("file:") ? fileURLToPath(diff.uri.external) : null);
      if (!diff?.diffId || !path || !Array.isArray(diff.originalTextLines)) return [];
      return [{
        rowKey: row.key,
        diffId: diff.diffId,
        path,
        originalLines: diff.originalTextLines,
        chatId: diff.composerMetadata?.composerId ?? null,
        toolCallId: diff.composerMetadata?.toolCallId ?? null,
      }];
    });
}

export function deleteValues(database, keys) {
  const statement = database.prepare("delete from cursorDiskKV where key = ?");
  for (const key of keys) statement.run(key);
}

export function putBlob(database, bytes) {
  const payload = Buffer.from(bytes);
  const digest = createHash("sha256").update(payload).digest();
  writeValue(database, blobKey(digest), payload);
  return digest;
}

export function readBlob(database, digest) {
  const value = readValue(database, blobKey(digest));
  return value === null ? null : Buffer.from(value);
}

export function decodeState(text) {
  if (typeof text !== "string" || !text.startsWith("~")) throw new Error("The conversation state has an unknown format.");
  const bytes = Buffer.from(text.slice(1), "base64");
  return { bytes, fields: readFields(bytes) };
}

export function encodeState(bytes) {
  return `~${Buffer.from(bytes).toString("base64")}`;
}

export function parseJson(value) {
  if (value === null || value === undefined) return null;
  try {
    return JSON.parse(typeof value === "string" ? value : Buffer.from(value).toString("utf8"));
  } catch {
    return null;
  }
}

function isBackgroundTaskCompletion(bubble) {
  return bubble.isSimulatedMsg === true && bubble.simulatedMsgReason === BACKGROUND_TASK_COMPLETION;
}

function readBubbles(database, chatId, bubbleIds) {
  const bubbles = new Map();
  const batchSize = 500;
  for (let start = 0; start < bubbleIds.length; start += batchSize) {
    const batch = bubbleIds.slice(start, start + batchSize);
    const placeholders = batch.map(() => "?").join(",");
    const rows = database.prepare(`select key, value from cursorDiskKV where key in (${placeholders})`)
      .all(...batch.map((bubbleId) => bubbleKey(chatId, bubbleId)));
    for (const row of rows) bubbles.set(row.key.slice(bubbleKey(chatId, "").length), parseJson(row.value));
  }
  return bubbles;
}

function blobKey(digest) {
  return `agentKv:blob:${Buffer.from(digest).toString("hex")}`;
}

function isHeaderLog(log) {
  return Boolean(log)
    && typeof log === "object"
    && Number.isInteger(log.chunkSize) && log.chunkSize >= 1
    && Number.isInteger(log.chunkCount) && log.chunkCount >= 0
    && Number.isInteger(log.count) && log.count >= 0;
}

function headerChunkKey(chatId, index) {
  return `${HEADER_CHUNK_PREFIX}${chatId}:${String(index).padStart(HEADER_CHUNK_PAD, "0")}`;
}

function readHeaderLog(database, chatId, log) {
  const headers = [];
  const seen = new Set();
  for (let index = 0; index < log.chunkCount; index += 1) {
    const chunk = parseJson(readValue(database, headerChunkKey(chatId, index)));
    if (!Array.isArray(chunk)) continue;
    for (const header of chunk) {
      if (!header?.bubbleId || seen.has(header.bubbleId)) continue;
      seen.add(header.bubbleId);
      headers.push(header);
    }
  }
  return headers.length > log.count ? headers.slice(0, log.count) : headers;
}
