import { activityLabel, commandKey, isDeletion, isFileMutation, pathsFromTool } from "./command-key.js";
import { diffParts, lineCounts } from "./diff.js";

const OPEN = new Set(["running", "waiting"]);

export function applyThought(session, text) {
  const step = currentThought(session) ?? addStep(session, {
    id: `think-${session.transcript.length}`,
    kind: "think",
    title: "Thinking",
    status: "running",
    detail: "",
  });
  if (text) step.detail = `${step.detail || ""}${text}`;
  step.status = "running";
  return step;
}

export function closeThought(session) {
  const step = currentThought(session);
  if (step) step.status = "completed";
}

export function applyTool(session, tool) {
  if (!tool || typeof tool !== "object") return null;
  closeThought(session);
  const id = String(tool.toolCallId || tool.id || "");
  const existing = id ? findStep(session, id) : null;
  const next = toolStep(tool, existing);
  if (existing) {
    Object.assign(existing, next, { id: existing.id });
    return existing;
  }
  return addStep(session, next);
}

export function applySubagent(session, update) {
  if (!update?.sessionId) return null;
  closeThought(session);
  const id = `subagent-${update.sessionId}`;
  const existing = findStep(session, id);
  const title = String(update.title || existing?.title || "Task").trim() || "Task";
  const kindLabel = subagentKindLabel(update.description || existing?.kindLabel);
  const status = subagentStatus(update.state) || existing?.status || "running";
  const next = {
    id,
    kind: "subagent",
    title,
    kindLabel,
    status,
    activity: subagentActivity(status, update.activity || existing?.activity),
    detail: "",
  };
  if (existing) {
    Object.assign(existing, next);
    return existing;
  }
  return addStep(session, next);
}

export function markCommandWaiting(session, tool) {
  const step = applyTool(session, { ...tool, status: "pending" });
  if (!step) return null;
  step.status = "waiting";
  step.description = commandDescription(tool) || step.description;
  return retitleCommand(step);
}

export function markCommandAnswer(session, tool, decision) {
  const id = String(tool?.toolCallId || "");
  const step = (id && findStep(session, id)) || lastOpen(session, "command");
  if (!step) return null;
  step.description = commandDescription(tool) || step.description;
  step.status = decision === "reject" ? "rejected" : "running";
  return retitleCommand(step);
}

export function addQuestion(session, view) {
  closeThought(session);
  return addStep(session, {
    id: `question-${session.transcript.length}`,
    kind: "question",
    title: view?.title || "Agent question",
    status: "waiting",
    detail: questionDetail(view),
    questions: view?.questions || [],
  });
}

export function answerQuestion(session, body) {
  const step = lastOpen(session, "question");
  if (!step) return null;
  step.status = "completed";
  step.answer = body?.skip ? "Skipped" : answerText(body?.answers, step.questions);
  step.title = step.answer ? `${step.title} · ${step.answer}` : step.title;
  return step;
}

export function addPlan(session, view) {
  closeThought(session);
  return addStep(session, {
    id: `plan-${session.transcript.length}`,
    kind: "plan",
    title: view?.title || "Plan",
    status: "waiting",
    detail: view?.text || "",
  });
}

export function answerPlan(session, accepted) {
  const step = lastOpen(session, "plan");
  if (!step) return null;
  step.status = "completed";
  step.answer = accepted ? "Accepted" : "Rejected";
  step.title = `${step.title} · ${step.answer}`;
  return step;
}

export function stopOpenSteps(session) {
  closeThought(session);
  for (const message of session.transcript ?? []) {
    if (message.role !== "step" || !OPEN.has(message.status)) continue;
    message.status = "stopped";
    retitleCommand(message);
  }
}

export function finishOpenSteps(session) {
  closeThought(session);
  for (const message of session.transcript ?? []) {
    if (message.role !== "step") continue;
    if (message.status === "running") message.status = "completed";
    if (message.status === "waiting") message.status = "stopped";
    retitleCommand(message);
  }
}

