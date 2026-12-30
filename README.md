# dsh-plugin-delete-session

给 DSH Web/桌面端侧栏的会话行菜单加一项「删除对话」。删除后，会话日志、投影缓存和工作区对话栏条目会一起消失。

## 修复的问题与根因

旧版删除后，会话可能仍然留在工作区对话栏里，甚至在下一次删除或列表更新时重新出现。

根因是旧版绕过平台事务，自己停工作、自己 `rm` 日志目录，却只调用了 `unpinSession` / `unarchiveSession`：

- 没有把会话从 Workspace 记账中移除，工作区会话栏读取的 `WorkspaceView.sessionIds` 仍记着它。
- 保留了 live Agent 和写句柄。旧版确实调用了 `sessions.refresh()`，但该刷新读取的仍是 Host 侧仍持有记账或内存会话的列表，所以已删会话会再次出现。

当前实现分两条路径：

1. **冷会话**：直接调用 `workspaceRegistry.deleteSession(sessionId)`。平台负责停止工作、删除根会话及其子代理/侧边对话后代、更新 Workspace 记账与归档/置顶集合，并推送列表更新事件。插件再清理返回的已删除 id 的投影缓存。
2. **本进程仍驻留 Agent 的会话**：DSH `0.4.0-rc.1` 的官方事务会因 Agent 仍握有写句柄而返回 `SessionAlreadyOwnedError`。此时插件使用受控兜底：
   - `archiveSession(sessionId, { stopActivity: true })` 写入归档闸门并停止该会话拥有的工作；
   - 等待本地 Agent 退出 running 状态，超时则拒绝删除并归还本次借用的归档标记与置顶状态；
   - 从 `sessionPersistence` 快照读取真实日志位置。非本地成员通过 `reserveDeletion` 获取删除预留，后代优先删除，随后校验持久化层已不再持有这些会话；
   - 对每个 Workspace 调用 `detachSession`，清理置顶与子会话归档标记；根会话的归档闸门保留，防止残留 Agent 再次开始工作；
   - 清理投影缓存并通知客户端移除会话行。

如果写锁来自另一个进程，或其他成员的删除预留失败，仍返回 `session-owned`，不会绕过跨进程锁。

## 安装

需要运行中的 DSH 提供 `workspaceRegistry.deleteSession`。插件声明兼容范围 `^0.4.0-rc.1`，当前实测版本是桌面端 `0.4.0-rc.1`；Node 契约测试不依赖本机 DSH。

```powershell
# 从 GitHub 获取
git clone https://github.com/Barclaron/dsh-plugin-delete-session.git
cd dsh-plugin-delete-session

# 在包目录执行（Windows PowerShell 5.1+）
powershell -NoProfile -File .\install.ps1
```

或者使用平台安装器：

```powershell
dsh plugin install "<本包目录的绝对路径>"
```

`install.ps1` 只改 profile 清单里该包对应的 `link:` 依赖和 `dsh.profile.bundles` 条目，其余内容不动：

- 插件目录取脚本自身位置。
- Harness home 取 `$env:DSH_HOME`，否则 `~/.dsh`。
- Profile 取 `$env:DSH_PROFILE`，否则 `desktop`，可用 `-Profile web` 指定。
- 改动前先备份 profile 清单，改完用 Harness 自带的 Node + pnpm 重新落地链接。

常用参数：`-DryRun`、`-SkipInstall`、`-Profile <名>`、`-DshHome <目录>`、`-InstallRoot <目录>`。

`install.ps1` 针对 Windows PowerShell 5.1+ 编写。其他平台可以使用 `dsh plugin install "<本包目录的绝对路径>"`；该平台安装路线尚未由本仓库的安装器测试覆盖。

首次安装或更新 Host 代码后，完整重启 DeepSeek Harness。只更新客户端 bundle 时，刷新页面即可。

## 目录结构

Host 与 Client 按职责拆分：

```text
lib/
  host.js                         Loader 入口，只重导出 Host 实现
  host/
    index.js                      插件 apply：注册路由
    route.js                      请求校验、响应与错误体
    delete-session.js             编排官方删除与驻留兜底
    attached-delete.js            驻留会话的受控兜底删除
    errors.js                     删除失败对象与平台错误映射
    session-store.js              持久化快照、后代集合、等待静止
    projection-cache.js           派生投影缓存清理
    session-id.js                 会话 id 边界校验
  client.js                       生成的浏览器 bundle（不要手改）
src/
  client/
    index.js                      组装组件并注册两个 slot
    constants.js                  文案、路由、slot 名称
    api.js                        向 Host 路由发请求
    pending.js                    菜单卸载后仍保留的待确认请求
    styles.js                     无 primitives 时的兜底样式
    components/
      DeleteSessionMenuItem.js    会话行菜单项
      DeleteSessionOverlay.js     shell.overlay 宿主
      DeleteSessionForm.js        确认弹窗与拒绝原因
scripts/
  build-client.mjs                零依赖把 src/client 构建为 lib/client.js
test/
  host.test.mjs                   Host 路由 / 官方事务 / 驻留兜底 / 错误映射测试
  client.test.mjs                 Client bundle 交互测试
  build.test.mjs                  构建产物与源码一致性测试
  install.test.ps1                安装器 profile 清单测试
.github/workflows/ci.yml          Node 与安装器测试工作流
CHANGELOG.md                      版本变更记录
LICENSE                           MIT 许可证
```

