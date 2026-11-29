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
    var ReactDOM = null;
    try {
      ReactDOM = require("react-dom");
    } catch (e) {
      // no portal: the panel falls back to absolute positioning in place
    }
    var primitives = null;
    try {
      primitives = require("@deepseek-ai/dsh-client-ui-primitives");
    } catch (e) {
      // the icon is decorative: never let it decide whether the button exists
    }
    // 0.2.x renamed this export (…Outline16 → …OutlineRegular). Resolve
    // defensively and fall back to an empty component, because an undefined
    // React element type throws during render and silently drops the whole
    // slot item — which is exactly how this button went missing.
    var IconFolderOpen =
      (primitives &&
        (primitives.IconFolderOpenOutlineRegular ||
          primitives.IconFolderOpenOutline16 ||
          primitives.IconFolderOpenRegular)) ||
      function EmptyIcon() {
        return null;
      };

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
        inputPlaceholder: "Claude session ID (8-char prefix or full ID; empty = most recent)",
        targetPlaceholder: "Target DSH session id (leave empty to use the one on screen)",
        mostRecent: "— most recent —",
        includeAll: "Include CLI/SDK sessions too",
        deleteSession: "Delete session…",
        deleteConfirm: "Delete session \"{title}\"? Its log is removed permanently.",
        deleteFailed: "Could not delete the session.",
        hint: "Creates a new DSH session in the current project directory and switches to it, seeding the Claude session's continuation context as the opening message. The new session's agent reports the title, touched files, and unfinished items.",
        cancel: "Cancel",
        import: "Import",
        importing: "Importing…",
        sent: "Instruction sent. The agent is importing now — the new session appears in the list, and its id is in the reply below.",
        failed: "Import failed: ",
        noConversation: "The current session's conversation service is unavailable",
        noSessions: "The session list service is unavailable",
        noSession: "Open a conversation first — importing needs a session to import into.",
        sendFailed: "Could not deliver the instruction: ",
        unknownError: "Unknown error",
        promptRecent: "(the most recent one)",
        prompt: "Import a session from Claude Code {target}:\n1. Call claude_session_list first and confirm the target session ID (skip if one is given);\n2. Then call claude_session_import (sessionId=..., format=seed, createSession=true) to create a new DSH session in that Claude session's project directory;\n3. When it finishes, report the new session ID, the project directory, and the Claude session's title, touched files, and any unfinished items.",
      },
      zh: {
        action: "从 Claude 导入",
        actionTitle: "从 Claude Code 导入会话到新 DSH 会话",
        panelTitle: "从 Claude Code 导入会话",
        inputPlaceholder: "Claude 会话 ID(8 位前缀或完整 ID,留空 = 最近一个)",
        targetPlaceholder: "目标 DSH 会话 ID(留空则使用当前屏幕上的会话)",
        mostRecent: "—— 最近一个 ——",
        includeAll: "同时显示 CLI/SDK 会话",
        deleteSession: "删除会话…",
        deleteConfirm: "删除会话 \"{title}\"?其日志将被永久删除。",
        deleteFailed: "删除会话失败。",
        hint: "将新建一个 DSH 会话(沿用当前项目目录)并自动切换过去,把 Claude 会话的续接上下文作为开场导入;新会话的 agent 会汇报标题、动过的文件与未完成事项。",
        cancel: "取消",
        import: "导入",
        importing: "导入中…",
        sent: "指令已投递。agent 正在导入,新会话会出现在会话列表,ID 见下方回复。",
        failed: "导入失败:",
        noConversation: "当前会话的 conversation 服务不可用",
        noSessions: "会话列表服务不可用",
        noSession: "请先打开一个会话——导入需要绑定到当前会话。",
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

    /**
     * Request a project-scoped import: tell the current session's agent to run
     * claude_session_import with createSession=true (the host tool creates the
     * new DSH session in the Claude project directory and delivers the context),
     * then poll the session list and open the new session when it appears.
     */
    async function doImport(query, sessionId) {
      var sessions = _ctx.get ? _ctx.get("sessions") : _ctx.sessions;
      if (!sessions) {
        return { ok: false, error: { code: "no-sessions", message: translate("noSessions"), details: {} } };
      }
      if (!sessionId) {
        return { ok: false, error: { code: "no-session", message: translate("noSession"), details: {} } };
      }
      var knownIds = new Set();
      try {
        var snap = sessions.list.getSnapshot();
        (snap.ids || []).forEach(function (id) {
          knownIds.add(id);
        });
      } catch (e) {
        // empty baseline; poll everything as new
      }
      // 0.2.x has no `list.current`; the slot tells us which session we sit in.
      var actx = sessions.scope(sessionId);
      var conversation = actx === void 0 ? void 0 : actx.get("conversation");
      if (!conversation) {
        return { ok: false, error: { code: "no-conversation", message: translate("noConversation"), details: {} } };
      }
      try {
        await conversation.send(importPromptText(query));
      } catch (e) {
        return { ok: false, error: { code: "send-failed", message: translate("sendFailed") + (e && e.message ? e.message : String(e)), details: {} } };
      }
      // No polling: there is no client API to switch sessions in 0.2.x, and the
      // agent reports the new session id in this very conversation. Reporting
      // "sent" immediately is honest and cannot hang on a stale store.
      return { ok: true, value: { delivered: true } };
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
      // A fixed anchor (from the header button) keeps the panel out of any
      // header container that clips its overflow.
      var panelPos = props.anchor
        ? Object.assign({}, panelStyle, {
            position: "fixed",
            top: props.anchor.top,
            right: props.anchor.right,
            zIndex: 1000,
          })
        : panelStyle;
      if (props.tokens) {
        panelPos = Object.assign({}, panelPos, {
          backgroundColor: props.tokens.bg,
          color: props.tokens.fg,
          borderColor: props.tokens.border,
          boxShadow: "0 8px 28px rgba(0,0,0,0.35)",
        });
      }
      var useState = React.useState;
      var useRef = React.useRef;
      var [query, setQuery] = useState("");
      // Explicit escape hatch: when the displayed session cannot be inferred,
      // a pasted id still makes the import work.
      var [target, setTarget] = useState("");
      var [allSources, setAllSources] = useState(false);
      var [pending, setPending] = useState(false);
      var [status, setStatus] = useState(null); // null | {ok: boolean, text: string}
      var pendingRef = useRef(false);

      // Desktop sessions are the common case; CLI/SDK ones are opt-in.
      var visibleOptions = (props.options || []).filter(function (s) {
        return allSources || s.source === "desktop";
      });

      function handleImport() {
        if (pendingRef.current) return;
        pendingRef.current = true;
        setPending(true);
        setStatus(null);
        Promise.resolve(doImport((query.trim() || (visibleOptions[0] && visibleOptions[0].id) || ""), target.trim() || props.sessionId))
          .then(function (result) {
            if (result && result.ok) {
              setStatus({ ok: true, text: translate("sent") });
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
        { style: panelPos },
        React.createElement("div", { style: panelTitleStyle }, translate("panelTitle")),
        props.options && props.options.length > 0
          ? React.createElement(
              "select",
              {
                style: Object.assign({}, inputStyle, { height: 190 }),
                size: 8,
                value: query,
                disabled: pending,
                onChange: function (e) {
                  setQuery(e.target.value);
                  setStatus(null);
                },
              },
              React.createElement("option", { value: "" }, translate("mostRecent")),
              visibleOptions.map(function (s) {
                var where = String(s.project || "").split("/").filter(Boolean).pop() || "";
                return React.createElement(
                  "option",
                  { key: s.id, value: s.id },
                  s.title + "  ·  " + where + "  ·  " + s.userMessages + "u/" + s.toolCalls + "t",
                );
              }),
            )
          : React.createElement("input", {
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
            }),
        props.options && props.options.length > 0
          ? React.createElement(
              "label",
              { style: Object.assign({}, hintStyle, { display: "flex", gap: 6, alignItems: "center", cursor: "pointer" }) },
              React.createElement("input", {
                type: "checkbox",
                checked: allSources,
                onChange: function (e) {
                  setAllSources(e.target.checked);
                },
              }),
              translate("includeAll", { count: visibleOptions.length }),
            )
          : null,
        React.createElement("input", {
          style: inputStyle,
          value: target,
          placeholder: translate("targetPlaceholder"),
          disabled: pending,
          onChange: function (e) {
            setTarget(e.target.value);
            setStatus(null);
          },
        }),
        React.createElement(
          "div",
          { style: props.tokens ? Object.assign({}, hintStyle, { color: props.tokens.caption }) : hintStyle },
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

    function renderPanel(props) {
      // Portalled: an ancestor of the header creates a containing block, so a
      // fixed panel rendered in place is clipped. Portalling escapes that but
      // also leaves the theme-token subtree, so the caller passes the resolved
      // colors (see readTokens) instead of relying on var() lookup here.
      var panel = React.createElement(ClaudeImportPanel, props);
      if (ReactDOM && typeof ReactDOM.createPortal === "function" && typeof document !== "undefined") {
        return ReactDOM.createPortal(panel, document.body);
      }
      return panel;
    }

    /** Nearest opaque ancestor background, used to back a translucent token. */
    function opaqueBase(el) {
      try {
        var node = el;
        while (node && node !== document.documentElement) {
          var bg = getComputedStyle(node).backgroundColor || "";
          if (bg && bg !== "transparent" && bg.indexOf("rgba") !== 0) return bg;
          node = node.parentElement;
        }
      } catch (e) {
        // fall through
      }
      return "#1b1b1b";
    }

    /** Resolve the theme colors while still inside the themed subtree. */
    function readTokens(el) {
      try {
        var cs = getComputedStyle(el);
        var pick = function (name, fallback) {
          var value = cs.getPropertyValue(name);
          value = value ? value.trim() : "";
          return value || fallback;
        };
        // The themed menu token is translucent and its contrast varies with
        // whatever is behind it. Sample the resolved text color instead and
        // pick an explicit light/dark pair: readability beats token fidelity.
        var rgb = (getComputedStyle(el).color || "").match(/\d+/g);
        var light = true;
        if (rgb && rgb.length >= 3) {
          var lum = 0.299 * Number(rgb[0]) + 0.587 * Number(rgb[1]) + 0.114 * Number(rgb[2]);
          light = lum <= 140;
        }
        return {
          bg: light ? "#ffffff" : "#1c1c1e",
          fg: light ? "#111111" : "#f2f2f2",
          caption: light ? "#5a5a5a" : "#a8a8a8",
          border: pick("--dsw-alias-border-l2", light ? "#d0d0d0" : "#3a3a3a"),
          base: opaqueBase(el),
          rgb: light ? "17,17,17" : "242,242,242",
        };
      } catch (e) {
        return null;
      }
    }

    function ClaudeImportAction(props) {
      var sessionId = props && props.sessionId;
      // This header slot is "every scope": no bound sessionId. The displayed
      // session is the one the main view retains — the same rule the shipped
      // DeepSeek importer uses.
      if (props && typeof props.useSessions === "function") {
        if (!sessionId) {
          sessionId = props.useSessions(function (state) {
            var rows = state && state.byId ? Object.values(state.byId) : [];
            var found = rows.filter(function (row) {
              return row && row.retainedBy && (row.retainedBy.mainView || 0) > 0;
            })[0];
            return found ? found.id : undefined;
          });
        }
      }
      var useState = React.useState;
      var useRef = React.useRef;
      var [open, setOpen] = useState(false);
      var [anchor, setAnchor] = useState(null);
      var [tokens, setTokens] = useState(null);
      var [options, setOptions] = useState(null);

      function loadOptions() {
        if (options !== null) return;
        try {
          var url = new URL("api/claude-import/sessions", document.baseURI).toString();
          fetch(url, { headers: { accept: "application/json" } })
            .then(function (r) { return r.ok ? r.json() : null; })
            .then(function (data) { if (data && data.sessions) setOptions(data.sessions); })
            .catch(function () { /* the id field still works */ });
        } catch (e) {
          // no fetch: fall back to typing an id
        }
      }
      var wrapRef = useRef(null);
      // flex-basis:100% inside a wrap-enabled utilities row forces this item
      // onto its own second line, right-aligned — directly below the
      // "Session log" button in the top-right corner.
      return React.createElement(
        "div",
        {
          "data-claude-import": "true",
          ref: wrapRef,
          style: { display: "inline-flex", position: "relative" },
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
                var next = !open;
                if (next && wrapRef.current && wrapRef.current.getBoundingClientRect) {
                  var r = wrapRef.current.getBoundingClientRect();
                  setAnchor({ top: r.bottom + 8, right: Math.max(8, window.innerWidth - r.right) });
                  setTokens(readTokens(wrapRef.current));
                }
                if (next) loadOptions();
                setOpen(next);
              },
              title: translate("actionTitle"),
            },
            React.createElement("span", null, translate("action")),
            React.createElement(IconFolderOpen, { size: 12 })
          ),
          open ? renderPanel({
              onClose: function () {
                setOpen(false);
              },
              anchor: anchor,
              tokens: tokens,
              options: options,
            }) : null
        )
      );
    }

    /** Delete one Session through the Host route, after confirming. */
    function deleteSession(sessionId, title) {
      var asked = translate("deleteConfirm", { title: title || sessionId });
      if (typeof window !== "undefined" && typeof window.confirm === "function" && !window.confirm(asked)) return;
      function fail() {
        if (typeof window !== "undefined" && typeof window.alert === "function") {
          window.alert(translate("deleteFailed"));
        }
      }
      try {
        fetch(new URL("api/claude-import/delete-session", document.baseURI).toString(), {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ sessionId: sessionId }),
        })
          .then(function (r) { return r.json(); })
          .then(function (result) {
            if (!result || !result.ok) return fail();
            // The list is derived from stored logs, so reloading the page is the
            // reliable way to drop the row. `sessions.refresh()` resolves to
            // undefined in this slot (same lookup that broke the panel), which is
            // how a deleted session stayed visible after "refresh".
            var sessions = _ctx.get ? _ctx.get("sessions") : _ctx.sessions;
            if (sessions && typeof sessions.refresh === "function") sessions.refresh();
            if (typeof window !== "undefined" && typeof window.location?.reload === "function") {
              window.location.reload();
            }
          })
          .catch(fail);
      } catch (e) {
        fail();
      }
    }

    /** Contribute "Delete session" to the Session context menu. */
    function registerDeleteAction(ctx) {
      // Wait for the service instead of sampling it once: a lookup at apply()
      // time can run before the context-menu plugin is mounted, and the
      // registration then silently never happens.
      if (typeof ctx.inject !== "function") return;
      ctx.inject(["contextMenus"], function (sub) {
        var menus = sub.contextMenus;
        if (!menus || typeof menus.register !== "function" || typeof sub.effect !== "function") return;
        sub.effect(function () {
          return menus.register({
          id: "claude-import.delete-session",
          target: "session",
          order: 500,
          resolve: function (target) {
            var sessionId = target && target.sessionId;
            if (!sessionId) return [];
            return [{
              id: "delete-session",
              label: translate("deleteSession"),
              run: function () {
                deleteSession(sessionId, target.displayTitle);
              },
            }];
            },
          });
        }, "claude-import: delete session action");
      });
    }

    var SLOT = "conversation.session.header.actions";

    function apply(ctx) {
      _ctx = ctx;
      var sessions = ctx.get ? ctx.get("sessions") : ctx.sessions;
      var locale = ctx.get ? ctx.get("locale") : ctx.locale;
      if (!ctx.slots) {
        console.warn("[claude-import] apply() ran without the slots service");
        return;
      }
      registerDeleteAction(ctx);
      if (locale && locale.register) {
        try {
          locale.register(NS, MESSAGES);
          _t = locale.bind(NS);
        } catch (e) {
          _t = null;
        }
      }
      ctx.slots.inject(SLOT, function () {
        return ctx.slots.register({
          name: SLOT,
          id: "claude-import",
          order: 10,
          locale: NS,
          // The bound session's id reaches a registration through this factory,
          // not as a standard prop: session-scoped slots call it with sessionId,
          // session-maybe slots with sessionId | undefined.
          inject: function (sessionId) {
            return { sessionId: sessionId };
          },
        }, ClaudeImportAction);
      });
    }

    exports.MESSAGES = MESSAGES;
    exports.ClaudeImportAction = ClaudeImportAction;
    exports.ClaudeImportPanel = ClaudeImportPanel;
    exports.inject = ["slots"];
    exports.apply = apply;
    return module.exports;
  },
});
