import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { clientPage, page } from "../src/page.js";

const publicDirectory = new URL("../public/", import.meta.url);

test("client page uses Send to PC as the sign that the PC chat is behind", () => {
  const html = clientPage();
  assert.doesNotMatch(html, /This conversation is saved here\. Use Send to PC/);
  assert.doesNotMatch(html, /Accepted changes are saved here/);
  assert.match(html, /was not added to the desktop chat/);
  assert.match(html, /On phone/);
  assert.match(html, /Send to PC/);
  assert.match(html, /send-to-pc-note\.ok/);
  assert.match(html, /addEventListener\("ping"/);
  assert.match(html, /connectEvents/);
});

test("client page answers the pending command that is on the card", () => {
  const html = clientPage();
  assert.match(html, /data-pending-id/);
  assert.match(html, /commands waiting/);
  assert.match(html, /id: target\.dataset\.pendingId/);
});

test("client page styles subagent cards and running shimmer", () => {
  const html = clientPage();
  assert.match(html, /work-task-title/);
  assert.match(html, /work-shimmer/);
  assert.match(html, /Generating/);
  assert.match(html, /opacity: 0\.38/);
  assert.doesNotMatch(html, /color: transparent/);
});

test("client page shows one live run indication", () => {
  const html = clientPage();
  assert.match(html, /id="run-status"/);
  assert.match(html, /hasLiveWork/);
  assert.match(html, /liveThoughtIndex/);
  assert.doesNotMatch(html, /class="activity"/);
});

test("client page links the installable manifest", () => {
  const html = clientPage();
  assert.match(html, /<link rel="manifest" href="\/manifest\.webmanifest\?v=2">/);
  assert.match(html, /<meta name="theme-color" content="#000000">/);
  assert.equal(page("Refused", "<p>No</p>").includes("manifest"), false);

  const manifest = JSON.parse(readFileSync(new URL("manifest.webmanifest", publicDirectory)));
  assert.equal(manifest.name, "Cursor");
  assert.equal(manifest.short_name, "Cursor");
  assert.equal(manifest.start_url, "/");
  assert.equal(manifest.scope, "/");
  assert.equal(manifest.display, "standalone");
  assert.deepEqual(
    manifest.icons.map((icon) => icon.sizes),
    ["192x192", "512x512"],
  );
  assert.deepEqual(pngSize("icon-192.png"), { width: 192, height: 192 });
  assert.deepEqual(pngSize("icon-512.png"), { width: 512, height: 512 });
});

function pngSize(name) {
  const bytes = readFileSync(new URL(name, publicDirectory));
  assert.equal(bytes.toString("ascii", 1, 4), "PNG");
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}
