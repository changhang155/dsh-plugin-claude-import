// dsh-plugin-claude-import — host half.
// Registers two agent tools that read Claude Code sessions (~/.claude/projects)
// on the DSH host process and render continuable context (seed block or
// markdown continuation doc) that the agent can adopt as working context.

import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { defineTool } from "@deepseek-ai/dsh-tools";
import z from "@deepseek-ai/schemastery";
import {
  listSessionFiles,
  parseSession,
  readLocalTitles,
  resolveProjectsRoot,
  resolveSessionFile,
} from "./parse.js";

const name = "claude-import";
// DSH 0.2.x replaced the `apiProxy` service with `workspaceRegistry` and
// `sessionController`. A missing injected service keeps cordis from mounting
// the plugin at all, so this list is the compatibility contract.
const inject = ["tools", "workspaceRegistry", "sessionController"];

const Config = z.object({
  projectsRoot: z
    .string()
    .description(
      "Claude Code session root, used by both tools when a call names none. Defaults to ~/.claude/projects; a leading ~ is expanded.",
    ),
});

/** Route the panel reads the selectable session list from. */
const SESSIONS_PATH = "/api/claude-import/sessions";

/** Route the session context menu uses to delete one Session. */
const DELETE_PATH = "/api/claude-import/delete-session";

/** Title given to a session just before its data is removed. */
const DELETED_TITLE = "(deleted)";

const SESSION_ID_PATTERN = /^session-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Whether any project directory still holds this session's log. */
function sessionLogExists(sessionId) {
  const sessionsRoot = path.join(dshHome(), "sessions");
  try {
    for (const project of readdirSync(sessionsRoot, { withFileTypes: true })) {
      if (!project.isDirectory()) continue;
      if (existsSync(path.join(sessionsRoot, project.name, sessionId))) return true;
    }
  } catch {
    return true; // unreadable store: never "clean up" on a guess
  }
  return false;
}

/**
 * Drop archive tombstones whose session no longer exists. A session archived by
 * `delete session` has no log, so leaving its id in the archive set would offer
 * it in the archived view as if it were restorable.
 */
function reconcileArchive(workspaceRegistry) {
  if (!workspaceRegistry || typeof workspaceRegistry.unarchiveSession !== "function") return;
  const archived = workspaceRegistry.archivedSessionIds;
  if (!Array.isArray(archived)) return;
  for (const sessionId of archived) {
    if (sessionLogExists(sessionId)) continue;
    Promise.resolve(workspaceRegistry.unarchiveSession(sessionId)).catch(() => {});
  }
}

/** DSH home directories, read per call so tests can redirect them. */
function dshHome() {
  return process.env.DSH_HOME || path.join(os.homedir(), ".dsh");
}

/**
 * Delete one Session: its log directory, its projection-cache row, and its
 * membership in every Workspace. The UI offers no delete for an ungrouped
 * Session, and archive only hides it, so this is the missing operation.
 */
async function deleteDshSession(sessionId, workspaceRegistry) {
  if (typeof sessionId !== "string" || !SESSION_ID_PATTERN.test(sessionId)) {
    return { ok: false, error: "invalid session id" };
  }
  // Hide it through the Host first. Archiving is the operation the UI's own
  // "Archive session" uses: it writes the durable archive set, which is what
  // removes the row from the visible list, and it can stop running work. Doing
  // this before removing files is what stops a live Session from reappearing as
  // a ghost row that only a restart clears.
  let archived = false;
  if (workspaceRegistry && typeof workspaceRegistry.archiveSession === "function") {
    try {
      await workspaceRegistry.archiveSession(sessionId, { stopActivity: true });
      archived = true;
    } catch {
      // unknown, already archived, or refused: the data removal still applies
    }
  }

  const home = dshHome();
  const sessionsRoot = path.join(home, "sessions");
  let removed = 0;
  try {
    for (const project of readdirSync(sessionsRoot, { withFileTypes: true })) {
      if (!project.isDirectory()) continue;
      const dir = path.join(sessionsRoot, project.name, sessionId);
      try {
        rmSync(dir, { recursive: true, force: true });
        removed++;
      } catch {
        // a project directory we cannot touch is not this session
      }
    }
  } catch {
    return { ok: false, error: "session store is unreadable" };
  }
  rmSync(path.join(home, "storages", "session_projcache", "sessions", `${sessionId}.json`), { force: true });

  const workspaceFile = path.join(home, "storages", "workspace.json");
  try {
    const workspace = JSON.parse(readFileSync(workspaceFile, "utf8"));
    for (const record of Object.values(workspace.tables?.workspaces || {})) {
      record.sessionIds = (record.sessionIds || []).filter((id) => id !== sessionId);
    }
    const tmp = `${workspaceFile}.tmp-${process.pid}`;
    writeFileSync(tmp, JSON.stringify(workspace));
    renameSync(tmp, workspaceFile);
  } catch {
    // membership cleanup is best effort; a missing log excludes the id anyway
  }
  return { ok: true, removed, archived };
}

