# dsh-plugin-claude-import

把 [Claude Code](https://docs.anthropic.com/en/docs/claude-code) 的会话(`~/.claude/projects/*.jsonl`)导入 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness),提取成**可续接的上下文**——自动摘要链、最后任务、动过的文件、尾部状态——而不是逐事件回放。

本插件是 [claude-code-to-dsh](https://github.com/changhang155/claude-code-to-dsh)(零依赖 Python CLI,产出同样的 seed / markdown 文档)的 DSH 原生移植。

## 功能

- **agent 工具**(host 半区):
  - `claude_session_list` —— 列出 `~/.claude/projects` 下所有会话(ID/项目/标题/时间/大小/消息统计)
  - `claude_session_import` —— 导入指定会话为 **seed** 开场上下文块(可直接粘贴进新会话)或完整 **markdown** 续接文档;`createSession=true` 时在 Claude 会话所属项目目录下新建 DSH 会话,并把上下文作为首条消息投递
- **Web UI**(client 半区):会话头部新增「Claude 导入」入口——输入会话 ID(留空 = 最近一个),插件自动新建 DSH 会话、切换过去并播种导入指令

## 环境要求

- `dsh` ≥ `0.2.2-rc.5`(npm:`npx @deepseek-ai/dsh web`),Node.js ≥ 24.9(dsh 运行时本身的要求)
- 本机装有 Claude Code 且 `~/.claude/projects` 下存在会话(插件在 dsh host 进程里读取它们)

## 安装

### 一条命令(bundle 流程,推荐)

```sh
dsh plugin --profile web add dsh-plugin-claude-import
```

包声明了 `dsh.bundle`,因此 `dsh plugin` 会自动 link、追加进 profile 的 bundles 并应用其 patch 层(插入插件行)。重启 `dsh web` 后验证:

```sh
dsh --profile web --dump-config | grep claude
```

### 手动(装进已有 profile)

```sh
cd ~/.dsh/profiles/web
pnpm add dsh-plugin-claude-import
```

然后在 `~/.dsh/profiles/web/cordis.patch.yml` 注册:

```yaml
- insert:
    - id: claude-import
      name: 'dsh-plugin-claude-import'
```

重启 `dsh web`。

### 从 GitHub 安装

纯 JS 无构建步骤,git 安装无需 `prepare` 脚本:

```sh
dsh plugin --profile web add github:changhang155/dsh-plugin-claude-import#<sha>
```

若 pnpm 拒绝执行脚本,在 profile 的 `pnpm-workspace.yaml` 里放行(`allowBuilds: dsh-plugin-claude-import: true`)后重新 add。

### peer 依赖

插件以 `@deepseek-ai/cordis`、`@deepseek-ai/dsh-tools`、`@deepseek-ai/schemastery` 为 peer,从 dsh 安装目录解析。web profile 已内置这些包;极简 profile 可能需要手动补装或把 dsh 安装目录 `node_modules/@deepseek-ai` 下的对应包软链进来。

插件还注入 Host 服务 `workspaceRegistry` 与 `sessionController`。它们随 DSH 组合提供,不是可安装的 peer,因此无需额外装包;但如果某个 profile 缺少其中任一服务,cordis 会让插件保持未挂载状态(它会等待所有注入的服务)。

### 配置

| 字段 | 默认值 | 含义 |
|---|---|---|
| `projectsRoot` | `~/.claude/projects` | 两个工具扫描会话 JSONL 的根目录;开头的 `~` 会被展开。 |

标题按可信度依次取自:Claude Desktop 为该会话记录的真实标题(用 `cliSessionId` 关联
`claude-code-sessions` 下的 `local_*.json`)、`ai-title` 行、`summary` 行,或去掉问候语与
fork 前缀后的首条用户消息。仅 CLI 创建的会话没有 Desktop 元数据,只能用后者。

如果会话在另一台机器、备份或挂载盘上,在 bundle patch 里直接指定:

```yaml
# your profile's cordis.patch.yml — target the row the bundle already inserted
- id: claude-import
  name: 'dsh-plugin-claude-import'
  config:
    projectsRoot: /mnt/backup/claude-projects
```

`claude_session_list` 仍支持单次调用的 `projectsRoot`,仅覆盖当次调用;`claude_session_import` 接受完整 `.jsonl` 路径,因此一次性导入配置根之外的会话无需改配置。

## 用法

**对 agent 说:**

```
请列出 Claude Code 的历史会话。
把会话 <id> 导入为 seed,并在其项目目录下新建一个 DSH 会话。
```

`claude_session_import` 参数:

| 参数 | 含义 |
|---|---|
| `sessionId` | 8 位前缀、完整 ID 或完整 `.jsonl` 路径 |
| `format` | `seed`(默认)或 `markdown` |
| `createSession` | 在 Claude 项目目录新建 DSH 会话,并把上下文作为首条消息投递 |

**Web GUI:** 点击会话头部「Claude 导入」,可选填会话 ID 后点「导入」。会新建并切换到新会话,其 agent 会汇报标题、动过的文件与未完成事项。

## 兼容性

DeepSeek Harness 处于 developer preview——**会有破坏性变更**。本插件面向 `0.2.x` 线(peer 范围 `^0.2.2-rc.5`),已在 `0.2.2-rc.5` 上验证。

`0.2.0` 跟随 DSH 的破坏性变更:`apiProxy` 服务及其来源包 `@deepseek-ai/dsh-host-apiproxy` 停在 DSH `0.1.1-rc.2`,因此 `createSession=true` 改为在进程内调用 `ctx.workspaceRegistry.create()` 与 `ctx.sessionController.create()` / `.prompt()`。client 契约(`window.__ModuleLoader__` 与 `conversation.session.header.actions` slot)未变,浏览器端无需改动。DSH `0.1.x` 请安装 `0.1.0`,git tag 保留该版本。

导入是启发式的:标题取自 Claude 的 `ai-title` / `summary` 行;「动过的文件」只覆盖 Write/Edit(及 Read)工具调用;本地命令模式会话(消息多为命令注入)会被识别并标注,而不是误当对话。

## 开发

```sh
git clone https://github.com/changhang155/dsh-plugin-claude-import
cd dsh-plugin-claude-import
npm test            # node --test tests/(零依赖)
node --check lib/index.js lib/client.js lib/parse.js
```

结构:

- `lib/index.js` — host 半区:注册两个 agent 工具(`defineTool`,来自 `@deepseek-ai/dsh-tools`)
- `lib/client.js` — client 半区:Web GUI 入口(由 client runner 加载)
- `lib/parse.js` — 纯 Node 的 Claude Code JSONL 解析器(零依赖)
- `tests/host.test.mjs` — 用假 `ctx` 驱动两个工具,锁定注入服务契约(含 `createSession=true`)
- `cordis.patch.yml` — 激活插件的 bundle patch 层

## License

MIT —— 见 [LICENSE](LICENSE)。请在 GitHub 仓库打上 [`dsh-plugin`](https://github.com/topics/dsh-plugin) topic 便于发现。