修改浏览器端源码后重新生成 bundle：

```powershell
node scripts/build-client.mjs
```

浏览器 bundle 保持为单个 `window.__ModuleLoader__.load(...)` 文件，内部模块只做静态相对 import 解析。

## 工作方式

点击「删除对话」→ 确认框 → 浏览器向 `POST api/session.delete` 发送 `{ "sessionId": "..." }`。

确认框会明确告知：会话日志（含子代理与侧边对话）与投影缓存会永久删除；全文索引条目会随平台索引维护移除。若会话仍在运行，Host 会先自动停止，不再单独询问。

### 请求

| 字段 | 含义 |
|---|---|
| `sessionId` | 要删除的会话 id；只允许安全路径段，非法值在进入平台前返回 400 |

### 成功响应

`200`：

```json
{
  "deleted": true,
  "sessionId": "session-...",
  "deletedSessionIds": ["session-...", "session-child-..."],
  "projectionCacheRemoved": 2,
  "strategy": "platform"
}
```

驻留会话的兜底响应会带 `strategy: "attached"` 和 `directories`（实际删除的日志目录数）。`deletedSessionIds` 是本次一起删除的集合，root 在前。根会话的归档闸门会在兜底成功后保留到 DSH 重启。

### 失败响应

每个失败都带 `error` 与稳定的 `code`，弹窗会显示 Host 返回的原因。

| HTTP | code | 含义 |
|---:|---|---|
| 400 | `invalid-request` / `invalid-session-id` | 请求体或会话 id 非法 |
| 404 | `session-not-found` | 平台已找不到该会话 |
| 409 | `session-delete-origin` | 子代理会话不能脱离创建它的主会话单独删除 |
| 409 | `session-release-timeout` | 释放或停止未在时限内完成，`retryable: true` |
| 409 | `session-owned` | 会话仍被写入占用，无法取得删除预留，`retryable: true` |
| 500 | `session-delete-failed` | 删除历史或更新注册表失败；可能带 `remainingSessionIds` |
| 501 | `session-delete-unsupported` | 当前持久化后端不支持删除 |
| 503 | `session-delete-unavailable` | 当前 DSH 没有官方删除服务，或无法建立归档闸门 |

## 配置

| 字段 | 默认 | 含义 |
|---|---|---|
| `releaseTimeoutMs` | `12000` | 驻留兜底等待本地 Agent 停止的时限 |

## 安全边界

- 只接受符合 `^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$` 的会话 id，避免路径穿越。
- 冷会话由 DSH 官方事务完成删除和注册表更新。
- 驻留兜底必须先建立归档闸门并确认本地 Agent 已停止，才删除文件；非本地成员通过 `sessionPersistence.reserveDeletion` 删除，后代优先，并在返回成功前校验持久化层已无这些会话。超时或删除前拒绝时恢复本次借用的归档标记和置顶状态。
- 投影缓存清理只作用于本次删除且通过 id 校验的条目，清理失败不会把已成功的删除报成失败。
- 删除不可恢复，没有回收站或软删除。

## 已知限制

- 驻留兜底后，本进程原 live Agent 对象和打开的文件句柄可能仍在内存里直到 DSH 退出；根会话的归档闸门也会保留。日志、缓存和 Workspace 记账已经移除，但要彻底回收内存对象并清理残留归档标记，需要重启 DSH。兜底路径也不会直接清理 Workspace 注册表的内存头部索引或派发 `workspace/session-deleted`。
- 在重启前，已由驻留兜底删除的会话可能仍出现在“全部对话”或显示已归档会话的视图中；默认视图会通过归档闸门隐藏它。
- 投影缓存清理是 best-effort；残留的派生记录不会让工作区重新列出已删除会话。
- 只属于该会话的附件、spill 文件仍可能成为孤儿，插件不清理它们。
- 所有界面与错误文案目前均为中文硬编码，不随界面语言切换。

## 测试

在包目录运行：

```powershell
node test/host.test.mjs
node test/client.test.mjs
node test/build.test.mjs

# 安装器会创建临时 profile 并写文件
powershell -NoProfile -File .\test\install.test.ps1

# 或者通过 npm 脚本
npm test
npm run test:install
```

也可以执行 `npm test` 运行三个 Node 测试文件。Host 测试共 18 项，覆盖官方事务调用、失败映射、缓存失败降级、缺服务 503、驻留兜底的持久化位置与删除预留、后代优先与 Workspace 记账移除、子会话跨进程锁拒绝、停止超时恢复归档与置顶及非法请求；Client 测试 13 项加载真实 `lib/client.js`，覆盖两个 slot、确认流、子路径请求、拒绝提示、取消与 primitives 路径；构建测试确认 `lib/client.js` 与 `src/client` 一致。

## 版本管理

- `package.json`、Git 标签与 `CHANGELOG.md` 使用同一个语义化版本号。
- 当前首个公开发布版本为 `0.2.0`，对应标签 `v0.2.0`。
- 修复使用 patch，兼容的新功能使用 minor；1.0.0 之前不兼容变更使用 minor 并在变更日志中说明。
- 已推送的标签不移动。新版本通过新提交、新标签和新的 GitHub Release 发布。

## License

[MIT](LICENSE)