/** Bound on delivering the seed into the new Session. */
const PROMPT_TIMEOUT_MS = 30_000;

/** Pause before the single delivery retry. */
const PROMPT_RETRY_MS = 250;

function fmtSize(bytes) {
  const units = ["B", "KB", "MB", "GB"];
  let n = bytes;
  let u = 0;
  while (n >= 1024 && u < units.length - 1) {
    n /= 1024;
    u++;
  }
  return `${u === 0 ? n : n.toFixed(1)} ${units[u]}`;
}

function fmtTime(ts) {
  if (!ts) return "?";
  const d = new Date(ts * 1000);
  return d.toISOString().slice(0, 16).replace("T", " ") + " UTC";
}

function sessionSummary(info) {
  return {
    id: info.id.slice(0, 8),
    project: info.projectDir,
    title: info.title,
    mtime: Math.floor(info.mtimeMs),
    sizeBytes: info.sizeBytes,
    userMessages: info.userMessages,
    assistantMessages: info.assistantMessages,
    toolCalls: info.toolCalls,
    errorResults: info.errorResults,
    localCommandMode: info.localCommandMode,
    source: info.source,
  };
}

function renderSeed(info) {
  const L = [];
  L.push(`【来自 Claude Code 会话 ${info.id.slice(0, 8)} 的续接上下文】`);
  L.push(`项目:${info.projectDir}`);
  L.push(`时间:${fmtTime(info.firstTs)} → ${fmtTime(info.lastTs)}`);
  if (info.localCommandMode) L.push("⚠️ 本地命令模式会话(消息多为命令注入)");
  L.push("");
  L.push("## 主题");
  L.push(info.title);
  L.push("");
  if (info.summaries.length) {
    L.push("## 上下文链(新→旧)");
    [...info.summaries].reverse().forEach((s, i) => L.push(`${i + 1}. ${cleanLine(s.text, 400)}`));
    L.push("");
  }
  if (info.lastPrompts.length) {
    L.push("## 最后任务(last-prompt)");
    [...info.lastPrompts].reverse().forEach((p) => L.push("- " + cleanLine(p, 300)));
    L.push("");
  }
  if (info.editedFiles.length) {
    L.push("## 动过的文件");
    info.editedFiles.forEach((f) => L.push(`- ${f.path} (${f.ops})`));
    L.push("");
  }
  if (info.lastUserMessages.length && !info.localCommandMode) {
    L.push("## 最近的用户消息");
    info.lastUserMessages.forEach((m) => L.push("- " + cleanLine(m, 300)));
    L.push("");
  }
  if (info.lastAssistantText) {
    L.push("## 最后一条助手回复");
    L.push(cleanLine(info.lastAssistantText, 800));
    L.push("");
  }
  L.push("请基于以上上下文继续工作。");
  return L.join("\n");
}

