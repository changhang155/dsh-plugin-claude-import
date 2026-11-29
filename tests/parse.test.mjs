// Tests for lib/parse.js — pure Node, no dependencies.
// Run: node --test tests/

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  decodeProjectKey,
  defaultProjectsRoot,
  readLocalTitles,
  resolveProjectsRoot,
  listSessionFiles,
  parseSession,
  resolveSessionFile,
} from "../lib/parse.js";

const T = "2026-08-01T10:00:00Z";
const TS = (s) => Date.parse(s.endsWith("Z") ? s : s + "Z") / 1000;

/** Claude Code-style JSONL lines for a realistic session. */
function sessionALines() {
  return [
    { type: "user", cwd: "/Users/ch/code/xushang-code", message: { content: "让 staging-api 跑起来" }, timestamp: "2026-08-01T10:00:00Z" },
    { type: "assistant", message: { content: [{ type: "text", text: "我来看看。" }, { type: "tool_use", name: "Read", input: { file_path: "services/agents/master-agent/README.md" } }] }, timestamp: "2026-08-01T10:00:05Z" },
    { type: "tool_result", tool_use_id: "x1", content: "…", is_error: false, timestamp: "2026-08-01T10:00:06Z" },
    { type: "assistant", message: { content: [{ type: "tool_use", name: "Write", input: { file_path: "services/agents/master-agent/task.py" } }] }, timestamp: "2026-08-01T10:00:10Z" },
    { type: "user", message: { content: [{ type: "tool_result", content: "boom", is_error: true }] }, timestamp: "2026-08-01T10:00:12Z" },
    { type: "summary", summary: "已定位到 staging-api 的问题", timestamp: "2026-08-01T10:05:00Z" },
    { type: "ai-title", aiTitle: "staging-api 排障", timestamp: "2026-08-01T10:05:01Z" },
    { type: "last-prompt", lastPrompt: "把修复补上并跑测试", timestamp: "2026-08-01T10:05:02Z" },
    { type: "assistant", message: { content: [{ type: "text", text: "已修复,待验证。" }] }, timestamp: "2026-08-01T10:06:00Z" },
  ];
}

function writeSession(root, projectKey, name, lines) {
  const dir = path.join(root, projectKey);
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  writeFileSync(file, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  return file;
}

function makeFixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), "dsh-plugin-test-"));
  const a = writeSession(root, "-Users-ch-code-xushang-code", "aaaa1111-0000-0000-0000-000000000001.jsonl", sessionALines());
  const b = writeSession(root, "-Users-ch-nonexistent-zzz", "bbbb2222-0000-0000-0000-000000000002.jsonl", [
    { type: "user", message: { content: "hi" }, timestamp: "2026-08-02T09:00:00Z" },
    { type: "assistant", message: { content: [{ type: "text", text: "hello" }] }, timestamp: "2026-08-02T09:00:01Z" },
  ]);
  // b is newer than a (listSessionFiles sorts mtime desc)
  utimesSync(a, new Date("2026-08-01T11:00:00Z"), new Date("2026-08-01T11:00:00Z"));
  utimesSync(b, new Date("2026-08-02T09:00:00Z"), new Date("2026-08-02T09:00:00Z"));
  return { root, a, b };
}