export function groupWorkLog(messages) {
  const grouped = [];
  let explore = [];
  let tools = [];
  let heldThink = [];
  const flushExplore = () => {
    if (!explore.length) return;
    grouped.push(explorationGroup(explore));
    explore = [];
  };
  const flushTools = () => {
    if (!tools.length) {
      grouped.push(...heldThink);
      heldThink = [];
      return;
    }
    const calls = tools.filter((step) => step.kind !== "think");
    if (calls.length < 2) grouped.push(...tools);
    else grouped.push(toolGroup(tools));
    tools = [];
    grouped.push(...heldThink);
    heldThink = [];
  };
  for (const message of messages ?? []) {
    if (message.role === "step" && isExploration(message)) {
      flushTools();
      explore.push(message);
      continue;
    }
    flushExplore();
    if (message.role === "step" && message.kind === "think" && tools.some((step) => step.kind !== "think")) {
      heldThink.push(message);
      continue;
    }
    if (message.role === "step" && isToolBurst(message)) {
      tools.push(...heldThink, message);
      heldThink = [];
      continue;
    }
    flushTools();
    grouped.push(message);
  }
  flushExplore();
  flushTools();
  return grouped;
}

export function desktopStep(header, bubble) {
  if (header?.grouping?.capabilityType === 30) {
    const text = bubble?.thinking?.text || bubble?.text || "";
    return {
      bubbleId: header.bubbleId,
      role: "step",
      id: header.bubbleId,
      kind: "think",
      title: "Thinking",
      status: "completed",
      detail: text,
    };
  }
  if (header?.grouping?.capabilityType !== 15) return null;
  const data = bubble?.toolFormerData ?? {};
  const params = parseMaybe(data.params) || parseMaybe(data.rawArgs) || {};
  const result = parseMaybe(data.result);
  const toolCase = header.grouping.toolCallCase || "";
  const path = header.grouping.toolDisplayPath || params.targetFile || params.path || params.relativeWorkspacePath || "";
  const status = desktopStatus(header.grouping.toolFormerStatus || data.status);
  if (toolCase === "readToolCall") {
    return stepFromRead(header.bubbleId, path, params, status);
  }
  if (toolCase === "grepToolCall" || toolCase === "globToolCall") {
    return {
      bubbleId: header.bubbleId,
      role: "step",
      id: header.bubbleId,
      kind: toolCase === "globToolCall" ? "glob" : "search",
      title: searchTitle(params, toolCase),
      status,
      detail: detailText(result),
      path,
    };
  }
  if (toolCase === "editToolCall" || toolCase === "deleteToolCall") {
    const action = toolCase === "deleteToolCall" ? "delete" : "edit";
    return {
      bubbleId: header.bubbleId,
      role: "step",
      id: header.bubbleId,
      kind: action,
      title: editTitle(action, path, status),
      status,
      path,
    };
  }
  if (toolCase === "shellToolCall") {
    const command = params.command || data.name || "command";
    const description = commandDescription({ rawInput: params, description: params.commandDescription || params.description });
    return {
      bubbleId: header.bubbleId,
      role: "step",
      id: header.bubbleId,
      kind: "command",
      title: commandTitle({ rawInput: { command }, description }, statusLabel(status)),
      status,
      detail: typeof result?.output === "string" ? result.output : detailText(result),
      description,
      raw: { command, ...(description ? { description } : {}) },
    };
  }
  if (toolCase === "taskToolCall") {
    const taskStatus = header.grouping.taskStatus === "success" ? "completed" : status;
    return {
      bubbleId: header.bubbleId,
      role: "step",
      id: header.bubbleId,
      kind: "subagent",
      title: params.description || "Task",
      kindLabel: subagentKindLabel(params.subagentType || params.kind || params.name),
      status: taskStatus,
      activity: subagentActivity(taskStatus),
      detail: "",
    };
  }
  if (toolCase === "askQuestionToolCall") {
    const additional = parseMaybe(data.additionalData) || data.additionalData || {};
    const skipped = additional.status === "cancelled" || data.userDecision === "rejected";
    const answers = result?.answers || additional.currentSelections;
    const answer = skipped ? "Skipped" : answerText(answers, params.questions);
    const title = params.title || "Agent question";
    return {
      bubbleId: header.bubbleId,
      role: "step",
      id: header.bubbleId,
      kind: "question",
      title: answer ? `${title} · ${answer}` : title,
      status: "completed",
      detail: questionDetail(params),
      answer,
    };
  }
  if (toolCase === "mcpToolCall" || toolCase === "getMcpToolsToolCall" || /^mcp/i.test(data.name || "")) {
    const raw = parseMaybe(data.rawArgs) || {};
    const toolName = mcpDisplayName(raw, params, data.name);
    return {
      bubbleId: header.bubbleId,
      role: "step",
      id: header.bubbleId,
      kind: "mcp",
      title: toolCase === "getMcpToolsToolCall" ? `Looked up ${toolName}` : toolName,
      status,
      detail: detailText(result),
    };
  }
  return {
    bubbleId: header.bubbleId,
    role: "step",
    id: header.bubbleId,
    kind: "other",
    title: data.name || toolCase || "Tool",
    status,
    detail: detailText(result),
    path,
  };
}