function renderMarkdown(info) {
  const L = [];
  L.push(`# 会话续接文档:${info.title}`);
  L.push("");
  L.push("> 由 dsh-plugin-claude-import 生成 · 源会话:`" + info.id.slice(0, 8) + "…`");
  L.push("");
  L.push("## 会话元信息");
  L.push("");
  L.push(`- **项目目录**:\`${info.projectDir}\``);
  L.push(`- **会话 ID**:\`${info.id}\``);
  L.push(`- **AI 标题**:${info.title}`);
  if (info.localCommandMode) L.push("- **⚠️ 本地命令模式**:消息多为命令注入(local-command),人工问答较少");
  L.push(`- **时间范围**:${fmtTime(info.firstTs)} → ${fmtTime(info.lastTs)}`);
  L.push(`- **文件大小**:${fmtSize(info.sizeBytes)}`);
  L.push(`- **消息统计**:user × ${info.userMessages} / assistant × ${info.assistantMessages} / tool_call × ${info.toolCalls} / tool_error × ${info.errorResults}`);
  L.push("");
  if (info.summaries.length) {
    L.push("## 上下文链(自动摘要,新→旧)");
    L.push("");
    [...info.summaries].reverse().forEach((s, i) => {
      L.push(`${i + 1}. ${s.text}`);
      L.push("");
    });
  }
  if (info.lastPrompts.length) {
    L.push("## 最后任务(last-prompt 快照)");
    L.push("");
    [...info.lastPrompts].reverse().forEach((p) => L.push(`- ${cleanLine(p, 300)}`));
    L.push("");
  }
  if (!info.localCommandMode && info.firstUserPrompt) {
    L.push("## 首条真实用户消息");
    L.push("");
    L.push("> " + info.firstUserPrompt.replace(/\n/g, "\n> "));
    L.push("");
  }
  if (info.editedFiles.length) {
    L.push("## 动过的文件(Write/Edit)");
    L.push("");
    info.editedFiles.forEach((f) => L.push(`- \`${f.path}\` — ${f.ops}`));
    L.push("");
  }
  L.push("## 会话尾部状态");
  L.push("");
  if (info.lastUserMessages.length) {
    L.push("最近用户消息:");
    info.lastUserMessages.forEach((m) => L.push(`- ${cleanLine(m, 300)}`));
    L.push("");
  }
  if (info.lastAssistantText) {
    L.push("最后一条助手回复:");
    L.push("");
    L.push("> " + info.lastAssistantText.replace(/\n/g, "\n> "));
    L.push("");
  }
  L.push("## 未完成线索");
  L.push("");
  L.push(`> ⚠️ 启发式提示,请人工确认:错误计数 **${info.errorResults}**、最后任务/最近回复是否以问题或待办结尾、summary 链末段是否提及 TODO / 下一步 / 待验证。`);
  L.push("");
  return L.join("\n");
}

function cleanLine(text, limit) {
  const one = String(text).replace(/\s+/g, " ").trim();
  return one.length <= limit ? one : one.slice(0, limit - 1) + "…";
}