test("listSessionFiles: finds sessions across projects, newest first", () => {
  const { root, a, b } = makeFixture();
  try {
    const files = listSessionFiles(root);
    assert.equal(files.length, 2);
    assert.equal(files[0].path, b); // newer mtime first
    assert.equal(files[1].path, a);
    assert.equal(files[0].projectKey, "-Users-ch-nonexistent-zzz");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("listSessionFiles: missing root returns []", () => {
  assert.deepEqual(listSessionFiles("/definitely/not/here"), []);
});

test("parseSession: extracts title, summaries, stats, tail, footprint", () => {
  const { root, a } = makeFixture();
  try {
    const info = parseSession(a, "-Users-ch-code-xushang-code");
    assert.equal(info.id, "aaaa1111-0000-0000-0000-000000000001");
    assert.equal(info.title, "staging-api 排障"); // ai-title wins
    assert.equal(info.projectDir, "/Users/ch/code/xushang-code"); // from cwd
    assert.equal(info.cwd, "/Users/ch/code/xushang-code");
    assert.equal(info.summaries.length, 1);
    assert.equal(info.summaries[0].text, "已定位到 staging-api 的问题");
    assert.deepEqual(info.lastPrompts, ["把修复补上并跑测试"]);
    assert.equal(info.userMessages, 2);
    assert.equal(info.assistantMessages, 3);
    assert.equal(info.toolCalls, 2);
    assert.equal(info.errorResults, 1);
    assert.equal(info.localCommandMode, false);
    assert.equal(info.firstUserPrompt, "让 staging-api 跑起来");
    assert.deepEqual(info.lastUserMessages, ["让 staging-api 跑起来"]);
    assert.equal(info.lastAssistantText, "已修复,待验证。");
    assert.equal(info.firstTs, TS("2026-08-01T10:00:00Z"));
    assert.equal(info.lastTs, TS("2026-08-01T10:06:00Z"));
    // editedFiles keeps only Write/Edit ops (Read is excluded)
    assert.deepEqual(info.editedFiles, [
      { path: "services/agents/master-agent/task.py", ops: "Write" },
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("parseSession: falls back to decoded project key when cwd missing", () => {
  const { root, b } = makeFixture();
  try {
    const info = parseSession(b, "-Users-ch-nonexistent-zzz");
    assert.equal(info.projectDir, "/Users/ch/nonexistent/zzz"); // no real dir matches → joined fallback
    assert.equal(info.title, "hi"); // no ai-title/summary → first real prompt
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("parseSession: skips malformed lines without crashing", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "dsh-plugin-test-"));
  try {
    const file = writeSession(root, "-Users-ch-x", "cccc.jsonl", [
      { type: "user", message: { content: "ok" }, timestamp: "2026-08-01T10:00:00Z" },
    ]);
    // append a garbage line
    appendFileSync(file, "not-json{{{");
    const info = parseSession(file);
    assert.equal(info.userMessages, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("resolveSessionFile: full id, 8-char prefix, path, and misses", () => {
  const { root, a, b } = makeFixture();
  try {
    assert.equal(resolveSessionFile("aaaa1111-0000-0000-0000-000000000001", root), a);
    assert.equal(resolveSessionFile("aaaa1111", root), a); // 8-char prefix
    assert.equal(resolveSessionFile(a, root), a); // literal path
    assert.equal(resolveSessionFile("zzzzzzzz", root), null);
    assert.equal(resolveSessionFile("bbbb2222", root), b);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("decodeProjectKey: joins segments when nothing exists", () => {
  assert.equal(decodeProjectKey("-Users-ch-nonexistent-zzz"), "/Users/ch/nonexistent/zzz");
  assert.equal(decodeProjectKey("simple"), "/simple");
});

test("parseSession: a compact-summary row never becomes the title or the tail", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "dsh-plugin-test-"));
  try {
    const blob = "This session is being continued from a previous conversation. " + "x".repeat(500);
    const file = writeSession(root, "-Users-ch-x", "dddd1111.jsonl", [
      { type: "user", isCompactSummary: true, message: { content: blob }, timestamp: "2026-08-05T10:00:00Z" },
      { type: "user", message: { content: "现在继续修 staging 的启动脚本" }, timestamp: "2026-08-05T10:01:00Z" },
    ]);
    const info = parseSession(file);
    assert.equal(info.compactSummaryCount, 1);
    assert.equal(info.userMessages, 2); // still a user row, still counted
    assert.equal(info.title, "现在继续修 staging 的启动脚本");
    assert.equal(info.firstUserPrompt, "现在继续修 staging 的启动脚本");
    assert.deepEqual(info.lastUserMessages, ["现在继续修 staging 的启动脚本"]); // blob excluded
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("parseSession: a title never exceeds the sidebar budget", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "dsh-plugin-test-"));
  try {
    const file = writeSession(root, "-Users-ch-x", "eeee2222.jsonl", [
      { type: "user", message: { content: "长".repeat(400) }, timestamp: "2026-08-06T10:00:00Z" },
    ]);
    const info = parseSession(file);
    assert.equal(info.title.length, 120);
    assert.ok(info.title.endsWith("…"), "a truncated title should say so");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("resolveProjectsRoot: config value, ~ expansion, and default", () => {
  assert.equal(resolveProjectsRoot(undefined), defaultProjectsRoot());
  assert.equal(resolveProjectsRoot("   "), defaultProjectsRoot());
  assert.equal(resolveProjectsRoot("/mnt/backup/claude"), "/mnt/backup/claude");
  assert.equal(resolveProjectsRoot("~/backups/claude"), path.join(os.homedir(), "backups", "claude"));
  assert.equal(resolveProjectsRoot("~"), os.homedir());
});

test("parseSession: a session with nothing typed is named after its directory", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "dsh-plugin-test-"));
  try {
    const file = writeSession(root, "-srv-projects-QuantBench", "ffff3333-0000-0000-0000-000000000003.jsonl", [
      { type: "user", cwd: "/srv/projects/QuantBench", isCompactSummary: true, message: { content: "brief ".repeat(200) }, timestamp: "2026-08-07T10:00:00Z" },
    ]);
    const info = parseSession(file);
    assert.equal(info.title, "QuantBench");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("parseSession: a root-level session falls back to its id", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "dsh-plugin-test-"));
  try {
    const file = writeSession(root, "-", "abab4444-0000-0000-0000-000000000004.jsonl", [
      { type: "user", cwd: "/", isCompactSummary: true, message: { content: "brief" }, timestamp: "2026-08-07T10:00:00Z" },
    ]);
    const info = parseSession(file);
    assert.equal(info.title, "abab4444");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("parseSession: a greeting is dropped and the first real sentence wins", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "dsh-plugin-test-"));
  try {
    const file = writeSession(root, "-Users-ch-x", "abcd5555.jsonl", [
      {
        type: "user",
        message: { content: "howdy! We have been setting up a cleanroom space. I wanted to split it onto a new thread, so I brought it here." },
        timestamp: "2026-08-08T10:00:00Z",
      },
    ]);
    const info = parseSession(file);
    assert.equal(info.title, "We have been setting up a cleanroom space.");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("parseSession: a one-word greeting is still a usable title", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "dsh-plugin-test-"));
  try {
    const file = writeSession(root, "-Users-ch-x", "abcd6666.jsonl", [
      { type: "user", message: { content: "hi" }, timestamp: "2026-08-08T10:00:00Z" },
    ]);
    assert.equal(parseSession(file).title, "hi");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("parseSession: forked-session preamble is stripped from the title", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "dsh-plugin-test-"));
  try {
    const file = writeSession(root, "-Users-ch-x", "abcd7777.jsonl", [
      {
        type: "user",
        message: { content: "Task (from the session that started this one): Background (from the session that started this one): Jei directs a small team." },
        timestamp: "2026-08-09T10:00:00Z",
      },
    ]);
    const info = parseSession(file);
    assert.equal(info.title, "Jei directs a small team.");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("parseSession: a Claude Desktop title beats every reconstruction", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "dsh-plugin-test-"));
  try {
    const file = writeSession(root, "-Users-ch-x", "abcd8888.jsonl", [
      { type: "user", message: { content: "howdy! something long enough to be a sentence." }, timestamp: "2026-08-10T10:00:00Z" },
    ]);
    const info = parseSession(file, undefined, {
      localTitles: new Map([["abcd8888", "Expert grouping in MoE design"]]),
    });
    assert.equal(info.title, "Expert grouping in MoE design");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("readLocalTitles: reads cliSessionId → title from Desktop metadata", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "dsh-claude-meta-"));
  try {
    const nested = path.join(root, "ws", "sub");
    mkdirSync(nested, { recursive: true });
    writeFileSync(
      path.join(nested, "local_abc.json"),
      JSON.stringify({ cliSessionId: "1234abcd-0000", title: "Cleanroom space setup" }),
    );
    writeFileSync(path.join(nested, "local_bad.json"), "not json");
    writeFileSync(path.join(nested, "other.json"), JSON.stringify({ cliSessionId: "x", title: "ignored" }));
    const titles = readLocalTitles([root]);
    assert.equal(titles.get("1234abcd-0000"), "Cleanroom space setup");
    assert.equal(titles.size, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("parseSession: classifies the surface that created the session", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "dsh-plugin-test-"));
  try {
    const mk = (name, entrypoint) =>
      writeSession(root, "-Users-ch-x", name, [
        { type: "user", entrypoint, message: { content: "hello there friend" }, timestamp: "2026-08-11T10:00:00Z" },
      ]);
    assert.equal(parseSession(mk("e1.jsonl", "claude-desktop")).source, "desktop");
    assert.equal(parseSession(mk("e2.jsonl", "cli")).source, "cli");
    assert.equal(parseSession(mk("e3.jsonl", "sdk-ts")).source, "sdk");
    assert.equal(parseSession(mk("e4.jsonl", undefined)).source, "unknown");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