export function writeShape(step) {
  if (step.kind === "think") {
    return { capabilityType: 30, thinking: { text: step.detail || "", signature: "" } };
  }
  const tool = WRITE_TOOLS[step.kind] ?? WRITE_TOOLS.other;
  return {
    capabilityType: 15,
    toolCallCase: tool.case,
    tool: tool.number,
    name: tool.name,
    params: writeParams(step),
    result: step.detail || step.answer || "",
    path: step.path || "",
  };
}

const WRITE_TOOLS = {
  read: { case: "readToolCall", number: 40, name: "read_file_v2" },
  search: { case: "grepToolCall", number: 41, name: "ripgrep_raw_search" },
  glob: { case: "globToolCall", number: 42, name: "glob_file_search" },
  edit: { case: "editToolCall", number: 38, name: "edit_file_v2" },
  delete: { case: "deleteToolCall", number: 11, name: "delete_file" },
  command: { case: "shellToolCall", number: 15, name: "run_terminal_command_v2" },
  subagent: { case: "taskToolCall", number: 48, name: "task_v2" },
  question: { case: "askQuestionToolCall", number: 51, name: "ask_question" },
  plan: { case: "askQuestionToolCall", number: 51, name: "ask_question" },
  mcp: { case: "mcpToolCall", number: 49, name: "mcp" },
  other: { case: "mcpToolCall", number: 49, name: "tool" },
};

function toolStep(tool, existing = null) {
  const raw = tool.rawInput && typeof tool.rawInput === "object" ? tool.rawInput : existing?.raw || {};
  const paths = pathsFromTool(tool);
  const path = paths[0] || existing?.path || "";
  const kind = stepKind(tool, existing);
  const status = existing?.status === "waiting" && tool.status !== "completed" && tool.status !== "failed" && tool.status !== "cancelled"
    ? "waiting"
    : stepStatus(tool.status, existing?.status);
  const detail = kind === "subagent" ? "" : toolDetail(tool) || existing?.detail || "";
  const title = stepTitle({
    ...tool,
    rawInput: raw,
    kind,
    path,
    status,
    title: tool.title || existing?.title,
    description: tool.description || existing?.description,
  });
  const preview = kind === "edit" || kind === "delete" ? previewFromTool(tool, path, existing) : null;
  const description = kind === "command" ? commandDescription({ ...tool, rawInput: raw }) || existing?.description : "";
  return {
    id: String(tool.toolCallId || existing?.id || `tool-${Date.now()}`),
    role: "step",
    kind,
    title,
    status,
    detail,
    path,
    raw,
    kindLabel: kind === "subagent" ? subagentKind(tool, existing) : undefined,
    activity: kind === "subagent" ? subagentActivity(status, existing?.activity) : undefined,
    ...(description ? { description } : {}),
    ...(preview?.added ?? existing?.added) != null ? { added: preview?.added ?? existing.added } : {},
    ...(preview?.removed ?? existing?.removed) != null ? { removed: preview?.removed ?? existing.removed } : {},
    ...(preview?.lines ?? existing?.lines) ? { lines: preview?.lines ?? existing.lines } : {},
  };
}

