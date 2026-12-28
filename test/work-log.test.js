import assert from "node:assert/strict";
import test from "node:test";
import {
  addPlan,
  addQuestion,
  answerPlan,
  answerQuestion,
  applyThought,
  applySubagent,
  applyTool,
  desktopStep,
  editPreview,
  finishOpenSteps,
  groupWorkLog,
  markCommandAnswer,
  markCommandWaiting,
  stopOpenSteps,
} from "../src/work-log.js";

function session() {
  return { transcript: [] };
}

test("tool calls stay in the transcript as work log steps", () => {
  const chat = session();
  applyTool(chat, { toolCallId: "r1", kind: "read", status: "in_progress", rawInput: { path: "src/page.js" } });
  applyTool(chat, { toolCallId: "r1", kind: "read", status: "completed", rawInput: { path: "src/page.js" } });
  applyTool(chat, {
    toolCallId: "r2",
    kind: "read",
    status: "completed",
    rawInput: { path: "notes.txt", offset: 200, limit: 500 },
  });
  assert.equal(chat.transcript[0].title, "Read page.js");
  assert.equal(chat.transcript[0].status, "completed");
  assert.equal(chat.transcript[1].title, "Read notes.txt L200-699");
});

test("exploration is grouped, and a ranged read stays its own line", () => {
  const grouped = groupWorkLog([
    { role: "step", id: "1", kind: "read", title: "Read page.js", status: "completed", path: "src/page.js", raw: { path: "src/page.js" } },
    { role: "step", id: "2", kind: "search", title: "activity", status: "completed", raw: { pattern: "activity" } },
    { role: "step", id: "3", kind: "read", title: "Read notes.txt L200-699", status: "completed", path: "notes.txt", raw: { offset: 200, limit: 500 } },
  ]);
  assert.equal(grouped[0].role, "group");
  assert.equal(grouped[0].title, "Explored page.js, 1 search");
  assert.equal(grouped[1].title, "Read notes.txt L200-699");
});

test("a burst of tool calls is grouped, including thinking between them", () => {
  const grouped = groupWorkLog([
    { role: "step", id: "t0", kind: "think", title: "Thinking", status: "completed", detail: "Open the page." },
    { role: "step", id: "m1", kind: "mcp", title: "browser_lock", status: "completed" },
    { role: "step", id: "t1", kind: "think", title: "Thinking", status: "completed", detail: "Navigate." },
    { role: "step", id: "m2", kind: "mcp", title: "browser_navigate", status: "completed" },
    { role: "step", id: "m3", kind: "mcp", title: "browser_cdp", status: "completed" },
    { role: "step", id: "t2", kind: "think", title: "Thinking", status: "completed", detail: "Done." },
  ]);
  assert.equal(grouped[0].title, "Thinking");
  assert.equal(grouped[1].role, "group");
  assert.equal(grouped[1].title, "Called 3 tools");
  assert.deepEqual(grouped[1].steps.map((step) => step.id), ["m1", "t1", "m2", "m3"]);
  assert.equal(grouped[2].title, "Thinking");
});

test("thinking keeps its text closed until asked, and commands keep reject and stop", () => {
  const chat = session();
  applyThought(chat, "Look at the last commit.");
  markCommandWaiting(chat, { toolCallId: "c1", kind: "execute", rawInput: { command: "npm test" } });
  markCommandAnswer(chat, { toolCallId: "c1", rawInput: { command: "npm test" } }, "reject");
  applyTool(chat, { toolCallId: "c2", kind: "execute", status: "in_progress", rawInput: { command: "npm run live" } });
  stopOpenSteps(chat);
  assert.equal(chat.transcript[0].detail, "Look at the last commit.");
  assert.equal(chat.transcript[1].status, "rejected");
  assert.equal(chat.transcript[2].status, "stopped");
});

test("a command step uses the short description when the tool has one", () => {
  const chat = session();
  applyTool(chat, {
    toolCallId: "c3",
    kind: "execute",
    status: "completed",
    rawInput: { command: "npm test", description: "run the full test suite" },
  });
  assert.equal(chat.transcript[0].title, "Ran The full test suite");
  assert.equal(chat.transcript[0].description, "The full test suite");
  const desktop = desktopStep(
    { bubbleId: "cmd-1", grouping: { capabilityType: 15, toolCallCase: "shellToolCall", toolFormerStatus: "completed" } },
    { toolFormerData: { params: JSON.stringify({ command: "npm test", commandDescription: "Re-run tests after work log fixes" }), result: JSON.stringify({ output: "ok" }) } },
  );
  assert.equal(desktop.title, "Ran Re-run tests after work log fixes");
  assert.equal(desktop.raw.command, "npm test");
});

