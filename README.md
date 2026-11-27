# windows-dsh-superagent

把 [deepseek-ai/dsh-superagent-prototype](https://github.com/deepseek-ai/dsh-superagent-prototype) 移植到 **Windows** 的可用版本，作为 [DeepSeek Harness](https://www.deepseek.com/en/harness/)（DSH）的 bundle 插件发布。

> **这是什么**：一个主动式编码代理。它监听 GitHub（可选飞书），把获授权的请求转成「工单」，每张工单在自己的 DSH 会话和目录里执行，最后以 PR 的形式交付。人在飞书或 GitHub 上提需求，代理改代码、跑测试、开 PR，你只需审阅合并。

> **来源说明**：整个项目是上述官方研究原型的衍生版本，沿用 MIT 协议。原项目**明确说明自己是研究原型、不是生产软件**，本仓库只做 Windows 兼容改造，不改变这一性质。`docs/` 下的编号文档是上游原文，仍然适用。

## v0.2.0 新增

- **面板内 GitHub 登录**：设置 → 部署里点「登录 GitHub」，走设备码流程，凭证写入智能体 CLI 自己的配置目录，不经过面板。
- **面板内飞书机器人配置**：飞书出问题时点「配置飞书机器人」，走 `lark-cli config init --new` 的验证链接流程，完成后自动设为 bot-only 的 strict mode。
- **实例管理页**：新增「实例」tab，列出同机其他 Superagent 实例（不同 profile / 仓库），可一键启动并捕获面板 URL 与一次性 token。
- **Windows 修复**：master Session 的工具限制改用 `pwsh`（原来硬编码 `bash` 在 Windows 上会启动失败）；实例启动改用 WMI + 环境变量传参，规避 `.cmd` 与转义问题；worker shim 用新版 marker 格式。
- **git 直连**：prepare 命令用 `http.sslBackend=schannel` 走 Windows 原生证书，不再依赖本地代理端口。

---

## 为什么需要这个仓库

上游是按 POSIX（macOS / Linux）写的，直接拿到 Windows 上装不起来。本仓库修掉了这些（每处都有代码注释说明原因）：

| 问题 | 上游写法 | 本仓库做法 |
|---|---|---|
| Node 无法 spawn `.cmd` | 配置项指向 `gh-agent.cmd` → 运行时 `EINVAL` | 提供 `cli-wrapper.cs`，生成真正的 `.exe` 包装器 |
| Windows 没有 `env` | 探测命令是 `env PATH=… gh api user` | 提供 `env-shim.cs`（Git 自带 `env.exe` 缺少 MSYS DLL，不能直接复制到 PATH） |
| Git 的 `sh.exe` 不能移动 | prepare 命令用 `sh -c` | 提供 `cli-wrapper.cs` 生成的 `sh.exe` 转发器 |
| `stateDir` 要求 `/` 开头 | schema 正则 `^\/`，`C:/…` 被拒 | 用 `//localhost/C$/…` 形式（git 与 Node 都能正确解析） |
| git 路径比较不匹配 | `--show-origin` 输出规范化盘符路径，与 `//?/` 前缀不等 → 误报 `gitTooOld` | 比较前归一化 `\\?\` 前缀 |
| 主会话固定要 `bash` 工具 | `tools.restrict({allow:['bash',…]})` 在 Windows 抛 "unknown global tool" | win32 下改用 `pwsh` |
| 子代理服务 API 不匹配 | 调用 `subagents.listChildren()`，DSH `0.2.2-rc.5` 无此方法 → 每张工单收尾必报错 | 缺方法时优雅跳过；错误信息附带内层原因 |
| 多行消息被截断 | — | 包装器绕开 `cmd.exe` 直接执行真实二进制，并按 CRT 规则转义参数 |
| 长消息超出飞书限制 | 单条消息上限 100 词 | 上限提高，发送端按 3500 字符自动分段 |
| 私有仓库 PR 图片不显示 | 正文用相对路径 | 提示词要求提交 `docs/visual/*.md` 报告并链接 |

---

## ⚠️ 缺点与限制（请务必先读）

这部分是使用前最该知道的内容。**多数限制来自上游设计，本仓库无法消除。**

### 1. 单账号无法自我触发 —— 最大的坑

代理会**跳过自己账号创建的一切**（`src/sources/github.ts:227`、`:397`，飞书同理）。而多数人只有一个 GitHub 账号，于是：

- ✗ 你给自己的仓库开 issue / 在 PR 上写评论 → **代理收不到**
- ✗ 把代理账号加进 `bots` 名单也没用，那只对其他机器人生效
- ✓ 别人（另一个账号）提的请求能被接收
- ✓ CI 状态变化（无主信号）能被接收

**这意味着**：要么再准备一个 GitHub 账号专门给代理用，要么只能靠 CI 失败或他人请求驱动。用飞书作为触发源可以绕开这个问题（机器人身份天然分离）。

### 2. 需要理解「工单生命周期」

工单在 PR 被合并或关闭时结束，之后**不会自己继续找活**。要它继续，必须在原会话里再说一句，或发新请求。这是刻意的设计（避免无边界扩张），但初次使用容易误以为"卡住了"。

### 3. 不会自动合并

每个 PR 都要人合并。代理永远不会以自己的身份合并。好处是有人工闸门，代价是它无法全自动闭环。

### 4. 消息长度与格式

- 飞书单条消息受平台约 30 KB 限制，插件会自动分段，长内容会被拆成多条连续回复
- 「确认收到」类回执被强制限制在 100 词以内（设计如此，不是 bug）
- 私有仓库的截图**无法内嵌在 PR 正文里显示**，只能提交 Markdown 报告让你点进去看

### 5. 依赖 POSIX 的部分在 Windows 不可用

- `scripts/dsh-superagent`（启停/健康检查脚本）依赖 `tmux`，Windows 下不能用
- `SETUP.md` 的引导流程按 Unix 路径与命令书写，需自行翻译
- 官方推荐「独立 profile + 独立端口 + tmux 常驻」，Windows 下需要你自己用计划任务之类的方式维持进程

### 6. 一个实例只能盯一个仓库

多项目必须多实例（独立 profile、独立端口、独立 stateDir、独立飞书应用或按群分流）。实例之间没有共享状态。

### 7. 评估器会幻觉

上线过程中实际观察到：评估模型声称「已在会话里直接回答」但**并没有发出任何消息**。目前的缓解手段是在提示词里加「禁止声称已回复但实际上未发送」，但这依赖模型遵守，不是硬保证。

### 8. 网络与成本

- 在中国大陆直连 GitHub 的 git 通道极不稳定（实测 `ls-remote` 151 秒或直接被重置），必须配代理
- 一次工单常见 40–50 步、2 万输出 token；代理越活跃，模型费用越高
- 状态存在单个 SQLite 文件里，升级前应备份

### 9. 仅支持 github.com

GitHub Enterprise Server 不支持。飞书需要企业自建应用（个人版租户可以，但企业租户可能有数据安全策略拦截，实测会遇到 `21001 access_denied`）。

### 10. 它是研究原型

代码风格不统一、缺少生产级防护、某些行为依赖提示词而非硬约束。**不建议直接用于关键业务**，建议先在边上观察它「打算做什么」再放权。

---

## 依赖

### 运行环境

| 组件 | 版本要求 | 说明 |
|---|---|---|
| Windows | 10 / 11 或 Server 2019+ | 本仓库只在 Windows 上验证 |
| Node.js | **22.19+ 或 24+** | 构建与运行 |
| pnpm | 9+ | 构建依赖 |
| Python | 3.8+（推荐 3.12） | 仅当被代理的项目本身是 Python 时需要 |
| DSH | `0.2.1-alpha.2` ~ `0.2.x` | 见 `package.json` 的 `engines.dsh` |

### 命令行工具

| 工具 | 用途 | 说明 |
|---|---|---|
| **git** 2.32+ | 工单目录（worktree）与推送 | 低版本会报 `gitTooOld` |
| **GitHub CLI (`gh`)** 2.48+ | 代理以指定账号为本仓库操作 | 必须用包装器隔离账号 |
| **lark-cli**（可选） | 飞书来源 | 仅在启用飞书时需要 |

### 系统性依赖

- 一个 **github.com 上的仓库**，且代理账号有**写权限**
- 一个**模型提供方**（DSH 已配置好即可，代理默认用 profile 默认模型）
- 启用飞书时：一个**企业自建应用 + 机器人能力 + 已发布**，并订阅 `im.message.receive_v1` 事件（长连接模式）

---

## 安装

### 1. 取代码并构建

```powershell
git clone https://github.com/headinwinter/windows-dsh-superagent.git
cd windows-dsh-superagent
pnpm install
pnpm build      # 产物在 lib\
```

> `pnpm install` 期间 `cpu-features` 的 native 编译会失败并打印一堆红字——**这是正常的**，它来自 DSH 的 peer 依赖，不影响本插件。

### 2. 生成 Windows shim

```powershell
powershell -ExecutionPolicy Bypass -File windows\build-wrappers.ps1 `
  -AgentName agent `
  -Gh "C:\Users\<你>\.local\bin\gh.exe" `
  -LarkCli "C:\Program Files\nodejs\node_modules\@larksuite\cli\bin\lark-cli.exe"
```

产物写到 `%USERPROFILE%\.local\bin`：`env.exe`、`sh.exe`、`gh-agent.exe`、`lark-bot.exe`（含各自的 `.target` / `.env`）。

把 `env.exe` 和 `sh.exe` 复制到一个已在 `PATH` 上的目录（Git 的 `cmd` 目录可用），因为插件的探测和 prepare 命令按名字调用它们。

### 3. 登录代理账号

```powershell
& "$env:USERPROFILE\.local\bin\gh-agent.exe" auth login
& "$env:USERPROFILE\.local\bin\gh-agent.exe" api user --jq .login
```

用**代理专用账号**登录（不要用你自己的主账号，理由见上文限制 1）。飞书同理：

```powershell
& "$env:USERPROFILE\.local\bin\lark-bot.exe" config init --app-id cli_xxx --app-secret-stdin
& "$env:USERPROFILE\.local\bin\lark-bot.exe" config strict-mode bot --global
```

### 4. 安装到 DSH profile

在 DSH 的插件页 **Plugins → Add plugin** 选择本目录；或用命令行：

```powershell
dsh plugin --profile <你的 profile> add "link:C:/path/to/windows-dsh-superagent"
```

插件插入的行**必须提供 `stateDir`**，否则启动时报 `$.stateDir missing required value`。在 profile 的 `cordis.patch.yml` 里补：

```yaml
- id: dsh-superagent
  config:
    # 必须以 / 开头才通过 schema 校验；//localhost/C$/... 在 Windows 上才能被 git 正确解析
    stateDir: //localhost/C$/Users/<你>/.dsh/state/superagent
```

### 5. 配置来源与策略

启动后在 **Superagent** 面板里填：

1. **来源 → GitHub**：仓库 `owner/name`、CLI 填 `C:\Users\<你>\.local\bin\gh-agent.exe`
2. **来源 → 飞书**（可选）：CLI 填 `lark-bot.exe`、选择机器人已加入的群
3. **策略**：加入可以发起工作的账号 / 群成员，否则任何请求都不会成为工单
4. **执行**：配置本地 clone 与 prepare 命令，示例见下

```sh
git -c http.proxy=http://127.0.0.1:7890 -C /c/Users/<你>/src/<仓库> fetch --no-tags \
  "https://github.com/$DSH_SUPERAGENT_GITHUB_REPOSITORY.git" \
  "${DSH_SUPERAGENT_GITHUB_PR_HEAD:-HEAD}:refs/dsh-superagent/$DSH_SUPERAGENT_TICKET" &&
git -C /c/Users/<你>/src/<仓库> worktree add -b "agent/$DSH_SUPERAGENT_NAME" \
  "$DSH_SUPERAGENT_DIR" "refs/dsh-superagent/$DSH_SUPERAGENT_TICKET"
```

> prepare 命令由 `sh` 执行，所以路径写成 `/c/Users/...` 形式。若需要代理，`-c http.proxy=…` 要写在 **git** 后面。
> 建议同时给本地 clone 设置仓库级代理，否则 worker 自己的 `git push` 也会卡住：
> `git -C <clone> config http.proxy http://127.0.0.1:7890`

---

## 使用

### 飞书（推荐，身份天然分离）

让机器人进群，然后在群里 **@ 机器人** 提明确需求：

```
@bot 把学院名录页的筛选器改成胶囊样式
```

一分钟内会出现工单，worker 改完推 PR，在群里回你 PR 链接。

### GitHub（需要另一个账号提请求）

在仓库里开 issue 或评论并 @ 代理账号。**用你自己账号提的请求不会被处理**（见限制 1）。

### CI 自愈

给仓库加一个 CI 工作流（本仓库的使用者仓库需要自备），打开来源的「接收默认分支的 CI」，并把策略准入的 CI 行设为 `inferred`、评估模式设为 `auto`。之后 CI 变红 → 自动建单 → 修 → 开 PR。

### 评估模式

`observe`（默认，只记录打算做什么，不动手）→ 观察几天判断是否准确 → 改 `auto`（真正执行）。**强烈建议先 observe。**

---

## 目录结构

| 路径 | 内容 |
|---|---|
| `src/` | 插件源码（Host、Client、来源实现、执行器） |
| `docs/` | 上游编号文档（000 哲学 … 008 扩展），仍然适用 |
| `prompts/` | 提示词段落（dispatch、work、handoff 等），可被团队覆盖 |
| `windows/` | **本仓库新增**：Windows shim 源码与构建脚本 |
| `scripts/dsh-superagent` | 上游的启停脚本，依赖 `tmux`，Windows 下不可用 |
| `cordis.patch.yml` | bundle 补丁，声明插入哪些插件行与 agent preset |
| `SETUP.md` | 上游的引导式安装流程（按 Unix 编写） |

---

## 已知问题

- Windows 下没有等价的 `scripts/dsh-superagent`，进程需要自己维持（计划任务 / 服务）
- 飞书事件消费者是长连接，网络抖动后会退避重连；偶见 `worker` 健康项报 `AggregateError`（已加守卫，正常工单不受影响）
- 企业租户若开启数据安全策略，自建应用可能被 `21001 access_denied` 整体拦截，需管理员放行

---

## License

MIT，见 [LICENSE](LICENSE)。原始版权归属 DeepSeek Harness Team；本仓库为 Windows 兼容性衍生版本。