export function attachEditPreview(step, before, after) {
  const preview = editPreview(before, after);
  if (!preview) return step;
  step.added = preview.added;
  step.removed = preview.removed;
  if (preview.lines?.length) step.lines = preview.lines;
  return step;
}

export function editPreview(before, after, limit = 14) {
  if (before == null && after == null) return null;
  const left = before ?? "";
  const right = after ?? "";
  if (left === right) return { added: 0, removed: 0, lines: [] };
  const a = left.split("\n");
  const b = right.split("\n");
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1;
    endB -= 1;
  }
  const windowBefore = a.slice(start, endA).join("\n");
  const windowAfter = b.slice(start, endB).join("\n");
  const counts = lineCounts(windowBefore, windowAfter);
  const lines = [];
  const contextStart = Math.max(0, start - 3);
  for (let index = contextStart; index < start && lines.length < limit; index += 1) {
    lines.push({ n: index + 1, kind: "ctx", text: b[index] ?? a[index] ?? "" });
  }
  for (const part of diffParts(windowBefore, windowAfter)) {
    if (part.type !== "hunk") continue;
    const hunk = hunkStart(part.lines[0]);
    let oldLine = start + hunk.oldLine;
    let newLine = start + hunk.newLine;
    for (const line of part.lines.slice(1)) {
      const kind = line.startsWith("+") ? "add" : line.startsWith("-") ? "del" : "ctx";
      const n = kind === "del" ? oldLine : newLine;
      lines.push({ n, kind, text: line.slice(1) });
      if (kind !== "add") oldLine += 1;
      if (kind !== "del") newLine += 1;
      if (lines.length >= limit) return { ...counts, lines };
    }
  }
  return { ...counts, lines };
}

function stepKind(tool, existing) {
  if (existing?.kind) return existing.kind;
  const name = `${tool.name || ""} ${tool.title || ""}`;
  if (tool.kind === "think") return "think";
  if (tool.kind === "read") return "read";
  if (tool.kind === "search") return "search";
  if (tool.kind === "execute" || commandKey(tool)) return commandKey(tool)?.kind === "mcp" ? "mcp" : "command";
  if (/^mcp\b/i.test(name) || /get_mcp_tools/i.test(name)) return "mcp";
  if (isDeletion(tool)) return "delete";
  if (tool.kind === "edit" || isFileMutation(tool)) return "edit";
  if (tool.kind === "move") return "move";
  if (/\b(task|subagent|explorer)\b/i.test(name) || tool.kind === "other" && /pass \d/i.test(tool.title || "")) return "subagent";
  if (/glob/i.test(name)) return "glob";
  return tool.kind || "other";
}

function stepTitle(tool) {
  const file = fileLeaf(tool.path);
  const range = readRange(tool.rawInput || {});
  if (tool.kind === "read" && range) return `Read ${file || "file"} L${range.start}-${range.end}`;
  if (tool.kind === "read") return file ? `${tool.status === "running" ? "Reading" : "Read"} ${file}` : tool.title || "Read";
  if (tool.kind === "search" || tool.kind === "glob") return searchTitle(tool.rawInput || {}, tool.kind === "glob" ? "globToolCall" : "grepToolCall");
  if (tool.kind === "edit") return editTitle("edit", tool.path, tool.status);
  if (tool.kind === "delete") return editTitle("delete", tool.path, tool.status);
  if (tool.kind === "move") return file ? `${tool.status === "running" ? "Moving" : "Moved"} ${file}` : "Moved";
  if (tool.kind === "command") return commandTitle(tool, statusLabel(tool.status));
  if (tool.kind === "mcp") {
    const raw = tool.rawInput && typeof tool.rawInput === "object" ? tool.rawInput : {};
    const name = mcpDisplayName(raw, raw, tool.title || tool.name);
    return /get_mcp_tools/i.test(`${tool.name || ""} ${tool.title || ""}`) ? `Looked up ${name}` : name;
  }
  if (tool.kind === "subagent") {
    const raw = tool.rawInput && typeof tool.rawInput === "object" ? tool.rawInput : {};
    const described = String(raw.description || tool.description || "").trim();
    if (described) return described;
    const title = String(tool.title || "").trim();
    return title && !/^task$/i.test(title) ? title : "Task";
  }
  if (tool.kind === "think") return "Thinking";
  return activityLabel(tool);
}

