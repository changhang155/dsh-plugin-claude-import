// dsh-plugin-claude-import — client half (browser).
// Top-right "Import from Claude" action in the conversation header. Clicking it opens
// a panel: type a Claude Code session id prefix (or leave empty = most recent)
// and hit Import — the plugin creates a NEW DSH session (same cwd), opens it,
// and delivers the import instruction into it; the new session's own agent
// imports the Claude context via claude_session_list / claude_session_import.

window.__ModuleLoader__.load({
  id: "dsh-plugin-claude-import",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    var React = require("react");
    var primitives = require("@deepseek-ai/dsh-client-ui-primitives");
    var IconFolderOpen = primitives.IconFolderOpenOutline16;

    var NS = "dsh-plugin-claude-import";

    // ── copy ──────────────────────────────────────────────────────────────
    // Registered with the DSH locale service, so the label follows
    // Settings → General instead of being hard-coded Chinese. The service
    // requires both zh and en; other languages fall back to en.
    var MESSAGES = {
      en: {
        action: "Import from Claude",
        actionTitle: "Import a Claude Code session into a new DSH session",
        panelTitle: "Import a Claude Code session",
        inputPlaceholder: "Session ID (8-char prefix or full ID; empty = most recent)",
        hint: "Creates a new DSH session in the current project directory and switches to it, seeding the Claude session's continuation context as the opening message. The new session's agent reports the title, touched files, and unfinished items.",
        cancel: "Cancel",
        import: "Import",
        importing: "Importing…",
        created: "Created new session {id}; importing…",
        timeout: "Timed out after 30 seconds waiting for the new session. The agent should have reported the new session ID in the conversation — switch to it from the session list. If the agent errored, send me its message.",
        failed: "Import failed: ",
        noConversation: "The current session's conversation service is unavailable",
        sendFailed: "Could not deliver the instruction: ",
        unknownError: "Unknown error",
        promptRecent: "(the most recent one)",
        prompt: "Import a session from Claude Code {target}:\n1. Call claude_session_list first and confirm the target session ID (skip if one is given);\n2. Then call claude_session_import (sessionId=..., format=seed, createSession=true) to create a new DSH session in that Claude session's project directory;\n3. When it finishes, report the new session ID, the project directory, and the Claude session's title, touched files, and any unfinished items.",
      },
      zh: {
        action: "从 Claude 导入",
        actionTitle: "从 Claude Code 导入会话到新 DSH 会话",
        panelTitle: "从 Claude Code 导入会话",
        inputPlaceholder: "会话 ID(8 位前缀或完整 ID,留空 = 最近一个)",
        hint: "将新建一个 DSH 会话(沿用当前项目目录)并自动切换过去,把 Claude 会话的续接上下文作为开场导入;新会话的 agent 会汇报标题、动过的文件与未完成事项。",
        cancel: "取消",
        import: "导入",
        importing: "导入中…",
        created: "已创建新会话 {id} 并投递上下文,正在导入…",
        timeout: "等待新会话超时(30 秒)。agent 应已在对话中汇报新会话 ID,请从会话列表手动切换;若 agent 报错,请把错误信息发我。",
        failed: "导入失败:",
        noConversation: "当前会话的 conversation 服务不可用",
        sendFailed: "指令投递失败:",
        unknownError: "未知错误",
        promptRecent: "(最近一个)",
        prompt: "请从 Claude Code 导入会话 {target}:\n1. 先调用 claude_session_list 查看历史会话,确认目标会话 ID(已指定则跳过);\n2. 再调用 claude_session_import 导入(sessionId=..., format=seed, createSession=true),在 Claude 会话所属项目目录下新建 DSH 会话;\n3. 导入完成后告知新会话的 ID、项目目录,以及 Claude 会话的标题、动过的文件和可能的未完成事项。",
      },
    };

    var _t = null;

    function translate(key, params) {
      if (_t) {
        try {
          return _t(key, params);
        } catch (e) {
          // fall through to the built-in English table
        }
      }
      var text = MESSAGES.en[key] || key;
      if (params) {
        text = text.replace(/\{(\w+)\}/g, function (_, name) {
          return params[name] === undefined ? "{" + name + "}" : String(params[name]);
        });
      }
      return text;
    }

    // Set by apply(); lets the components reach ctx without slot inject props
    // (conversation.session.header.actions renders with empty props).
    var _ctx = null;

    function importPromptText(query) {
      return translate("prompt", { target: query ? query : translate("promptRecent") });
    }

    /** Poll the session list until a session that did not exist before appears. */
    function pollNewSession(knownIds, timeoutMs, onFound, onTimeout) {
      var start = Date.now();
      var timer = setInterval(function () {
        var list = _ctx.sessions.list.getSnapshot();
        var ids = list.ids || Object.keys(list.byId || {});
        for (var i = 0; i < ids.length; i++) {
          if (!knownIds.has(ids[i])) {
            clearInterval(timer);
            onFound(ids[i]);
            return;
          }
        }
        if (Date.now() - start > timeoutMs) {
          clearInterval(timer);
          onTimeout();
        }
      }, 500);
    }

    /**
     * Request a project-scoped import: tell the current session's agent to run
     * claude_session_import with createSession=true (the host tool creates the
     * new DSH session in the Claude project directory and delivers the context),
     * then poll the session list and open the new session when it appears.
     */
    async function doImport(query) {
      var sessions = _ctx.sessions;
      var knownIds = new Set();
      try {
        var snap = sessions.list.getSnapshot();
        (snap.ids || []).forEach(function (id) {
          knownIds.add(id);
        });
      } catch (e) {
        // empty baseline; poll everything as new
      }
      var currentId;
      try {
        currentId = sessions.list.getSnapshot().current;
      } catch (e) {
        currentId = void 0;
      }
      var actx = currentId === void 0 ? void 0 : sessions.scope(currentId);
      var conversation = actx === void 0 ? void 0 : actx.get("conversation");
      if (!conversation) {
        return { ok: false, error: { code: "no-conversation", message: translate("noConversation"), details: {} } };
      }
      try {
        await conversation.send(importPromptText(query));
      } catch (e) {
        return { ok: false, error: { code: "send-failed", message: translate("sendFailed") + (e && e.message ? e.message : String(e)), details: {} } };
      }
      // wait for the host-created session to appear, then open it
      return await new Promise(function (resolve) {
        pollNewSession(knownIds, 30000, function (newId) {
          try {
            sessions.open(newId);
          } catch (e) {
            // ignore open failures; the session is still listed
          }
          resolve({ ok: true, value: { sessionId: newId, delivered: true } });
        }, function () {
          resolve({ ok: true, value: { sessionId: null, delivered: false } });
        });
      });
    }

    // ── top-right action button (matches Session log's sessionLogButton) ──
    var actionStyle = {
      border: "1px solid var(--dsw-alias-border-l2)",
      minWidth: 111,
      height: 32,
      color: "var(--dsw-alias-label-primary)",
      fontFamily: "var(--dsw-font-family)",
      cursor: "pointer",
      background: "0 0",
      borderRadius: 18,
      justifyContent: "center",
      alignItems: "center",
      gap: 4,
      padding: "6px 12px",
      fontSize: 13,
      fontWeight: 400,
      lineHeight: "20px",
      display: "inline-flex",
      whiteSpace: "nowrap",
    };

    var anchorStyle = {
      position: "relative",
      display: "inline-flex",
    };

    // ── panel ─────────────────────────────────────────────────────────────
    var panelStyle = {
      position: "absolute",
      right: 0,
      top: "calc(100% + 8px)",
      width: 460,
      boxSizing: "border-box",
      background: "var(--dsw-specific-menu, var(--dsw-alias-bg-base))",
      border: "1px solid var(--dsw-alias-border-l2)",
      borderRadius: 12,
      boxShadow: "var(--dsw-shadow-lv3)",
      padding: "14px",
      zIndex: 100,
      display: "flex",
      flexDirection: "column",
      gap: 10,
      fontSize: 13,
      lineHeight: "20px",
      color: "var(--dsw-alias-label-primary)",
    };

    var panelTitleStyle = {
      fontSize: 14,
      fontWeight: 600,
      color: "var(--dsw-alias-label-primary)",
    };

    // Full-width input: text is never ellipsized, scrolls horizontally only
    // when genuinely longer than the panel — every character stays visible.
    var inputStyle = {
      boxSizing: "border-box",
      width: "100%",
      height: 34,
      borderRadius: 8,
      border: "1px solid var(--dsw-alias-border-l2)",
      background: "var(--dsw-alias-bg-base)",
      color: "var(--dsw-alias-label-primary)",
      padding: "0 10px",
      outline: "none",
      fontSize: 13,
      fontFamily: "inherit",
    };

    var hintStyle = {
      color: "var(--dsw-alias-label-caption)",
      fontSize: 12,
      lineHeight: "18px",
      whiteSpace: "normal",
    };

    var statusStyle = {
      fontSize: 12,
      lineHeight: "18px",
      whiteSpace: "normal",
      wordBreak: "break-all",
    };

    var rowStyle = {
      display: "flex",
      alignItems: "center",
      gap: 8,
      justifyContent: "flex-end",
    };

    var primaryBtnStyle = {
      height: 28,
      borderRadius: 999,
      border: "none",
      cursor: "pointer",
      background: "var(--dsw-alias-button-info-fill)",
      color: "#fff",
      padding: "0 14px",
      fontSize: 13,
      fontWeight: 500,
    };

    var ghostBtnStyle = {
      height: 28,
      borderRadius: 999,
      border: "1px solid var(--dsw-alias-border-l2)",
      cursor: "pointer",
      background: "transparent",
      color: "var(--dsw-alias-label-secondary)",
      padding: "0 12px",
      fontSize: 13,
    };

    function ClaudeImportPanel(props) {
      var onClose = props.onClose;
      var useState = React.useState;
      var useRef = React.useRef;
      var [query, setQuery] = useState("");
      var [pending, setPending] = useState(false);
      var [status, setStatus] = useState(null); // null | {ok: boolean, text: string}
      var pendingRef = useRef(false);

      function handleImport() {
        if (pendingRef.current) return;
        pendingRef.current = true;
        setPending(true);
        setStatus(null);
        Promise.resolve(doImport(query.trim()))
          .then(function (result) {
            if (result && result.ok) {
              var shortId =
                result.value && result.value.sessionId
                  ? String(result.value.sessionId).slice(0, 8)
                  : "";
              if (result.value && result.value.delivered) {
                setStatus({ ok: true, text: translate("created", { id: shortId }) });
              } else {
                setStatus({ ok: false, text: translate("timeout") });
              }
            } else {
              var msg = result && result.error ? result.error.message : translate("unknownError");
              setStatus({ ok: false, text: translate("failed") + msg });
            }
          })
          .catch(function (err) {
            setStatus({ ok: false, text: translate("failed") + (err && err.message ? err.message : String(err)) });
          })
          .finally(function () {
            pendingRef.current = false;
            setPending(false);
          });
      }

      return React.createElement(
        "div",
        { style: panelStyle },
        React.createElement("div", { style: panelTitleStyle }, translate("panelTitle")),
        React.createElement(
          "input",
          {
            style: inputStyle,
            value: query,
            placeholder: translate("inputPlaceholder"),
            disabled: pending,
            autoFocus: true,
            onChange: function (e) {
              setQuery(e.target.value);
              setStatus(null);
            },
            onKeyDown: function (e) {
              if (e.key === "Enter") handleImport();
              if (e.key === "Escape") onClose();
            },
          }
        ),
        React.createElement(
          "div",
          { style: hintStyle },
          translate("hint")
        ),
        status &&
          React.createElement(
            "div",
            {
              style: Object.assign({}, statusStyle, {
                color: status.ok ? "var(--dsw-alias-state-business-primary)" : "var(--dsw-alias-state-error-primary)",
              }),
            },
            status.text
          ),
        React.createElement(
          "div",
          { style: rowStyle },
          React.createElement("button", { style: ghostBtnStyle, disabled: pending, onClick: onClose }, translate("cancel")),
          React.createElement("button", { style: primaryBtnStyle, disabled: pending, onClick: handleImport }, pending ? translate("importing") : translate("import"))
        )
      );
    }

    function ClaudeImportAction() {
      var useState = React.useState;
      var [open, setOpen] = useState(false);
      // flex-basis:100% inside a wrap-enabled utilities row forces this item
      // onto its own second line, right-aligned — directly below the
      // "Session log" button in the top-right corner.
      return React.createElement(
        "div",
        {
          "data-claude-import": "true",
          style: { flexBasis: "100%", display: "flex", justifyContent: "flex-end" },
        },
        React.createElement(
          "div",
          { style: anchorStyle },
          React.createElement(
            "button",
            {
              type: "button",
              style: Object.assign({}, actionStyle, open ? { background: "var(--dsw-alias-interactive-bg-hover)" } : {}),
              onClick: function () {
                setOpen(!open);
              },
              title: translate("actionTitle"),
            },
            React.createElement("span", null, translate("action")),
            React.createElement(IconFolderOpen, { size: 12 })
          ),
          open &&
            React.createElement(ClaudeImportPanel, {
              onClose: function () {
                setOpen(false);
              },
            })
        )
      );
    }

    function apply(ctx) {
      _ctx = ctx;
      if (!ctx.slots || !ctx.sessions) return;
      if (ctx.locale) {
        try {
          ctx.locale.register(NS, MESSAGES);
        } catch (e) {
          // older runtime without the locale service: keep the English table
        }
        try {
          _t = ctx.locale.bind(NS);
        } catch (e) {
          _t = null;
        }
      }
      // Make the header utilities row wrap so this plugin can sit on a second
      // line below the Session log button (scoped to the stable class suffix).
      try {
        var tagId = "dsh-plugin-claude-import/header-wrap";
        if (typeof document !== "undefined" && document.querySelector("style[data-plugin-css=" + JSON.stringify(tagId) + "]") === null) {
          var tag = document.createElement("style");
          tag.dataset.plugin = "dsh-plugin-claude-import";
          tag.dataset.pluginCss = tagId;
          tag.textContent =
            '[class*="_headerUtilities"]{flex-wrap:wrap;row-gap:4px;justify-content:flex-end}' +
            '[class*="_headerUtilities"]>[data-claude-import]{min-width:0}';
          document.head.appendChild(tag);
        }
      } catch (e) {
        // style injection is best-effort; the button still renders inline
      }
      ctx.slots.inject("conversation.session.header.utilities", function () {
        return ctx.slots.register({
          name: "conversation.session.header.utilities",
          id: "claude-import",
          order: 10,
          locale: NS,
        }, ClaudeImportAction);
      });
    }

    exports.MESSAGES = MESSAGES;
    exports.ClaudeImportAction = ClaudeImportAction;
    exports.ClaudeImportPanel = ClaudeImportPanel;
    exports.inject = ["slots", "sessions", "locale"];
    exports.apply = apply;
    return module.exports;
  },
});
