export function sendToPcOffered({ ideRunning, anyRun, waiting }) {
  return Boolean(ideRunning && !anyRun && waiting);
}

export async function runSendToPc({
  busy,
  requestClose,
  waitUntilClosed,
  waitUntilWritable,
  write,
  open,
}) {
  if (!busy()) {
    if (waitUntilWritable && !(await waitUntilWritable())) {
      return { ok: false, notice: "The desktop chats are still waiting on the phone." };
    }
    write();
    return { ok: true, notice: "PC chats are updated.", temporary: true };
  }
  const displayEnv = requestClose() ?? {};
  const closed = await waitUntilClosed();
  if (!closed || busy()) {
    return { ok: false, notice: "The desktop IDE did not close. The sessions are still waiting on the phone." };
  }
  const writable = waitUntilWritable ? await waitUntilWritable() : true;
  if (writable) write();
  const opened = await open(displayEnv);
  if (!writable) {
    return {
      ok: false,
      notice: opened
        ? "The desktop chats are still waiting on the phone."
        : "The desktop chats are still waiting on the phone. The desktop IDE did not open again.",
    };
  }
  if (!opened) {
    return { ok: true, notice: "PC chats are updated. Cursor did not open again." };
  }
  return { ok: true, notice: "PC chats are updated.", temporary: true };
}
