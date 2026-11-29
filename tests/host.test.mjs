// Tests for lib/index.js — the Host half, driven through a fake ctx.
// No DSH runtime is needed: the tool talks only to `tools`, `workspaceRegistry`
// and `sessionController`, which the fake records.
//
// The Host half imports its peers (@deepseek-ai/dsh-tools, @deepseek-ai/schemastery),
// so this suite self-skips on a bare clone where `npm test` must still pass.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

let host = null;
try {
  host = await import("../lib/index.js");
} catch (error) {
  host = null;
}

const NO_PEERS =
  host === null
    ? "skipped: install the peer dependencies (@deepseek-ai/dsh-tools, @deepseek-ai/schemastery) to run the Host tests"
    : false;

/** A host test that skips instead of failing when peers are absent. */
const hostTest = (name, fn) => test(name, { skip: NO_PEERS }, fn);

const { apply, inject } = host ?? {};
const SESSION_ID = "dddd4444-0000-0000-0000-000000000004";

/** One Claude-Code-shaped session whose cwd is a real directory. */
function makeFixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), "dsh-claude-import-"));
  const project = path.join(root, "proj");
  mkdirSync(project, { recursive: true });
  const dir = path.join(root, "-tmp-proj");
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${SESSION_ID}.jsonl`);
  writeFileSync(
    file,
    [
      { type: "user", cwd: project, message: { content: "继续这个任务" }, timestamp: "2026-08-03T10:00:00Z" },
      { type: "ai-title", aiTitle: "续接测试", timestamp: "2026-08-03T10:00:01Z" },
      { type: "assistant", message: { content: [{ type: "text", text: "好。" }] }, timestamp: "2026-08-03T10:00:02Z" },
    ].map((line) => JSON.stringify(line)).join("\n") + "\n",
  );
  return { root, project, file };
}

/** A ctx that satisfies the declared injections and records every call. */
function fakeCtx({ promptFails = false } = {}) {
  const tools = new Map();
  const routes = [];
  const calls = { workspaces: [], created: [], prompted: [], renamed: [], archived: [] };
  const ctx = {
    tools: { register: (tool) => tools.set(tool.name, tool) },
    // apply() registers the list route through the connection seam
    inject: (_names, callback) => callback(ctx),
    effect: (fn) => fn(),
    webServer: { register: (route) => { routes.push(route); return () => {}; } },
    workspaceRegistry: {
      create: async (dir) => { calls.workspaces.push(dir); return { id: "ws-1", path: dir }; },
      archiveSession: async (sessionId, options) => { calls.archived.push({ sessionId, options }); },
    },
    sessionController: {
      create: async (request) => {
        calls.created.push(request);
        return { sessionId: "session-new" };
      },
      rename: async (request) => {
        calls.renamed.push(request);
        return { title: request.title, seq: 0 };
      },
      prompt: async (request, signal) => {
        calls.prompted.push({ request, signal });
        // true: every attempt fails; "once": only the first attempt fails.
        if (promptFails === true || (promptFails === "once" && calls.prompted.length === 1)) {
          throw new Error("agent busy");
        }
        return { accepted: true };
      },
    },
  };
  return { ctx, tools, calls, routes };
}

hostTest("inject declares exactly the 0.2.x Host services", () => {
  // A missing injected service leaves the plugin unmounted, which is how the
  // old `apiProxy` entry failed silently.
  assert.deepEqual([...inject].sort(), ["sessionController", "tools", "workspaceRegistry"]);
});

hostTest("without createSession the tool only renders context", async () => {
  const { root, file } = makeFixture();
  try {
    const { ctx, tools, calls } = fakeCtx();
    apply(ctx);
    const result = await tools.get("claude_session_import").execute({ sessionId: file });
    assert.equal(result.sessionCreated, undefined);
    assert.equal(result.newSessionId, undefined);
    assert.equal(result.title, "续接测试");
    assert.match(result.text, /继续这个任务|好。/);
    assert.deepEqual(calls.workspaces, []);
    assert.deepEqual(calls.created, []);
    assert.deepEqual(calls.prompted, []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

hostTest("createSession creates the Workspace, the Session, and delivers the seed", async () => {
  const { root, project, file } = makeFixture();
  try {
    const { ctx, tools, calls } = fakeCtx();
    apply(ctx);
    const result = await tools.get("claude_session_import").execute({ sessionId: file, createSession: true });

    assert.equal(result.sessionCreated, true);
    assert.equal(result.newSessionId, "session-new");
    assert.equal(result.workspaceId, "ws-1");
    assert.equal(result.promptDelivered, true);

    // The Claude session's cwd becomes the Workspace directory.
    assert.deepEqual(calls.workspaces, [project]);
    assert.deepEqual(calls.created, [{ workspaceId: "ws-1" }]);

    assert.equal(calls.renamed.length, 1, "the new session should be named");
    assert.equal(calls.renamed[0].sessionId, "session-new");
    assert.ok(calls.renamed[0].title.length > 0);
    assert.equal(calls.prompted.length, 1);
    const { request, signal } = calls.prompted[0];
    assert.equal(request.sessionId, "session-new");
    assert.equal(request.mode, "queue");
    assert.equal(request.content.length, 1);
    assert.equal(request.content[0].type, "text");
    assert.match(request.content[0].text, /续接测试/);
    // 0.2.x prompt() throws on a missing signal, so the call must pass one.
    assert.ok(signal instanceof AbortSignal);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

hostTest("a rejected prompt is retried, then reported instead of claimed", async () => {
  const { root, file } = makeFixture();
  try {
    const { ctx, tools, calls } = fakeCtx({ promptFails: true });
    apply(ctx);
    const tool = tools.get("claude_session_import");
    const result = await tool.execute({ sessionId: file, createSession: true });

    assert.equal(result.sessionCreated, true);
    assert.equal(result.newSessionId, "session-new");
    assert.equal(result.promptDelivered, false);
    assert.match(result.promptError, /agent busy/);

    // One retry, reusing the requestId so a late-arriving success deduplicates.
    assert.equal(calls.prompted.length, 2);
    assert.equal(calls.prompted[0].request.requestId, calls.prompted[1].request.requestId);

    // The rendered answer must not read as success.
    const rendered = tool.output.render({}, result)[0].text;
    assert.match(rendered, /投递失败/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

hostTest("a single transient rejection is absorbed by the retry", async () => {
  const { root, file } = makeFixture();
  try {
    const { ctx, tools, calls } = fakeCtx({ promptFails: "once" });
    apply(ctx);
    const result = await tools.get("claude_session_import").execute({ sessionId: file, createSession: true });

    assert.equal(result.promptDelivered, true);
    assert.equal(result.promptError, undefined);
    assert.equal(calls.prompted.length, 2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

hostTest("an unknown session id is rejected before any service call", async () => {
  const { root, file } = makeFixture();
  try {
    const { ctx, tools, calls } = fakeCtx();
    apply(ctx);
    await assert.rejects(
      () => tools.get("claude_session_import").execute({ sessionId: "zzzzzzzz", createSession: true }),
      /找不到会话/,
    );
    assert.deepEqual(calls.workspaces, []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

hostTest("a configured projectsRoot is the default for both tools", async () => {
  const a = makeFixture();
  const b = makeFixture();
  try {
    const { ctx, tools } = fakeCtx();
    apply(ctx, { projectsRoot: a.root });

    const listed = await tools.get("claude_session_list").execute({});
    assert.equal(listed.count, 1);
    assert.equal(listed.sessions[0].project, a.project);

    // A per-call root still overrides the configured one.
    const other = await tools.get("claude_session_list").execute({ projectsRoot: b.root });
    assert.equal(other.count, 1);
    assert.equal(other.sessions[0].project, b.project);

    // Import resolves an id prefix inside the configured root, not ~/.claude.
    const imported = await tools.get("claude_session_import").execute({ sessionId: SESSION_ID.slice(0, 8) });
    assert.equal(imported.project, a.project);
  } finally {
    rmSync(a.root, { recursive: true, force: true });
    rmSync(b.root, { recursive: true, force: true });
  }
});

hostTest("the list route serves selectable sessions for the panel", async () => {
  const { root, project } = makeFixture();
  try {
    const { ctx, routes } = fakeCtx();
    apply(ctx, { projectsRoot: root });
    const list = routes.find((r) => r.path === "/api/claude-import/sessions");
    assert.ok(list, "the list route should be registered");
    assert.equal(list.kind, "exact");

    const response = await list.resource(new Request("http://host/api/claude-import/sessions"));
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.ok(Array.isArray(body.sessions));
    assert.equal(body.sessions.length, 1);
    const [row] = body.sessions;
    assert.equal(row.id.length, 8);
    assert.equal(row.project, project);
    assert.ok(row.title.length > 0);
    assert.equal(row.userMessages, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

hostTest("the delete route removes a session, its cache row, and its membership", async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "dsh-delete-"));
  const previous = process.env.DSH_HOME;
  const id = "session-11112222-3333-4444-5555-666677778888";
  try {
    process.env.DSH_HOME = home;
    mkdirSync(path.join(home, "sessions", "--proj--", id), { recursive: true });
    writeFileSync(path.join(home, "sessions", "--proj--", id, "session.v4.jsonl.zstd"), "x");
    mkdirSync(path.join(home, "storages", "session_projcache", "sessions"), { recursive: true });
    writeFileSync(path.join(home, "storages", "session_projcache", "sessions", `${id}.json`), "{}");
    writeFileSync(
      path.join(home, "storages", "workspace.json"),
      JSON.stringify({ tables: { workspaces: { w1: { path: "/p", sessionIds: [id, "session-aaaa"] } } } }),
    );

    const { ctx, routes, calls } = fakeCtx();
    apply(ctx);
    const route = routes.find((r) => r.path === "/api/claude-import/delete-session");
    assert.ok(route, "the delete route should be registered");

    const req = {
      method: "POST",
      async *[Symbol.asyncIterator]() {
        yield Buffer.from(JSON.stringify({ sessionId: id }));
      },
    };
    const res = {
      statusCode: 0,
      headers: {},
      setHeader(name, value) {
        this.headers[name] = value;
      },
      end(body) {
        this.body = body;
      },
    };
    await route.handler(req, res);
    assert.equal(res.statusCode, 200);
    assert.equal(JSON.parse(res.body).ok, true);
    assert.equal(calls.renamed.length, 1, "the session is marked before removal");
    assert.equal(calls.renamed[0].title, "(deleted)");
    assert.equal(calls.archived.length, 1, "the session should be archived through the Host first");
    assert.deepEqual(calls.archived[0].options, { stopActivity: true });

    assert.equal(existsSync(path.join(home, "sessions", "--proj--", id)), false);
    assert.equal(existsSync(path.join(home, "storages", "session_projcache", "sessions", `${id}.json`)), false);
    const workspace = JSON.parse(readFileSync(path.join(home, "storages", "workspace.json"), "utf8"));
    assert.deepEqual(workspace.tables.workspaces.w1.sessionIds, ["session-aaaa"]);

    // a malformed id is refused rather than treated as a path
    const badRes = { statusCode: 0, setHeader() {}, end() {} };
    await route.handler({ method: "POST", async *[Symbol.asyncIterator]() { yield Buffer.from('{"sessionId":"../../etc"}'); } }, badRes);
    assert.equal(badRes.statusCode, 400);
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previous;
    rmSync(home, { recursive: true, force: true });
  }
});

hostTest("startup drops archive tombstones whose session log is gone", async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "dsh-reconcile-"));
  const previous = process.env.DSH_HOME;
  const gone = "session-99999999-8888-7777-6666-555544443333";
  const kept = "session-12121212-3434-5656-7878-909090909090";
  try {
    process.env.DSH_HOME = home;
    mkdirSync(path.join(home, "sessions", "--proj--", kept), { recursive: true });
    const unarchived = [];
    const { ctx } = fakeCtx();
    ctx.workspaceRegistry.archivedSessionIds = [gone, kept];
    ctx.workspaceRegistry.unarchiveSession = async (id) => { unarchived.push(id); };

    apply(ctx);
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(unarchived, [gone], "only the missing session loses its tombstone");
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previous;
    rmSync(home, { recursive: true, force: true });
  }
});