function stepFromRead(id, path, params, status) {
  const range = readRange(params);
  const file = fileLeaf(path);
  return {
    bubbleId: id,
    role: "step",
    id,
    kind: "read",
    title: range ? `Read ${file || "file"} L${range.start}-${range.end}` : `Read ${file || "file"}`,
    status,
    path,
    raw: params,
  };
}

function previewFromTool(tool, path, existing) {
  for (const item of tool.content || []) {
    if (item?.type !== "diff") continue;
    if (path && item.path && item.path !== path) continue;
    if (!("oldText" in item) && !("newText" in item)) continue;
    return editPreview(item.oldText ?? "", item.newText ?? "");
  }
  const raw = tool.rawInput && typeof tool.rawInput === "object" ? tool.rawInput : {};
  if (typeof raw.old_string === "string" || typeof raw.new_string === "string") {
    return editPreview(raw.old_string || "", raw.new_string || "");
  }
  if (existing?.lines) return { added: existing.added, removed: existing.removed, lines: existing.lines };
  return null;
}

function hunkStart(header) {
  const match = String(header || "").match(/@@ -(\d+)(?:,\d+)? \+(\d+)/);
  return { oldLine: Number(match?.[1] || 1), newLine: Number(match?.[2] || 1) };
}

function isExploration(step) {
  if (step.kind === "search" || step.kind === "glob") return true;
  if (step.kind !== "read") return false;
  return !readRange(step.raw || {});
}

function isToolBurst(step) {
  return step.kind === "mcp" || step.kind === "other";
}

function explorationGroup(steps) {
  const files = [...new Set(steps.filter((step) => step.kind === "read").map((step) => fileLeaf(step.path)).filter(Boolean))];
  const searches = steps.filter((step) => step.kind === "search" || step.kind === "glob").length;
  const running = steps.some((step) => OPEN.has(step.status));
  const fileBit = files.length === 1 ? files[0] : files.length ? `${files.length} files` : "";
  const searchBit = searches === 1 ? "1 search" : searches ? `${searches} searches` : "";
  const verb = running ? "Exploring" : "Explored";
  const title = [fileBit, searchBit].filter(Boolean).join(", ");
  return {
    role: "group",
    id: steps.map((step) => step.id).join("|"),
    kind: "explore",
    title: title ? `${verb} ${title}` : `${verb}`,
    status: running ? "running" : steps.some((step) => step.status === "failed") ? "failed" : "completed",
    steps,
  };
}

function toolGroup(steps) {
  const calls = steps.filter((step) => step.kind !== "think");
  const names = [...new Set(calls.map((step) => step.title).filter(Boolean))];
  const running = steps.some((step) => OPEN.has(step.status));
  const title = names.length === 1
    ? `${running ? "Calling" : "Called"} ${names[0]} ${calls.length} times`
    : `${running ? "Calling" : "Called"} ${calls.length} tools`;
  return {
    role: "group",
    id: steps.map((step) => step.id).join("|"),
    kind: "tools",
    title,
    status: running ? "running" : steps.some((step) => step.status === "failed") ? "failed" : "completed",
    steps,
  };
}

function addStep(session, step) {
  const message = { role: "step", ...step };
  session.transcript.push(message);
  return message;
}

function findStep(session, id) {
  return [...(session.transcript ?? [])].reverse().find((message) => message.role === "step" && message.id === id) ?? null;
}