function apply(ctx, config = {}) {
  // Both tools fall back to this root; a per-call projectsRoot still wins.
  const root = resolveProjectsRoot(config.projectsRoot);

  // Archive tombstones for sessions we already deleted carry no recoverable
  // data; clear them so the archived view never advertises a missing session.
  reconcileArchive(ctx.workspaceRegistry);

  // The panel cannot call tools, so expose the same listing over the Host's
  // HTTP server: that is what lets it show titles instead of asking for an id.
  // `connection` is a browser-side service, so this uses the web server's
  // named-route table, whose `resource` returns a Fetch Response.
  if (typeof ctx.inject === "function") {
    ctx.inject(["webServer"], (sub) => {
      sub.effect(() => sub.webServer.register({
        kind: "exact",
        path: SESSIONS_PATH,
        resource: async () => {
          const titles = readLocalTitles();
          const sessions = listSessionFiles(root).map((file) => {
            const info = parseSession(file.path, file.projectKey, { localTitles: titles });
            return {
              id: info.id.slice(0, 8),
              title: info.title,
              project: info.projectDir,
              mtime: Math.floor(info.mtimeMs),
              source: info.source,
              userMessages: info.userMessages,
              toolCalls: info.toolCalls,
            };
          });
          return new Response(JSON.stringify({ sessions }), {
            status: 200,
            headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
          });
        },
      }), "claude-import: sessions route");
      sub.effect(() => sub.webServer.register({
        kind: "exact",
        path: DELETE_PATH,
        handler: async (req, res) => {
          if (req.method !== "POST") {
            res.statusCode = 405;
            res.setHeader("allow", "POST");
            res.end();
            return;
          }
          const chunks = [];
          for await (const chunk of req) chunks.push(chunk);
          let sessionId;
          try {
            sessionId = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}").sessionId;
          } catch {
            sessionId = undefined;
          }
          // Mark it first: any row that survives this call (an archived view
          // before the next restart) will read "(deleted)" rather than look like
          // something restorable.
          try {
            await ctx.sessionController.rename({ sessionId, title: DELETED_TITLE });
          } catch {
            // a session that cannot be renamed is still deleted
          }
          const result = await deleteDshSession(sessionId, ctx.workspaceRegistry);
          res.statusCode = result.ok ? 200 : 400;
          res.setHeader("content-type", "application/json; charset=utf-8");
          res.end(JSON.stringify(result));
        },
      }), "claude-import: delete route");
    });
  }

  ctx.tools.register(defineTool({
    name: "claude_session_list",
    description: "列出 Claude Code 的历史会话(~/.claude/projects 下的 JSONL)。返回每个会话的 ID 前缀、项目、标题(AI 标题/摘要/首问)、最后修改时间、大小与消息统计。在 claude_session_import 之前先用它定位目标会话。",
    parameters: {
      projectsRoot: {
        type: "string",
        description: "可选:Claude Code 会话根目录,默认 ~/.claude/projects",
      },
      source: {
        type: "string",
        enum: ["all", "desktop", "cli", "sdk"],
        description: "按来源过滤:desktop(Claude Desktop)、cli、sdk 或 all(默认)",
      },
    },
    output: {
      schema: {
        type: "object",
        additionalProperties: false,
        properties: {
          count: { type: "integer", required: true },
          sessions: {
            type: "array",
            required: true,
            items: {
              type: "object",
              additionalProperties: false,
              properties: {
                id: { type: "string", required: true },
                project: { type: "string", required: true },
                title: { type: "string", required: true },
                mtime: { type: "integer", required: true },
                sizeBytes: { type: "integer", required: true },
                userMessages: { type: "integer", required: true },
                assistantMessages: { type: "integer", required: true },
                toolCalls: { type: "integer", required: true },
                errorResults: { type: "integer", required: true },
                localCommandMode: { type: "boolean", required: true },
                source: { type: "string", required: true },
              },
            },
          },
        },
      },
      render: (args, value) => [{
        type: "text",
        text: `Claude Code 会话:共 ${value.count} 个。${value.sessions
          .map((s) => `${s.id} [${s.project}] "${s.title}" (${s.userMessages}u/${s.toolCalls}t/${s.errorResults}e)`)
          .join(" | ")}`,
      }],
    },
    execute: async (args) => {
      console.log(`[claude-import] claude_session_list called`, JSON.stringify(args));
      const files = listSessionFiles(args.projectsRoot || root);
      const wanted = args.source || "all";
      const sessions = files
        .map((f) => sessionSummary(parseSession(f.path, f.projectKey)))
        .filter((s) => wanted === "all" || s.source === wanted);
      return { count: sessions.length, sessions };
    },
    presentCall: (args) => ({
      card: "generic",
      title: "List Claude Code sessions",
      kind: "other",
      rawInput: args,
    }),
  }));

  ctx.tools.register(defineTool({
    name: "claude_session_import",
    description: "导入一个 Claude Code 会话为可续接上下文:提取 AI 标题、自动摘要链(summary)、last-prompt 最后任务、动过的文件(Write/Edit/Read)与尾部状态。format=seed 输出适合粘贴为新会话开场上下文的文本块;format=markdown 输出完整续接文档。createSession=true 时,在 Claude 会话所属项目目录下新建一个 DSH 会话并把上下文作为首条消息投递过去(返回 newSessionId)。",
    parameters: {
      sessionId: {
        type: "string",
        required: true,
        description: "8 位前缀或完整会话 ID(来自 claude_session_list),或完整 .jsonl 路径",
      },
      format: {
        type: "string",
        enum: ["seed", "markdown"],
        description: "输出格式:seed(开场上下文块,默认)或 markdown(完整续接文档)",
      },
      createSession: {
        type: "boolean",
        description: "true 时在 Claude 会话所属项目目录下新建 DSH 会话并把上下文作为首条消息投递(默认 false,仅返回上下文文本)",
      },
    },
    output: {
      schema: {
        type: "object",
        additionalProperties: false,
        properties: {
          title: { type: "string", required: true },
          project: { type: "string", required: true },
          format: { type: "string", required: true },
          text: { type: "string", required: true },
          newSessionId: { type: "string" },
          workspaceId: { type: "string" },
          sessionCreated: { type: "boolean" },
          promptDelivered: { type: "boolean" },
          promptError: { type: "string" },
          stats: {
            type: "object",
            additionalProperties: false,
            required: true,
            properties: {
              userMessages: { type: "integer", required: true },
              toolCalls: { type: "integer", required: true },
              errorResults: { type: "integer", required: true },
              editedFiles: { type: "integer", required: true },
              summaries: { type: "integer", required: true },
            },
          },
        },
      },
      render: (args, value) => [{
        type: "text",
        text: value.sessionCreated
          ? value.promptDelivered === false
            ? `已新建 DSH 会话 ${value.newSessionId}(项目:${value.project}),但续接上下文投递失败${value.promptError ? `:${value.promptError}` : "。"}会话为空;可用返回的 text 手动补投。`
            : `已导入 Claude Code 会话 "${value.title}" 并新建 DSH 会话 ${value.newSessionId}(项目:${value.project})。`
          : `已导入 Claude Code 会话 "${value.title}"(${value.project}),格式 ${value.format}。`,
      }],
    },
    execute: async (args) => {
      console.log(`[claude-import] claude_session_import called`, JSON.stringify(args));
      const file = resolveSessionFile(args.sessionId, root);
      if (!file) {
        throw new Error(
          `找不到会话 "${args.sessionId}"。先调用 claude_session_list 查看可用会话 ID 前缀,或传入完整 .jsonl 路径。`
        );
      }
      const info = parseSession(file);
      const format = args.format || "seed";
      const text = format === "markdown" ? renderMarkdown(info) : renderSeed(info);
      const result = {
        title: info.title,
        project: info.projectDir,
        format,
        text,
        stats: {
          userMessages: info.userMessages,
          toolCalls: info.toolCalls,
          errorResults: info.errorResults,
          editedFiles: info.editedFiles.length,
          summaries: info.summaries.length,
        },
      };
      if (args.createSession) {
        // DSH 0.2.x: create the Workspace and the Session through the in-process
        // Host services. The `result.ok` envelopes the old apiProxy client
        // unwrapped belong to the RPC transport; these services throw instead.
        const workspace = await ctx.workspaceRegistry.create(info.projectDir);
        const { sessionId } = await ctx.sessionController.create({ workspaceId: workspace.id });
        // Name the session after the Claude one; otherwise the title fallback
        // reads the seed's first line and every import becomes
        // "【来自 Claude Code 会话 <id>".
        try {
          await ctx.sessionController.rename({ sessionId, title: info.title });
        } catch (e) {
          console.log(`[claude-import] title rename skipped for ${sessionId}:`, e && e.message);
        }
        // Deliver the continuable context as the new session's first message.
        //
        // Retry once: a freshly created Agent can still be settling when the
        // prompt arrives, and reusing the requestId makes a retry safe — the
        // controller deduplicates by it and reports the original acceptance.
        const requestId = randomUUID();
        let delivered = false;
        let promptError;
        for (let attempt = 0; attempt < 2 && !delivered; attempt++) {
          if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, PROMPT_RETRY_MS));
          try {
            await ctx.sessionController.prompt(
              { requestId, sessionId, mode: "queue", content: [{ type: "text", text }] },
              AbortSignal.timeout(PROMPT_TIMEOUT_MS),
            );
            delivered = true;
          } catch (e) {
            promptError = e && e.message ? e.message : String(e);
            console.log(`[claude-import] prompt delivery attempt ${attempt + 1} failed for ${sessionId}:`, e);
          }
        }
        result.newSessionId = sessionId;
        result.sessionCreated = true;
        result.promptDelivered = delivered;
        result.workspaceId = workspace.id;
        if (!delivered && promptError) result.promptError = promptError;
      }
      return result;
    },
    presentCall: (args) => ({
      card: "generic",
      title: "Import Claude Code session",
      kind: "other",
      rawInput: args,
    }),
  }));
}

export { Config, apply, inject, name };
