# 提供方插件契约核查

核查日期：2026-11-27。比对本仓库的消费代码、公开 npm 固定版本包与 GitHub 标签源码；桌面 Profile 清单另行确认了 DSH `0.2.2-rc.5`、dsh-subusage `1.0.1`、Antigravity ACP `0.1.53`、Devin `0.1.3` 与火山提供方 `0.2.21`。未调用真实账户接口或运行中的插件端点。路由存在、响应字段一致和实际账户取数是不同的检查。

## 已发现的差异

| 组件与证据 | 变化 | 本插件影响 |
|---|---|---|
| [dsh-tool-antigravity 0.6.0](https://www.npmjs.com/package/dsh-tool-antigravity/v/0.6.0)，`lib/types/quota.d.ts`、`lib/index.js` | `antigravityAuth.usage(signal?, force?)` 保持；分组枚举包括 `gemini`、`non-gemini`、`gemini-4`、`gemini-argon`，窗口仍为 `5h` / `weekly` | 当前归一化遍历所有上游组、保留未知标识并按组隔离；不再按固定两组描述 |
| [Command Code 0.19.0](https://www.npmjs.com/package/@mars-sea/dsh-commandcode-provider/v/0.19.0)，`lib/index.js` | `llm-commandcode`、`/alpha/billing/{credits,subscriptions}` 仍在；新版请求头为 `1.89.3`，部分读取支持组织参数 | 两条计费请求均同步版本头；账号与套餐额度表不变，不发送组织参数 |
| [dsh-codex-connect 0.2.0-alpha.16](https://www.npmjs.com/package/dsh-codex-connect/v/0.2.0-alpha.16)，`lib/index.js` | `openai-codex` 路由保留；Connect 自有 `.openai-codex-auth.json` v2 多账号存储 | 在 Subscription 之后、CLI 之前只读 Connect 的活动账号，兼容 v1；Connect 文件缺席才回退 CLI，坏文件不会换账号 |
| [Trae 4.19.3](https://www.npmjs.com/package/dsh-connect-trae/v/4.19.3)，`lib/index.js` | 仍注册余额 `GET /usage` 和逐账号 `GET /account-status?accountId=…`；增加独立 `account-credits`，总览可选 fast 模式。声明里逐账号的 POST 注释与实际 GET handler 不一致 | 现有 GET 路径仍在；适配器不需要改用 POST 或非现有读取路径。新版本真实响应未回放 |
| [WorkBuddy 5.33.0](https://www.npmjs.com/package/dsh-connect-workbuddy/v/5.33.0)，`lib/index.js` | `GET /usage` 支持 fast/full，仍有 `GET /account-credits`；`cn/global`、`selectionExplicit` 和 `cycleRefreshMs` 仍可见 | 本插件未请求 fast 投影，继续用默认 full；批量账号余额与完整包仍分开处理 |
| [Our Free Model v2.9.1](https://github.com/Ebony-Vinyl/dsh-our-free-model/blob/v2.9.1/vendor/channel-pack/pack.js) | GitHub 标签仍有 `/api/channel-pack`、`account.list({ provider })`、`usage.badge({ provider, force })`；npm `latest` 为 2.1.0，与 GitHub 标签版本不同 | RPC 参数与索引信封已核；十渠道各自的现行额度响应及宿主进程内接线未重验。历史实测仍记为 2.7.1 |

## 已复核的调用面与缺口

| 组件与证据 | 本插件消费面与此次结果 |
|---|---|
| [Antigravity ACP 0.1.53](https://www.npmjs.com/package/dsh-bundle-antigravity-host/v/0.1.53) | 保留 `agyQuota` 与 `QuotaSnapshot`；`read` 请求支持可选 `source`、`model`，本插件联动使用 `{ force }` |
| [Raccoon 0.2.6](https://www.npmjs.com/package/dsh-raccoon-connect/v/0.2.6) | 公开包仍有单账号状态构造及 `probeKey`；本插件只保留积分/状态所需字段，不把 `probeKey` 带入额度输出 |
| [Loomy 0.2.0](https://github.com/gdrpzym/dsh-loomy-connect/blob/main/src/web-status.ts) | GitHub `main` 清单为 0.2.0，公开源码仍有 `/status` 的永久/每日积分和 `updatedAt`；npm `latest` 未找到，未核独立发布包 |
| [Devin 0.1.3](https://www.npmjs.com/package/dsh-devin-provider/v/0.1.3) | 已装与 npm 版本一致；发布包 `USER_STATUS_RPC` 为 `GetUserStatus`，`CLI_VERSION` 为 `3000.11.3`，与本插件一致 |
| [火山提供方 0.2.21](https://www.npmjs.com/package/dsh-volcengine-provider/v/0.2.21) | 两条 `volcengine-*` 路由名仍在。本插件仅匹配路由，使用独立 IAM AK/SK 读取 Ark 额度，不复用其 OAuth |
| [OpenDesign CoRouter 0.3.5](https://www.npmjs.com/package/dsh-opendesign-corouter/v/0.3.5) | `opendesign-corouter-plan` / `opendesign-corouter-paid` 与本插件路由映射一致；控制台 Cookie 与额度端点不由 CoRouter 管理 |
| [Codex Subscription 3.2.33](https://www.npmjs.com/package/dsh-codex-subscription/v/3.2.33) | `codex-subscription/accounts` v1 grant、`activeId` 与活动账号 `credential` 仍在；本插件只读，不沿用其刷新过程 |
| [Grok Kit 0.2.13](https://www.npmjs.com/package/dsh-grok-kit/v/0.2.13) | 包仍导出 `XaiOAuthSession`，仍包含 `.grok/auth.json` 与 `models.getAuth("xai")`；实际动态加载与续约未执行 |
| [Copilot Auth 1.2.27](https://www.npmjs.com/package/@inventec/dsh-copilot-auth/v/1.2.27) | 仍围绕 DSH `github-copilot` 路由；本插件消费的是宿主凭据库中的 `llm-pi-ai/github-copilot`。未重验该版本实际写出的记录和 GitHub 额度响应 |
| [Magpie v0.1.4949](https://github.com/yetone/magpie/blob/v0.1.4949/internal/gateway/gateway.go) | 上游仍注册 `/v1/magpie/quotas?kept=1`、`/v1/magpie/usage/requests`、`/v1/magpie/concurrency` 与 `/v1/models` 的 GET 路由；未重验卡片和实时遥测全量字段 |
| DSH 内置 DeepSeek 账号、Codex 路由及 Go 桥接 | 本次确认了桌面 Profile Core 版本；未重跑 Cordis 服务的在线验证、账号查询或 Go 真机。不把安装清单升级为兼容性结论 |

`dsh-unified-router`、`dsh-kxyai-provider` 出现在当前 Profile 清单中，但本仓库未登记这两个插件的额度联动；前者的旧回退路径已经移除。其它同进程插件可使用 [额度上报](ingest-handoff.md)，无需新增单独适配器。

## 2026-12-14 复核（手机引擎，DSH `0.3.0-rc.1`）

只读审计（audit-local / audit-contracts）对照本机已装兄弟插件源码与公开 npm 现行版。已装修复见 [更新记录](changelog.md) 未发布条目。

| 组件 | 基线 → 现行 | 消费面变化与处置 |
|---|---|---|
| @mars-sea/dsh-commandcode-provider | 0.19.0 → 0.20.1 | 计费迁 `/v1/billing/{credits,subscriptions}`（`src/api-routes.ts`，`/alpha` 仅回退），CLI 头 `1.96.1`。本插件已改 `/v1` 主路径 + `/alpha` 回退、头升 `1.96.1`（对照 npm 源码，本机未装该插件、未实机回放） |
| dsh-devin-provider | 0.1.3 → 0.1.12（已装） | `lib/pb.mjs` `CLI_VERSION=3000.16.16`；`manager.mjs` `sampleBinding`/`serverFor` 分模式站点：grant 绝不跟 env/全局（`grant.server→boundServer→owner.server→默认`），reference 走 `owner.server→env→全局→默认`；`resolveInferenceCredential` 要求 activeAccountId+bindingId 命中否则 `BINDING_CHANGED`。本插件已对齐（CLI_VERSION、分模式站点、boundServer、activeAccount 不回退首账号） |
| dsh-grok-kit | 0.2.13 → 0.3.0（已装） | `XaiOAuthSession`、`~/.grok/auth.json`、`models.getAuth('xai',{signal})` 与写锁链仍匹配本插件续约调用；0.3.0 新增 `expectedIdentity` 只在 tokenSource 401 链，不影响本调用。**无漂移** |
| dsh-connect-trae | 4.19.3 → 4.19.21 | 解密格式（6 字节头、四张 64 字节盐、`aes-128-cbc`）与 GET `/usage`、`/account-status` 仍一致；新增 `/account-credits` 不影响现有读取。**无漂移** |
| dsh-connect-workbuddy | 5.33.0 → 5.39.1 | GET `/usage`、`/account-credits` 与 `accountId/current/selectionExplicit/credits` 字段仍对齐。**无漂移** |
| dsh-raccoon-connect / dsh-loomy-connect | 0.2.6 / 0.2.0 | `/status` 路由与字段（raccoon `probeKey` 丢弃、loomy 永久/每日积分）仍对齐。**无漂移** |
| dsh-unified-router | 0.9.64（已装） | `lib/quota-ingest.js` 多账号 amount 用 `poolLabel` 区分账号；本插件 `legacyFromQuotas` 原转 extras 丢 `pool/poolLabel`，已改为跨多 poolLabel 时用 poolLabel 作标签。新注册 `minimax-code` 路由：经新增的 `routeBindings → ingest:<source>` 绑定显示，不归并 OFM |
| dsh-kxyai-provider | 0.8.2（已装） | 源码**无** `subUsage`/`ingest` 调用——本机上报源均为 `unified-router-*`，kxyai 不推送（更正此前派工描述） |

**已按用户决策调整**：`qoder/qodercn/zcode` 增设独立 local 联动条目（`via: "local"`），与 `ofm-*` 解耦（关 OFM 不再连带关直取），路由别名改归独立条目；双端联动表/别名表/go-panel 与回归同步。

**待定（边缘增强）**：`localAccountRefs("trae")` 不读 channel-pack 的 trae 账号，但本机 `.trae-auth.cn.json` 池已覆盖（实测 3/4 同账号），naive 合并会重复，暂不动。

**基线遗留缺口（非本版新漂移，已补）**：
- WorkBuddy `WorkBuddyCreditPackage` 内部型用 `refreshAtMs`（5.33.0/5.39.1 `lib/index.d.ts`、`src/credit-timing.ts`），本插件 `connect-usage.js` 原只读 HTTP `cycleRefreshMs`，周期包重置时间一直丢失；已改读 `refreshAtMs` 并兼容旧 `cycleRefreshMs`。
- Devin 0.1.3 即有 `acuLimit/acuConsumed` 与 epoch `planEnd`（`quota.mjs`），本插件 `session.js` 原只收 ISO `planEnd`、ACU 仅注释未实现；已补 ACU 窗与 epoch planEnd。0.1.12 `manager.active()` 另要求 `enabled` 与 `!cliArchived`、`activeAccountId` 必须命中（空不回退），`devinActiveAccount` 已对齐。
- Magpie v0.1.4949 → v0.1.6446：Quota 新增 `readError/readDeferred/readWhenAsked/signInEnds/pin` 与窗级 `pool/lane`。本插件 `magpie-usage.js` 原只读 `card.error`，已并认 `card.readError`（保留旧额度时按 partial 不丢成 error）。`pool/lane/pin` 路由/分池增强列**疑似跟进**，需实际卡回放（本机 Magpie 网关未运行）。