function currentThought(session) {
  const last = session.transcript?.at(-1);
  return last?.role === "step" && last.kind === "think" && last.status === "running" ? last : null;
}

function lastOpen(session, kind) {
  return [...(session.transcript ?? [])].reverse().find((message) => message.role === "step" && message.kind === kind && OPEN.has(message.status)) ?? null;
}

function stepStatus(status, previous) {
  if (status === "completed") return "completed";
  if (status === "failed") return "failed";
  if (status === "cancelled") return "stopped";
  if (status === "pending") return previous === "waiting" ? "waiting" : "running";
  if (status === "in_progress") return "running";
  return previous || "running";
}

function desktopStatus(status) {
  if (status === "error" || status === "failed") return "failed";
  if (status === "rejected") return "rejected";
  if (status === "cancelled" || status === "stopped") return "stopped";
  if (status === "loading" || status === "running") return "running";
  if (status === "waiting") return "waiting";
  return "completed";
}

function subagentStatus(state) {
  const value = typeof state === "string" ? state : state?.status || state?.state;
  if (!value) return null;
  if (/complete|success|idle|done/i.test(value)) return "completed";
  if (/fail|error/i.test(value)) return "failed";
  if (/cancel|stop/i.test(value)) return "stopped";
  return "running";
}

function subagentKind(tool, existing) {
  const raw = tool.rawInput && typeof tool.rawInput === "object" ? tool.rawInput : {};
  return subagentKindLabel(raw.subagentType || raw.kind || raw.name || existing?.kindLabel);
}

export function subagentKindLabel(value) {
  const raw = String(value || "").trim();
  if (!raw) return "Explorer";
  const key = raw.replace(/[\s_-]/g, "").toLowerCase();
  if (key === "explore" || key === "explorer") return "Explorer";
  if (key === "generalpurpose" || key === "agent") return "Agent";
  if (key === "cursorguide" || key === "guide") return "Guide";
  if (key === "bestofnrunner") return "Best of N";
  return raw.charAt(0).toUpperCase() + raw.slice(1);
}

export function subagentActivity(status, current) {
  if (status === "running" || status === "waiting") {
    const text = String(current || "").trim();
    return text && !/^(completed|error|stopped|generating)$/i.test(text) ? text : "Generating";
  }
  if (status === "failed") return "Error";
  if (status === "stopped") return "Stopped";
  return "Completed";
}

function retitleCommand(step) {
  if (step?.kind === "command") step.title = commandTitle(step, statusLabel(step.status));
  return step;
}

function commandTitle(tool, verb) {
  const description = commandDescription(tool);
  if (description) return `${verb} ${description}`;
  const raw = commandRaw(tool);
  const titled = String(tool?.title || "");
  const titleCommand = /^(Ran|Running|Waiting|Rejected|Stopped|Failed)\s/.test(titled) ? "" : titled;
  const command = String(raw.command || titleCommand || tool?.label || "command").replace(/\s+/g, " ").trim();
  const short = command.length <= 48 ? command : `${command.slice(0, 45)}…`;
  return `${verb} ${short}`;
}

function commandDescription(tool) {
  const raw = commandRaw(tool);
  const text = String(tool?.description || raw.commandDescription || raw.description || "").replace(/\s+/g, " ").trim();
  if (!text) return "";
  const stripped = text.replace(/^run(?=\s|$)\s*/i, "");
  return stripped ? stripped.charAt(0).toUpperCase() + stripped.slice(1) : text;
}

function commandRaw(tool) {
  if (tool?.rawInput && typeof tool.rawInput === "object") return tool.rawInput;
  if (tool?.raw && typeof tool.raw === "object") return tool.raw;
  return {};
}

function editTitle(action, path, status) {
  const file = fileLeaf(path) || "file";
  if (action === "delete") return `${status === "running" ? "Deleting" : "Deleted"} ${file}`;
  return `${status === "running" ? "Editing" : "Edited"} ${file}`;
}