test("answered questions and plans stay in the work log", () => {
  const chat = session();
  addQuestion(chat, { title: "Runner", questions: [{ id: "runner", prompt: "Which test runner?", options: [{ id: "node", label: "Node" }] }] });
  answerQuestion(chat, { answers: [{ questionId: "runner", selectedOptionIds: ["node"] }] });
  addPlan(chat, { title: "Plan", text: "Add the work log." });
  answerPlan(chat, true);
  finishOpenSteps(chat);
  assert.match(chat.transcript[0].title, /Node/);
  assert.match(chat.transcript[1].title, /Accepted/);
});

test("an edit preview keeps the changed lines and the line counts", () => {
  const preview = editPreview("one\ntwo\nthree\n", "one\nTWO\nthree\nfour\n");
  assert.equal(preview.added, 2);
  assert.equal(preview.removed, 1);
  assert.equal(preview.lines.some((line) => line.kind === "add" && line.text === "TWO"), true);
  const chat = session();
  applyTool(chat, {
    toolCallId: "e1",
    kind: "edit",
    status: "completed",
    rawInput: { path: "src/page.js", old_string: "old", new_string: "new" },
  });
  assert.equal(chat.transcript[0].added, 1);
  assert.equal(chat.transcript[0].removed, 1);
});

test("desktop MCP steps use the tool name, and unfinished ones say MCP", () => {
  const named = desktopStep(
    { bubbleId: "m1", grouping: { capabilityType: 15, toolCallCase: "mcpToolCall", toolFormerStatus: "completed" } },
    { toolFormerData: { name: "mcp-cursor-ide-browser-browser_tabs", rawArgs: JSON.stringify({ toolName: "browser_tabs" }) } },
  );
  const pending = desktopStep(
    { bubbleId: "m2", grouping: { capabilityType: 15, toolCallCase: "mcpToolCall", toolFormerStatus: "loading" } },
    { toolFormerData: { name: "mcp--", rawArgs: "{}" } },
  );
  assert.equal(named.title, "browser_tabs");
  assert.equal(pending.title, "MCP");
});

test("desktop questions keep the chosen answer", () => {
  const step = desktopStep(
    { bubbleId: "q1", grouping: { capabilityType: 15, toolCallCase: "askQuestionToolCall", toolFormerStatus: "completed" } },
    {
      toolFormerData: {
        params: JSON.stringify({
          title: "Runner",
          questions: [{ id: "runner", prompt: "Which test runner?", options: [{ id: "node", label: "Node" }] }],
        }),
        result: JSON.stringify({ answers: [{ questionId: "runner", selectedOptionIds: ["node"] }] }),
      },
    },
  );
  assert.equal(step.title, "Runner · Node");
  assert.equal(step.answer, "Node");
});

test("desktop tool bubbles become work log steps", () => {
  const step = desktopStep(
    { bubbleId: "t1", grouping: { capabilityType: 15, toolCallCase: "taskToolCall", toolFormerStatus: "completed", taskStatus: "success" } },
    { toolFormerData: { params: JSON.stringify({ description: "Pass 1: simplify last commit", subagentType: "Explorer" }) } },
  );
  assert.equal(step.kind, "subagent");
  assert.equal(step.title, "Pass 1: simplify last commit");
  assert.equal(step.kindLabel, "Explorer");
  assert.equal(step.activity, "Completed");
});

test("desktop explore tasks use the Explorer kind and a Task lookup stays distinct", () => {
  const task = desktopStep(
    { bubbleId: "t2", grouping: { capabilityType: 15, toolCallCase: "taskToolCall", toolFormerStatus: "loading" } },
    { toolFormerData: { params: JSON.stringify({ description: "Find dead and duplicate code", subagentType: "explore" }) } },
  );
  const lookup = desktopStep(
    { bubbleId: "m3", grouping: { capabilityType: 15, toolCallCase: "getMcpToolsToolCall", toolFormerStatus: "completed" } },
    { toolFormerData: { name: "get_mcp_tools", rawArgs: JSON.stringify({ toolName: "Task" }) } },
  );
  assert.equal(task.kindLabel, "Explorer");
  assert.equal(task.activity, "Generating");
  assert.equal(lookup.title, "Looked up Task");
});

test("a live Task tool uses the subagent description", () => {
  const chat = session();
  applyTool(chat, {
    toolCallId: "task-1",
    title: "Task",
    status: "in_progress",
    rawInput: { description: "Find overcomplex Work log code", subagentType: "explore" },
  });
  assert.equal(chat.transcript[0].kind, "subagent");
  assert.equal(chat.transcript[0].title, "Find overcomplex Work log code");
  assert.equal(chat.transcript[0].kindLabel, "Explorer");
  assert.equal(chat.transcript[0].activity, "Generating");
});

test("a subagent update keeps the live activity line", () => {
  const chat = session();
  applySubagent(chat, {
    sessionId: "child-1",
    title: "Find dead and duplicate code",
    description: "explore",
    state: "running",
    activity: "Reading last commit files",
  });
  assert.equal(chat.transcript[0].kindLabel, "Explorer");
  assert.equal(chat.transcript[0].activity, "Reading last commit files");
});