function searchTitle(params, toolCase) {
  if (toolCase === "globToolCall") return params.globPattern || params.pattern || "Glob";
  return params.pattern || params.query || "Search";
}

function readRange(raw) {
  const startLine = numberish(raw.startLine ?? raw.start);
  const endLine = numberish(raw.endLine ?? raw.end);
  const offset = numberish(raw.offset);
  const limit = numberish(raw.limit ?? raw.lineCount);
  if (startLine == null && endLine == null && offset == null && limit == null) return null;
  const start = startLine ?? offset ?? 1;
  const end = endLine ?? (limit != null ? start + limit - 1 : start);
  return { start, end };
}

function toolDetail(tool) {
  const chunks = [];
  if (typeof tool.rawOutput === "string") chunks.push(tool.rawOutput);
  else if (tool.rawOutput && typeof tool.rawOutput === "object") chunks.push(detailText(tool.rawOutput));
  for (const item of tool.content || []) {
    if (item?.type === "content" && item.content?.type === "text" && item.content.text) chunks.push(item.content.text);
    if (item?.type === "diff" && item.path) chunks.push(item.path);
  }
  return chunks.filter(Boolean).join("\n").trim();
}

function questionDetail(view) {
  return (view?.questions || []).map((question) => question.prompt).filter(Boolean).join("\n");
}

function answerText(answers, questions = []) {
  if (!answers) return "";
  if (typeof answers === "string") return answers;
  if (Array.isArray(answers)) {
    return answers.map((answer) => {
      if (typeof answer === "string") return answer;
      const selected = answer.selectedOptionIds || answer.selected || [];
      const ids = Array.isArray(selected) ? selected : [selected];
      const labels = ids.map((id) => optionLabel(questions, answer.questionId, id) || id).filter(Boolean);
      return [...labels, answer.freeformText || answer.text || ""].filter(Boolean).join(", ");
    }).filter(Boolean).join("; ");
  }
  if (typeof answers === "object") {
    return Object.entries(answers).map(([key, value]) => {
      const ids = Array.isArray(value) ? value : [value];
      return ids.map((id) => optionLabel(questions, key, id) || id).filter(Boolean).join(", ");
    }).filter(Boolean).join("; ");
  }
  return String(answers);
}

function optionLabel(questions, questionId, optionId) {
  const question = (questions || []).find((item) => item.id === questionId) || questions?.[0];
  return question?.options?.find((option) => option.id === optionId)?.label || "";
}

function writeParams(step) {
  if (step.kind === "read") return { targetFile: step.path, ...(step.raw || {}) };
  if (step.kind === "command") {
    return {
      command: step.raw?.command || step.title,
      ...(step.description || step.raw?.description ? { commandDescription: step.description || step.raw.description } : {}),
    };
  }
  if (step.kind === "subagent") return { description: step.title, subagentType: step.kindLabel || "Explorer" };
  if (step.kind === "question" || step.kind === "plan") return { title: step.title, text: step.detail || "" };
  if (step.kind === "search") return { pattern: step.raw?.pattern || step.title };
  if (step.kind === "glob") return { globPattern: step.raw?.globPattern || step.title };
  return { path: step.path, title: step.title };
}

function detailText(value) {
  if (value == null) return "";
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function parseMaybe(value) {
  if (!value) return null;
  if (typeof value === "object") return value;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function statusLabel(status) {
  if (status === "failed") return "Failed";
  if (status === "stopped") return "Stopped";
  if (status === "rejected") return "Rejected";
  if (status === "waiting") return "Waiting";
  if (status === "running") return "Running";
  return "Ran";
}

function mcpDisplayName(raw, params, fallback) {
  const named = raw?.toolName || params?.toolName || params?.tools?.[0]?.name;
  if (named) return named;
  const value = String(fallback || "").trim();
  if (!value || /^mcp-*$/i.test(value) || /^mcp$/i.test(value)) return "MCP";
  return value;
}

function fileLeaf(path) {
  const parts = String(path || "").split(/[/\\]/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : "";
}

function numberish(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}
