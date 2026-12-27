// dsh-subusage Host：秘密仅保存在 Host，远端只暴露 provider 补丁和公开设置。
import { RemoteError } from "@deepseek-ai/dsh-typert-protocol";
import { Service } from "@deepseek-ai/cordis";
import { defineTool } from "@deepseek-ai/dsh-tools";
import { credentialKey, credentialRef, isCredentialRefName } from "@deepseek-ai/dsh-credentials";
import { launchEnvironmentOf } from "@deepseek-ai/dsh-launch-environment";
import { chmodSync, lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { MimoLogin } from "./mimo-login.js";
import { MimoQrLogin, renewMimoSession } from "./mimo-qr.js";
import { OpenDesignLogin, OPEN_DESIGN_CURRENT_URL, OPEN_DESIGN_SUMMARY_URL, openDesignUsageUrl } from "./opendesign-login.js";
import { GROK_GRPC_CREDITS_URL, GROK_GRPC_EMPTY_FRAME, parseGrokCreditsGrpcWeb } from "./grok-credits.js";
import { parseVolcAgentPlan, parseVolcCodingPlan, parseVolcSeatAfp, parseVolcSeatCoding, parseVolcSeatIds, volcError, volcSignature } from "./volcengine.js";
import { MOBILE_NO_BROWSER_MESSAGE, detectHostRuntime } from "./host-env.js";
import { OFM_CHANNELS, OFM_IDS, OfmReader, normalizeOfm } from "./ofm.js";
import { ConnectUsageReader, normalizeWorkBuddy, accountMetadata, MissingLinkedRequest } from "./connect-usage.js";
import { DesktopUsageReader, normalizeDesktopUsage } from "./desktop-usage.js";
import { LocalUsageReader, LOCAL_CHANNELS, normalizeLocalBalances } from "./local-usage.js";
import { MagpieUsageReader, normalizeMagpie, magpieRouteContext, MAGPIE_ID, MAGPIE_DEFAULT_ORIGIN } from "./magpie-usage.js";
import { canonicalizeEntry, formatAmountText, MONEY_EXTRA_KINDS } from "./quota-entry.js";
import { traeStorageCandidates, traePoolCandidates, readTraeCredentials } from "./trae-auth.js";
import { summarizeCreditPackages } from "./credit-packages.js";
import { createWindowApi } from "./providers/shared.js";
import * as subscriptions from "./providers/subscriptions.js";
import * as balances from "./providers/balances.js";
import * as session from "./providers/session.js";
import { NEWAPI_ID, newapiRoot, normalizeNewApi, fetchNewApi, newapiHttpError } from "./providers/newapi.js";
import { goPanelData, goPanelModel, goPanelProviderName, goPanelUsageId, goPanelView, goPanelWords } from "./go-panel.js";
import { DECLARATIVE_RECIPES, getDeclarativeRecipe, listDeclarativeRecipes, isDeclarativeAdapterId } from "./platform/registry.js";
import { MAX_CUSTOM_INSTANCES, validateConnectionInstance, publicInstanceView, exportInstanceRecipe, importInstanceRecipe, recipeDisplayProfile } from "./platform/instances.js";
import { validateDisplayProfile, applyDisplayProfile } from "./platform/display-profile.js";
import { validateRouteBindings } from "./platform/bindings.js";
import { linkedSourceKeys, defaultSourceOrder, resolveLinkedSources, validateSourcePrefs, SOURCE_KEYS, SOURCE_LABELS } from "./platform/sources.js";
import { buildPlatformCatalog } from "./platform/catalog.js";
import { instanceFingerprintPayload, resolveInstanceIdentity, fetchDeclarativeInstanceData, buildInstanceBaseEntry, finalizeInstanceEntry, resolveCustomInstanceIds } from "./platform/runtime.js";
import { probeConnectionEndpoint, normalizeProbeBaseUrl } from "./detection/detector.js";
import { sanitizeUpstreamMessage } from "./http/executor.js";
import { isLoopbackHost } from "./http/request-plan.js";
import { isEncryptedValue, loadSecretKey, encryptSecret, decryptSecret, encryptSecretJson, decryptSecretJson } from "./secret-box.js";
import { SnapshotStore } from "./snapshot-store.js";
import { IngestStore, INGEST_PREFIX, INGEST_RETENTION_MS, ingestEntry, ingestSourceOf, isIngestId, isValidIngestSource, parseIngestPayload } from "./ingest.js";

const name = "dsh-subusage";
const VERSION = "1.1.16";
const inject = ["llm"];
const PROVIDERS = {
 "zai-coding-cn": { label: "Z.ai", envName: "ZAI_CODING_CN_API_KEY" },
 "zai-cn": { label: "Z.ai General", envName: "ZAI_API_KEY" },
 "zai-coding": { label: "Z.ai International", envName: "ZAI_CODING_API_KEY", defaultEnabled: false },
 "synthetic": { label: "Synthetic", envName: "SYNTHETIC_API_KEY", defaultEnabled: false },
 "nanogpt": { label: "NanoGPT", envName: "NANOGPT_API_KEY", defaultEnabled: false },
 "kimi-coding": { label: "Kimi", envName: "KIMI_CODING_API_KEY" },
 "xiaomi-token-plan-cn": { label: "MiMo", envName: "XIAOMI_TOKEN_PLAN_CN_API_KEY" },
 // OpenCode Go 的额度接口只有一把订阅 Key，但**凭据引用名有两种写法**：pi-ai 内置的
 // `opencode-go` 路由默认读 `OPENCODE_API_KEY`（与 OpenCode Zen 余额共用同一变量名）；把 Go 套餐
 // 单列一把 Key 时，路由的 `apiKeyEnv` 写成 `OPENCODE_GO_API_KEY`（DSH Models 页保存的引用名就是它）。
 // 两个引用都认——专属名优先、通用名回退，见 credentialRefNames()。只认其中一个，就会出现
 // 「路由能正常调用、额度却报无凭据」这种自相矛盾的状态。
 "opencode-go": { label: "OpenCode Go", envName: "OPENCODE_GO_API_KEY", envAliases: ["OPENCODE_API_KEY"] },
 // MiniMax 国际版默认关闭（中国版保持默认开启）。
 "minimax": { label: "MiniMax", envName: "MINIMAX_API_KEY", usageUrl: "https://api.minimax.io/v1/token_plan/remains", defaultEnabled: false },
 "minimax-cn": { label: "MiniMax CN", envName: "MINIMAX_CN_API_KEY", usageUrl: "https://api.minimaxi.com/v1/token_plan/remains" },
 // SiliconFlow（硅基流动）：余额型接口，鉴权与推理是**同一把** API Key（Bearer）。
 // 官方 OpenAPI 仓库 siliconflow/siliconcloud 的 openapi.yaml 列出 GET /v1/user/info（bearerAuth）。
 "siliconflow": { label: "SiliconFlow", envName: "SILICONFLOW_API_KEY", defaultEnabled: false },
 // Commandcode 路由由另一个插件（@mars-sea/dsh-commandcode-provider）注册：凭据、多账户与
 // API 地址都在那边管理。本插件不保存其凭据，只沿用同一凭据来源链自取 Key 后直连计费接口。
 "commandcode": { label: "Command Code", envName: "COMMANDCODE_API_KEY", managedByPlugin: true },
 // SuperGrok / X Premium 订阅路由由 dsh-grok-kit（xai-oauth）注册，登录是 OAuth：凭据只认
 // 与 Grok CLI 共享的登录文件，API Key（XAI_API_KEY）路线取不到订阅周池，故不设继承变量。
 "xai-oauth": { label: "Grok (X / SuperGrok)", envName: "", managedByPlugin: true },
 // Devin 路由由 dsh-devin-provider 注册：登录（浏览器 PKCE / devin CLI / API Key / 凭据引用）、
 // 多账号与模型目录都在那边管理。本插件沿用它保存的凭据直连 GetUserStatus 读订阅额度，
 // 不登录、不续期、不写回它的状态文件，也不另建一条凭据通道。
 "devin": { label: "Devin", envName: "", managedByPlugin: true },
 // OpenAI Codex / ChatGPT 订阅：路由由 DSH 内置的 openai-codex（或 dsh-codex-connect 等插件）提供，
 // 额度凭据只认 Codex CLI 的 OAuth 登录文件，不提供本地凭据编辑。
 // 默认关闭：Codex 的提供方插件自己就带用量药丸，两个药丸并排只是重复信息（仍可手动开启）。
 "openai-codex": { label: "Codex (ChatGPT)", envName: "", managedByPlugin: true, defaultEnabled: false },
 // 火山方舟：方舟路由由两种方式写入——官方 CLI（arkcli helper，见下）或官方插件
 // @volcengine/ark-plan-api（legacy 段）。**provider id 必须与写入方逐字一致**，
 // 否则选中方舟模型时药丸不会出现。额度读取走管控面 OpenAPI，凭据是 IAM 的 AK/SK 配对
 // （HMAC-SHA256 签名），与这些路由的推理 API Key 是两套：拿推理 Key 去查额度会被上游拒绝
 // （"GetAFPUsage requires Volcengine Ark SSO STS"）。
 // 4 条 volc 路由共用一组 AK/SK（settings.volc）：个人版各自固定一个 Action，
 // 企业版/团队版走 ListSeatInfos → GetSeatAFPUsage / GetSeatInfoUsage 两步。
 // ── arkcli（官方 CLI）安装的路由 ──────────────────────────────────────────
 // 官方 CLI 的 `arkcli helper configure deepseek-harness` 把 provider 写成
 // `arkcli-<planType>`（本机实测：`arkcli-agent-plan`），凭据引用是
 // `ARKCLI_<PLAN>_API_KEY`。这是目前使用人数最多的安装方式，故默认开启
 // （没配 AK/SK 时会被「没有检测到 API 的默认隐藏」收起）。
 // 注意：路由（数据面，模型访问）与额度查询（管控面，需 IAM AK/SK）是两码事。
 "arkcli-agent-plan": { label: "ARK Agent Plan (arkcli)", envName: "ARKCLI_AGENT_PLAN_API_KEY", credentialKind: "volc", volcAction: "GetAFPUsage", volcHost: "open.volcengineapi.com", volcRegion: "cn-beijing" },
 "arkcli-coding-plan": { label: "ARK Coding Plan (arkcli)", envName: "ARKCLI_CODING_PLAN_API_KEY", credentialKind: "volc", volcAction: "GetCodingPlanUsage", volcHost: "open.volcengineapi.com", volcRegion: "cn-beijing" },
 // 企业版/团队版：额度挂在席位上，先 ListSeatInfos 取 SeatID 再查该席位（volcSeat 决定用哪对 Action）。
 "arkcli-agent-plan-team": { label: "ARK Agent Plan Team (arkcli)", envName: "ARKCLI_AGENT_PLAN_TEAM_API_KEY", credentialKind: "volc", volcSeat: "agent", volcScene: "agent_plan_enterprise", volcHost: "open.volcengineapi.com", volcRegion: "cn-beijing", defaultEnabled: false },
 "arkcli-coding-plan-team": { label: "ARK Coding Plan Team (arkcli)", envName: "ARKCLI_CODING_PLAN_TEAM_API_KEY", credentialKind: "volc", volcSeat: "coding", volcScene: "coding_plan_enterprise", volcHost: "open.volcengineapi.com", volcRegion: "cn-beijing", defaultEnabled: false },
 // ── 旧插件 @volcengine/ark-plan-api 的三条路由已全部移除 ──────────────────
 // 国内两条（`ark-coding-plan-cn` / `ark-agent-plan-cn`）与 arkcli 的路由请求 URL 逐字相同（同 Action、
 // 同 host、同 AK/SK、同一份订阅），并列显示只会让人以为买了两个套餐，数字还会因各自缓存而差出几十秒。
 // BytePlus 那条（`ark-coding-plan-byteplus`）走 `ark.ap-southeast-1.byteplusapi.com`：域名与 Action
 // **确实存在**（返回的是业务信封错误 NotFound.BillingType，不是路由不存在），但本机没有 BytePlus 账号
 // 可验证，实现正确性无从确认，因此不再保留——取舍与证据记在 docs/provider-coverage.md。
 // 国内那两个 id 药丸仍认：Client 的 ROUTE_PROVIDER_ALIAS 把它们归并到 arkcli 路由。
 // DeepSeek 官方：余额型（不是订阅窗口），与推理**同一把** API Key，端点与响应见官方文档
 // https://api-docs.deepseek.com/zh-cn/api/get-user-balance
 "deepseek": { label: "DeepSeek API", envName: "DEEPSEEK_API_KEY" },
 "deepseek-account": { label: "DeepSeek 账号", envName: "", managedByPlugin: true },
 // OpenRouter：key 限额与用量走 /key（任意 key 可用），账户余额走 /credits（**只对
 // management / provisioning key 开放**，普通推理 key 会被拒 → 静默降级为只显示限额）。
 "openrouter": { label: "OpenRouter", envName: "OPENROUTER_API_KEY", defaultEnabled: false },
 // 以下六家都是**余额型**（单体 GET + 一个余额数字），与推理**同一把** Key；默认关闭，
 // 没配 Key 时由「没有检测到 API 的默认隐藏」收起。
 "novita": { label: "Novita AI", envName: "NOVITA_API_KEY", defaultEnabled: false },
 "hyperbolic": { label: "Hyperbolic", envName: "HYPERBOLIC_API_KEY", defaultEnabled: false },
 "deepinfra": { label: "DeepInfra", envName: "DEEPINFRA_API_KEY", defaultEnabled: false },
 "chutes": { label: "Chutes", envName: "CHUTES_API_KEY", defaultEnabled: false },
 // Ollama Cloud 的鉴权是**裸 Authorization**（不加 Bearer），照抄别家实现时必须注意。
 "ollama-cloud": { label: "Ollama Cloud", envName: "OLLAMA_API_KEY", defaultEnabled: false },
 "vercel-ai-gateway": { label: "Vercel AI Gateway", envName: "AI_GATEWAY_API_KEY", defaultEnabled: false },
 // ZenMux 的额度端点只认 Management API Key；变量名单独区分以免误填推理 key。
 "zenmux": { label: "ZenMux", envName: "ZENMUX_MANAGEMENT_API_KEY", defaultEnabled: false },
 // LiteLLM 是自建网关：除虚拟 Key 外还要配自己的 proxy 地址（settings.litellm.baseUrl）。
 "litellm": { label: "LiteLLM", envName: "LITELLM_API_KEY", defaultEnabled: false },
 // OpenDesign：Design Plan 订阅额度（5 小时 / 7 天窗）走控制台接口，凭据是
 // **浏览器登录会话 Cookie**（不是 sk- API Key），故继承变量单独命名以免误填模型 Key。
 // 未获默认开启需求，按仓库约定默认关闭。
 "opendesign": { label: "OpenDesign", envName: "OPEN_DESIGN_COOKIE", defaultEnabled: false },
 // GitHub Copilot：路由是 DSH 内置 pi-ai 的 `github-copilot`，登录由 @inventec/dsh-copilot-auth 的设备码流程写入
 // 凭据库记录 `llm-pi-ai/github-copilot`。额度取 GitHub 私有接口 /copilot_internal/user，凭据复用该记录里
 // **长期的 GitHub OAuth token**（`refresh`）；只读、不续期、不写回，不提供本地凭据编辑。
 // 未获默认开启需求，按仓库约定默认关闭。
 "github-copilot": { label: "GitHub Copilot", envName: "", managedByPlugin: true, defaultEnabled: false },
 // ── 中转聚合商 ─────────────────────────────────────────────────────────
 // APIGOTO：`GET /v1/usage` 用推理 Key 的 Bearer 就能读，一次给出订阅窗口（rpm_credits 口径）
 // 与 USD 余额。窗口长度由响应里的 window_sec 决定，不从套餐名反推。
 "apigoto": { label: "APIGOTO", envName: "APIGOTO_API_KEY", usageUrl: "https://api.apigoto.com/v1/usage", defaultEnabled: false },
 // 自建上游首个实例：New API / one-api，站点根由 settings.newapi.baseUrl 提供，不硬编码域名。
 "newapi": { label: "New API", envName: "NEWAPI_API_KEY", usageUrl: "/api/usage/token", defaultEnabled: false }
};
const IDS = Object.keys(PROVIDERS);
/**
 * 某家 provider 的凭据引用名，按优先级排列：`envName` 是主名，`envAliases` 是同一份凭据的
 * 其它写法（目前只有 OpenCode Go：`OPENCODE_GO_API_KEY` → 回退 `OPENCODE_API_KEY`）。
 * 逐个名字走「凭据服务 → 启动环境」，**名字之间不跨源拼接**——主名两边都没有才看下一个名字，
 * 否则通用名里那把 Zen 余额 Key 会被当成 Go 订阅 Key 拿去查额度。
 */
const credentialRefNames = id => PROVIDERS[id].envAliases?.length ? [PROVIDERS[id].envName, ...PROVIDERS[id].envAliases] : [PROVIDERS[id].envName];
// 火山方舟的路由共用同一组 IAM AK/SK，设置页合并成一张卡片；个人版与 Team 分开检测。
// 这些 id 仍各自存在——药丸要靠 provider id 匹配路由，不能合并。
const ARK_IDS = IDS.filter(id => PROVIDERS[id].credentialKind === "volc");
const ARK_TEAM_IDS = ARK_IDS.filter(id => id.endsWith("-team"));
const ARK_PERSONAL_IDS = ARK_IDS.filter(id => !ARK_TEAM_IDS.includes(id));
const ARK_DEFAULT_ON = ARK_PERSONAL_IDS.some(id => PROVIDERS[id].defaultEnabled !== false);
/**
 * 兄弟插件联动 provider：**不进 `PROVIDERS`**。它们没有自己的凭据，额度由提供方插件算好
 * 之后交出来；进了 `PROVIDERS` 就会长出凭据编辑器与「未配置凭据」之类根本不成立的
 * 提示。Antigravity 另用 `visibility.antigravity` 单独控制，仍不占普通 provider 行。
 * 取数通道有两种，区别只在 `via`：
 *  - `agyQuota`：兄弟插件注册的 Cordis 服务（`dsh-antigravity-acp` 的 `agyQuota.read()`）；
 *  - `trae-route`：兄弟插件注册在**本机 web 服务器**上的只读 HTTP 路由
 *    （`dsh-connect-trae` 的 `/plugins/dsh-connect-trae/usage?region=<panel>`，它自己的卡片
 *    也读这条路由）。该插件没有暴露 Cordis 服务，这是它唯一对外的只读口。
 * 联动是**探测式**的：通道不在（未安装 / 未加载 / 版本旧）时静默不出条目。
 */
const ANTIGRAVITY_ID = "antigravity";
const TRAE_PLUGIN_USAGE_ROUTE = "/plugins/dsh-connect-trae/usage";
const LINKED_PROVIDERS = {
	// Antigravity 在本机有两个互不相干的提供方插件，读的是同一份 Google Antigravity 配额：
	//  - `agyQuota`：dsh-antigravity-acp 注册的 Cordis 服务（QuotaSnapshot：分组 + plan + AI Credits）；
	//  - `antigravityAuth`：dsh-tool-antigravity 注册的 Cordis 服务（QuotaStatusView：gemini/non-gemini
	//    两组各带 5h / weekly 窗口）。两个插件可能只装了一个：agyQuota 信息更全故优先，缺席再回落
	//    antigravityAuth；同一份订阅只出一条，绝不并列两行让人误以为买了两个套餐。
	[ANTIGRAVITY_ID]: { label: "Antigravity", via: "agyQuota", channels: ["agyQuota", "antigravityAuth"] },
	// dsh-connect-trae 在本机注册的三个 provider 路由，各自对应它卡片里的一个 tab。
	// id 与它自己的 DSH 路由 id 逐字一致，模型选中对应模型时看到的是同一套命名。
	trae: { label: "Trae", via: "trae-route", panel: "cn" },
	"trae-global": { label: "Trae Global", via: "trae-route", panel: "ai" },
	"trae-enterprise": { label: "Trae 企业版", via: "trae-route", panel: "enterprise" },
	workbuddy: { label: "WorkBuddy", via: "workbuddy-route", panel: "cn" },
	"workbuddy-global": { label: "WorkBuddy Global", via: "workbuddy-route", panel: "global" },
	raccoon: { label: "小浣熊", via: "desktop-route", channel: "raccoon" },
	loomy: { label: "Loomy", via: "desktop-route", channel: "loomy" },
	// Qoder / Qoder 中国版 / ZCode 没有兄弟插件 HTTP 路由，本机直取是唯一来源：独立 local 联动项，
	// 与 ofm-* 解耦（关 OFM 不再连带关直取）。账号池渠道，凭据走 channel-pack 的 credentialRef。
	qoder: { label: "Qoder", via: "local" },
	qodercn: { label: "Qoder 中国版", via: "local" },
	zcode: { label: "ZCode", via: "local" },
	...Object.fromEntries(Object.entries(OFM_CHANNELS).map(([channel, label]) => [`ofm-${channel}`, { label: `${label} · OFM`, via: "ofm", channel }])),
	// Magpie 本地聚合网关（yetone/magpie）：宿主进程内只读 GET，不经兄弟插件、不走页面代取。
	// loopback 免鉴权；跨机才需要 gateway key（路由里已配的 MAGPIE_GATEWAY_KEY 只给推理用）。
	[MAGPIE_ID]: { label: "Magpie", via: "magpie" }
};
const LINKED_IDS = Object.keys(LINKED_PROVIDERS);
/**
 * 某联动项**可以**读哪些来源（设置校验、公开投影与运行期解析共用这一份推导）。
 * 见 lib/platform/sources.js：来源被拆成 local / plugin / ofm / magpie 四项，
 * 每项可单独停用，也可由某条模型路由单独绑定。
 */
function linkedSourcesOf(id) {
	return linkedSourceKeys(LINKED_PROVIDERS[id], { id, localChannels: LOCAL_CHANNELS });
}
// 只在 Host 内用于工具去重；Symbol 不进入公开 RPC/JSON，也不携带凭据引用。
const QUOTA_SOURCE = Symbol("quotaSource");
/**
 * wire 边界净化：DSH typert 的 isRemoteJsonValue 拒绝嵌套 undefined、NaN/Infinity/-0、
 * 符号键、非普通对象与带洞数组——任一处违规整条工具/RPC 输出作废（volcengine 的
 * `resetsAt: undefined` 曾让 subusage_quota 全量报错）。逐字段守卫之外在出边界统一兜底：
 * 递归丢 undefined 属性、-0 归 0、非有限数剔除、符号键与非普通对象值剔除。
 */
export function wireJson(value, ancestors = new Set()) {
	if (value === null || typeof value === "string" || typeof value === "boolean") return value;
	if (typeof value === "number") return Number.isFinite(value) ? (Object.is(value, -0) ? 0 : value) : undefined;
	if (typeof value !== "object" || value === null) return undefined;
	if (ancestors.has(value)) return undefined;
	ancestors.add(value);
	try {
		// 保留数组下标（例如探测预览的 JSON Pointer），缺项按 JSON 数组语义补 null。
		if (Array.isArray(value)) return Array.from(value, item => wireJson(item, ancestors) ?? null);
		if (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) return undefined;
		const out = {};
		for (const key of Object.keys(value)) {
			const v = wireJson(value[key], ancestors);
			if (v !== undefined) out[key] = v;
		}
		return out;
	} finally { ancestors.delete(value); }
}
/** 这几种 via 走兄弟插件注册在本机 web 服务器上的 HTTP 路由：宿主进程取不到（无浏览器凭据），只能由页面代取。 */
const CLIENT_FETCH_VIA = new Set(["trae-route", "workbuddy-route", "desktop-route"]);
/** 由 via 派生的提供商 id 集合：Client 侧必须与它一致（test-contract 断言），不要另写一张表。 */
export const CLIENT_FETCH_LINKED_IDS = Object.keys(LINKED_PROVIDERS).filter(id => CLIENT_FETCH_VIA.has(LINKED_PROVIDERS[id].via));
/** 一条上游响应的稳定键：endpoint + 排序后的 query，页面原样带回即可对应上。 */
function linkedRequestKey(endpoint, query) {
	const pairs = Object.entries(query || {}).filter(([, value]) => typeof value === "string" && value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
	return [endpoint, ...pairs.map(([key, value]) => `${key}=${value}`)].join("|");
}
/** 兄弟插件的只读路由地址（相对本机 origin）；页面直接 fetch 它。 */
function linkedRouteUrl(meta, endpoint, query) {
	const desktop = meta.via === "desktop-route";
	const plugin = desktop ? meta.channel : meta.via === "trae-route" ? "trae" : "workbuddy";
	const url = new URL(`/plugins/${desktop ? `dsh-${plugin}-connect` : `dsh-connect-${plugin}`}/${endpoint}`, "http://127.0.0.1");
	for (const [key, value] of Object.entries(query || {})) if (["region", "accountId", "detail"].includes(key) && typeof value === "string") url.searchParams.set(key, value);
	return `${url.pathname}${url.search}`;
}
/** 指向本机的 origin（dsh-connect-trae 的 loopback 校验只认 hostname）。 */
function isLoopbackOrigin(origin) {
	try {
		const { hostname } = new URL(origin);
		return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]" || hostname === "::1";
	} catch { return false; }
}
/**
 * 联动 provider 的别名表：模型手里可能是插件名、缩写 `agy`，也可能是 Trae 的某个 tab。
 * `trae` 与 `zai` 同口径：一个厂商名命中多条路由时**全部返回**，由调用方按各自的 state 挑。
 */
const LINKED_ALIASES = {
	antigravity: ["antigravity"], agy: ["antigravity"], "antigravity-acp": ["antigravity"],
	"antigravity acp": ["antigravity"], "dsh-antigravity-acp": ["antigravity"],
	// dsh-tool-antigravity 的模型路由 id 与包名：它是本机实际安装的 Antigravity 提供方插件。
	"google-antigravity": ["antigravity"], "google antigravity": ["antigravity"],
	"dsh-tool-antigravity": ["antigravity"], "tool-antigravity": ["antigravity"],
	trae: ["trae", "trae-global", "trae-enterprise"], "dsh-connect-trae": ["trae", "trae-global", "trae-enterprise"],
	"trae cn": ["trae"], "trae 国内版": ["trae"],
	"trae ai": ["trae-global"], "trae global": ["trae-global"], "trae 国际版": ["trae-global"],
	"trae enterprise": ["trae-enterprise"], "trae 企业版": ["trae-enterprise"],
	workbuddy: ["workbuddy", "workbuddy-global"], "dsh-connect-workbuddy": ["workbuddy", "workbuddy-global"],
	"workbuddy cn": ["workbuddy"], "workbuddy global": ["workbuddy-global"],
	ofm: OFM_IDS, "our free model": OFM_IDS, "our free models": OFM_IDS, "dsh-our-free-model": OFM_IDS,
	racoon: ["raccoon", "ofm-raccoon"],
	"小浣熊": ["raccoon", "ofm-raccoon"], raccoon: ["raccoon", "ofm-raccoon"], loomy: ["loomy", "ofm-loomy"],
	"dsh-raccoon-connect": ["raccoon"], "dsh-loomy-connect": ["loomy"],
	// Unified Router 的 Raccoon 订阅版模型面：账号池与免费版是同一个，余额同源。
	"raccoon-pro": ["raccoon"], raccoonpro: ["raccoon"],
	qoder: ["qoder", "ofm-qoder", "ofm-qodercn"], qodercn: ["qodercn", "ofm-qodercn"], "qoder 中国版": ["qodercn", "ofm-qodercn"],
	lobsterai: ["ofm-lobsterai"], cline: ["ofm-cline"], zcode: ["zcode", "ofm-zcode"], gemini: ["ofm-gemini"],
	// Magpie 网关及其写进 cordis.patch.yml 的三条模型路由：工具点名与药丸按路由 id 都归到同一个联动 id。
	magpie: ["magpie"], "magpie-responses": ["magpie"], "magpie-anthropic": ["magpie"], "yetone/magpie": ["magpie"]
};
/**
 * 某条路由当前是否启用。Ark 个人版与 Team 各有组开关，互不影响；这里必须与 Client
 * 的 `providerEnabled` 同语义，避免界面显示已开启而 Host 返回 disabled。
 */
function providerEnabled(settings, id) {
	if (PROVIDERS[id]?.credentialKind !== "volc") return !!settings?.visibility?.providers?.[id];
	return ARK_TEAM_IDS.includes(id) ? settings?.visibility?.arkTeam === true : settings?.visibility?.ark === true;
}
/**
 * 调用方（尤其是模型）手里的「提供商名」通常**不是**本插件的 provider id。模型能看到的往往是
 * DSH 的 llm 路由名或厂商品牌名（`zai`、`grok`、`codex`、`ark`），而这里的 id 是路由 id
 * （`zai-coding-cn`、`xai-oauth`、`openai-codex`…）。只做精确匹配时，`["zai"]` 会被整批过滤掉，
 * 工具返回空列表——看上去像「本机什么都没配」，真正的原因却只是名字没对上。
 * 所以先按别名收敛；一个别名指向多条路由时（`zai` 同时是中国 Coding、中国通用与国际版）不猜，交给调用方看结果。
 */
const PROVIDER_ALIASES = {
	zai: ["zai-coding-cn", "zai-cn", "zai-coding"], "z.ai": ["zai-coding-cn", "zai-cn", "zai-coding"], "z-ai": ["zai-coding-cn", "zai-cn", "zai-coding"],
	zhipu: ["zai-coding-cn", "zai-cn", "zai-coding"], glm: ["zai-coding-cn", "zai-cn", "zai-coding"], "智谱": ["zai-coding-cn", "zai-cn", "zai-coding"],
	kimi: ["kimi-coding"], moonshot: ["kimi-coding"], "月之暗面": ["kimi-coding"],
	mimo: ["xiaomi-token-plan-cn"], xiaomi: ["xiaomi-token-plan-cn"], "小米": ["xiaomi-token-plan-cn"],
	minimax: ["minimax-cn", "minimax"], "海螺": ["minimax-cn", "minimax"],
	commandcode: ["commandcode"], "command-code": ["commandcode"], "command code": ["commandcode"],
	supergrok: ["xai-oauth"], grok: ["xai-oauth"], xai: ["xai-oauth"], xsubscription: ["xai-oauth"],
	// Devin 的底层是 Codeium/Windsurf 同一套账号与计费，模型与用户常按后两个名字称呼它。
	devin: ["devin"], "devin-provider": ["devin"], cognition: ["devin"], windsurf: ["devin"],
	"deepseek-official": ["deepseek-account"], "deepseek api": ["deepseek"], "deepseek 账号": ["deepseek-account"],
	codex: ["openai-codex"], chatgpt: ["openai-codex"], gpt: ["openai-codex"], openai: ["openai-codex"],
	// 自建 New API / one-api 系是同一类自建网关；规范化后 new-api / new api 都落到 newapi。
	newapi: ["newapi"], "new-api": ["newapi"], "new api": ["newapi"], oneapi: ["newapi"], "one-api": ["newapi"], "one api": ["newapi"],
	copilot: ["github-copilot"], ghc: ["github-copilot"], ghcp: ["github-copilot"], "dsh-copilot-auth": ["github-copilot"],
	ark: ARK_IDS, volcengine: ARK_IDS, volc: ARK_IDS, "火山": ARK_IDS, "方舟": ARK_IDS, "火山方舟": ARK_IDS, doubao: ARK_IDS, "豆包": ARK_IDS
};
/** 查表用的键：大小写与分隔符都无关，`Z.AI` / `zai_coding_cn` / `zai-coding-cn` 视为同一个词。 */
function normalizeProviderKey(value) { return String(value ?? "").trim().toLowerCase().replace(/[\s._-]+/g, ""); }
/**
 * 归一化索引：id 与别名都进同一张表，因此「精确 id」只是这张表的一个特例。
 * 一个键可以指向多条路由（`zai` → 中国版 + 国际版，`ark` → 4 条）。
 */
const PROVIDER_LOOKUP = (() => {
	const map = new Map();
	const add = (key, id) => {
		const k = normalizeProviderKey(key);
		if (!k) return;
		const list = map.get(k) ?? [];
		if (!list.includes(id)) list.push(id);
		map.set(k, list);
	};
	for (const id of IDS) add(id, id);
	for (const [alias, ids] of Object.entries(PROVIDER_ALIASES)) for (const id of ids) if (IDS.includes(id)) add(alias, id);
	return map;
})();
/** 联动 provider 的同一个索引：键空间独立，避免与 `PROVIDERS` 中的 id 互相覆盖。 */
const LINKED_LOOKUP = (() => {
	const map = new Map();
	const add = (key, id) => {
		const k = normalizeProviderKey(key);
		if (!k) return;
		const list = map.get(k) ?? [];
		if (!list.includes(id)) list.push(id);
		map.set(k, list);
	};
	for (const id of LINKED_IDS) add(id, id);
	for (const [alias, ids] of Object.entries(LINKED_ALIASES)) for (const id of ids) if (LINKED_IDS.includes(id)) add(alias, id);
	return map;
})();
/**
 * 把调用方给的任意写法收敛成 provider id，**纯名字解析、不查任何外部状态**。
 * 两条硬约定：
 * 1. 认不出的原串**原样返回**而不是丢掉——调用方要能拿到「这个名字不认识，可用的是……」才能
 *    自我纠正；静默过滤只会让它以为本机没有额度。
 * 2. 一个名字命中多条路由时**全部返回**，各自带着真实状态（没启用的会如实标 disabled）。
 *    例如 `zai` 同时是中国版与国际版、`ark` 是 4 条路由：宁可多给几条数据让调用方自己判断，
 *    也不替它猜一条，更不能返回空。
 * @param requested 调用方给的原始名字列表。
 */
function resolveProviderIds(requested) {
	const hit = new Set(), linkedHit = new Set(), unknown = [];
	for (const raw of requested) {
		const name = String(raw ?? "").trim();
		if (!name) continue;
		const key = normalizeProviderKey(name);
		const ids = PROVIDER_LOOKUP.get(key);
		const linkedIds = LINKED_LOOKUP.get(key);
		if (!ids && !linkedIds) { if (!unknown.includes(name)) unknown.push(name); continue; }
		for (const id of ids ?? []) hit.add(id);
		for (const id of linkedIds ?? []) linkedHit.add(id);
	}
	// 按登记顺序返回：命中多条时（例如 `ark`）读起来和设置页一致，而不是跟着调用方的输入顺序抖动。
	// `ids` 只含本插件自己的 provider，`linked` 只含兄弟插件联动项：两者取数路径不同（前者读凭据
	// 直连上游，后者读提供方插件的服务），混在一个数组里调用方会分不清哪条需要凭据。
	return { ids: IDS.filter(id => hit.has(id)), linked: LINKED_IDS.filter(id => linkedHit.has(id)), unknown };
}
/**
 * 点名判定：一个名字只解析到**一条**联动项时才算点名（`antigravity`、`trae-global`…）。
 * 厂商名命中多条（`trae` → 国内版 + 国际版 + 企业版）走的是「一个名字命中多条路由」的既有口径：
 * 全部去读，缺席的不报错——否则只接了国内版的用户，问一句 `trae` 就会顶出两条「没登录」的
 * 错误行，而他并没有请求那两块面板。
 */
function explicitlyNamedLinked(requested) {
	const named = new Set();
	for (const raw of requested) {
		const ids = LINKED_LOOKUP.get(normalizeProviderKey(raw));
		if (ids && ids.length === 1) named.add(ids[0]);
	}
	return named;
}
// 火山方舟额度接口的凭据是 IAM Access Key：AK 与 SK 必须同源配对，跨来源拼接只会得到 401。
// 变量名沿用火山官方 SDK 习惯；与方舟推理 Key（ARK_*_API_KEY）无关。
const VOLC_ACCESS_KEY_ENV = "VOLC_ACCESSKEY";
const VOLC_SECRET_KEY_ENV = "VOLC_SECRETKEY";
// 与 @mars-sea/dsh-commandcode-provider 一致的 CLI 版本标识（其常量 COMMAND_CODE_CLI_VERSION）。
// 0.20.1 起计费接口迁到 /v1/billing（/alpha 仅回退），版本头同步 1.96.1。
const COMMAND_CODE_CLI_VERSION = "1.96.1";
const COMMAND_CODE_API_BASE = "https://api.commandcode.ai";
// 提供方插件（@mars-sea/dsh-commandcode-provider）注册的 settings namespace：账户列表、当前固定账户
// 与登记任务都在这里。Host 端只读它，不写（切换动作由 Client 走 settings remote）。
const COMMAND_CODE_SETTINGS_NS = "llm-commandcode";
const COMMAND_CODE_AUTH_FILE = join(homedir(), ".commandcode", "auth.json");
// 月总额快照与提供方插件 KNOWN_SUBSCRIPTION_PLANS 对齐（而非月剩余余额）。
// 来源：https://github.com/Mars-Sea/dsh-commandcode-provider/blob/main/src/capabilities.ts
const COMMAND_CODE_MONTHLY_CAPS = { "individual-go": 10, "individual-go-v1": 10, "individual-goat": 70, "individual-pro": 30, "individual-pro-v1": 80, "individual-provider": 15, "individual-max": 150, "individual-ultra": 300, "teams-pro": 40 };
function commandCodeMonthlyCap(planId) {
 const normalized = planId.toLowerCase().replace(/_/g, "-");
 const prefix = Object.keys(COMMAND_CODE_MONTHLY_CAPS).sort((a, b) => b.length - a.length).find(key => normalized === key || normalized.startsWith(`${key}-`));
 return prefix ? COMMAND_CODE_MONTHLY_CAPS[prefix] : undefined;
}
// 兜底读取官方 CLI 登录文件（cmd login 写入），解析方式对齐提供方插件的 resolveAuthFileApiKey。
function commandCodeAuthFileKey(io) {
 try {
  const parsed = JSON.parse(io.readFileSync(COMMAND_CODE_AUTH_FILE, "utf8"));
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
  const str = v => typeof v === "string" && v.trim() ? v.trim() : undefined;
  const fromRecord = v => {
   const r = v && typeof v === "object" && !Array.isArray(v) ? v : undefined;
   if (!r) return undefined;
   if (r.type === "api") return str(r.key);
   if (r.type === "oauth") return str(r.access);
   return str(r.key) ?? str(r.access);
  };
  return str(parsed.apiKey) ?? str(parsed.commandcode) ?? fromRecord(parsed.commandcode) ?? fromRecord(parsed["command-code"]);
 } catch { return undefined; }
}
// SuperGrok / X Premium 订阅（dsh-grok-kit 的 xai-oauth 路由）：用量走官方 Grok CLI 的计费
// 代理（转发后端 GetGrokCreditsConfig）。凭据是 dsh-grok-kit / Grok CLI 共享登录文件里的
// OAuth Bearer（短命轮换）：平时只读；token 过期时借 dsh-grok-kit 的官方会话链（getAuth）经同一
// 把写锁续约并写回同一文件，绝不自行裸 POST 刷新——后者才会顶掉两端的 refresh-token 轮换。
const GROK_API_BASE = "https://cli-chat-proxy.grok.com/v1";
export { parseGrokCreditsGrpcWeb };
// 自建上游 provider 模块的公开入口（测试与外部只读复用走这里，不直引 lib/providers/*）。
export { newapiRoot, normalizeNewApi };
// 官方 GrokComConfig.token_header 默认值：必须是该字符串，nginx 鉴权子请求才路由到 OAuth。
const GROK_TOKEN_AUTH = "xai-grok-cli";
const GROK_CLIENT_VERSION = "1.0.13";
const GROK_AUTH_FILE = join(homedir(), ".grok", "auth.json");
// dsh-grok-kit 旧版私存路径（其 resolveXaiOAuthStorePath 的回退分支）。
const XAI_OAUTH_AUTH_FILE = join(homedir(), ".dsh", ".xai-oauth-auth.json");
// dsh-grok-kit 是兄弟插件而非本插件依赖：动态加载，解析不到（未安装 / 开发期 link 布局）即降级。
// 0.2.0 起导出 XaiOAuthSession；其 models.getAuth("xai") 与 grok-kit 聊天/搜索走同一条官方 OAuth
// 刷新链——共享文件 store、写锁内二次检查与 compare-and-write，多个消费者并发也只刷新一次，
// 借它刷新不会顶掉 refresh-token 轮换（自己裸 POST 才会）。只缓存成功解析：失败（未安装、
// 旧版本）下次过期时重试，用户中途安装/升级 grok-kit 后无需重启 DSH。
let grokKitModule;
function loadGrokKit() {
 if (grokKitModule) return Promise.resolve(grokKitModule);
 return import("dsh-grok-kit")
  .then(mod => {
   if (mod && typeof mod.XaiOAuthSession === "function") grokKitModule = mod;
   return grokKitModule;
  })
  .catch(() => undefined);
}
// Bearer 的 JWT payload 里有 sub（= user_id）；登录文件缺 user_id 时兜底取它。
function bearerSubject(key) {
 try {
  const payload = key.split(".")[1]?.replace(/-/g, "+").replace(/_/g, "/");
  if (!payload) return undefined;
  const claims = JSON.parse(Buffer.from(payload, "base64").toString("utf8"));
  return typeof claims?.sub === "string" && claims.sub.trim() ? claims.sub.trim() : undefined;
 } catch { return undefined; }
}
// 兼容两种登录文件形态：Grok CLI auth.json（槽位 map，槽位名含签发方）与 dsh 信封
// （{ version, credential: { access, accountId } }）。槽位优先 auth.x.ai，其次旧签发方。
function grokAuthFileCredentials(io) {
 const str = v => typeof v === "string" && v.trim() ? v.trim() : undefined;
 // access token 短命（实测 ~24 小时量级）。登录文件里带着 `expires_at`，必须把它读出来：
 // 不读就只能等上游回 401，界面显示一句「登录或凭据已失效」，而用户那边的 Grok Kit 明明写着「已登录」。
 const expiry = value => {
  if (typeof value === "string" && Number.isFinite(Date.parse(value))) return new Date(value).toISOString();
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
   const ms = value > 1e12 ? value : value * 1000;
   return Number.isFinite(new Date(ms).getTime()) ? new Date(ms).toISOString() : undefined;
  }
  return undefined;
 };
 const read = path => {
  try {
   const parsed = JSON.parse(io.readFileSync(path, "utf8"));
   if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
   const envelope = parsed.credential && typeof parsed.credential === "object" && !Array.isArray(parsed.credential) ? parsed.credential : undefined;
   const pick = (record, userId) => {
    const key = str(record.key) ?? str(record.access) ?? str(record.access_token);
    if (!key) return undefined;
    const expiresAt = expiry(record.expires_at ?? record.expiresAt);
    return { key, userId: str(record.user_id) ?? str(record.principal_id) ?? userId ?? bearerSubject(key), ...(expiresAt ? { expiresAt } : {}) };
   };
   if (envelope) return pick(envelope, str(envelope.accountId));
   const slots = Object.entries(parsed).filter(([, v]) => v && typeof v === "object" && !Array.isArray(v) && (str(v.key) ?? str(v.access) ?? str(v.access_token)));
   const find = test => slots.find(([slotName]) => test(slotName))?.[1];
   return pick(find(slotName => slotName.includes("auth.x.ai")) ?? find(slotName => slotName.includes("accounts.x.ai")) ?? slots[0]?.[1] ?? {});
  } catch { return undefined; }
 };
 return read(GROK_AUTH_FILE) ?? read(XAI_OAUTH_AUTH_FILE);
}
// OpenAI Codex / ChatGPT 订阅额度：走 ChatGPT 后端私有接口，凭据是 Codex CLI 的 OAuth 登录文件
// （`$CODEX_HOME/auth.json`，默认 `~/.codex/auth.json`），**与 OPENAI_API_KEY 是两套**：
// `auth_mode` 不是 `chatgpt` 时（API Key 模式）取不到订阅额度，此时按未配置处理而不是拿 API Key 冒充。
// 与 Grok 一样只读：token 由 Codex CLI 自己轮换，第三端刷新会互相顶掉。
const CODEX_AUTH_DIR = join(homedir(), ".codex");
const CODEX_CONNECT_AUTH_LIMIT = 512 * 1024;
const CODEX_API_BASE = "https://chatgpt.com/backend-api";
// OpenDesign 的额度端点与站点参数都在 ./opendesign-login.js：登录器与额度解析共用同一个 URL。
// dsh-codex-subscription 的活动账号记录是权威来源；只读，不迁移或写回第三方 OAuth。
export async function codexSubscriptionCredentials(credentials) {
 if (!credentials) return undefined;
 const normalize = value => {
  if (value?.type !== "oauth" || typeof value.access !== "string" || !value.access.trim() || typeof value.accountId !== "string" || !value.accountId.trim() || !Number.isFinite(value.expires)) throw failure("subusage/credential", "Codex Subscription 登录凭据格式异常，请在该插件设置页检查登录");
  return { key: value.access, accountId: value.accountId, expiresAt: value.expires, source: "subscription-credentials" };
 };
 const record = await credentials.readRecord?.(credentialKey("codex-subscription", "accounts"));
 if (record !== undefined) {
  const payload = record?.payload;
  if (record?.kind !== "grant" || payload?.version !== 1 || typeof payload.activeId !== "string" || !Array.isArray(payload.accounts)) throw failure("subusage/credential", "Codex Subscription 账号记录格式异常");
  const selected = payload.accounts.filter(account => account?.id === payload.activeId);
  if (selected.length !== 1) throw failure("subusage/credential", "Codex Subscription 活动账号不存在或重复");
  return normalize(selected[0].credential);
 }
 for (const name of ["OPENAI_CODEX_SUBSCRIPTION_OAUTH", "WSL043_OPENAI_CODEX_OAUTH"]) {
  const hit = await credentials.resolve?.(credentialRef(name));
  if (!hit?.value) continue;
  let value;
  try { value = JSON.parse(hit.value); } catch { throw failure("subusage/credential", "Codex Subscription 登录凭据不是有效 JSON"); }
  return normalize(value);
 }
 return undefined;
}
// Read only the active OAuth identity. A present but invalid store must not switch to a CLI account.
export function codexConnectCredentials(io, filePath) {
 const invalidStore = () => failure("subusage/credential", "Codex Connect 登录文件无法读取或格式异常，请在该插件设置页检查登录");
 let raw;
 try {
  const stat = io.lstatSync?.(filePath);
  if (stat && (!stat.isFile() || stat.size > CODEX_CONNECT_AUTH_LIMIT || (process.platform !== "win32" && (stat.mode & 0o077)))) throw invalidStore();
  raw = io.readFileSync(filePath, "utf8");
 } catch (error) {
  if (error?.code === "ENOENT") return undefined;
  throw invalidStore();
 }
 if (typeof raw !== "string" || Buffer.byteLength(raw) > CODEX_CONNECT_AUTH_LIMIT) throw invalidStore();
 let doc;
 try { doc = JSON.parse(raw); } catch { throw invalidStore(); }
 let selected;
 if (doc?.version === 1) selected = doc.credential;
 else if (doc?.version === 2 && typeof doc.activeAccountId === "string" && doc.activeAccountId.trim() && Array.isArray(doc.credentials) && doc.credentials.length <= 16) {
  const ids = doc.credentials.map(row => row?.accountId);
  if (ids.some(id => typeof id !== "string" || !id.trim()) || new Set(ids).size !== ids.length) throw invalidStore();
  selected = doc.credentials.find(row => row.accountId === doc.activeAccountId);
 }
 if (selected?.type !== "oauth" || typeof selected.access !== "string" || !selected.access.trim() || typeof selected.accountId !== "string" || !selected.accountId.trim() || !Number.isFinite(selected.expires) || selected.expires <= 0) throw invalidStore();
 return { key: selected.access.trim(), accountId: selected.accountId, expiresAt: selected.expires, source: "codex-connect-oauth" };
}
export function codexAuthFileCredentials(io, env) {
	const home = typeof env?.CODEX_HOME === "string" && env.CODEX_HOME.trim() ? env.CODEX_HOME.trim() : CODEX_AUTH_DIR;
	try {
		const parsed = JSON.parse(io.readFileSync(join(home, "auth.json"), "utf8"));
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
		if (parsed.auth_mode !== "chatgpt") return undefined;
		const tokens = parsed.tokens && typeof parsed.tokens === "object" && !Array.isArray(parsed.tokens) ? parsed.tokens : {};
		const key = typeof tokens.access_token === "string" && tokens.access_token.trim() ? tokens.access_token.trim() : undefined;
		if (!key) return undefined;
		const accountId = typeof tokens.account_id === "string" && tokens.account_id.trim() ? tokens.account_id.trim() : undefined;
		return { key, accountId };
	} catch { return undefined; }
}
// GitHub Copilot 额度：GET https://api.github.com/copilot_internal/user（私有接口，官方客户端同款）。
// 凭据复用 @inventec/dsh-copilot-auth 经 DSH 凭据库写入的 OAuth 记录 `llm-pi-ai/github-copilot`：
// payload.refresh 是**长期的 GitHub OAuth token**（ghu_…），payload.access 是 15 分钟级的 Copilot 会话令牌，
// 额度接口认前者、且必须用 `Authorization: token …`（不是 Bearer）。严格只读：不用 refresh 去铸新会话令牌，
// 不写回记录——续期与登录都属于 Copilot 提供方自己。企业版（GHE.com）按 payload.enterpriseUrl 换 API 主机。
const COPILOT_CREDENTIAL_KEY = "llm-pi-ai/github-copilot";
// 与 dsh-copilot-auth / pi-ai 官方客户端同源的头；接口会按它们识别调用方。
const COPILOT_HEADERS = { "user-agent": "GitHubCopilotChat/0.35.0", "editor-version": "vscode/1.107.0", "editor-plugin-version": "copilot-chat/0.35.0", "copilot-integration-id": "vscode-chat" };
export async function copilotCredentials(credentials) {
 if (!credentials?.readRecord) return undefined;
 const record = await credentials.readRecord(COPILOT_CREDENTIAL_KEY);
 if (record === undefined || record === null) return undefined;
 const payload = record.payload;
 if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw failure("subusage/credential", "GitHub Copilot 登录记录格式异常，请在 Copilot 设置页检查登录");
 const token = typeof payload.refresh === "string" ? payload.refresh.trim() : "";
 if (!token) return undefined;
 let apiHost = "api.github.com";
 const enterprise = typeof payload.enterpriseUrl === "string" ? payload.enterpriseUrl.trim() : "";
 if (enterprise) {
  let host = "";
  try { host = new URL(enterprise.includes("://") ? enterprise : `https://${enterprise}`).hostname; } catch { /* 下面统一按格式异常报 */ }
  // 凭据会被发往这个主机：只接受普通域名，拒绝带端口/凭据/路径之类的怪形。
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i.test(host)) throw failure("subusage/credential", "GitHub Copilot 企业域名格式异常，请在 Copilot 设置页检查登录");
  apiHost = `api.${host}`;
 }
 return { key: token, apiHost, source: "copilot-oauth" };
}
// Copilot 用量归一。`quota_snapshots` 按 quota_id 给出三个桶：
//  - premium_interactions：付费档的月度主池（entitlement 总量 / remaining 剩余 / percent_remaining 剩余百分比）；
//  - chat / completions：付费档通常是 unlimited（或 -1 哨兵），免费档才是真实计数；
//  - 免费档旧形态：limited_user_quotas（**剩余**）对 monthly_quotas（总量），重置日是 limited_user_reset_date。
// 组织席位（Business / Enterprise 的 token_based_billing）只回 entitlement 为 0 的占位桶：那是合法空状态，
// 如实说明，不画成 0%。百分比一律按**已用**输出（接口给的是剩余）。
// https://pkg.go.dev/github.com/github/copilot-sdk/go/rpc 、https://docs.rs/tokn-provider-copilot/0.2.0-rc.3/src/tokn_provider_copilot/user.rs.html

// Devin（dsh-devin-provider 注册的 `devin` 路由）：额度取官方 GetUserStatus（Connect JSON 协议）。
// 凭据路径与 devin 插件 lib/manager.mjs 的 resolveCredential 同序，只读：
//   cli 模式 → devin CLI 的 credentials.toml（windsurf_api_key），读不到回落保存的 grant；
//   reference 模式 → 它声明的凭据引用名（凭据服务 → 启动环境）；
//   其余（oauth / api-key）→ 它写入 DSH 凭据库的 grant 记录 payload.key。
// 上游端点与协议常量照抄 dsh-devin-provider lib/pb.mjs；协议升级时不猜，走不通就按错误上报。
const DEVIN_CREDENTIAL_OWNER = "dsh-devin-provider";
const DEVIN_DEFAULT_SERVER = "https://server.codeium.com";
const DEVIN_USER_STATUS_RPC = "/exa.seat_management_pb.SeatManagementService/GetUserStatus";
// 上游按客户端版本号判定兼容性；与 dsh-devin-provider lib/pb.mjs 的 CLI_VERSION 对齐（0.1.12 = 3000.16.16）。
const DEVIN_CLI_VERSION = "3000.16.16";
const DEVIN_SIGNED_OUT_MESSAGE = "Devin 登录已失效：在 设置 → Devin Provider 重新登录后重试";
/** devin 插件的账号元数据文件（不存密钥）；与它 config.statePath 的默认值一致。 */
function devinStateFile(env = process.env) {
	return join(env.DSH_HOME || join(homedir(), ".dsh"), DEVIN_CREDENTIAL_OWNER, "state.json");
}
/**
 * devin CLI 的登录文件位置；与 devin 插件 cliCredentialsPath 同序（Windows 用 %APPDATA%）。
 */
function devinCliCredentialsFile(env = process.env) {
	if (process.platform === "win32" && env.APPDATA) return join(env.APPDATA, "devin", "credentials.toml");
	return join(env.XDG_DATA_HOME || join(homedir(), ".local", "share"), "devin", "credentials.toml");
}
/** devin CLI 的 credentials.toml 只认这两行；解析口径与 devin 插件 readCredentials 一致。 */
export function parseDevinCliCredentials(text) {
	const out = {};
	for (const line of String(text ?? "").split(/\r?\n/)) {
		const m = /^\s*([A-Za-z0-9_]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|'([^']*)')\s*$/.exec(line);
		if (m) out[m[1]] = m[2] !== undefined ? m[2].replace(/\\(.)/g, "$1") : m[3];
	}
	const key = typeof out.windsurf_api_key === "string" && out.windsurf_api_key.trim() ? out.windsurf_api_key.trim() : undefined;
	const server = typeof out.api_server_url === "string" && out.api_server_url.trim() ? out.api_server_url.trim() : undefined;
	return key ? { ...(server ? { server } : {}), key } : undefined;
}
/**
 * 额度查询的目标主机。只接受 https，或本机回环上的 http（自建反代的常见形态）；
 * 其它协议/明文公网地址一律不认——这个 URL 会把用户的 session token 一并带出去。
 */
export function devinServerUrl(raw) {
	const value = typeof raw === "string" ? raw.trim() : "";
	if (!value) return undefined;
	let url;
	try { url = new URL(value); } catch { return undefined; }
	const loopback = url.protocol === "http:" && isLoopbackHost(url.hostname);
	if (url.protocol !== "https:" && !loopback) return undefined;
	if (url.username || url.password) return undefined;
	const base = `${url.origin}${url.pathname === "/" ? "" : url.pathname}`.replace(/\/+$/, "");
	return base || url.origin;
}
/** 读 devin 插件的账号元数据；文件缺失/损坏都按「没有 Devin 登录」处理，不改写它。 */
export function readDevinState(io, statePath = devinStateFile()) {
	try {
		const parsed = JSON.parse(io.readFileSync(statePath, "utf8"));
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
		const accounts = (Array.isArray(parsed.accounts) ? parsed.accounts : []).filter(account => account && typeof account === "object" && typeof account.id === "string" && account.id);
		if (!accounts.length) return undefined;
		return {
			accounts,
			activeAccountId: typeof parsed.activeAccountId === "string" ? parsed.activeAccountId : "",
			...(typeof parsed.enabled === "boolean" ? { enabled: parsed.enabled } : {}),
			settings: parsed.settings && typeof parsed.settings === "object" && !Array.isArray(parsed.settings) ? parsed.settings : {}
		};
	} catch { return undefined; }
}
/**
 * 当前路由实际使用的账号：devin 插件按 activeAccountId 出路由，这里与它同口径。
 * 0.1.12 的 resolveInferenceCredential 要求 activeAccountId 命中且 bindingId 一致，否则 BINDING_CHANGED，
 * 不再回退首账号。这里同口径：activeAccountId 指向已消失的账号时返回 undefined（出 no-key），不猜一个顶上；
 * 未显式选中（activeAccountId 空）时只有唯一账号才可确定归属，多账号不猜。
 */
export function devinActiveAccount(state) {
	// 0.1.12 manager.active() 还要求插件启用（enabled!==false）且账号未归档（!cliArchived）：
	// 插件停用或账号归档时不读它，与 devin 把 archived 的 activeAccountId 清掉同口径。
	if (!state?.accounts?.length || state.enabled === false) return undefined;
	const candidates = state.accounts.filter(account => account && account.cliArchived !== true);
	if (!candidates.length) return undefined;
	// active() 必须 activeAccountId 命中账号：空 activeId 不通过，也不回退首账号（不猜归属）。
	return candidates.find(account => account.id === state.activeAccountId) ?? undefined;
}
/**
 * 解析 devin 插件保存的登录凭据。全部只读；解析不到返回 undefined（由调用方出 no-key 条目）。
 * 凭据服务不可用（独立运行/隔离测试）时回落到它写在受保护目录里的 0o600 文件。
 */
export async function devinProviderCredentials({ io, credentials, environment, statePath, env = process.env } = {}) {
	const state = readDevinState(io, statePath ?? devinStateFile(env));
	const owner = devinActiveAccount(state);
	if (!owner) return undefined;
	// reference 模式站点与 devin serverFor 同序：账号自身 server → 环境变量 → 全局设置 → 官方默认。
	const siteServer = devinServerUrl(owner.server) ?? devinServerUrl(env.WINDSURF_API_SERVER_URL) ?? devinServerUrl(state.settings.serverUrl) ?? DEVIN_DEFAULT_SERVER;
	// 各模式回退站点不同：cli/grant 绝不跟随 env/全局端点（devin 0.1.12 sampleBinding 同口径——
	// 存储的手动/OAuth 凭据不能跟着新的全局/env 端点走，否则会把 session token 带去别的站点）。
	const finish = (key, server, source, fallback) => key ? { key, server: devinServerUrl(server) ?? fallback, accountId: owner.id, source } : undefined;
	if (owner.authMode === "cli") {
		try { const cli = parseDevinCliCredentials(io.readFileSync(devinCliCredentialsFile(env), "utf8")); if (cli) return finish(cli.key, cli.server, "devin-cli", DEVIN_DEFAULT_SERVER); } catch { /* CLI 文件不在：回落到保存的 grant */ }
	}
	if (owner.authMode === "reference") {
		const ref = typeof owner.apiKeyRef === "string" ? owner.apiKeyRef.trim() : "";
		if (!ref) return undefined;
		const hit = credentials ? await credentials.resolve(credentialRef(ref)) : environment ? environment(ref) : undefined;
		return finish(typeof hit?.value === "string" ? hit.value.trim() : "", siteServer, "devin-reference", DEVIN_DEFAULT_SERVER);
	}
	// grant：grant.server → 账号 boundServer → 账号 server → 官方默认，绝不 env/全局。
	const grantServer = (payload) => devinServerUrl(payload?.server) ?? devinServerUrl(owner.boundServer) ?? devinServerUrl(owner.server) ?? DEVIN_DEFAULT_SERVER;
	let record;
	if (credentials?.readRecord) {
		record = await credentials.readRecord(credentialKey(DEVIN_CREDENTIAL_OWNER, owner.id));
		if (record !== undefined && record !== null) {
			if (record.kind !== "grant") throw failure("subusage/credential", "Devin 登录记录格式异常：请在 设置 → Devin Provider 检查登录");
			const payload = record.payload && typeof record.payload === "object" && !Array.isArray(record.payload) ? record.payload : {};
			return finish(typeof payload.key === "string" ? payload.key.trim() : "", grantServer(payload), "devin-grant", DEVIN_DEFAULT_SERVER);
		}
	}
	// 无凭据服务时的回落文件：与 devin 插件 writeGrant 的 fallbackCredDir 同一路径同一形状。
	try {
		const parsed = JSON.parse(io.readFileSync(join(dirname(statePath ?? devinStateFile(env)), "credentials", `${owner.id}.json`), "utf8"));
		return finish(typeof parsed?.key === "string" ? parsed.key.trim() : "", grantServer(parsed), "devin-grant", DEVIN_DEFAULT_SERVER);
	} catch { return undefined; }
}
const CONFIG_PATH = join(homedir(), ".dsh", "dsh-subusage.json");
// 官方 MiMo 会话 Cookie 自签发起 24 小时有效；从凭据写入时刻起计时，手动导入与自动登录同源。
const MIMO_COOKIE_TTL_MS = 24 * 60 * 60 * 1000;
// 扫码登录会额外保存 passToken 续期材料：控制台 Cookie 距到期不足这个余量就静默续期（到期前续，不等失效）。
const MIMO_RENEW_MARGIN_MS = 10 * 60 * 1000;
// 续期失败后的重试间隔：网络类失败 1 分钟、接口形状异常 10 分钟；passToken 被拒（需重新扫码）不重试，
// 直到用户重新登录换了续期材料——对一个已失效的登录态反复请求只会触发小米的风控。
const MIMO_RENEW_NETWORK_RETRY_MS = 60 * 1000;
const MIMO_RENEW_PROTOCOL_RETRY_MS = 10 * 60 * 1000;
const MIMO_RENEW_FAILED_TEXT = "小米登录已失效，自动续期失败，请重新扫码登录";
/**
 * 续期材料（扫码登录时由小米下发）：userId + passToken + deviceId，可选 passToken 的到期时间。
 * 形状不符一律丢弃，保证旧配置 / 手改配置不会让续期读到半份材料。
 */
function normalizeRenewal(value) {
 if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
 const ok = (text) => typeof text === "string" && text.length > 0 && text.length <= 2048 && !/[\x00-\x20\x7f;]/.test(text);
 if (!ok(value.userId) || !ok(value.passToken) || !ok(value.deviceId)) return undefined;
 return { userId: value.userId, passToken: value.passToken, deviceId: value.deviceId, ...(Number.isSafeInteger(value.expiresAt) && value.expiresAt > 0 ? { expiresAt: value.expiresAt } : {}) };
}
const MAX_BYTES = 1024 * 1024;
const TTL = 60000;
const hash = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
/** 计时元数据落库用毫秒、过 RPC 用 ISO：非正值一律视为未记录。 */
const isoStamp = (ms) => Number.isSafeInteger(ms) && ms > 0 ? new Date(ms).toISOString() : null;
/**
 * 暂存落盘前的最后一道闸：条目里出现疑似凭据形态就**整条不落盘**。
 * 额度条目本不该含凭据（上游字段已被 sanitizeUpstreamMessage 处理），但落盘是明文副本，
 * 这里宁可少一条暂存，也不把 token 写进缓存文件。命中即记一条 warn 便于定位。
 */
const SECRET_SHAPE = /(?:Bearer\s|sk-[A-Za-z0-9]{16,}|cog_[A-Za-z0-9]{16,}|gh[psuo]_[A-Za-z0-9]{20,}|eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}|devin-session-token\$|xox[abp]-)/;
function hasSecretShape(value, hints = []) {
 try {
  const text = JSON.stringify(value);
  return SECRET_SHAPE.test(text) || hints.some(hint => hint?.length >= 4 && text.includes(JSON.stringify(hint).slice(1, -1)));
 } catch { return true; }
}
function cookieSecrets(cookie) {
 return [cookie, ...cookie.split(";").map(part => { const trimmed = part.trim(); return trimmed.slice(trimmed.indexOf("=") + 1).replace(/^\"|\"$/g, ""); }).filter(Boolean)].filter(Boolean);
}
function redactSecret(value, cookie) {
 const sensitive = cookieSecrets(cookie);
 // 套餐名是未经结构约束的展示文本；余额/明细已严格限制为数值和货币代码。
 // 不对子串碰巧匹配的日期、自建枚举或单位做替换，避免短 Cookie 破坏语义。
 const sanitize = text => sensitive.reduce((out, secret) => out.split(secret).join("[redacted]"), text);
 return { ...value, ...(Array.isArray(value.extras) ? { extras: value.extras.map(extra => extra.kind === "plan" ? { ...extra, value: sanitize(extra.value) } : extra) } : {}) };
}
function validProviderMappings(value) {
 if (!value || typeof value !== "object" || Array.isArray(value)) return false;
 const routes = [];
 for (const [id, ids] of Object.entries(value)) {
  if (!IDS.includes(id) || !Array.isArray(ids) || ids.some(route => typeof route !== "string" || !route.trim() || route.length > 256)) return false;
  routes.push(...ids);
 }
 return new Set(routes).size === routes.length;
}
/** 每个 provider 最多监控几条自定义凭据引用名：多 Key 是排障/多账号用途，不是凭据保险库。 */
const KEY_REFS_LIMIT = 8;
/**
 * 自定义监控的凭据引用名（`apiKeyEnv` 形式的环境变量名）。只保存引用名，不保存 Key 值：
 * 值仍由 DSH 凭据库或环境变量提供。非法名、空值与重复项读回时丢弃，保证旧/手改配置不会
 * 让解析链抛错；超过上限时截断而不是拒绝整份配置。
 */
function normalizeKeyRefs(value) {
 if (!value || typeof value !== "object" || Array.isArray(value)) return {};
 const out = {};
 for (const [id, refs] of Object.entries(value)) {
  if (!IDS.includes(id) || !Array.isArray(refs)) continue;
  const seen = new Set();
  const list = [];
  for (const ref of refs) {
   if (typeof ref !== "string" || ref.length > 128 || !isCredentialRefName(ref) || seen.has(ref)) continue;
   seen.add(ref); list.push(ref);
   if (list.length >= KEY_REFS_LIMIT) break;
  }
  if (list.length) out[id] = list;
 }
 return out;
}
function defaultSettings() {
 // Ark 逐条值随各自组开关归一化，保证「首次读取 → 保存 → 再读」revision 稳定。
 return { zai: { type: 1, organization: "", project: "" }, volc: { accessKeyId: "", secretAccessKey: "" }, litellm: { baseUrl: "" }, newapi: { baseUrl: "" }, xiaomi: { cookie: "", loginAt: 0, expiresAt: 0 }, keys: {}, keyRefs: {}, keyModes: Object.fromEntries(IDS.map(id => [id, "inherit"])), visibility: { manualMatching: false, providerMappings: {}, hideWithoutApi: true, antigravity: true, ark: ARK_DEFAULT_ON, arkTeam: false, linked: {}, providers: Object.fromEntries(IDS.map(id => [id, PROVIDERS[id].credentialKind === "volc" ? (ARK_TEAM_IDS.includes(id) ? false : ARK_DEFAULT_ON) : PROVIDERS[id].defaultEnabled !== false])), pillStyle: "classic" }, sources: { disabled: {}, bindings: {} }, ingest: { accepting: true, hidden: [] } };
}
function parseStored(value) {
 const s = defaultSettings();
 if (!value || typeof value !== "object" || Array.isArray(value)) throw failure("subusage/config", "设置文件结构无效");
 s.keyRefs = normalizeKeyRefs(value.keyRefs);
 if (value.zai && typeof value.zai === "object") s.zai = { type: value.zai.type === 2 ? 2 : 1, organization: typeof value.zai.organization === "string" ? value.zai.organization : "", project: typeof value.zai.project === "string" ? value.zai.project : "" };
 if (value.volc && typeof value.volc === "object" && !Array.isArray(value.volc)) for (const field of ["accessKeyId", "secretAccessKey"]) if (typeof value.volc[field] === "string") s.volc[field] = value.volc[field];
 if (value.litellm && typeof value.litellm === "object" && !Array.isArray(value.litellm) && typeof value.litellm.baseUrl === "string") s.litellm.baseUrl = value.litellm.baseUrl;
 if (value.newapi && typeof value.newapi === "object" && !Array.isArray(value.newapi) && typeof value.newapi.baseUrl === "string") s.newapi.baseUrl = value.newapi.baseUrl;
 if (value.xiaomi && typeof value.xiaomi === "object") { if (typeof value.xiaomi.cookie === "string") s.xiaomi.cookie = value.xiaomi.cookie; for (const field of ["loginAt", "expiresAt"]) if (Number.isSafeInteger(value.xiaomi[field]) && value.xiaomi[field] > 0) s.xiaomi[field] = value.xiaomi[field]; const renewal = normalizeRenewal(value.xiaomi.renewal); if (renewal && s.xiaomi.cookie.trim()) s.xiaomi.renewal = renewal; else if (isEncryptedValue(value.xiaomi.renewal)) s.xiaomi.renewal = value.xiaomi.renewal; }
 if (typeof value.visibility?.manualMatching === "boolean") s.visibility.manualMatching = value.visibility.manualMatching;
 if (validProviderMappings(value.visibility?.providerMappings)) s.visibility.providerMappings = structuredClone(value.visibility.providerMappings);
 if (typeof value.visibility?.hideWithoutApi === "boolean") s.visibility.hideWithoutApi = value.visibility.hideWithoutApi;
 if (value.visibility?.pillStyle === "classic" || value.visibility?.pillStyle === "immersive") s.visibility.pillStyle = value.visibility.pillStyle;
 // 被动接入的显示开关（隐藏哪些源）。数据本身由推送方给，这里只管显不显示。
 if (Array.isArray(value.ingest?.hidden)) s.ingest.hidden = value.ingest.hidden.filter(isValidIngestSource);
  if (typeof value.ingest?.accepting === "boolean") s.ingest.accepting = value.ingest.accepting;
 // Antigravity 是独立于普通 provider 的联动开关；旧配置缺省开启，保持既有行为。
 if (typeof value.visibility?.antigravity === "boolean") s.visibility.antigravity = value.visibility.antigravity;
 // 联动逐项开关（visibility.linked）：缺省全开；OFM 十个渠道、独立插件路由与 Magpie 各一条。
 if (value.visibility?.linked && typeof value.visibility.linked === "object" && !Array.isArray(value.visibility.linked)) {
  const linked = {};
  for (const [id, enabled] of Object.entries(value.visibility.linked)) if (LINKED_IDS.includes(id) && typeof enabled === "boolean") linked[id] = enabled;
  if (Object.keys(linked).length) s.visibility.linked = linked;
 }
 // 个人版组开关：旧配置的逐条值只用于迁移，Team 旧值不参与，避免升级后继续全组开启。
 if (typeof value.visibility?.ark === "boolean") s.visibility.ark = value.visibility.ark;
 else if (ARK_PERSONAL_IDS.some(id => value.visibility?.providers?.[id] === true)) s.visibility.ark = true;
 // arkTeam 是新增独立开关；缺省始终关闭，不把旧配置里跟随总开关的 Team true 当成明确选择。
 if (typeof value.visibility?.arkTeam === "boolean") s.visibility.arkTeam = value.visibility.arkTeam;
 for (const id of IDS) {
  if (typeof value.visibility?.providers?.[id] === "boolean") s.visibility.providers[id] = value.visibility.providers[id];
  if (PROVIDERS[id].managedByPlugin) continue;
   if (typeof value.keys?.[id] === "string") s.keys[id] = value.keys[id];
  if (value.keyModes?.[id] === "manual") s.keyModes[id] = "manual";
 }
 // Ark 两个组开关是唯一真源：逐条值只作迁移输入，读回后分别跟随个人版 / Team 开关。
 for (const id of ARK_PERSONAL_IDS) s.visibility.providers[id] = s.visibility.ark;
 for (const id of ARK_TEAM_IDS) s.visibility.providers[id] = s.visibility.arkTeam;
 // 自定义连接实例（ConnectionInstance）、秘密（instanceSecrets）、展示配置（displayProfiles）与路由绑定（routeBindings）
 const reservedIds = new Set([...IDS, ...LINKED_IDS]);
 if (Array.isArray(value.instances) && value.instances.length) {
  const seenInst = new Set();
  const validInstances = [];
  for (const rawInst of value.instances) {
   try {
    const inst = validateConnectionInstance(rawInst, reservedIds);
    if (!seenInst.has(inst.id) && validInstances.length < MAX_CUSTOM_INSTANCES) {
     seenInst.add(inst.id);
     validInstances.push(inst);
    }
   } catch { /* 忽略已损坏的单条实例记录 */ }
  }
  if (validInstances.length) s.instances = validInstances;
 }
 if (value.instanceSecrets && typeof value.instanceSecrets === "object" && !Array.isArray(value.instanceSecrets)) {
  const secrets = {};
  for (const [k, v] of Object.entries(value.instanceSecrets)) {
   if (typeof v === "string" && v.trim()) secrets[k] = v.trim();
  }
  if (Object.keys(secrets).length) s.instanceSecrets = secrets;
 }
 if (value.displayProfiles && typeof value.displayProfiles === "object" && !Array.isArray(value.displayProfiles)) {
  const profiles = {};
  for (const [k, v] of Object.entries(value.displayProfiles)) {
   try {
    const prof = validateDisplayProfile(v);
    if (Object.keys(prof).length) profiles[k] = prof;
   } catch { /* 忽略无效展示配置 */ }
  }
  if (Object.keys(profiles).length) s.displayProfiles = profiles;
 }
 if (value.routeBindings && typeof value.routeBindings === "object" && !Array.isArray(value.routeBindings)) {
  try {
   const bindings = validateRouteBindings(value.routeBindings);
   if (Object.keys(bindings).length) s.routeBindings = bindings;
  } catch { /* 忽略无效路由绑定 */ }
 }
 // Magpie 自定义分组绑定：DSH 模型前缀（如 group 名）→ Magpie 卡的 providerGroup。
 // 不用内置 magpie 三条路由、自己做分组的部署用它把「前缀归组」改成显式绑定。
 if (value.magpieRoutes && typeof value.magpieRoutes === "object" && !Array.isArray(value.magpieRoutes)) {
  try {
   const routes = validateMagpieRoutes(value.magpieRoutes);
   if (Object.keys(routes).length) s.magpieRoutes = routes;
  } catch { /* 忽略无效分组绑定 */ }
 }
 // 来源偏好（逐来源停用 + 按路由绑定来源）：坏记录整体忽略，回到「主来源组、不自动补位」。
 if (value.sources && typeof value.sources === "object" && !Array.isArray(value.sources)) {
  try {
   const sources = validateSourcePrefs(value.sources, { linkedIds: new Set(LINKED_IDS), sourcesOf: linkedSourcesOf });
   if (Object.keys(sources.disabled).length || Object.keys(sources.bindings).length) s.sources = sources;
  } catch { /* 忽略无效来源偏好 */ }
 }
 return s;
}
// 展示名和路由归属不改变自定义实例的取数参数。保存失效和在途校验使用同一投影。
function instanceQueryFields(instance) {
 if (!instance) return null;
 const { label, routeIds, ...query } = instance;
 return query;
}
function activeNewApiRoutes(visibility) {
 return visibility.manualMatching ? visibility.providerMappings?.newapi ?? [] : [];
}
// 按请求目标判断变更，避免保存 A 的凭据让并行中的 B 和 C 无故报错。
function querySettingsHash(settings, id) {
 if (!IDS.includes(id)) {
  const inst = settings.instances?.find(item => item.id === id);
  return hash([instanceQueryFields(inst), settings.instanceSecrets?.[id]]);
 }
 const visibility = settings.visibility;
 const options = id === "zai-coding-cn" ? settings.zai
  : id === "xiaomi-token-plan-cn" ? settings.xiaomi
  : id === "litellm" ? settings.litellm
  : id === NEWAPI_ID ? [settings.newapi, activeNewApiRoutes(visibility)]
  : PROVIDERS[id].credentialKind === "volc" ? settings.volc : null;
 return hash([providerEnabled(settings, id), visibility.hideWithoutApi, settings.keyModes[id], settings.keys[id], settings.keyRefs[id], options]);
}
function publicSettings(s, now = Date.now(), ingestSources = []) {
 return {
  revision: hash(s),
  zai: { ...s.zai },
  volc: { hasAccessKeyId: !!s.volc.accessKeyId?.trim(), hasSecretAccessKey: !!s.volc.secretAccessKey?.trim() },
  litellm: { baseUrl: s.litellm.baseUrl },
  newapi: { baseUrl: s.newapi.baseUrl },
  xiaomi: { hasCookie: !!s.xiaomi.cookie.trim(), loginAt: isoStamp(s.xiaomi.loginAt), expiresAt: isoStamp(s.xiaomi.expiresAt), autoRenew: !!s.xiaomi.renewal && !(s.xiaomi.renewal.expiresAt && s.xiaomi.renewal.expiresAt <= now), renewExpiresAt: isoStamp(s.xiaomi.renewal?.expiresAt) },
  hasKeys: Object.fromEntries(IDS.map(id => [id, !!s.keys[id]?.trim()])),
  keyRefs: Object.fromEntries(IDS.map(id => [id, [...(s.keyRefs[id] ?? [])]])),
  keyModes: { ...s.keyModes },
  visibility: { manualMatching: s.visibility.manualMatching, providerMappings: structuredClone(s.visibility.providerMappings), hideWithoutApi: s.visibility.hideWithoutApi, antigravity: s.visibility.antigravity, ark: s.visibility.ark, arkTeam: s.visibility.arkTeam, linked: { ...s.visibility.linked }, providers: { ...s.visibility.providers }, pillStyle: s.visibility.pillStyle === "immersive" ? "immersive" : "classic" },
  instances: (s.instances ?? []).map(inst => publicInstanceView(inst, Boolean(s.instanceSecrets?.[inst.id]))),
  displayProfiles: structuredClone(s.displayProfiles ?? {}),
  routeBindings: structuredClone(s.routeBindings ?? {}),
  magpieRoutes: structuredClone(s.magpieRoutes ?? {}),
   ingest: { accepting: s.ingest?.accepting !== false, hidden: [...(s.ingest?.hidden ?? [])], sources: ingestSources },
  sources: {
   disabled: structuredClone(s.sources?.disabled ?? {}),
   bindings: structuredClone(s.sources?.bindings ?? {}),
   // 每个联动项**当前可用**的来源，供设置页直接渲染开关（不在 Client 里复制一份推导规则）。
   available: Object.fromEntries(LINKED_IDS.map(id => [id, linkedSourceKeys(LINKED_PROVIDERS[id], { id, localChannels: LOCAL_CHANNELS })])),
   labels: { ...SOURCE_LABELS }
  },
  catalog: buildPlatformCatalog(s)
 };
}
function invalid(message) { return new RemoteError("subusage/invalid-request", message, { retryable: false, retainPrevious: false }); }
// Magpie 自定义分组：DSH 模型 id 的 `前缀/` 段 → Magpie 卡的 providerGroup（小写）。
// 键用「模型前缀」而不是路由 id：药丸归组按 modelId 前缀比较，与自定义 provider 分组对齐。
function validateMagpieRoutes(raw) {
 if (raw === undefined || raw === null) return {};
 if (typeof raw !== "object" || Array.isArray(raw)) throw new Error("magpieRoutes 必须是「前缀 → 分组」键值对象");
 const entries = Object.entries(raw);
 if (entries.length > 64) throw new Error("magpieRoutes 最多支持 64 条分组绑定");
 const out = {};
 for (const [rawPrefix, rawGroup] of entries) {
  const prefix = String(rawPrefix ?? "").trim().toLowerCase();
  const group = String(rawGroup ?? "").trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(prefix)) throw new Error(`模型前缀「${String(rawPrefix).slice(0, 32)}」格式无效`);
  if (!group || group.length > 128 || /[\s\r\n]/.test(group)) throw new Error(`Magpie 分组名「${String(rawGroup).slice(0, 32)}」格式无效`);
  out[prefix] = group;
 }
 return out;
}
function linkedEnabled(settings, id) {
 // Antigravity 的既有独立开关是权威（历史兼容），其余联动项走逐项 linked 表；缺省全开。
 if (id === ANTIGRAVITY_ID) return settings?.visibility?.antigravity !== false;
 return settings?.visibility?.linked?.[id] !== false;
}
function parseUpdate(update) {
 if (!update || typeof update !== "object" || !["keep", "replace", "clear"].includes(update.action)) throw invalid("Invalid secret update");
 if (update.action === "replace" && (typeof update.value !== "string" || !update.value.trim())) throw invalid("Replacement must be a nonempty string");
 return { action: update.action, ...(update.action === "replace" ? { value: update.value.trim() } : {}) };
}
function parseSettings(value) {
 if (value?.visibility !== undefined) {
  const v = value.visibility;
  if (!v || typeof v !== "object" || Array.isArray(v) || Object.keys(value).some(k => !["visibility", "expectedRevision"].includes(k)) || typeof value.expectedRevision !== "string" || !value.expectedRevision) throw invalid("Invalid visibility patch");
  if (Object.keys(v).some(k => !["providers", "hideWithoutApi", "antigravity", "ark", "arkTeam", "linked", "manualMatching", "providerMappings", "pillStyle"].includes(k)) || !Object.keys(v).length) throw invalid("Invalid visibility fields");
  const visibility = {};
  if (v.manualMatching !== undefined) { if (typeof v.manualMatching !== "boolean") throw invalid("Invalid manual matching switch"); visibility.manualMatching = v.manualMatching; }
  if (v.providerMappings !== undefined) { if (!validProviderMappings(v.providerMappings)) throw invalid("Invalid provider mappings"); visibility.providerMappings = structuredClone(v.providerMappings); }
  if (v.hideWithoutApi !== undefined) { if (typeof v.hideWithoutApi !== "boolean") throw invalid("Invalid auto-hide switch"); visibility.hideWithoutApi = v.hideWithoutApi; }
 if (v.pillStyle !== undefined) { if (!["classic", "immersive"].includes(v.pillStyle)) throw invalid("Invalid pill style"); visibility.pillStyle = v.pillStyle; }
  if (v.antigravity !== undefined) { if (typeof v.antigravity !== "boolean") throw invalid("Invalid Antigravity switch"); visibility.antigravity = v.antigravity; }
  // Ark 个人版 / Team 独立组开关。
  if (v.ark !== undefined) { if (typeof v.ark !== "boolean") throw invalid("Invalid Ark group switch"); visibility.ark = v.ark; }
  if (v.arkTeam !== undefined) { if (typeof v.arkTeam !== "boolean") throw invalid("Invalid Ark Team switch"); visibility.arkTeam = v.arkTeam; }
  // 联动逐项开关：OFM 渠道、独立插件路由与 Magpie 各一条；键必须是已登记的联动 id。
  if (v.linked !== undefined) {
   if (!v.linked || typeof v.linked !== "object" || Array.isArray(v.linked) || !Object.keys(v.linked).length || Object.entries(v.linked).some(([id, enabled]) => !LINKED_IDS.includes(id) || typeof enabled !== "boolean")) throw invalid("Invalid linked switches");
   visibility.linked = { ...v.linked };
  }
  if (v.providers !== undefined) {
   if (!v.providers || typeof v.providers !== "object" || Array.isArray(v.providers) || !Object.keys(v.providers).length || Object.entries(v.providers).some(([id, enabled]) => !IDS.includes(id) || typeof enabled !== "boolean")) throw invalid("Invalid provider switches");
   visibility.providers = { ...v.providers };
  }
  return { expectedRevision: value.expectedRevision, visibility };
 }
 // 平台扩展补丁：自定义连接实例（ConnectionInstance）、移除实例、展示配置（DisplayProfile）、路由绑定（RouteBinding）
 if (value?.instance !== undefined) {
  if (Object.keys(value).some(k => !["instance", "secretUpdate", "displayProfile", "routeBindings", "expectedRevision"].includes(k))) throw invalid("Invalid instance patch");
  if (value.expectedRevision !== undefined && (typeof value.expectedRevision !== "string" || !value.expectedRevision)) throw invalid("Invalid revision");
  let instance;
  try {
   instance = validateConnectionInstance(value.instance, new Set([...IDS, ...LINKED_IDS]));
  } catch (err) {
   throw invalid(err?.message || "Invalid connection instance");
  }
  const out = { ...(value.expectedRevision ? { expectedRevision: value.expectedRevision } : {}), instance };
  if (value.secretUpdate !== undefined) {
   const rawSec = value.secretUpdate && typeof value.secretUpdate === "object" && value.secretUpdate.action === undefined && "secret" in value.secretUpdate
    ? (typeof value.secretUpdate.secret === "string" && value.secretUpdate.secret.trim()
       ? { action: "replace", value: value.secretUpdate.secret.trim() }
       : { action: "clear" })
    : value.secretUpdate;
   out.secretUpdate = parseUpdate(rawSec);
   if (out.secretUpdate.action === "replace" && /[\x00-\x1f\x7f]/.test(out.secretUpdate.value)) throw invalid("Invalid instance secret");
   if (out.secretUpdate.action === "replace" && value.instance?.credentialMode === undefined && value.instance?.credentialProfile?.credentialMode === undefined) {
    out.instance.credentialMode = "manual";
   }
  }
  const rawInlineProfile = Object.hasOwn(value.displayProfile ?? {}, "profile") ? value.displayProfile.profile : value.instance?.displayProfile;
  if (rawInlineProfile !== undefined) {
   try {
    const profile = rawInlineProfile === null ? null : validateDisplayProfile(rawInlineProfile);
    out.displayProfile = { targetId: instance.id, profile };
   } catch (err) {
    throw invalid(err?.message || "Invalid DisplayProfile");
   }
  }
  if (value.routeBindings !== undefined) {
   try {
    out.routeBindings = validateRouteBindings(value.routeBindings);
   } catch (err) {
    throw invalid(err?.message || "Invalid routeBindings");
   }
  }
  return out;
 }
 if (value?.removeInstanceId !== undefined) {
  if (Object.keys(value).some(k => !["removeInstanceId", "expectedRevision"].includes(k)) || typeof value.removeInstanceId !== "string" || !value.removeInstanceId.trim()) throw invalid("Invalid removeInstanceId patch");
  if (value.expectedRevision !== undefined && (typeof value.expectedRevision !== "string" || !value.expectedRevision)) throw invalid("Invalid revision");
  return { ...(value.expectedRevision ? { expectedRevision: value.expectedRevision } : {}), removeInstanceId: value.removeInstanceId.trim() };
 }
 if (value?.displayProfile !== undefined) {
  if (Object.keys(value).some(k => !["displayProfile", "expectedRevision"].includes(k)) || !value.displayProfile || typeof value.displayProfile !== "object" || Array.isArray(value.displayProfile)) throw invalid("Invalid displayProfile patch");
  if (value.expectedRevision !== undefined && (typeof value.expectedRevision !== "string" || !value.expectedRevision)) throw invalid("Invalid revision");
  const targetId = typeof value.displayProfile.targetId === "string" ? value.displayProfile.targetId.trim() : "";
  if (!targetId) throw invalid("displayProfile.targetId is required");
  let profile = null;
  if (value.displayProfile.profile !== null && value.displayProfile.profile !== undefined) {
   try {
    profile = validateDisplayProfile(value.displayProfile.profile);
   } catch (err) {
    throw invalid(err?.message || "Invalid DisplayProfile");
   }
  }
  return { ...(value.expectedRevision ? { expectedRevision: value.expectedRevision } : {}), displayProfile: { targetId, profile } };
 }
 if (value?.routeBindings !== undefined) {
  if (Object.keys(value).some(k => !["routeBindings", "expectedRevision"].includes(k))) throw invalid("Invalid routeBindings patch");
  if (value.expectedRevision !== undefined && (typeof value.expectedRevision !== "string" || !value.expectedRevision)) throw invalid("Invalid revision");
  let routeBindings;
  try {
   routeBindings = validateRouteBindings(value.routeBindings);
  } catch (err) {
   throw invalid(err?.message || "Invalid routeBindings");
  }
  return { ...(value.expectedRevision ? { expectedRevision: value.expectedRevision } : {}), routeBindings };
 }
 if (value?.magpieRoutes !== undefined) {
  if (Object.keys(value).some(k => !["magpieRoutes", "expectedRevision"].includes(k))) throw invalid("Invalid magpieRoutes patch");
  if (value.expectedRevision !== undefined && (typeof value.expectedRevision !== "string" || !value.expectedRevision)) throw invalid("Invalid revision");
  let magpieRoutes;
  try {
   magpieRoutes = validateMagpieRoutes(value.magpieRoutes);
  } catch (err) {
   throw invalid(err?.message || "Invalid magpieRoutes");
  }
  return { ...(value.expectedRevision ? { expectedRevision: value.expectedRevision } : {}), magpieRoutes };
 }
 // 来源偏好：逐来源停用 + 按路由绑定来源。整体替换（不做逐键合并），删一个来源就是把它从列表里去掉。
 if (value.ingest !== undefined) {
   if (Object.keys(value).some(k => !["ingest", "expectedRevision"].includes(k))) throw invalid("Invalid ingest patch");
   if (value.expectedRevision !== undefined && (typeof value.expectedRevision !== "string" || !value.expectedRevision)) throw invalid("Invalid revision");
    const ing = value.ingest;
    if (!ing || typeof ing !== "object" || Array.isArray(ing) || !Object.keys(ing).length || Object.keys(ing).some(key => !["hidden", "accepting"].includes(key))) throw invalid("Invalid ingest patch");
    if (Object.hasOwn(ing, "accepting") && typeof ing.accepting !== "boolean") throw invalid("Invalid ingest acceptance setting");
    if (Object.hasOwn(ing, "hidden") && (!Array.isArray(ing.hidden) || ing.hidden.some(id => !isValidIngestSource(id)))) throw invalid("Invalid hidden ingest sources");
    return { ...(value.expectedRevision ? { expectedRevision: value.expectedRevision } : {}), ingest: { ...(Object.hasOwn(ing, "accepting") ? { accepting: ing.accepting } : {}), ...(Array.isArray(ing.hidden) ? { hidden: [...new Set(ing.hidden)] } : {}) } };
 }
 if (value?.sources !== undefined) {
  if (Object.keys(value).some(k => !["sources", "expectedRevision"].includes(k))) throw invalid("Invalid sources patch");
  if (value.expectedRevision !== undefined && (typeof value.expectedRevision !== "string" || !value.expectedRevision)) throw invalid("Invalid revision");
  let sources;
  try {
   sources = validateSourcePrefs(value.sources, { linkedIds: new Set(LINKED_IDS), sourcesOf: linkedSourcesOf });
  } catch (err) {
   throw invalid(err?.message || "Invalid sources");
  }
  return { ...(value.expectedRevision ? { expectedRevision: value.expectedRevision } : {}), sources };
 }
 // 这里只校验形状：未知 provider（新版 Client + 还没重启的旧 Host）交给 persist 给可读错误，
 // 否则用户只会看到网关的 "boundary validation" 通用报错，无从判断该重启还是该改配置。
 if (!value || typeof value !== "object" || typeof value.providerId !== "string" || !value.providerId) throw invalid("Invalid provider patch");
 const out = { providerId: value.providerId };
 if (value.expectedRevision !== undefined) { if (typeof value.expectedRevision !== "string") throw invalid("Invalid revision"); out.expectedRevision = value.expectedRevision; }
 if (value.keyMode !== undefined) { if (!["inherit", "manual"].includes(value.keyMode)) throw invalid("Invalid key mode"); out.keyMode = value.keyMode; }
 // 自定义监控的凭据引用名：只允许环境变量名形态（不含秘密值），最多 KEY_REFS_LIMIT 条。
 if (value.keyRefs !== undefined) {
  if (!Array.isArray(value.keyRefs) || value.keyRefs.length > KEY_REFS_LIMIT || value.keyRefs.some(ref => typeof ref !== "string" || ref.length > 128 || !isCredentialRefName(ref))) throw invalid("Invalid key refs");
  out.keyRefs = [...new Set(value.keyRefs)];
 }
 for (const field of ["keyUpdate", "cookieUpdate"]) if (value[field] !== undefined) out[field] = parseUpdate(value[field]);
 // 火山方舟的凭据是 AK/SK 配对，只能走 volc 补丁；单值 keyUpdate 会让 AK 与 SK 失去配对来源。
 if (PROVIDERS[value.providerId]?.credentialKind === "volc" && (value.keyUpdate !== undefined || value.cookieUpdate !== undefined)) throw invalid("Volcengine credentials use the volc patch");
 if (PROVIDERS[value.providerId]?.managedByPlugin && (out.keyMode !== undefined || out.keyUpdate !== undefined || out.cookieUpdate !== undefined)) throw invalid("Credentials are managed by the provider plugin");
 // managed / 火山的凭据来源由所属插件或 AK/SK 配对决定，额外引用名不会生效，直接拒绝免误导。
 if (out.keyRefs !== undefined && (PROVIDERS[value.providerId]?.managedByPlugin || PROVIDERS[value.providerId]?.credentialKind === "volc")) throw invalid("Key refs are managed by the provider plugin");
 if (out.keyUpdate?.action === "replace" && /[\x00-\x1f\x7f]/.test(value.keyUpdate.value)) throw invalid("Invalid API key");
 if (out.cookieUpdate && out.providerId !== "xiaomi-token-plan-cn") throw invalid("Cookie patch is MiMo-only");
 if (out.cookieUpdate?.action === "replace") {
  const cookie = out.cookieUpdate.value;
  if (/[\x00-\x1f\x7f]/.test(value.cookieUpdate.value)) throw invalid("Invalid Cookie");
  const names = new Map();
  for (const item of cookie.split(";")) {
   const match = item.trim().match(/^([!#$%&'*+.^_`|~0-9A-Za-z-]+)=(\"[\x21\x23-\x2b\x2d-\x3a\x3c-\x5b\x5d-\x7e]*\"|[\x21\x23-\x2b\x2d-\x3a\x3c-\x5b\x5d-\x7e]*)$/);
   if (!match || names.has(match[1])) throw invalid("Invalid Cookie");
   names.set(match[1], match[2].replace(/^\"|\"$/g, ""));
  }
  if (!names.get("api-platform_serviceToken") || !names.get("userId")) throw invalid("Cookie is missing required names");
 }
 if (value.zai !== undefined) {
  if (out.providerId !== "zai-coding-cn" || !value.zai || ![1, 2].includes(value.zai.type) || typeof value.zai.organization !== "string" || typeof value.zai.project !== "string") throw invalid("Invalid Z.ai patch");
  out.zai = { type: value.zai.type, organization: value.zai.organization.trim(), project: value.zai.project.trim() };
 }
 if (value.litellm !== undefined) {
  // 端点地址不是秘密，可以原样回显；这里只做形状校验，真正的合法性在请求前用 URL 解析把关。
  if (out.providerId !== "litellm" || !value.litellm || typeof value.litellm !== "object" || Array.isArray(value.litellm) || typeof value.litellm.baseUrl !== "string" || Object.keys(value.litellm).some(key => key !== "baseUrl")) throw invalid("Invalid LiteLLM patch");
  if (/[\x00-\x1f\x7f]/.test(value.litellm.baseUrl)) throw invalid("Invalid LiteLLM base URL");
  out.litellm = { baseUrl: value.litellm.baseUrl.trim() };
 }
 if (value.newapi !== undefined) {
  // 自建站点根与 LiteLLM 同口径：公开设置，只做形状校验，合法性由 newapiRoot 在请求前把关。
  if (out.providerId !== "newapi" || !value.newapi || typeof value.newapi !== "object" || Array.isArray(value.newapi) || typeof value.newapi.baseUrl !== "string" || Object.keys(value.newapi).some(key => key !== "baseUrl")) throw invalid("Invalid New API patch");
  if (/[\x00-\x1f\x7f]/.test(value.newapi.baseUrl)) throw invalid("Invalid New API base URL");
  out.newapi = { baseUrl: value.newapi.baseUrl.trim() };
 }
 if (value.volc !== undefined) {
  const volc = value.volc;
  if (PROVIDERS[out.providerId]?.credentialKind !== "volc" || !volc || typeof volc !== "object" || Array.isArray(volc) || !Object.keys(volc).length || Object.keys(volc).some(key => !["accessKeyId", "secretAccessKey"].includes(key))) throw invalid("Invalid Volcengine patch");
  // 每个字段各自 keep/replace/clear：SK 不回显，空串不能当清空，否则只改 AK 会把已存的 SK 一起抹掉。
  for (const [field, target] of [["accessKeyId", "accessKeyUpdate"], ["secretAccessKey", "secretKeyUpdate"]]) {
   if (volc[field] === undefined) continue;
   out[target] = parseUpdate(volc[field]);
   if (out[target].action === "replace" && /[\x00-\x1f\x7f]/.test(volc[field].value)) throw invalid("Invalid Volcengine credential");
  }
 }
  // Typert 网关入站时会先用本 codec parse 一次，service.persist 落盘前还会再 parse 一次。
  // 上面对 value.volc 的展开（volc → accessKeyUpdate/secretKeyUpdate）在第一次 parse 后已改名，
  // 第二次 parse 看不到 volc 字段；这里必须认得展开后的内部形状，否则真实 RPC 下手动 AK/SK 会被
  // 静默丢弃（隔离测试直调 service.save 只 parse 一次，覆盖不到这条双 parse 链路）。
  // 仅火山 provider 接受这两个字段：stored.volc 是四条 Ark 路由共享的全局凭据，不能让别的 provider 借道写入。
  if (value.accessKeyUpdate !== undefined || value.secretKeyUpdate !== undefined) {
   if (PROVIDERS[out.providerId]?.credentialKind !== "volc") throw invalid("Volcengine credential updates require a Volcengine provider");
   for (const field of ["accessKeyUpdate", "secretKeyUpdate"]) {
    if (value[field] === undefined) continue;
    out[field] = parseUpdate(value[field]);
    if (out[field].action === "replace" && /[\x00-\x1f\x7f]/.test(value[field].value)) throw invalid("Invalid Volcengine credential");
   }
  }
 return out;
}
function parseQuery(value) {
 // request 在 wire 层可选（read 描述符声明 acceptsUndefined）：缺参/undefined/null
 // = 全量默认账户查询，兼容旧 client bundle 的无参 read。
 if (value === undefined || value === null) return { providerIds: [...IDS], unknown: [], force: false, cachedOnly: false, commandCodeAccount: "", defaultQuery: true };
 // 未知 id **过滤而不是整体拒绝**：provider 清单随版本演进，而 Host 需要重启、Client 刷新即生效，
 // 这个版本窗口期里客户端必然带着本 Host 还不认识的 id 过来。整体拒绝会让用户一片空白；
 // 过滤掉未知项并单独回一条可读原因（见 refresh），既保住其它提供商，也说清了为什么。
 if (!value || !Array.isArray(value.providerIds) || typeof value.force !== "boolean") throw invalid("Invalid refresh request");
 // commandCodeAccount 是可选的显示账户选择：空串/缺省 = 默认账户（顶层 Key）；
 // 额外账户 id 即其凭据引用名（apiKeyEnv），由 identity 按引用解析。
 if (value.commandCodeAccount !== undefined && typeof value.commandCodeAccount !== "string") throw invalid("Invalid account selection");
 // Gateway codecs pre-parse requests: custom instance IDs arrive in `unknown`.
 // Merge them here so a second parse (service.refresh) remains idempotent.
 const requested = [...new Set([
  ...value.providerIds,
  ...(Array.isArray(value.unknown) ? value.unknown : []),
 ])].filter(id => typeof id === "string");
 // cachedOnly = 只读暂存（首屏显示用），绝不触发上游；不做上游拉取的那个入口。
 if (value.cachedOnly !== undefined && typeof value.cachedOnly !== "boolean") throw invalid("Invalid cachedOnly flag");
 // 被动接入的源（ingest:<source>）也算合法 id：它们不在 IDS 里，但确实有数据可展示。
 const known = id => IDS.includes(id) || isIngestId(id);
 return { providerIds: requested.filter(known), unknown: requested.filter(id => !known(id)), force: value.force, cachedOnly: value.cachedOnly === true, commandCodeAccount: typeof value.commandCodeAccount === "string" ? value.commandCodeAccount.trim() : "" };
}
function failure(code, message, retryable = false, retryAfterMs) {
 return new RemoteError(code, message, { retryable, retainPrevious: retryable, ...(retryAfterMs !== undefined ? { retryAfterMs } : {}) });
}
// provider 归一化共用 API（lib/providers/shared.js）：各 provider 模块经这份 API 与宿主通信，不直引核心包。
const windowApi = createWindowApi({ failure, linkedProviders: LINKED_PROVIDERS });
// 与 fetchJson 的 AbortSignal.timeout 同语义的 promise 超时门；ms 非正数视为不限时。
// race 结束即清 timer：未触发的 setTimeout 否则会把测试进程挂到超时才退出；先 settle 的
// 原始 promise 之后才 reject 时，handler 已由 race 注册，不会变成 unhandledRejection。
function withTimeout(promise, ms, makeError) {
 if (!Number.isFinite(ms) || ms <= 0) return promise;
 let timer;
 const work = Promise.resolve(promise);
 work.catch(() => {});
 const gate = new Promise((_, reject) => { timer = setTimeout(() => reject(makeError()), ms); });
 return Promise.race([work, gate]).finally(() => { clearTimeout(timer); });
}
// 火山方舟把拒绝原因放在 ResponseMetadata.Error 业务信封里：401 是签名/凭据（服务端不知道你是谁），
// 403 是授权（身份已确认但不能做：IAM 权限不足、套餐未开通、欠费），两者对用户的行动项不同。
function volcFailure(action, error) {
 const detail = error.message ? ` · ${error.message}` : "";
 if (/^(AuthenticationError|SignatureDoesNotMatch|InvalidAccessKey|InvalidSecretToken|InvalidCredential|InvalidAuthorization|MissingRequestInfo|InvalidTimestamp)$/.test(error.code)) return failure("subusage/auth", `火山方舟 ${action}：凭据或签名无效（${error.code}）${detail}。额度查询要 IAM Access Key 的 AK/SK，不是推理用的方舟 API Key`);
 if (/^(AccessDenied|OperationDenied|AccountOverdueError)/.test(error.code)) return failure("subusage/auth", `火山方舟 ${action}：${error.code}${detail}。请确认该 AK/SK 有方舟读权限，且账号已订阅对应套餐`);
 if (error.code === "InvalidActionOrVersion" || error.code === "PathNotFound") return failure("subusage/response", `火山方舟 ${action}：接口不存在（${error.code}），该 Action 可能已变更`);
 if (error.code === "FlowLimitExceeded") return failure("subusage/rate-limit", `火山方舟 ${action}：触发限流`, true);
 if (/InternalError|InternalServiceError/.test(error.code)) return failure("subusage/http", `火山方舟 ${action}：服务端错误（${error.code}）`, true);
 return failure("subusage/response", `火山方舟 ${action}：${error.code}${detail}`);
}
async function fetchJson(fetcher, url, headers, lifetimeSignal, init = {}) {
 let response;
 try { response = await fetcher(url, { method: init.method ?? "GET", ...(init.body !== undefined ? { body: init.body } : {}), headers: { accept: "application/json", "user-agent": `dsh-subusage/${VERSION}`, ...headers }, signal: lifetimeSignal ? AbortSignal.any([AbortSignal.timeout(10000), lifetimeSignal]) : AbortSignal.timeout(10000), redirect: "manual" }); }
 catch { throw failure("subusage/network", "网络请求失败或超时", true); }
 // 3xx（redirect: "manual" 下的域名迁移/跳转）不是鉴权失败，与 401/403 分开映射，
 // 避免用户被误导去重登录；两个条件都加显式括号，不依赖 &&/|| 优先级。
 if ((response.status >= 300 && response.status < 400)) throw failure("subusage/response", "服务端返回了意外的重定向响应（HTTP 3xx）");
 if ((response.status === 401 || response.status === 403)) throw failure("subusage/auth", "登录或凭据已失效");
 if (!response.ok && !(init.notSubscribed404 === true && response.status === 404)) {
  const retry = response.status === 408 || response.status === 429 || response.status >= 500;
  const raw = response.headers?.get?.("retry-after");
  const retryAfterMs = raw ? (/^\d+(\.\d+)?$/.test(raw) ? Number(raw) * 1000 : Math.max(0, Date.parse(raw) - Date.now())) : undefined;
  throw failure(response.status === 429 ? "subusage/rate-limit" : "subusage/http", `HTTP ${response.status}`, retry, Number.isFinite(retryAfterMs) ? retryAfterMs : undefined);
 }
 if (Number(response.headers?.get?.("content-length")) > MAX_BYTES) throw failure("subusage/response", "响应超过 1MiB");
 let text = "";
 try {
  if (response.body?.getReader) {
   const reader = response.body.getReader(); const decoder = new TextDecoder(); let size = 0;
   try { for (;;) { const { done, value } = await reader.read(); if (done) break; size += value.byteLength; if (size > MAX_BYTES) { await reader.cancel(); throw failure("subusage/response", "响应超过 1MiB"); } text += decoder.decode(value, { stream: true }); } text += decoder.decode(); } finally { reader.releaseLock(); }
  } else { text = await response.text(); if (Buffer.byteLength(text) > MAX_BYTES) throw failure("subusage/response", "响应超过 1MiB"); }
 } catch (e) { if (e instanceof RemoteError) throw e; throw failure("subusage/network", "读取响应失败", true); }
 let body;
 try { body = JSON.parse(text); } catch { throw failure("subusage/response", "响应不是合法 JSON"); }
 if (response.status === 404 && init.notSubscribed404 === true && !/^(NotFound\.BillingType|OperationDenied\.NotSubscribed)$/.test(body?.ResponseMetadata?.Error?.Code ?? "")) throw failure("subusage/http", "HTTP 404");
  if ([401, 403, "401", "403"].includes(body?.code)) throw failure("subusage/auth", "登录或凭据已失效");
 return body;
}
function grokCreditsFallbackable(error) {
	if (!(error instanceof RemoteError)) return false;
	if (error.code === "subusage/network" || error.code === "subusage/rate-limit") return true;
	return error.code === "subusage/http" && error.details?.retryable === true;
}
async function fetchBytes(fetcher, url, headers, lifetimeSignal, init = {}) {
	let response;
	try { response = await fetcher(url, { method: init.method ?? "GET", ...(init.body !== undefined ? { body: init.body } : {}), headers: { "user-agent": `dsh-subusage/${VERSION}`, ...headers }, signal: lifetimeSignal ? AbortSignal.any([AbortSignal.timeout(init.timeoutMs ?? 10000), lifetimeSignal]) : AbortSignal.timeout(init.timeoutMs ?? 10000), redirect: "manual" }); }
	catch { throw failure("subusage/network", "网络请求失败或超时", true); }
	if ((response.status >= 300 && response.status < 400)) throw failure("subusage/response", "服务端返回了意外的重定向响应（HTTP 3xx）");
	if ((response.status === 401 || response.status === 403)) throw failure("subusage/auth", "登录或凭据已失效");
	if (!response.ok) {
		const retry = response.status === 408 || response.status === 429 || response.status >= 500;
		throw failure(response.status === 429 ? "subusage/rate-limit" : "subusage/http", `HTTP ${response.status}`, retry);
	}
	const grpcStatus = response.headers?.get?.("grpc-status");
	if (grpcStatus && grpcStatus !== "0") throw failure("subusage/http", `gRPC ${grpcStatus}`, true);
	if (Number(response.headers?.get?.("content-length")) > MAX_BYTES) throw failure("subusage/response", "响应超过 1MiB");
	let bytes;
	try {
		if (typeof response.arrayBuffer === "function") bytes = Buffer.from(await response.arrayBuffer());
		else throw failure("subusage/response", "响应不是二进制帧");
	} catch (e) { if (e instanceof RemoteError) throw e; throw failure("subusage/network", "读取响应失败", true); }
	if (bytes.length > MAX_BYTES) throw failure("subusage/response", "响应超过 1MiB");
	return bytes;
}
async function fetchGrokCreditsGrpc(fetcher, grokHeaders, lifetimeSignal, now = Date.now, timeoutMs = 10000) {
	const bytes = await fetchBytes(fetcher, GROK_GRPC_CREDITS_URL, {
		...grokHeaders,
		accept: "application/grpc-web+proto",
		"content-type": "application/grpc-web+proto",
		"x-grpc-web": "1",
		origin: "https://grok.com",
		referer: "https://grok.com/?_s=usage"
	}, lifetimeSignal, { method: "POST", body: GROK_GRPC_EMPTY_FRAME, timeoutMs });
	const billing = parseGrokCreditsGrpcWeb(bytes, now());
	if (!billing) throw failure("subusage/response", "Invalid Grok subscription billing response");
	return billing;
}
function numeric(v) { return typeof v === "number" && Number.isFinite(v) && v >= 0; }
function windowRow(kind, raw, resetsAt, status, detail) {
 if (!numeric(raw)) throw failure("subusage/response", "用量百分比缺失或无效");
 const percent = raw < 100 ? Math.min(99.9, Math.round(raw * 10) / 10) : Math.round(raw * 10) / 10;
 return { kind, percent, status: status === "rate-limited" || raw >= 100 ? "rate-limited" : "ok", ...(typeof resetsAt === "string" && Number.isFinite(Date.parse(resetsAt)) ? { resetsAt: new Date(resetsAt).toISOString() } : {}), ...(detail ? { detail } : {}) };
}
const RANK = { month: 0, sub: 0, period: 0, week: 1, "7d": 1, day: 2, "5h": 2, rolling: 2 };
/**
 * 按窗口秒数归一到插件统一的窗口档位；无法判断大小时退回通用 `period`，
 * 不从套餐名或百分比反推档位。APIGOTO 的 `window_sec` 与 OpenDesign 的
 * `durationSeconds` 共用这一套口径。
 */
function windowKindFromSeconds(seconds) {
	if (seconds <= 6 * 3600) return "5h";
	if (seconds <= 36 * 3600) return "day";
	if (seconds <= 8 * 86400) return "week";
	if (seconds <= 32 * 86400) return "month";
	return "period";
}
// 连坐与「窗口 + 附加行」口径只在 shared.js 定义（单一事实源）：宿主与 provider 模块共用一份，
// 不再在这里复制。
/**
 * 「窗口 + 附加行」型 provider 的统一返回结构：windows 统一过级联，extras 保持调用方
 * 顺序，coverage 缺省 complete。字段名与默认值只在这里定义一处。
 */
function windowExtrasResult({ windows = [], extras = [], coverage = "complete", quotas } = {}) {
 return { windows: windowApi.cascadeRateLimited(windows), extras, coverage, ...(Array.isArray(quotas) ? { quotas } : {}) };
}
/**
 * Z.ai / 智谱的「账户余额」端点（控制台财务中心那个池，与 Coding Plan 套餐额度无关）。
 *
 * 这是**未文档化**接口：同一份 path 在多个项目里被现实使用（issue #8 用真实 Key 实测 200；
 * magpie 也用它读按量付费 Key 的余额，并明确记录「the account report is undocumented and may
 * change」）。所以这里按「可以随时变」处理：读不到就静默不给余额，绝不影响套餐窗口的展示。
 *
 * 两个域名都有人用：`open.bigmodel.cn`（issue #8 实测）与 `www.bigmodel.cn`（控制台站）。
 * 先试 open，认证之外的失败再试 www —— 只多一次请求，换掉「换个域名就整个读不到」。
 * 鉴权同一把 Key 的 `Bearer`（部分实现也接受裸 Key，这里不试裸 Key：多一种猜测就多一条路径）。
 * 国际站 `api.z.ai` 有同名 path，但响应结构与币种没有真实 Key 验证过，**不接入**。
 */
const ZAI_BALANCE_HOSTS = ["https://open.bigmodel.cn", "https://www.bigmodel.cn"];
const ZAI_BALANCE_PATH = "/api/biz/account/query-customer-account-report";
/** 余额是可选增强：给它一个远低于主取数预算的上限，慢或挂住都不该拖住套餐窗口。 */
const ZAI_BALANCE_TIMEOUT_MS = 4000;
/**
 * 走数据源通道取一路：有 channel 就用它（成功落暂存、失败用上次成功顶上并标 stale）；
 * 没有 channel（登录验证等路径）直接打上游。认证失败立即抛出，其他错误保留到合并时判断。
 */
async function quotaSource(sources, name, fetchOne) {
 try { return sources ? await sources.get(name, fetchOne) : { body: await fetchOne(), stale: false }; }
 catch (error) {
  // 认证失败不回落、直接上抛；其余失败连错误一起带回去，交给上层决定「是部分可读还是整条失败」。
  if (error?.code === "subusage/auth") throw error;
  return { body: undefined, stale: false, error };
 }
}
// 暂存可补充单路缺口，但不能把一次全失败计作成功。优先保留最长的上游退避。
function requireFreshQuota(...rows) {
 const fresh = rows.filter(row => row.body != null && !row.stale);
 if (fresh.some(row => row.hasReading !== false)) return fresh.length === rows.length ? "complete" : "partial";
 const errors = rows.map(row => row.error).filter(Boolean);
 const retryable = errors.filter(error => error.details?.retryable)
  .sort((a, b) => (b.details.retryAfterMs ?? 0) - (a.details.retryAfterMs ?? 0));
 throw retryable[0] ?? errors[0] ?? failure("subusage/response", "没有可读的额度响应");
}
/**
 * 读 Z.ai 账户余额：两个域名依次试，每次都有独立的小超时。
 * 这个端点是可选的（没有它也能展示套餐窗口），所以域名之间的失败互相顶替，只有全试完才抛出。
 */
async function fetchZaiBalance(get, headers, validate) {
 let lastError;
 for (const host of ZAI_BALANCE_HOSTS) {
  try {
   const body = await withTimeout(get(`${host}${ZAI_BALANCE_PATH}`, headers), ZAI_BALANCE_TIMEOUT_MS,
    () => failure("subusage/network", "Z.ai 账户余额读取超时", true));
   if (validate && !validate(body)) throw failure("subusage/response", "Z.ai 账户余额响应不可读");
   return body;
  } catch (error) {
   // 认证失败意味着 Key 本身不可用，换域名没有意义。
   if (error?.code === "subusage/auth") throw error;
   if (!validate || error?.details?.retryable || !lastError?.details?.retryable) lastError = error;
  }
 }
 throw lastError ?? failure("subusage/network", "Z.ai 账户余额读取失败", true);
}
export function normalizeKimi(body, api = windowApi) { return subscriptions.normalizeKimi(body, api) }
export function normalizeZai(body, api = windowApi, extras = {}) { return subscriptions.normalizeZai(body, api, extras) }
export { zaiBalanceExtras } from "./providers/subscriptions.js";
export function normalizeMimo(balBody, detailBody, usageBody, api = windowApi) { return subscriptions.normalizeMimo(balBody, detailBody, usageBody, api) }
export function normalizeOpencodeGo(body, api = windowApi) { return subscriptions.normalizeOpencodeGo(body, api) }
export function normalizeSynthetic(body, api = windowApi) { return subscriptions.normalizeSynthetic(body, api) }
export function normalizeNanoGpt(body, balanceBody, api = windowApi) { return subscriptions.normalizeNanoGpt(body, balanceBody, api) }
export function normalizeMinimax(body, api = windowApi) { return subscriptions.normalizeMinimax(body, api) }
export function normalizeCommandCode(body, subscriptionBody, api = windowApi) { return subscriptions.normalizeCommandCode(body, subscriptionBody, api) }
export function normalizeSuperGrok(body, settingsBody, api = windowApi) { return subscriptions.normalizeSuperGrok(body, settingsBody, api) }
export function normalizeCopilotUsage(body, api = windowApi) { return session.normalizeCopilotUsage(body, api) }
export function normalizeDevin(body, now = Date.now(), api = windowApi) { return session.normalizeDevin(body, now, api) }
export function normalizeOpenDesign(body, summary, api = windowApi) { return session.normalizeOpenDesign(body, summary, api) }
export function openDesignBilling(summary, api = windowApi) { return session.openDesignBilling(summary, api) }
export function normalizeAntigravity(snapshot, api = windowApi) { return session.normalizeAntigravity(snapshot, api) }
export function normalizeAntigravityAuthView(view, api = windowApi) { return session.normalizeAntigravityAuthView(view, api) }
export function normalizeTrae(snapshot, providerId = "trae", now = Date.now(), api = windowApi) { return session.normalizeTrae(snapshot, providerId, now, api) }
export function normalizeLitellm(keyBody, budgetBody, api = windowApi) { return session.normalizeLitellm(keyBody, budgetBody, api) }
export function normalizeSiliconFlow(body, api = windowApi) { return balances.normalizeSiliconFlow(body, api) }
export function normalizeDeepseekAccountBalance(body, api = windowApi) { return balances.normalizeDeepseekAccountBalance(body, api) }
export function normalizeDeepseekBalance(body, api = windowApi) { return balances.normalizeDeepseekBalance(body, api) }
export function normalizeOpenRouter(keyBody, creditBody, api = windowApi) { return balances.normalizeOpenRouter(keyBody, creditBody, api) }
export function normalizeNovitaBalance(body, api = windowApi) { return balances.normalizeNovitaBalance(body, api) }
export function normalizeHyperbolicBalance(body, api = windowApi) { return balances.normalizeHyperbolicBalance(body, api) }
export function normalizeDeepinfraBalance(body, api = windowApi) { return balances.normalizeDeepinfraBalance(body, api) }
export function normalizeChutesQuota(body, api = windowApi) { return balances.normalizeChutesQuota(body, api) }
export function normalizeOllamaCloudUsage(body, api = windowApi) { return balances.normalizeOllamaCloudUsage(body, api) }
export function normalizeVercelCredits(body, api = windowApi) { return balances.normalizeVercelCredits(body, api) }
export function normalizeZenmux(subscriptionBody, balanceBody, api = windowApi) { return balances.normalizeZenmux(subscriptionBody, balanceBody, api) }
export function normalizeApigoto(body, now = Date.now(), api = windowApi) { return balances.normalizeApigoto(body, now, api) }
export function normalizeCodexUsage(body, api = windowApi) { return session.normalizeCodexUsage(body, api) }
// SiliconFlow（硅基流动）：**余额型** provider —— 接口返回账户余额而不是订阅窗口。
// 官方 OpenAPI 仓库 siliconflow/siliconcloud 的 openapi.yaml：GET https://api.siliconflow.cn/v1/user/info
// （bearerAuth，与推理同一把 Key），返回 data.balance / chargeBalance / totalBalance / status。
// 没有上限也就没有百分比：不把余额硬凑成一个窗口，只产出 extras，由客户端的余额兜底文案显示。
async function openDesignWorkspace(get, cookie) {
	const current = await get(OPEN_DESIGN_CURRENT_URL, { cookie });
	const id = typeof current?.workspaceId === "string" ? current.workspaceId.trim() : "";
	if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw failure("subusage/response", "OpenDesign 没有返回可用的工作区标识（workspaceId）");
	return { id, type: current.workspaceType };
}
/**
 * 兄弟插件 dsh-antigravity-acp（包名 `dsh-bundle-antigravity-host`）的额度快照 → 本插件的条目。
 * 快照形状取自该包 `src/runtime/quota.ts` 的 `QuotaSnapshot`：
 *   { status: "ok" | "error", updatedAt, plan?, stale?, staleReason?,
 *     groups: [{ name, buckets: [{ name, window?, remainingPct?, remainingFraction?, resetTime?, disabled }] }],
 *     credits?: { status, remainingCredits?, planName? }, error? }
 * 三条换算约定：
 * 1. 它报的是**剩余**（0..1 的 `remainingFraction` 或 `remainingPct`），本插件对外只认
 *    `percent` = **已用**百分比，所以按 `100 − 剩余` 换算；两个字段都缺就跳过该窗口，绝不补 0。
 * 2. `disabled` 的含义是「此窗口对本账号不可用」，**不是**「已达限额」，映射成 rate-limited 会让
 *    调用方以为额度用尽；因此不产出窗口，只在 extras 里留一条说明，其余窗口照常报。
 * 3. 它只给比例、不给绝对值，所以不写 `detail.used/limit`——不编造额度线。
 */
export function litellmRoot(baseUrl) {
	const raw = typeof baseUrl === "string" ? baseUrl.trim() : "";
	if (!raw) return "";
	let url;
	try { url = new URL(raw); } catch { return ""; }
	if (url.protocol !== "http:" && url.protocol !== "https:") return "";
	const path = url.pathname.replace(/\/+$/, "").replace(/\/v1$/, "");
	return `${url.origin}${path}`;
}
/**
 * LiteLLM：`/key/info` 给 key 自身的预算与花费，`/user/info`｜`/team/info` 给更完整的视图。
 * 各预算同时生效，分别保留；**没有上限时不编造百分比**，只如实显示已用金额。
 * 接口不给重置时刻时不显示重置（别把金额渲染成倒计时）。
 * https://docs.litellm.ai/docs/proxy/virtual_keys
 */
function availableProviders(ctx) {
 try { return [...new Set(ctx.llm.listProviders().map(p => p.id))]; }
 catch { return []; }
}
function detectConfigured(ctx) {
 try {
  const ids = new Set(ctx.llm.listProviders().map(p => p.id));
  // 路由 id 与额度入口不是一一对应的那些：第三方插件或 pi-ai 自定义 provider 用别的名字注册，
  // 而额度入口的名字是固定的。只按同名判断会让这些用户看到「没有配置」而被 hideWithoutApi 藏起来。
  const routedAs = {
   "deepseek-account": ["deepseek-official"],
   "xiaomi-token-plan-cn": ["xiaomi", "mimo", "xiaomimimo"],
   "zai-cn": ["zai", "zhipu", "bigmodel"]
  };
  return Object.fromEntries(IDS.map(id => [id, ids.has(id) || (routedAs[id] ?? []).some(alias => ids.has(alias))]));
 }
 catch { return undefined; }
}
/**
 * 交给 Client 的公开运行环境快照：只说「这台主机能不能自动登录」以及为什么，不暴露路径、
 * 版本细节之外的本机信息。Client 据此把「登录并自动导入」换成「在浏览器登录后粘贴 Cookie」，
 * 并换上手机能照着做的步骤；桌面主机 mobile 为 false，UI 与文案完全照旧。
 */
function publicHostRuntime(runtime) {
 const out = { mobile: !!runtime?.mobile, browserLogin: !runtime?.mobile };
 if (runtime?.bridge) out.bridge = runtime.bridge;
 return out;
}
const codec = (type, parse) => ({ mode: "strict", typeSymbol: `dsh-subusage#${type}`, schema: { parse }, create: () => ({ parse }) });
const resultCodec = codec("SubUsageResult", value => { if (!value || !Array.isArray(value.entries) || !value.settings || !value.configured || typeof value.updatedAt !== "string") throw invalid("Invalid result"); return value; });
/** 联动项（antigravity / trae*）的客户端药丸查询：只接受已登记的联动 id。 */
function parseLinkedQuery(value) {
 if (value === undefined || value === null) return { providerIds: [], force: false };
 if (typeof value !== "object" || Array.isArray(value)) throw invalid("Invalid linked query");
 // providerIds 必须是数组、force 必须是布尔（与 Client 出站校验同契约）；联动 id 之外的过滤丢弃。
 if (!Array.isArray(value.providerIds) || typeof value.force !== "boolean") throw invalid("Invalid linked query");
 const ids = value.providerIds.filter(id => typeof id === "string" && LINKED_IDS.includes(id));
 // 可选 routeId：药丸告诉宿主「当前模型是哪条路由」，宿主据此查来源绑定（未绑定则走主来源组）。
 // 形状不对只当作没传，不拒绝整条请求——路由上下文丢了顶多退回主来源组，不该让药丸整片消失。
 const routeId = typeof value.routeId === "string" && value.routeId.trim() && value.routeId.length <= 64 ? value.routeId.trim() : undefined;
 return { providerIds: [...new Set(ids)], force: value.force, ...(routeId ? { routeId } : {}) };
}

/** 联动结果不带 settings/configured：客户端只合 entries，避免轮询顶掉设置快照。 */
const linkedResultCodec = codec("SubUsageLinkedResult", value => {
 if (!value || !Array.isArray(value.entries) || typeof value.updatedAt !== "string") throw invalid("Invalid linked result");
 return value;
});
/** 页面代取的单步请求：只带 providerId 与"已取到的响应"，响应体原样回传由 Host 归一化。 */
function parseLinkedStep(value) {
	if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid("Invalid linked step");
	if (typeof value.providerId !== "string" || !value.providerId) throw invalid("Invalid linked step provider");
	const raw = Array.isArray(value.responses) ? value.responses : [];
	// 静默丢弃非法行会让同一个 key 被反复索要（页面烧完轮数后表现为「没有数据」），所以直接拒绝。
	if (raw.length > 32) throw invalid("Invalid linked step responses");
	const responses = raw.map(row => {
		if (!row || typeof row.key !== "string" || !row.key || !Number.isFinite(row.status)) throw invalid("Invalid linked step response");
		return { key: row.key, status: row.status, ok: row.ok === true, ...(row.body === undefined ? {} : { body: row.body }) };
	});
	const routeId = typeof value.routeId === "string" && value.routeId.trim() && value.routeId.length <= 64 ? value.routeId.trim() : undefined;
	return { providerId: value.providerId, responses, force: value.force === true, ...(routeId ? { routeId } : {}), ...(Number.isSafeInteger(value.readId) ? { readId: value.readId } : {}) };
}
const linkedStepResultCodec = codec("SubUsageLinkedStepResult", value => {
	if (!value || typeof value !== "object") throw invalid("Invalid linked step result");
	if (value.missing !== undefined && value.missing !== null) {
		if (typeof value.missing.key !== "string" || typeof value.missing.url !== "string") throw invalid("Invalid linked step request");
		return { missing: { key: value.missing.key, url: value.missing.url }, ...(Number.isSafeInteger(value.readId) ? { readId: value.readId } : {}) };
	}
	if (value.entry !== undefined && value.entry !== null) return { entry: value.entry };
	return { absent: true };
});
function parseLoginStart(value) { if (!value || typeof value.expectedRevision !== "string" || !value.expectedRevision) throw invalid("Invalid login revision"); return { expectedRevision: value.expectedRevision }; }
function parseLoginCancel(value) { if (!value || typeof value.jobId !== "string" || !value.jobId) throw invalid("Invalid login job"); return { jobId: value.jobId }; }
// 登录状态的**字段白名单**：只放行下面这些键，其余一律拒绝。
// 这不是洁癖：状态会原样经 RPC 回到页面，任何凭据字段（passToken / serviceToken / ssecurity /
// nonce / cookie / lp）一旦被误写进 job.public，就必须在这里被挡住，而不是靠"写的时候小心"。
const LOGIN_STATE_KEYS = new Set(["jobId", "state", "startedAt", "finishedAt", "message", "errorCode", "result", "qr", "qrTip", "expiresInSec", "providerId", "channel"]);
// 明确点名已知敏感字段，命中时给出可读原因，便于排查时立刻看出是哪里漏了。
const LOGIN_SECRET_KEYS = new Set(["passToken", "serviceToken", "ssecurity", "nonce", "cookie", "api-platform_serviceToken", "userId", "location", "lp", "ticket"]);
const loginCodec = codec("SubUsageLoginState", value => {
 if (!value || !(value.jobId === null || typeof value.jobId === "string") || !["idle", "starting", "launching", "waiting", "verifying", "success", "cancelled", "error"].includes(value.state)) throw invalid("Invalid login state");
 for (const key of Object.keys(value)) {
  if (LOGIN_SECRET_KEYS.has(key)) throw invalid(`Login state must not carry credential field: ${key}`);
  if (!LOGIN_STATE_KEYS.has(key)) throw invalid(`Unexpected login state field: ${key}`);
 }
 // 扫码登录额外带二维码与提示；它们只是展示数据。
 if (value.qr !== undefined && typeof value.qr !== "string") throw invalid("Invalid login QR");
 if (value.qrTip !== undefined && value.qrTip !== null && typeof value.qrTip !== "string") throw invalid("Invalid login QR tip");
 if (value.expiresInSec !== undefined && (!Number.isFinite(value.expiresInSec) || value.expiresInSec <= 0)) throw invalid("Invalid login expiry");
 if (value.result) resultCodec.schema.parse(value.result);
 return value;
});
/** 实例探测请求的 wire 校验：秘密只进不出，Host 侧按白名单读字段。 */
function parseDetectRequest(value) {
 if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid("Invalid detect request");
 const allowed = ["baseUrl", "usagePath", "adapterId", "candidatePaths", "authKind", "authScheme", "customHeaderName", "authHeader", "headers", "allowInsecureHttp", "secret", "secretAction", "credentialMode", "credentialRefs", "instanceId", "currentMapping", "existingMapping", "mappingLock"];
 if (Object.keys(value).some(k => !allowed.includes(k))) throw invalid("Invalid detect request fields");
 for (const k of ["baseUrl", "usagePath", "adapterId", "authKind", "authScheme", "customHeaderName", "authHeader", "secret", "instanceId"]) if (value[k] !== undefined && typeof value[k] !== "string") throw invalid(`Invalid detect ${k}`);
 if (value.adapterId !== undefined && !isDeclarativeAdapterId(value.adapterId.trim())) throw invalid("Invalid detect adapterId");
 if (value.allowInsecureHttp !== undefined && typeof value.allowInsecureHttp !== "boolean") throw invalid("Invalid allowInsecureHttp");
 if (value.credentialMode !== undefined && !["inherit", "manual"].includes(value.credentialMode)) throw invalid("Invalid credentialMode");
 if (value.credentialRefs !== undefined && (!Array.isArray(value.credentialRefs) || value.credentialRefs.some(ref => typeof ref !== "string"))) throw invalid("Invalid credentialRefs");
 if (value.secretAction !== undefined && !["keep", "replace", "clear"].includes(value.secretAction)) throw invalid("Invalid secretAction");
 if (value.secretAction === "replace" && !value.secret?.trim()) throw invalid("请先填写替换凭据");
 if (value.secret?.trim() && value.secretAction !== undefined && value.secretAction !== "replace") throw invalid("Invalid detect secret action");
 if (value.secret !== undefined && (value.secret.length > 65536 || /[\x00-\x1f\x7f]/.test(value.secret.trim()))) throw invalid("Invalid detect secret");
 if (value.candidatePaths !== undefined && (!Array.isArray(value.candidatePaths) || value.candidatePaths.some(p => typeof p !== "string"))) throw invalid("Invalid candidatePaths");
 if (value.headers !== undefined && (!value.headers || typeof value.headers !== "object" || Array.isArray(value.headers))) throw invalid("Invalid headers");
 for (const k of ["currentMapping", "existingMapping"]) if (value[k] !== undefined && (typeof value[k] !== "object" || !value[k] || Array.isArray(value[k]))) throw invalid(`Invalid ${k}`);
 if (value.mappingLock !== undefined && (!Array.isArray(value.mappingLock) || value.mappingLock.some(l => typeof l !== "string"))) throw invalid("Invalid mappingLock");
 return value;
}
/** 目录/探测/Recipe 的通用对象 codec：输出已过 wireJson，校验只做形状断言。 */
const objectCodec = (type, required = []) => codec(type, value => {
 if (!value || typeof value !== "object" || Array.isArray(value) || required.some(k => value[k] === undefined)) throw invalid(`Invalid ${type}`);
 return value;
});
/** Recipe 导入请求：{ recipe, overrides? }；overrides 不含秘密。 */
function parseImportRequest(value) {
 if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some(k => !["recipe", "overrides"].includes(k))) throw invalid("Invalid import request");
 if (!value.recipe || typeof value.recipe !== "object" || Array.isArray(value.recipe)) throw invalid("Invalid recipe");
 if (value.overrides !== undefined && (typeof value.overrides !== "object" || !value.overrides || Array.isArray(value.overrides))) throw invalid("Invalid overrides");
 return value;
}
export const subUsageRemote = {
 package: name,
 descriptors: [
  { id: `${name}#subUsage/read`, service: "subUsage", namespace: "subUsage", method: "read", invocation: { kind: "direct" }, parameters: [{ name: "request", wire: "request", source: "json", acceptsUndefined: true, codec: codec("SubUsageQuery", parseQuery) }], result: resultCodec },
  ...[["refresh", "request", "SubUsageQuery", parseQuery], ["save", "settings", "SubUsageSettings", parseSettings]].map(([method, param, type, parse]) => ({ id: `${name}#subUsage/${method}`, service: "subUsage", namespace: "subUsage", method, invocation: { kind: "direct" }, parameters: [{ name: param, wire: param, source: "json", codec: codec(type, parse) }], result: resultCodec })),
  // 联动项（antigravity / trae*）走独立通道：它们没有设置/凭据字段，结果只有 entries。
  { id: `${name}#subUsage/readLinked`, service: "subUsage", namespace: "subUsage", method: "readLinked", invocation: { kind: "direct" }, parameters: [{ name: "request", wire: "request", source: "json", acceptsUndefined: true, codec: codec("SubUsageLinkedQuery", parseLinkedQuery) }], result: linkedResultCodec },
	// 页面代取通道的单步：宿主说「还缺哪个 URL」→ 页面取回 → 宿主归一化。见 linkedStep 的注释。
	{ id: `${name}#subUsage/linkedStep`, service: "subUsage", namespace: "subUsage", method: "linkedStep", invocation: { kind: "direct" }, parameters: [{ name: "request", wire: "request", source: "json", codec: codec("SubUsageLinkedStep", parseLinkedStep) }], result: linkedStepResultCodec },
  { id: `${name}#subUsage/getMimoLoginStatus`, service: "subUsage", namespace: "subUsage", method: "getMimoLoginStatus", invocation: { kind: "direct" }, parameters: [], result: loginCodec },
  ...[["startMimoLogin", "MimoLoginStart", parseLoginStart], ["cancelMimoLogin", "MimoLoginCancel", parseLoginCancel]].map(([method, type, parse]) => ({ id: `${name}#subUsage/${method}`, service: "subUsage", namespace: "subUsage", method, invocation: { kind: "direct" }, parameters: [{ name: "request", wire: "request", source: "json", codec: codec(type, parse) }], result: loginCodec })),
  // 小米扫码登录：与浏览器登录同形（start / status / cancel），额外在状态里带二维码。
  { id: `${name}#subUsage/getMimoQrStatus`, service: "subUsage", namespace: "subUsage", method: "getMimoQrStatus", invocation: { kind: "direct" }, parameters: [], result: loginCodec },
  ...[["startMimoQrLogin", "MimoQrStart", parseLoginStart], ["cancelMimoQrLogin", "MimoQrCancel", parseLoginCancel]].map(([method, type, parse]) => ({ id: `${name}#subUsage/${method}`, service: "subUsage", namespace: "subUsage", method, invocation: { kind: "direct" }, parameters: [{ name: "request", wire: "request", source: "json", codec: codec(type, parse) }], result: loginCodec })),
  { id: `${name}#subUsage/getOpenDesignLoginStatus`, service: "subUsage", namespace: "subUsage", method: "getOpenDesignLoginStatus", invocation: { kind: "direct" }, parameters: [], result: loginCodec },
  ...[["startOpenDesignLogin", "OpenDesignLoginStart", parseLoginStart], ["cancelOpenDesignLogin", "OpenDesignLoginCancel", parseLoginCancel]].map(([method, type, parse]) => ({ id: `${name}#subUsage/${method}`, service: "subUsage", namespace: "subUsage", method, invocation: { kind: "direct" }, parameters: [{ name: "request", wire: "request", source: "json", codec: codec(type, parse) }], result: loginCodec })),
  // 平台目录与实例管理：探测/导入的请求带校验，结果统一 wireJson 后的对象。
  { id: `${name}#subUsage/getCatalog`, service: "subUsage", namespace: "subUsage", method: "getCatalog", invocation: { kind: "direct" }, parameters: [], result: objectCodec("SubUsageCatalog", ["recipes", "instances"]) },
  { id: `${name}#subUsage/detectInstance`, service: "subUsage", namespace: "subUsage", method: "detectInstance", invocation: { kind: "direct" }, parameters: [{ name: "request", wire: "request", source: "json", codec: codec("SubUsageDetectRequest", parseDetectRequest) }], result: objectCodec("SubUsageDetectResult") },
  { id: `${name}#subUsage/exportRecipe`, service: "subUsage", namespace: "subUsage", method: "exportRecipe", invocation: { kind: "direct" }, parameters: [{ name: "request", wire: "request", source: "json", codec: codec("SubUsageExportRequest", v => { if (!v || typeof v.instanceId !== "string" || !v.instanceId.trim()) throw invalid("Invalid export request"); return { instanceId: v.instanceId.trim() }; }) }], result: objectCodec("SubUsageRecipe") },
  { id: `${name}#subUsage/importRecipe`, service: "subUsage", namespace: "subUsage", method: "importRecipe", invocation: { kind: "direct" }, parameters: [{ name: "request", wire: "request", source: "json", codec: codec("SubUsageImportRequest", parseImportRequest) }], result: objectCodec("SubUsageImportResult", ["instance"]) }
 ]
};

/**
 * 某条 provider 的缓存键。Command Code 是多账户的：额外账户（凭据引用名）各占一份缓存，
 * 否则账户 A 的结果会被账户 B 顶掉——每读一次全部账户就把前面几家的缓存驱逐一遍，
 * 60 秒 TTL 形同虚设。默认账户（""/"default"）与其它 provider 仍按 id 单键。
 */
function providerCacheKey(id, account = "") {
	// 任何 provider 的额外凭据引用名都各占一份缓存：多 Key 监控时互不驱逐。
	return account !== "" && (account !== "default" || id !== "commandcode") ? `${id}@${account}` : id;
}
function resetDue(row, now) {
 return row.entry.windows?.some(w => {
  const reset = Date.parse(w?.resetsAt);
  return reset > row.at && reset <= now;
 });
}
function canReuse(row, now, force) {
 return row && (now < row.retryAt || !force && now >= row.at && now - row.at < TTL && !resetDue(row, now));
}
function providerFingerprint(id, identity, settings, account = "") {
 const endpoint = id === "zai-coding-cn" ? settings.zai : id === NEWAPI_ID ? identity.root : id === "litellm" ? settings.litellm.baseUrl : null;
 const scope = id === "commandcode" ? account || "default" : id === "openai-codex" ? identity.accountId
  : id === "github-copilot" ? identity.apiHost : id === "devin" ? [identity.server, identity.accountId] : null;
 return hash([identity.key ?? "", identity.secret ?? "", identity.source, settings.keyModes[id], endpoint, scope ?? null, identity.ref ?? ""]);
}
/**
 * 把 no-key 文案里的**凭据引用名**（`apiKeyEnv`）换成账户标签。
 * 对外额度视图承诺不返回继承变量名/凭据引用，而错误文案里嵌了引用名（「...无引用 COMMANDCODE_ACCOUNT_WORK」）；
 * Client 通道（read/refresh）**保留**引用名——那是本机界面，用户要靠它定位该往哪个 ref 里写凭据。
 */
function redactAccountRef(message, ref, label) {
	if (typeof message !== "string" || typeof ref !== "string" || ref === "" || !message.includes(ref)) return message;
	return message.split(ref).join(label);
}
// 可注入仅供隔离测试；生产仍由当前 manifest 的 Cordis ctx.plugin 注册。
// 这里的 RPC 全部由 registerRemotes 显式注册，不读取 ctx.invocation。
// 旧版 TypertRemoteService 构造器会访问 ctx.root；在 Cordis 4.2 的宿主里
// 如果 Profile 残留 0.2.x 协议包，子 fiber 会在 super() 内失败（#15）。
// 用公开的 Cordis Service 注册生命周期与作用域，显式提供 Typert 的结构化绑定，
// 不调用依赖版本专属的根 Context accessor，也不修改宿主或其他插件的依赖树。
export class SubUsageService extends Service {
 constructor(ctx, options = {}) {
  super(ctx, "subUsage"); this.ctx = ctx;
  this.typertRemote = Object.freeze({ service: this, serviceKey: "subUsage", namespace: "subUsage" });
  this.io = options.io ?? { readFileSync, lstatSync, mkdirSync, writeFileSync, renameSync, chmodSync };
  this.path = options.configPath ?? CONFIG_PATH; this.fetcher = options.fetch ?? globalThis.fetch;
  // 秘密加密存储：密钥独立放在 <config>.key（0600），惰性加载；可注入固定密钥做隔离测试。
  this.secretKey = options.secretKey;
  this.secretKeyPath = options.secretKeyPath ?? `${this.path}.key`;
  this.now = options.now ?? Date.now;
  // 运行环境：dsh-go 手机本机引擎里没有 Chrome，自动登录必然失败，要提前告诉 UI 而不是让它点空。
  // 可注入（options.hostRuntime）以便隔离测试在手机上仍能验证「桌面行为」。
  this.hostRuntime = options.hostRuntime ?? detectHostRuntime(this.io);
  // identity 解析（凭据服务/登录文件读取）与 HTTP 同量级的超时，默认 10s（对齐 fetchJson 的
  // AbortSignal.timeout）；经 options 注入以便测试用极短值，不必真等 10 秒。
  this.identityTimeoutMs = options.identityTimeoutMs ?? 10000;
  this.accountBalanceTimeoutMs = options.accountBalanceTimeoutMs ?? 10000;
  // 失败退避的到期重试计时器：生产用 setTimeout（unref 不拖宿主进程退出），测试注入假计时器逐个手动触发。
  this.scheduleTimer = options.scheduleTimer ?? ((fn, ms) => setTimeout(fn, ms));
  this.clearTimer = options.clearTimer ?? ((handle) => clearTimeout(handle));
  // 后台扫描（warmup + 周期保鲜）：默认关闭，由 apply() 显式开启。注入假计时器的隔离测试
  // 若被默认挂上一只周期计时器，「队列里只剩重试计时器」的断言会全部失真——开启必须是显式动作。
  this.sweepIntervalMs = options.sweepIntervalMs ?? 0;
  this.sweepWarmupMs = options.sweepWarmupMs ?? this.sweepIntervalMs;
  this.sweepTimer = undefined;
  this.deepseekAccount = options.resolveDeepseekAccount ?? (() => ctx.get?.("deepseekAccount"));
  // 解析器按「provider id + 凭据引用名」取数；引用名缺省时用该家的主名（PROVIDERS[id].envName）。
  // 同一家可能有多个引用名（见 credentialRefNames），identity 会逐个名字试。
  this.credentials = options.resolveCredentials ?? (async (id, refName = PROVIDERS[id].envName) => await ctx.get?.("credentials")?.resolve(credentialRef(refName)));
  this.environment = options.resolveEnvironment ?? ((id, refName = PROVIDERS[id].envName) => launchEnvironmentOf(ctx).get(refName));
  // 火山方舟的 AK/SK 不是路由的推理 Key，按固定变量名各自解析，两端都命中才算配对。
  this.credentialByName = options.resolveCredentialByName ?? (async refName => await ctx.get("credentials")?.resolve(credentialRef(refName)));
  this.environmentByName = options.resolveEnvironmentByName ?? (refName => launchEnvironmentOf(ctx).get(refName));
  // 额外账户按凭据引用名（apiKeyEnv）解析，与提供方插件 slots()/resolveRef 同一通道；
  // 默认账户仍走上面的 envName 链（凭据服务 → 启动环境 → ~/.commandcode/auth.json）。
  this.accountCredentials = options.resolveAccountCredentials ?? (async ref => await ctx.get("credentials")?.resolve(credentialRef(ref)));
  this.accountEnvironment = options.resolveAccountEnvironment ?? (ref => launchEnvironmentOf(ctx).get(ref));
  // Command Code 多账户：账户列表与当前固定账户由提供方插件写在它自己的 settings namespace
 // （llm-commandcode）里，Host 端经 settings 服务读取。服务未挂载（提供方插件未运行）时读不到，
 // 工具退回单账户模式；options.settingsService 供隔离测试注入。
 this.settingsService = options.settingsService;
 try { ctx.inject?.(["settings"], (scope) => { if (scope.settings !== undefined) this.settingsService = scope.settings; }); } catch { /* settings 服务不可用：保持单账户模式 */ }
 this.authFile = options.resolveAuthFile ?? (async () => commandCodeAuthFileKey(this.io));
  // SuperGrok 只读共享登录文件（~/.grok/auth.json 等）取 OAuth Bearer；可注入仅供隔离测试。
  this.grokAuth = options.resolveGrokAuth ?? (async () => grokAuthFileCredentials(this.io));
  // 过期时借 dsh-grok-kit 的官方会话链刷新同一登录文件；解析不到兄弟插件时返回 undefined 并降级。
  this.resolveGrokKit = options.resolveGrokKit ?? loadGrokKit;
   const codexConnectPath = options.codexConnectPath ?? join(process.env.DSH_HOME || join(homedir(), ".dsh"), ".openai-codex-auth.json");
   this.codexAuth = options.resolveCodexAuth ?? (async () => (await codexSubscriptionCredentials(ctx.get?.("credentials")))
    ?? codexConnectCredentials(this.io, codexConnectPath)
    ?? codexAuthFileCredentials(this.io, { CODEX_HOME: (await this.environmentByName("CODEX_HOME"))?.value }));
  // GitHub Copilot 只读 dsh-copilot-auth 写在 DSH 凭据库里的 OAuth 记录（llm-pi-ai/github-copilot）；可注入仅供隔离测试。
  this.copilotAuth = options.resolveCopilotAuth ?? (async () => await copilotCredentials(ctx.get?.("credentials")));
  // Devin 只读 dsh-devin-provider 自己的账号凭据（凭据库 grant / devin CLI 文件 / 凭据引用名）；
  // 登录与续期归它所有，本插件不写回、不刷新。可注入仅供隔离测试。
  this.devinAuth = options.resolveDevinAuth ?? (async () => await devinProviderCredentials({
   io: this.io,
   credentials: ctx.get?.("credentials"),
   // 引用名的解析与 devin 插件同序：有凭据服务就用它，没有才看启动环境。
   environment: ref => launchEnvironmentOf(ctx).get(ref),
   statePath: options.devinStatePath ?? devinStateFile(),
   env: process.env
  }));
  // 兄弟插件 dsh-antigravity-acp 的额度服务（key `agyQuota`）：弱依赖，服务不在就返回 null、
  // 不产出条目。**不碰凭据、不自己请求上游**——官方 CLI 登录态与取数缓存都由它持有，
  // 这里重复实现只会多一份凭据读取路径，还会与它的缓存打架。可注入仅供隔离测试。
  this.antigravityQuota = options.resolveAntigravityQuota ?? (async force => {
   // 取服务用非严格模式：这是**弱依赖**——提供方插件还在加载（fiber 未 ready）时也要能用它，
   // 真出问题时会在 read() 里报错并折叠成一条可读条目，比「明明装了却当成没装」好。
   const service = ctx.get?.("agyQuota", false);
   if (!service || typeof service.read !== "function") return null;
   return await service.read({ force: force === true });
  });
  // 本机另一个 Antigravity 提供方插件 dsh-tool-antigravity：它把认证服务 provide 成
  // `antigravityAuth`（AntigravityAuthService），usage(signal?, force?) 返回 QuotaStatusView。
  // 同样是弱依赖、只读：登录态与取数缓存都在对方那里，这里不读凭据、不请求上游。
  this.antigravityAuthQuota = options.resolveAntigravityAuthQuota ?? (async force => {
   const service = ctx.get?.("antigravityAuth", false);
   if (!service || typeof service.usage !== "function") return null;
   return await service.usage(undefined, force === true);
  });
  // 兄弟插件 dsh-connect-trae 的用量：它没有 Cordis 服务，唯一只读口是它挂在本机 web 服务器上的
  // `/plugins/dsh-connect-trae/usage?region=<panel>`（它自己的卡片读同一条路由）。**只读、无凭据**：
  // 登录态、设备号与取数缓存都在它那边，这里只把它的答案转成本插件的条目形状。
  // 可注入仅供隔离测试（生产走 fetchTraeUsage → 本机回环 HTTP）。
   this.connect = new ConnectUsageReader({ readJson: (plugin, endpoint, query) => this.fetchConnectUsage(plugin, endpoint, query), now: this.now });
   this.desktopUsage = new DesktopUsageReader({ readJson: (plugin, endpoint, query) => this.fetchConnectUsage(plugin, endpoint, query), now: this.now });
   this.traeRead = options.resolveTraeUsage ?? ((panel, force) => this.connect.readTrae(panel, force));
   this.workBuddyRead = options.resolveWorkBuddyUsage ?? ((region, force) => this.connect.readWorkBuddy(region, force));
   this.linkedSteps = new Map();
    this.linkedStepRequests = new Map();
    this.linkedStepSerial = 0;
   this.localMisses = new Map();
   this.traeCredentials = new Map();
   // 直取要读的两处本机数据都可以被注入：账号索引文件与 Trae 的 storage.json 候选路径。
   // 这样隔离测试能完全绕开真实凭据目录，不必依赖「io 桩恰好抛错」这种隐式保证。
   this.localAccountsFile = options.localAccountsFile ?? join(process.env.DSH_HOME || join(homedir(), ".dsh"), "channel-pack", "state.json");
   // 账号池在前：客户端 storage.json 只有「当前登录」，多账号只在池里。
   this.traeStoragePaths = options.traeStoragePaths ?? [...traePoolCandidates(), ...traeStorageCandidates()];
   // 本机直取：读 DSH 凭据库里的账号凭据，自己调上游只读额度接口。失败即抛，由调用方静默回退。
   this.local = new LocalUsageReader({
    accounts: options.resolveLocalAccounts ?? (channel => this.localAccountRefs(channel)),
    resolve: options.resolveLocalCredential ?? (async ref => {
     if (typeof ref === "string" && ref.startsWith("trae-auth:")) {
      const spec = ref.slice("trae-auth:".length);
      const at = spec.lastIndexOf("#");
      const file = at > 0 ? spec.slice(0, at) : spec;
      const index = at > 0 ? Number(spec.slice(at + 1)) : 0;
      const rows = this.localTraeCredentials(file);
      return rows?.[Number.isInteger(index) && index >= 0 ? index : 0];
     }
     const hit = await this.accountCredentials(ref);
     if (typeof hit?.value !== "string" || !hit.value.trim()) return undefined;
     try { return JSON.parse(hit.value); } catch { return undefined; }
    }),
    now: this.now,
    signal: () => this.requestSignal(),
    ...(options.localFetch ? { fetchImpl: options.localFetch } : {}),
   });
   this.localRead = (channel, force) => Promise.resolve().then(() => this.local.read(channel, force));
   // Magpie 本地聚合网关：只读 GET（quotas / usage / concurrency / models），loopback 免鉴权，60 秒快照缓存。
   // 可注入仅供隔离测试：resolveMagpieUsage 返回 { cards, usage, concurrency, models } 快照或抛错。
   this.magpie = new MagpieUsageReader({ fetcher: this.fetcher, origin: options.magpieOrigin ?? MAGPIE_DEFAULT_ORIGIN, now: this.now });
   this.magpieRead = options.resolveMagpieUsage ?? ((force, signal) => Promise.resolve().then(() => this.magpie.read(force, { signal })));
   // ConnectUsageReader 按插件与地区负责60秒缓存、在途合并及强制刷新排序。
  this.ofm = new OfmReader(ctx, { inspectCredential: options.inspectLinkedCredential ?? (async refName => {
    const service = ctx.get?.("credentials", false);
    if (!service || typeof service.resolve !== "function") return "unknown";
    const resolved = await service.resolve(credentialRef(refName));
    return typeof resolved?.value === "string" && resolved.value.trim() ? "present" : "missing";
   }) });
  this.ofmRead = options.resolveOfmUsage ?? ((channel, force) => this.ofm.read(channel, force, this.requestSignal()));
  // 联动取数不能把整份报告拖住：官方 CLI / 对方路由都可能要几秒到数十秒，超过这个预算就交
  // 一条可读的超时条目（对方的缓存仍会在后台补上，下次查询即可命中）。
  this.linkedTimeoutMs = options.linkedTimeoutMs ?? 15000;
  this.cache = new Map(); this.inflight = new Map(); this.generations = new Map(); this.fingerprints = new Map(); this.retryTimers = new Map(); this.disposed = false; this.controller = new AbortController();
  // 额度暂存层（lib/snapshot-store.js）：把上次读到的条目固化到磁盘，DSH 重启后先显示它，
  // 不必「打开设置就把所有上游重拉一遍」。只存 state=ok 的净化条目，0600 原子写。
  // options.snapshotPath === null 时关闭（隔离测试常用）。
  this.snapshot = options.snapshotPath === null ? null : new SnapshotStore({
   io: this.io,
   path: options.snapshotPath ?? join(dirname(this.path), "dsh-subusage-cache.json"),
   now: this.now,
   onError: error => ctx.logger?.warn?.("dsh-subusage: 额度暂存写入失败", error)
  });
  // 被动接入的数据本体（推送方交给我们的东西），与可丢的额度暂存分开存。
  this.ingestStore = options.ingestPath === null ? null : new IngestStore({
   io: this.io,
   path: options.ingestPath ?? join(dirname(this.path), "dsh-subusage-ingest.json"),
   now: this.now,
    scheduleTimer: this.scheduleTimer,
    clearTimer: this.clearTimer,
   onError: error => ctx.logger?.warn?.("dsh-subusage: 被动接入数据写入失败", error)
  });
  this.ingestStore?.prune();
  if (this.snapshot) {
   for (const [key, row] of this.snapshot.load()) {
    try { this.cache.set(key, { fingerprint: row.fingerprint, entry: canonicalizeEntry(row.entry), at: row.at, retryAt: 0, failures: 0, fromDisk: true }); }
    catch { /* 单条坏暂存不影响其它条目，更不影响启动 */ }
   }
  }
  // MiMo 静默续期：同一时刻只允许一次换票（mimoRenewing）；失败状态只在内存里按续期材料记（mimoRenewState），
  // 重启后允许重新尝试一次；账本记录续期引起的设置变化，refresh 据此不把它当成「读取期间配置被改」。
  this.mimoRenewFetch = options.mimoRenewFetch ?? this.fetcher; this.mimoRenewOptions = options.mimoRenew ?? {};
  this.mimoRenewing = null; this.mimoRenewState = null; this.renewalLedger = [];
  this.login = new MimoLogin({
   error: failure,
   capture: revision => { const s = this.load(); if (revision !== hash(s)) throw failure("subusage/revision-conflict", "设置已被其他窗口修改，请重新读取"); return this.mimoMaterial(s); },
   verify: (cookie, signal) => { parseSettings({ providerId: "xiaomi-token-plan-cn", cookieUpdate: { action: "replace", value: cookie } }); return this.fetchProvider("xiaomi-token-plan-cn", { key: cookie, source: "cookie" }, this.load(), signal); },
   commit: (cookie, captured, verified, observedExpiresAt) => this.commitMimoLogin(cookie, captured, verified, observedExpiresAt),
   reconcileResult: result => {
    const latest = this.load();
    if (this.disposed || this.mimoMaterial(latest) !== this.loginResultMaterial) return null;
    // 同一身份也只回放当前缓存，旧额度已失效时不返回旧 entry。
    const entry = this.cache.get("xiaomi-token-plan-cn")?.entry;
    return this.result(latest, entry ? [redactSecret(entry, latest.xiaomi.cookie)] : []);
   }
  }, { now: this.now, browserLogin: !this.hostRuntime.mobile, noBrowserMessage: MOBILE_NO_BROWSER_MESSAGE, ...options.mimoLogin });
  // 小米扫码登录：手机上浏览器不让导出 Cookie，于是改用小米账号官方的「扫一扫」授权。
  // 全程不需要浏览器，验证与保存复用同一套回调，落点与手动粘贴 Cookie 完全一致。
  this.mimoQr = new MimoQrLogin({
   error: failure,
   capture: revision => { const s = this.load(); if (revision !== hash(s)) throw failure("subusage/revision-conflict", "设置已被其他窗口修改，请重新读取"); return this.mimoMaterial(s); },
   verify: (cookie, signal) => { parseSettings({ providerId: "xiaomi-token-plan-cn", cookieUpdate: { action: "replace", value: cookie } }); return this.fetchProvider("xiaomi-token-plan-cn", { key: cookie, source: "cookie" }, this.load(), signal); },
   // 扫码任务回传的第 4 个参数是 passToken 的有效期，不是控制台 Cookie 的：它随续期材料（第 5 个参数）
   // 一起落盘，不能拿来给 Cookie 的 24 小时计时封顶。
   commit: (cookie, captured, verified, _passTokenExpiresAt, renewal) => this.commitMimoLogin(cookie, captured, verified, 0, renewal),
   reconcileResult: result => {
    const latest = this.load();
    if (this.disposed || this.mimoMaterial(latest) !== this.loginResultMaterial) return null;
    const entry = this.cache.get("xiaomi-token-plan-cn")?.entry;
    return this.result(latest, entry ? [redactSecret(entry, latest.xiaomi.cookie)] : []);
   }
  }, { now: this.now, ...options.mimoQr });
  // OpenDesign 与 MiMo 共用同一份 CookieLogin 骨架，差别只在站点参数（登录入口、取 Cookie 的 URL、
  // 提取规则）。凭据落到通用的手动 Key 槽并把模式切成 manual，这样身份解析链立刻就能读到它。
  this.openDesignLogin = new OpenDesignLogin({
   error: failure,
   capture: revision => { const s = this.load(); if (revision !== hash(s)) throw failure("subusage/revision-conflict", "设置已被其他窗口修改，请重新读取"); return this.openDesignMaterial(s); },
   verify: (cookie, signal) => { parseSettings({ providerId: "opendesign", keyUpdate: { action: "replace", value: cookie } }); return this.fetchProvider("opendesign", { key: cookie, source: "manual" }, this.load(), signal); },
   commit: (cookie, captured, verified, observedExpiresAt) => this.commitOpenDesignLogin(cookie, captured, verified, observedExpiresAt),
   reconcileResult: result => {
    const latest = this.load();
    if (this.disposed || this.openDesignMaterial(latest) !== this.openDesignLoginResultMaterial) return null;
    // 同一身份也只回放当前缓存，旧额度已失效时不返回旧 entry。
    const entry = this.cache.get("opendesign")?.entry;
    return this.result(latest, entry ? [redactSecret(entry, typeof latest.keys.opendesign === "string" ? latest.keys.opendesign : "")] : []);
   }
  }, { now: this.now, browserLogin: !this.hostRuntime.mobile, noBrowserMessage: MOBILE_NO_BROWSER_MESSAGE, ...options.openDesignLogin });
  ctx.effect?.(() => () => this.dispose());
  this.startSweep();
  ctx.logger?.info?.("dsh-subusage: usage service ready");
 }
 /** 秘密密钥：首次使用时加载或生成（0600）；密钥损坏则配置整体不可用，绝不静默降级。 */
 key() {
  if (!this.secretKey) this.secretKey = loadSecretKey(this.io, this.secretKeyPath);
  return this.secretKey;
 }
 /**
  * 用户输入/登录类秘密在落盘前加密：keys、instanceSecrets、xiaomi.cookie、xiaomi.renewal、volc AK/SK。
  * 旧明文配置读回后照常工作，下一次保存自动迁移成密文。
  */
 /** 只有确实存在秘密字段时才触碰密钥文件：全新/无秘密环境不创建 .key。 */
 hasSecrets(s) {
  return !!s && (Object.values(s.keys ?? {}).some(Boolean)
   || Object.values(s.instanceSecrets ?? {}).some(Boolean)
   || !!s.xiaomi?.cookie || !!s.xiaomi?.renewal
   || !!s.volc?.accessKeyId || !!s.volc?.secretAccessKey);
 }
 decryptStored(s) {
  if (!s || typeof s !== "object" || !this.hasSecrets(s)) return s;
  const key = this.key();
  for (const id of Object.keys(s.keys ?? {})) s.keys[id] = decryptSecret(s.keys[id], key) ?? "";
  if (s.instanceSecrets && typeof s.instanceSecrets === "object") {
   for (const id of Object.keys(s.instanceSecrets)) s.instanceSecrets[id] = decryptSecret(s.instanceSecrets[id], key) ?? "";
  }
  if (s.xiaomi) {
   s.xiaomi.cookie = decryptSecret(s.xiaomi.cookie, key) ?? "";
   if (s.xiaomi.renewal !== undefined) s.xiaomi.renewal = normalizeRenewal(decryptSecretJson(s.xiaomi.renewal, key));
   if (s.xiaomi.renewal && !s.xiaomi.cookie.trim()) delete s.xiaomi.renewal;
  }
  if (s.volc) for (const field of ["accessKeyId", "secretAccessKey"]) s.volc[field] = decryptSecret(s.volc[field], key) ?? "";
  return s;
 }
 encryptForDisk(s) {
  const out = structuredClone(s);
  if (!this.hasSecrets(out)) return out;
  const key = this.key();
  for (const id of Object.keys(out.keys ?? {})) if (out.keys[id]) out.keys[id] = encryptSecret(out.keys[id], key);
  if (out.instanceSecrets && typeof out.instanceSecrets === "object") {
   for (const id of Object.keys(out.instanceSecrets)) if (out.instanceSecrets[id]) out.instanceSecrets[id] = encryptSecret(out.instanceSecrets[id], key);
  }
  if (out.xiaomi) {
   if (out.xiaomi.cookie) out.xiaomi.cookie = encryptSecret(out.xiaomi.cookie, key);
   if (out.xiaomi.renewal) out.xiaomi.renewal = encryptSecretJson(out.xiaomi.renewal, key);
  }
  if (out.volc) for (const field of ["accessKeyId", "secretAccessKey"]) if (out.volc[field]) out.volc[field] = encryptSecret(out.volc[field], key);
  return out;
 }
 load() {
  try { return this.decryptStored(parseStored(JSON.parse(this.io.readFileSync(this.path, "utf8")))); }
  catch (e) { if (e?.code === "ENOENT") return defaultSettings(); if (e?.code === "subusage/key-corrupt") throw failure("subusage/config", e.message); throw failure("subusage/config", "无法读取订阅设置"); }
 }
 result(settings, entries) { return { updatedAt: new Date(this.now()).toISOString(), settings: publicSettings(settings, this.now(), this.listIngest().sources), configured: detectConfigured(this.ctx), availableProviders: availableProviders(this.ctx), host: publicHostRuntime(this.hostRuntime), entries: wireJson(entries) }; }
  /**
   * 该订阅对应的模型路由实际声明的凭据引用名（路由 profile 的 `apiKeyEnv`）。
   * DSH 客户端（Models 页）保存自定义 API Key 时，写进凭据库的就是这个引用名；
   * 插件内置 `envName` 只是没有 profile 时的缺省值。用户改过路由的 `apiKeyEnv`
   * 后两者会不一致（例如本机 Kimi 路由写的是 `KIMI_API_KEY`，内置名是
   * `KIMI_CODING_API_KEY`），只认内置名就会读不到客户端刚填的新 Key，继续拿
   * 环境变量里的旧值。读不到目录/设置时返回 undefined，调用方继续用内置名。
   */
  routeCredentialRef(id) {
   const ref = this.routeProfileNode(id)?.apiKeyEnv;
   return typeof ref === "string" && isCredentialRefName(ref) ? ref : undefined;
  }
  /**
   * 解析凭据时按序尝试的引用名：DSH 路由实际 `apiKeyEnv`（药丸跟随模型实际调用的 Key）
   * → 用户为该 provider 配置的额外监控引用名 → 内置主名 → 内置别名（去重）。
   */
  credentialRefCandidates(id, settings) {
   const names = [this.routeCredentialRef(id), ...(settings?.keyRefs?.[id] ?? []), ...credentialRefNames(id)];
   if (id === NEWAPI_ID && settings?.visibility?.manualMatching === true) {
    // 自建上游的连接继承：绑定路由的 apiKeyEnv 也参与 Key 解析（逐个尝试）。
    // 卡片显式 Key 与标准链仍优先，这里只追加，不改变原有顺序。
    for (const routeId of this.newapiMappedRouteIds(settings)) {
     const ref = this.routeProfileNode(routeId)?.apiKeyEnv;
     if (typeof ref === "string" && isCredentialRefName(ref) && !names.includes(ref)) names.push(ref);
    }
   }
   return names.filter((refName, index) => typeof refName === "string" && refName !== "" && names.indexOf(refName) === index);
  }
  /**
   * 模型路由 profile 的原始节点（baseURL / apiKeyEnv 同级读取）。
   * 自建上游用它继承绑定路由的连接参数；读不到时返回 undefined，调用方回落卡片显式值。
   */
  routeProfileNode(providerId) {
   try {
    const directory = this.ctx.llm?.listConfigurableProviders?.();
    const entry = Array.isArray(directory) ? directory.find(item => item?.provider === providerId) : undefined;
    if (!entry || typeof entry.settingsNs !== "string" || !entry.settingsNs || !Array.isArray(entry.settingsPath) || !entry.settingsPath.length) return undefined;
    const rows = this.settingsService?.describe?.({ redactSecrets: true });
    const row = Array.isArray(rows) ? rows.find(item => item?.ns === entry.settingsNs) : undefined;
    let node = row?.value;
    for (const segment of entry.settingsPath) {
     if (!node || typeof node !== "object" || Array.isArray(node)) return undefined;
     node = node[segment];
    }
    return node && typeof node === "object" && !Array.isArray(node) ? node : undefined;
   } catch { return undefined; }
  }
  /**
   * 自建上游连接解析（New API 首个实例，通用自定义类型的连接口径）：
   * 站点根 = 卡片显式值优先，否则按映射顺序取第一条有 baseURL 的绑定路由；
   * Key 引用 = 标准链（路由实际 apiKeyEnv → 额外引用 → 内置名）再叠加绑定路由的
   * apiKeyEnv（逐个尝试）。关闭手动匹配即停止继承，但保留映射。
   * 同一站点的多种协议路由适合绑到同一条目；两个不同站点不要共用一条目。
   */
  newapiMappedRouteIds(settings) {
   const rows = settings?.visibility?.providerMappings?.[NEWAPI_ID];
   return Array.isArray(rows) ? rows.filter(id => typeof id === "string" && id) : [];
  }
  newapiConnection(settings) {
   const cardRoot = newapiRoot(settings?.newapi?.baseUrl);
   const inherit = settings?.visibility?.manualMatching === true;
   const mapped = inherit ? this.newapiMappedRouteIds(settings) : [];
   let inheritedRoot = "";
   const inheritedRefs = [];
   for (const routeId of mapped) {
    const node = this.routeProfileNode(routeId);
    if (!node) continue;
    if (!inheritedRoot) {
     const base = node.baseURL ?? node.baseUrl;
     if (typeof base === "string") inheritedRoot = newapiRoot(base);
    }
    const ref = node.apiKeyEnv;
    if (typeof ref === "string" && isCredentialRefName(ref) && !inheritedRefs.includes(ref)) inheritedRefs.push(ref);
   }
   return { root: cardRoot || inheritedRoot, inherited: !cardRoot && !!inheritedRoot, extraRefs: inheritedRefs };
  }
 async identity(id, s, account) {
  if (id === "xiaomi-token-plan-cn") return { key: s.xiaomi.cookie.trim(), source: s.xiaomi.cookie.trim() ? "cookie" : "none" };
  if (PROVIDERS[id].credentialKind === "volc") return await this.volcIdentity(id, s);
  if (id === "xai-oauth") {
   // SuperGrok 只认共享登录文件里的 OAuth Bearer：token 短命轮换，凭据服务/环境变量副本
   // 必然过期顶掉新 token，故不走通用 Key 链；user_id 随行给 x-userid 请求头，
   // expiresAt 用来在过期时给出「去刷一次」而不是「凭据已失效」。
   const cred = await this.grokAuth();
   return cred?.key ? { key: cred.key, source: "auth-file", ...(cred.userId ? { userId: cred.userId } : {}), ...(cred.expiresAt ? { expiresAt: cred.expiresAt } : {}) } : { key: undefined, source: "none" };
  }
  if (id === "openai-codex") {
    // Subscription → Connect → CLI；续约由凭据所属插件负责。
   const cred = await this.codexAuth();
   return cred?.key ? { key: cred.key, source: cred.source ?? "auth-file", ...(cred.accountId ? { accountId: cred.accountId } : {}), ...(Number.isFinite(cred.expiresAt) ? { expiresAt: cred.expiresAt } : {}) } : { key: undefined, source: "none" };
  }
  if (id === "github-copilot") {
   // 只读 Copilot 提供方的 OAuth 记录；续期/登录归它所有，这里不铸令牌、不写回。
   const cred = await this.copilotAuth();
   return cred?.key ? { key: cred.key, source: cred.source ?? "copilot-oauth", apiHost: cred.apiHost } : { key: undefined, source: "none" };
  }
  if (id === "devin") {
   // 只读 dsh-devin-provider 自己的登录凭据；账号、server 与续期都由它管理。
   const cred = await this.devinAuth();
   return cred?.key
    ? { key: cred.key, source: cred.source ?? "devin-credentials", ...(cred.accountId ? { accountId: cred.accountId } : {}), ...(cred.server ? { server: cred.server } : {}) }
    : { key: undefined, source: "none" };
  }
  // 指定了凭据引用名（多 Key 监控的额外账户 / Command Code 额外账户）：只用该引用解析。
  if (account && (account !== "default" || id !== "commandcode")) {
   if (!isCredentialRefName(account)) return { key: undefined, source: "none", ref: account };
   const hit = await this.accountCredentials(account);
   if (typeof hit?.value === "string" && hit.value.trim()) return { key: hit.value.trim(), source: "credentials", ref: account };
   const env = await this.accountEnvironment(account);
   if (typeof env?.value === "string" && env.value.trim()) return { key: env.value.trim(), source: "env", ref: account };
   return { key: undefined, source: "none", ref: account };
  }
  // manual 只表示「用保存的手动 Key」，不是「不再看别处」：手动 Key 被删除后
  // keyMode 可能仍是 manual（旧配置、直接清 keys、Host 未重启），此时若短路成
  // none，就连继承的凭据服务/环境变量也一起读不到。有 Key 才用手动，否则继续走继承链。
  if (!PROVIDERS[id].managedByPlugin && s.keyModes[id] === "manual" && s.keys[id]?.trim()) return { key: s.keys[id].trim(), source: "manual" };
  if (id === "deepseek-account") {
    const service = this.deepseekAccount();
    const ready = typeof service?.getState === "function" && typeof service?.getBalance === "function" && (await service.getState())?.status === "credential-stored";
    return { key: undefined, source: ready ? "account-service" : "none" };
   }
   // 逐引用名解析：路由实际声明 apiKeyEnv（客户端 Models 页写 Key 用的就是它）优先，
   // 再回退用户额外配置的引用名与内置主名/别名；每个名字内部先凭据服务、后启动环境。
   for (const refName of this.credentialRefCandidates(id, s)) {
    const hit = await this.credentials(id, refName);
    if (typeof hit?.value === "string" && hit.value.trim()) return { key: hit.value.trim(), source: "credentials", ref: refName };
    const env = await this.environment(id, refName);
    if (typeof env?.value === "string" && env.value.trim()) return { key: env.value.trim(), source: "env", ref: refName };
   }
  // 凭据由提供方插件管理的模型商：与它同一兜底读取官方 CLI 登录文件（cmd login）。
  if (PROVIDERS[id].managedByPlugin) {
   const fileKey = await this.authFile();
   if (typeof fileKey === "string" && fileKey.trim()) return { key: fileKey.trim(), source: "auth-file" };
  }
  return PROVIDERS[id].managedByPlugin ? { key: undefined, source: "none" } : { key: s.keys[id]?.trim(), source: s.keys[id]?.trim() ? "manual" : "none" };
 }
 // 火山方舟额度接口是 IAM Access Key 鉴权：AK 与 SK 必须**同源配对**。跨来源拼接
 // （例如拿路由的推理 Key 去配凭据库里的 SK）只会得到 401，且报错看不出根因。
 async volcIdentity(id, s) {
  const ak = s.volc.accessKeyId.trim(), sk = s.volc.secretAccessKey.trim();
  // 与普通 Key 同理：manual 仅在手上有完整配对时生效，清掉 AK/SK 后要能回落到继承来源。
  if (s.keyModes[id] === "manual" && ak && sk) return { key: ak, secret: sk, source: "manual" };
  const credentialAk = await this.credentialByName(VOLC_ACCESS_KEY_ENV), credentialSk = await this.credentialByName(VOLC_SECRET_KEY_ENV);
  if (typeof credentialAk?.value === "string" && credentialAk.value.trim() && typeof credentialSk?.value === "string" && credentialSk.value.trim()) return { key: credentialAk.value.trim(), secret: credentialSk.value.trim(), source: "credentials" };
  const envAk = await this.environmentByName(VOLC_ACCESS_KEY_ENV), envSk = await this.environmentByName(VOLC_SECRET_KEY_ENV);
  if (typeof envAk?.value === "string" && envAk.value.trim() && typeof envSk?.value === "string" && envSk.value.trim()) return { key: envAk.value.trim(), secret: envSk.value.trim(), source: "env" };
  return ak && sk ? { key: ak, secret: sk, source: "manual" } : { key: undefined, secret: undefined, source: "none" };
 }
 /**
  * Grok 登录文件的 access token 过期时，借 dsh-grok-kit 的官方会话链续约：getAuth("xai")
  * 在共享凭据 store 的写锁内二次检查并刷新，新 token 由官方链写回同一个 ~/.grok/auth.json，
  * 与 grok-kit 聊天/搜索/Grok CLI 是同一套锁协议，不会顶掉 refresh-token 轮换。
  * 不直接信任 getAuth 返回值：无论刷新由本进程还是并发的另一进程完成，一律重读登录文件拿新 token 与新过期时间。
  * 回到 { renewed:true, identity }；兄弟插件不可用时 unavailable:true；刷新尝试失败时带 refreshError。
  */
 async renewGrokIdentity(identity, signal) {
  if (!identity.expiresAt || Date.parse(identity.expiresAt) > this.now()) return { renewed: false, unavailable: true, identity };
  let kit;
  try { kit = await this.resolveGrokKit(); } catch { kit = undefined; }
  if (!kit?.XaiOAuthSession) return { renewed: false, unavailable: true, identity };
  let session;
  let refreshError;
  try {
   session = new kit.XaiOAuthSession();
   // pi-ai 内部有 15s 刷新超时与 2s 文件锁预算；外层再兜 20s 总预算，避免挂死药丸/工具刷新。
   const deadline = AbortSignal.timeout(20000);
   await session.models.getAuth("xai", { signal: signal ? AbortSignal.any([signal, deadline]) : deadline });
  } catch (error) { refreshError = error; }
  finally { try { session?.dispose?.(); } catch { /* 会话只持有进程内模型缓存，dispose 失败无后果 */ } }
  const cred = await this.grokAuth();
  if (cred?.key && cred.key !== identity.key && (!cred.expiresAt || Date.parse(cred.expiresAt) > this.now())) {
   return { renewed: true, identity: { key: cred.key, source: "auth-file", ...(cred.userId ? { userId: cred.userId } : {}), ...(cred.expiresAt ? { expiresAt: cred.expiresAt } : {}) } };
  }
  return { renewed: false, unavailable: false, refreshError, identity };
 }
 /**
  * 自建上游取数（New API 首个实例）：站点根走 newapiConnection（卡片显式值优先，
  * 否则继承绑定路由的 baseURL），Key 走 identity 标准链（含继承的引用名）。
  * fetchJson 已把 401/403/404 翻成 RemoteError，这里按消息 remap 成可行动文案。
  */
 async fetchNewApiEntry(identity, settings, get) {
  const root = identity.root ?? this.newapiConnection(settings).root;
  if (!root) throw failure("subusage/credentials", "未配置 New API 站点地址：在 设置 → 订阅用量 → New API 的「连接与凭据」里填写站点根地址，或用手动匹配绑定一条带 baseURL 的自建路由");
  let body;
  try {
   body = await fetchNewApi({ root, key: identity.key, get, failure });
  } catch (error) {
   if (error?.code === "subusage/auth") throw newapiHttpError(401, failure);
   if (error?.code === "subusage/http" && /HTTP 404/.test(error?.message ?? "")) throw newapiHttpError(404, failure);
   throw error;
  }
  return normalizeNewApi(body, this.now(), windowApi);
 }
 /**
  * 一个条目的**数据源通道**：每一路上游端点独立取数、独立落暂存。
  *
  * 这是「读取」与「拉取」解耦的落点：整条 entry 判成功/失败是**聚合后的结论**，而某一路
  * 这次失败不该抹掉另一路已经读到的数据（典型：Z.ai 退订后套餐额度没有窗口，账户余额照常可读；
  * MiMo 没有 Token Plan 时余额接口仍然 200）。失败的那一路用上一次成功响应顶上并标 stale。
  *
  * 认证失败**不回落**：凭据被拒时拿旧数据顶上会掩盖「需要重新登录」这个真实状态。
  */
 sourceChannel(cacheKey, fingerprint, generation, identity) {
  const store = this.snapshot;
  if (!store || typeof cacheKey !== "string" || !cacheKey) return undefined;
  const hints = identity.source === "cookie" ? cookieSecrets(identity.key) : [identity.key];
  let open = true;
  const current = () => open && !this.disposed && generation === (this.generations.get(cacheKey) ?? 0) && this.fingerprints.get(cacheKey) === fingerprint;
  return {
   // Promise.all 因认证失败提前结束时，关闭该轮通道，拒绝后到的其它端点写回。
   close() { open = false; },
   /** @returns {Promise<{ body, stale: boolean }>} */
   async get(source, fetchFn) {
    try {
     const body = await fetchFn();
     // 与条目落盘同一道闸门：上游 body 本不该含凭据，但这是明文副本，宁可少留一路暂存。
     if (current() && body !== undefined && !hasSecretShape(body, hints)) store.putSource(cacheKey, source, body, fingerprint);
     return { body, stale: false };
    } catch (error) {
     if (error?.code === "subusage/auth" || error?.code === "subusage/no-key") throw error;
     const cached = store.getSource(cacheKey, source);
     if (!current() || cached?.fingerprint !== fingerprint) throw error;
     return { body: cached.body, stale: true, error };
    }
   }
  };
 }
 async fetchProvider(id, identity, settings, signal = this.controller.signal, sources) {
  const get = (url, headers, init) => fetchJson(this.fetcher, url, headers, signal, init);
  // 火山方舟额度走管控面 OpenAPI：POST 根路径 + Action/Version 在 query，鉴权是 AK/SK 签名。
  if (PROVIDERS[id].credentialKind === "volc") {
   const spec = PROVIDERS[id];
   const call = async (action, payload) => {
    const body = payload === undefined ? "{}" : JSON.stringify(payload);
    const signed = volcSignature({ accessKeyId: identity.key, secretAccessKey: identity.secret, action, host: spec.volcHost, region: spec.volcRegion, body });
    const response = await get(signed.url, signed.headers, { method: "POST", body, notSubscribed404: true });
    const apiError = volcError(response);
    // 「这个账号没有这份套餐」不是故障，是答案：实测没有 BytePlus Coding Plan 的账号会返回
    // HTTP 404 `NotFound.BillingType`（coding plan config is not exist），`OperationDenied.NotSubscribed`
    // 同义。把它当错误抛出去，界面上就多一张红色卡片；正确做法是回报 subscribed:false 让前端收起。
    if (apiError && /^(NotFound\.BillingType|OperationDenied\.NotSubscribed)$/.test(apiError.code)) return { notSubscribed: true };
    if (apiError) throw volcFailure(action, apiError);
    return response;
   };
   // 额度线分组标注（AFP 的日限额只覆盖视觉 / 语音模型与 Harness）由 volcengine.js 的解析器产出，
   // 这里是把它带进 wire 的唯一通道：windowRow 只认五个字段，漏掉 groupLabel 会让前端静默失去分组。
   const toWindows = parsed => windowApi.cascadeRateLimited(parsed.windows.map(w => ({ ...windowRow(w.kind, w.percent, w.resetsAt, w.percent >= 100 ? "rate-limited" : undefined, w.detail), ...(w.groupLabel ? { groupLabel: w.groupLabel } : {}) })));
   // 企业版/团队版：额度挂在席位上，先取 SeatID 再查该席位。
   if (spec.volcSeat) {
    const seatIds = parseVolcSeatIds(await call("ListSeatInfos", { Filter: {}, Scene: spec.volcScene, PageNum: 1, PageSize: 100 }));
    // 没有可读席位就是「这条团队版订阅用不上」——对用户而言与未订阅同义，如实回报以便前端收起。
    if (!seatIds.length) return { windows: [], extras: [{ kind: "plan", value: "该账号下没有可读的席位（或当前身份无权查看）" }], coverage: "partial", subscribed: false };
    const seatId = seatIds[0];
    // 多个席位时只看第一个，但如实说明总数，不假装看全了。
    const seatNote = seatIds.length > 1 ? `${seatId}（共 ${seatIds.length} 个席位）` : seatId;
    let parsed;
    try {
     parsed = spec.volcSeat === "agent"
      ? parseVolcSeatAfp(await call("GetSeatAFPUsage", { SeatIDs: [seatId] }))
      // GetSeatInfoUsage **确实有 Scene 参数**（官方契约 + ark-cli 源码一致）：Coding Plan 企业版传空字符串。
      // 传错值（如 "coding_plan"）会**静默返回空 SeatID 而不报错**，所以这里必须精确。
      : parseVolcSeatCoding(await call("GetSeatInfoUsage", { SeatID: seatId, Scene: "" }));
    } catch (error) { if (error instanceof RemoteError) throw error; throw failure("subusage/response", `火山方舟 ${spec.volcSeat === "agent" ? "GetSeatAFPUsage" : "GetSeatInfoUsage"} 的额度结构无法解析`); }
    const extras = [];
    if (parsed.plan) extras.push({ kind: "plan", value: parsed.plan });
    // 与个人版口径一致：没有窗口时说清「本周期没有可读额度」，而不是只给一个 partial 状态。
    extras.push({ kind: "account", value: parsed.windows.length ? `席位 ${seatNote}` : `席位 ${seatNote}（本周期没有可读的额度窗口）` });
    return { windows: toWindows(parsed), extras, coverage: parsed.windows.length ? "complete" : "partial", subscribed: parsed.subscribed === true };
   }
   const body = await call(spec.volcAction);
   if (body?.notSubscribed) return { windows: [], extras: [{ kind: "plan", value: "该账号没有订阅这个套餐" }], coverage: "complete", subscribed: false };
   let parsed;
   try { parsed = spec.volcAction === "GetAFPUsage" ? parseVolcAgentPlan(body) : parseVolcCodingPlan(body); }
   catch { throw failure("subusage/response", `火山方舟 ${spec.volcAction} 的额度结构无法解析`); }
   const windows = toWindows(parsed);
   const extras = [];
   if (parsed.plan) extras.push({ kind: "plan", value: parsed.plan });
   // HTTP 200 但窗口为空是「未订阅」，不是 0% 用量：显式说明，不画零额度的假象。
   else if (!windows.length) extras.push({ kind: "plan", value: parsed.subscribed ? "本周期暂无窗口数据" : "未检测到该套餐订阅" });
   // 订阅状态要**结构化**带出去，不能只写进 extras 文案：同一组 AK/SK 能查到名下所有套餐，
   // 界面上若把 4 条路由一律列出来，用户根本分不清哪个是哪个。前端据此收起没订阅的那些。
   return { windows, extras, coverage: windows.length ? "complete" : "partial", subscribed: parsed.subscribed === true };
  }
  const headers = { authorization: `Bearer ${identity.key}` };
  if (id === "synthetic") return normalizeSynthetic(await get("https://api.synthetic.new/v2/quotas", headers));
  if (id === "nanogpt") {
   const body = await get(identity.key.startsWith("sk-nano-mgmt-") ? "https://nano-gpt.com/api/management/v1/subscription/usage" : "https://api.nano-gpt.com/api/subscription/v1/usage", headers);
   // 余额走独立端点，且鉴权头是 x-api-key（不是 Bearer）；拿不到就静默降级，不影响配额展示。
   const balance = await get("https://nano-gpt.com/api/check-balance", { "x-api-key": identity.key }, { method: "POST", body: "{}" }).catch(() => undefined);
   return normalizeNanoGpt(body, balance);
  }
  if (id === "zai-coding") {
   // 国际站只接额度端点：余额端点（`/api/biz/account/query-customer-account-report`）的结构与币种
   // 还没有真实 Key 验证过，不凭路径相似就把未验证的响应读进来。
   // 单端点直接交给条目缓存处理失败，保留上次成功时间和原始退避。
   return normalizeZai(await get("https://api.z.ai/api/monitor/usage/quota/limit", { authorization: identity.key }));
  }
  if (id === "zai-coding-cn" || id === "zai-cn") {
   const general = id === "zai-cn";
   const type = general ? 1 : settings.zai.type;
   if (type === 2) {
    if (settings.zai.organization) headers["bigmodel-organization"] = settings.zai.organization;
    if (settings.zai.project) headers["bigmodel-project"] = settings.zai.project;
   }
   // 在写入各路暂存前识别业务失败。合法的空额度列表能说明套餐状态，但不能给旧余额续期。
   const validBalance = body => body?.success !== false && (body?.code === undefined || [200, "200"].includes(body.code)) && subscriptions.zaiBalanceExtras(body).length > 0;
   const [quota, balance] = await Promise.all([
    quotaSource(sources, "quota", async () => {
     const body = await get("https://open.bigmodel.cn/api/monitor/usage/quota/limit?type=" + type, headers);
     if (subscriptions.zaiQuotaStatus(body, windowApi, general) === "invalid") {
      throw failure("subusage/response", "Z.ai 用量响应不可读");
     }
     return body;
    }),
    quotaSource(sources, "balance", async () => {
     const body = await fetchZaiBalance(get, headers, general ? validBalance : undefined);
     if (!validBalance(body)) throw failure("subusage/response", "Z.ai 账户余额响应不可读");
     return body;
    })
   ]);
   const hasReading = subscriptions.zaiQuotaStatus(quota.body, windowApi, general) === "readable";
   const coverage = requireFreshQuota({ ...quota, hasReading }, balance);
   const result = normalizeZai(quota.body, windowApi, { general, balanceBody: balance.body, quotaStale: quota.stale, balanceStale: balance.stale });
   if (coverage === "partial") result.coverage = "partial";
   return result;
  }
  if (id === "kimi-coding") {
   const [body, me] = await Promise.all([get("https://api.kimi.com/coding/v1/usages", headers), get("https://api.kimi.com/coding/v1/me", headers).catch(() => undefined)]);
   return { windows: normalizeKimi(body), extras: typeof me?.user_level_name === "string" ? [{ kind: "plan", value: me.user_level_name }] : [] };
  }
  if (id === "opencode-go") return normalizeOpencodeGo(await get("https://opencode.ai/zen/go/v1/usage", headers));
   if (id === "minimax" || id === "minimax-cn") return normalizeMinimax(await get(PROVIDERS[id].usageUrl, headers));
  if (id === "siliconflow") return normalizeSiliconFlow(await get("https://api.siliconflow.cn/v1/user/info", headers));
  if (id === "deepseek") return normalizeDeepseekBalance(await get("https://api.deepseek.com/user/balance", headers));
   if (id === "deepseek-account") {
    const service = this.deepseekAccount();
    if (typeof service?.getBalance !== "function") throw failure("subusage/response", "本机 DeepSeek 账号余额服务不可用", true);
    const body = await withTimeout(service.getBalance({ version: VERSION, locale: "zh-CN", timezoneOffsetSeconds: -new Date().getTimezoneOffset() * 60 }), this.accountBalanceTimeoutMs, () => failure("subusage/network", "本机 DeepSeek 账号余额读取超时", true));
    if (body === null) throw failure("subusage/auth", "本机 DeepSeek 账号未登录或登录已失效，请在 DSH 账号与余额页面确认");
    return normalizeDeepseekAccountBalance(body);
   }
  if (id === "openrouter") {
   const keyBody = await get("https://openrouter.ai/api/v1/key", headers);
   // 余额端点对普通推理 key 会 403；这一次失败不影响 key 限额与用量的展示。
   const creditBody = await get("https://openrouter.ai/api/v1/credits", headers).catch(() => undefined);
   return normalizeOpenRouter(keyBody, creditBody);
  }
  // 余额型聚合商：单体 GET，单位换算在各 normalize 里显式做。
  if (id === "novita") return normalizeNovitaBalance(await get("https://api.novita.ai/openapi/v1/billing/balance/detail", headers));
  if (id === "hyperbolic") return normalizeHyperbolicBalance(await get("https://api.hyperbolic.ai/v2/customer/balance", headers));
  if (id === "deepinfra") return normalizeDeepinfraBalance(await get("https://api.deepinfra.com/payment/checklist?compute_owed=true", headers));
  if (id === "chutes") return normalizeChutesQuota(await get("https://api.chutes.ai/users/me/quota_usage/me", headers));
  // Ollama Cloud 的鉴权是裸 Authorization：这里显式覆盖掉通用 Bearer。
  if (id === "ollama-cloud") return normalizeOllamaCloudUsage(await get("https://ollama.com/api/usage", { authorization: identity.key }));
  if (id === "vercel-ai-gateway") return normalizeVercelCredits(await get("https://ai-gateway.vercel.sh/v1/credits", headers));
  if (id === "zenmux") {
   // 订阅配额与 PAYG 余额各拿各的：任一失败不影响另一个。
   const [subscription, balance] = await Promise.all([
    get("https://zenmux.ai/api/v1/management/subscription/detail", headers).catch(() => undefined),
    get("https://zenmux.ai/api/v1/management/payg/balance", headers).catch(() => undefined)
   ]);
   const data = normalizeZenmux(subscription, balance);
    if (subscription === undefined) {
     data.coverage = "partial";
     data.extras.push({ kind: "note", value: "余额已读取；套餐状态暂不可确认" });
    }
    return data;
  }
  // OpenDesign 的控制台额度接口是会话 Cookie 鉴权：显式覆盖通用 Bearer。
  if (id === "opendesign") {
   const cookie = typeof identity.key === "string" ? identity.key.trim() : "";
   // 用户通常整段复制 DevTools 里的 Cookie 头；不含 "=" 的值不可能是 Cookie，早点报清楚，
   // 免得「把 sk- 模型 Key 填进来了」被表现成一次莫名的 401。
   if (!cookie.includes("=")) throw failure("subusage/credentials", "OpenDesign 的凭据要填控制台会话 Cookie（形如 name=value; name2=value2）；模型调用用的 sk- API Key 查不到额度");
   const workspace = await openDesignWorkspace(get, cookie);
   const [usage, billing] = await Promise.allSettled([
    get(openDesignUsageUrl(workspace.id), { cookie }),
    workspace.type === "personal" ? get(OPEN_DESIGN_SUMMARY_URL, { cookie }) : Promise.resolve(undefined)
   ]);
   // 两池只对普通取数故障独立降级；认证失败不能被另一池成功结果掩盖。
   // 优先检查两端，防止先遇到的普通错误遮住认证错误，并阻止沿用旧额度。
   for (const result of [usage, billing]) {
    if (result.status === "rejected" && result.reason?.code === "subusage/auth") throw result.reason;
   }
   const summary = billing.status === "fulfilled" ? billing.value : undefined;
   let data;
   try {
    if (usage.status === "rejected") throw usage.reason;
    data = normalizeOpenDesign(usage.value, summary);
   } catch (error) {
    const extras = openDesignBilling(summary).extras;
    if (!extras.some(x => x.kind === "balance")) throw error;
    return { windows: [], extras: [...extras, { kind: "note", value: "钱包余额已读取；Design Plan 额度暂不可确认" }], coverage: "partial", balanceOk: true };
   }
   if (workspace.type !== "personal") data.extras.push({ kind: "note", value: "团队工作区或未知工作区：账号钱包口径未核实，暂不显示" });
   else if (!data.extras.some(x => x.kind === "balance")) {
    data.coverage = "partial";
    data.extras.push({ kind: "note", value: "Design Plan 额度已读取；钱包余额暂不可确认" });
   }
   return data;
  }
  // 中转聚合商：与推理**同一把 Key**，裸 GET + Bearer；端点登记在 PROVIDERS[id].usageUrl。
  if (id === "apigoto") return normalizeApigoto(await get(PROVIDERS[id].usageUrl, headers));
  if (id === NEWAPI_ID) return this.fetchNewApiEntry(identity, settings, get);
  if (id === "litellm") {
   // 地址是用户自己的 proxy；缺地址算「凭据不完整」，与缺 Key 一样给出可行动的指引。
   const root = litellmRoot(settings.litellm?.baseUrl);
   if (!root) throw failure("subusage/credentials", "未配置 LiteLLM 代理地址：在 设置 → 订阅用量 → LiteLLM 的「连接与凭据」里填写");
   const keyInfo = await get(`${root}/key/info`, headers);
   const own = keyInfo?.info && typeof keyInfo.info === "object" && !Array.isArray(keyInfo.info) ? keyInfo.info : {};
   // 更完整的预算视图在 user/team info；拿不到就退回 key 自身的 info。
   const scopes = [["team", own.team_id], ["user", own.user_id]].filter(([, value]) => typeof value === "string" && value.trim());
   const budgets = await Promise.all(scopes.map(async ([scope, value]) => {
     const body = await get(`${root}/${scope}/info?${scope}_id=${encodeURIComponent(value.trim())}`, headers).catch(() => undefined);
     return body ? body[`${scope}_info`] ? body : { [`${scope}_info`]: body } : undefined;
    }));
   const data = normalizeLitellm(keyInfo, budgets);
    if (budgets.some(body => body === undefined)) data.coverage = "partial";
    return data;
  }
  if (id === "commandcode") {
   // 与提供方插件同一凭据来源，但直连计费接口并行拉取：其 report() 会对每个账户
   // 串行 whoami + 三个端点（60 秒预算），作为药丸刷新来源太慢。仅并行读取余额与套餐/账期；请求头对齐其 accountHeaders。
   const billingHeaders = { ...headers, "accept-encoding": "identity", "x-command-code-version": COMMAND_CODE_CLI_VERSION, "x-cli-environment": "production" };
   // 0.20.1 主路径 /v1/billing，旧 /alpha 仅作回退（与提供方 api-routes 同口径）。
   const billing = (kind) => get(`${COMMAND_CODE_API_BASE}/v1/billing/${kind}`, billingHeaders)
    .catch(() => get(`${COMMAND_CODE_API_BASE}/alpha/billing/${kind}`, billingHeaders));
   const [credits, subscription] = await Promise.all([
    billing("credits"),
    billing("subscriptions").catch(() => undefined)
   ]);
   const data = normalizeCommandCode(credits, subscription);
    if (subscription === undefined) data.coverage = "partial";
    return data;
  }
  if (id === "xai-oauth") {
   // 登录文件里的 access token 短命（实测 6 小时量级），而 grok-kit 的自动刷新是懒触发：
   // 只有它自己聊天/搜索遇到过期才刷，没有后台定时器。本插件每分钟读一次用量，是最常发现
   // 过期的一方——若只读不刷，就会出现「Grok Kit 显示已登录、用量卡片显示已过期」的割裂。
   // 过期时借 grok-kit 的官方会话链续约（同一文件、同一把写锁、compare-and-write，不顶轮换）；
   // 兄弟插件不可用或刷新失败时，才退回可行动的手动提示。
   let grok = identity;
   if (grok.expiresAt && Date.parse(grok.expiresAt) <= this.now()) {
    const outcome = await this.renewGrokIdentity(grok, signal);
    if (outcome.renewed) grok = outcome.identity;
    else if (outcome.unavailable) throw failure("subusage/auth", `Grok 登录文件的 access token 已于 ${new Date(identity.expiresAt).toLocaleString("zh-CN")} 过期，但本机未能加载 dsh-grok-kit（≥0.2.0）的自动刷新链。用一次 Grok CLI（登录后发一条消息），或在 设置 → xAI Grok 里重新登录，都会刷新同一个文件（${GROK_AUTH_FILE}）。`);
    else {
     const reason = outcome.refreshError?.message ? String(outcome.refreshError.message).slice(0, 200) : "登录刷新链未返回新凭据";
     throw failure("subusage/auth", `Grok 登录已于 ${new Date(identity.expiresAt).toLocaleString("zh-CN")} 过期，尝试经 dsh-grok-kit 自动刷新失败：${reason}。通常需要重新登录：在 设置 → xAI Grok 重新登录，或运行 grok login（同一登录文件 ${GROK_AUTH_FILE}）。`);
    }
   }
   // 直连官方 Grok CLI 计费代理；X-XAI-Token-Auth 的取值是 token_header 字符串（xai-grok-cli）
   // 而非布尔，x-userid 取登录文件。套餐名走 /v1/settings（subscription_tier_display），
   // 失败不阻塞用量（回退 billing 响应里的 subscription_tier）。
   const grokHeaders = { authorization: `Bearer ${grok.key}`, "x-xai-token-auth": GROK_TOKEN_AUTH, "x-grok-client-version": GROK_CLIENT_VERSION, ...(grok.userId ? { "x-userid": grok.userId } : {}) };
   // REST `?format=credits` 优先；部分 X 订阅迁移账号上该格式会 500（序列化失败），
   // 再用同一 OAuth Bearer 打 grok.com 的 GetGrokCreditsConfig gRPC-web。鉴权失败不回退。
   const [creditsResult, settings] = await Promise.all([
    get(`${GROK_API_BASE}/billing?format=credits`, grokHeaders).then(body => ({ ok: true, body })).catch(error => ({ ok: false, error })),
    get(`${GROK_API_BASE}/settings`, grokHeaders).catch(() => undefined)
   ]);
   let billing;
   let fromGrpc = false;
   if (creditsResult.ok) {
     billing = creditsResult.body;
     const data = normalizeSuperGrok(billing, settings);
     if (data.windows.length) return data;
     // REST 的缺省百分比本身仍是未知；补查 consumer protobuf，确认活跃周期的隐式零。
     // 可选补查限时 6s；失败/周期不匹配保留 REST 的余额、套餐与重置信息。
     try {
      const verified = await fetchGrokCreditsGrpc(this.fetcher, grokHeaders, signal, () => this.now(), 6000);
      const original = billing.config.currentPeriod, current = verified.config.currentPeriod;
      if (numeric(verified.config.creditUsagePercent) && original?.type === current?.type
       && typeof original?.start === "string" && typeof current?.start === "string"
       && Date.parse(original.start) === Date.parse(current.start)
       && Date.parse(original.end) === Date.parse(current.end)) {
       return normalizeSuperGrok({ ...billing, config: { ...billing.config, creditUsagePercent: verified.config.creditUsagePercent } }, settings);
      }
     } catch { return data; } // 可选核验失败不抹掉已读取的 REST 部分数据。
     return data;
    }
   else if (grokCreditsFallbackable(creditsResult.error)) {
    try { billing = await fetchGrokCreditsGrpc(this.fetcher, grokHeaders, signal, () => this.now()); fromGrpc = true; }
    catch { throw creditsResult.error; }
   } else throw creditsResult.error;
   try { return normalizeSuperGrok(billing, settings); }
   catch (error) { if (fromGrpc) throw creditsResult.error; throw error; }
  }
  if (id === "openai-codex") {
   // ChatGPT 后端私有接口：Bearer 是 Codex CLI 的 OAuth access token，不是 OPENAI_API_KEY。
   return normalizeCodexUsage(await get(`${CODEX_API_BASE}/wham/usage`, { ...headers, ...(identity.accountId ? { "ChatGPT-Account-Id": identity.accountId } : {}) }));
  }
  if (id === "github-copilot") {
   // 私有接口：认长期 GitHub OAuth token，scheme 是 `token` 而不是 Bearer。
   return normalizeCopilotUsage(await get(`https://${identity.apiHost ?? "api.github.com"}/copilot_internal/user`, { ...COPILOT_HEADERS, authorization: `token ${identity.key}`, "x-github-api-version": "2025-04-01" }));
  }
  if (id === "devin") {
   // 官方 GetUserStatus：Connect JSON 协议（POST + Connect-Protocol-Version），凭据放在元数据里
   // 而不是 Authorization 头——这是 devin 插件与官方 CLI 的同一套调用口径。
   const server = devinServerUrl(identity.server) ?? DEVIN_DEFAULT_SERVER;
   const metadata = { ideName: "devin-cli", ideVersion: DEVIN_CLI_VERSION, extensionName: "devin-cli", extensionVersion: DEVIN_CLI_VERSION, apiKey: identity.key, locale: "en", os: process.platform === "win32" ? "windows" : process.platform };
   let body;
   try {
    body = await get(`${server}${DEVIN_USER_STATUS_RPC}`, { "content-type": "application/json", "connect-protocol-version": "1" }, { method: "POST", body: JSON.stringify({ metadata }) });
   } catch (error) {
    // 上游拒绝登录态时说清去哪儿重登，而不是只留一句「登录或凭据已失效」。
    if (error?.code === "subusage/auth") throw failure("subusage/auth", DEVIN_SIGNED_OUT_MESSAGE);
    throw error;
   }
   return normalizeDevin(body, this.now(), windowApi);
  }
  const base = "https://platform.xiaomimimo.com/api/v1";
  const h = { cookie: identity.key, origin: "https://platform.xiaomimimo.com", referer: "https://platform.xiaomimimo.com/#/console/balance", "x-timezone": "UTC+08:00" };
  // 三路独立取数：余额 / 套餐详情 / 套餐用量各是一路上游端点，走数据源通道——
  // 某一路这次失败（非认证）用上次成功响应顶上并标 stale，不牵连另外两路。
  const pickMimo = (name, path) => quotaSource(sources, name, async () => {
   const body = await get(base + path, h);
   if (body?.success === false || [false, 500, "500"].includes(body?.code)) throw failure("subusage/response", "MiMo 接口返回失败");
   if (name === "balance" && !subscriptions.mimoBalance(body)) throw failure("subusage/response", "MiMo 余额响应不可读");
   if (name === "usage") {
    const { pool, emptyGroups } = subscriptions.mimoUsagePools(body);
    if (!emptyGroups && (body?.data?.usage !== undefined || body?.data?.monthUsage !== undefined) && !windowApi.numeric(pool?.percent)) throw failure("subusage/response", "MiMo 用量响应不可读");
   }
   return body;
  });
  const [bal, detail, usage] = await Promise.all([pickMimo("balance", "/balance"), pickMimo("plan", "/tokenPlan/detail"), pickMimo("usage", "/tokenPlan/usage")]);
  // 套餐名或到期日不能独自证明本次读到了额度。
  const { pool } = subscriptions.mimoUsagePools(usage.body);
  const coverage = requireFreshQuota({ ...usage, hasReading: !!pool && pool.limit !== 0 }, bal);
  const usageError = usage.error;
  // 普通刷新与登录验证都经过这里：服务端字段不可信，缓存前去除 Cookie 回显。
  const data = redactSecret(normalizeMimo(bal.body, detail.body, usage.body), identity.key);
  if (usageError) data.usageError = usageError;
  // 有任何一路用的是上次的暂存：数据仍可展示，但覆盖度要说清是部分。
  if (coverage === "partial" || detail.stale || detail.error) data.coverage = "partial";
  return data;
 }
 /**
  * Command Code 的多账户清单与当前激活项，读自提供方插件的 settings namespace（llm-commandcode）。
  * id/label 规则与 Client 的 commandCodeAccountList 完全一致：默认账户固定 id "default"（label 用人读
  * 文案），额外账户 id 取其凭据引用名（apiKeyEnv）、label 空白回退 `Account N`；无凭据引用与登记未完成
  * （phase 非 naming）的账户不列。
  * 与提供方插件 slots() 的**唯一差异**：它额外支持 `accounts[].apiKey` 字面 Key 账户（id `account-N`），
  * 本插件**不支持**——那种 Key 只存在提供方自己的配置里，按引用名解析不到（identity() 也没有字面 Key
  * 分支），列出来只会选中即 no-key。Client 侧同样跳过，两端口径因此保持一致。
  * activeAccount 为空、为 "auto" 或指向已消失的账户时都按**自动轮换**处理（与其 preferredId 同义）。
  * 读不到（settings 服务未挂载 / namespace 不存在）返回 null，调用方退回单账户模式。
  */
 commandCodeAccountPlan() {
  try {
   // redactSecrets：本插件只读这几个非秘密字段，但提供方配置里可能存在手写的字面 apiKey
   // （role "secret"）；带上它就只剥离秘密字段（apiKeyEnv 是 credential-ref，不受影响），
   // 字面 Key 不会进到本插件的内存里。
   const rows = this.settingsService?.describe?.({ redactSecrets: true });
   const row = Array.isArray(rows) ? rows.find(item => item?.ns === COMMAND_CODE_SETTINGS_NS) : undefined;
   if (!row) return null;
   const value = row.value && typeof row.value === "object" ? row.value : {};
   const tasks = Array.isArray(value.accountEnrollmentTasks) ? value.accountEnrollmentTasks : [];
   const accounts = [{ id: "default", label: "默认账户" }];
   const seen = new Set(["default"]);
   for (const [index, account] of (Array.isArray(value.accounts) ? value.accounts : []).entries()) {
    const ref = typeof account?.apiKeyEnv === "string" && account.apiKeyEnv.trim() !== "" ? account.apiKeyEnv.trim() : void 0;
    if (ref === void 0) continue;
    // 同一个引用名出现两次（配置被手改过）时只列一次：否则同账户会出两行、还会多打一份计费请求。
    if (seen.has(ref)) continue;
    if (tasks.some(task => task?.ref === ref && task.phase !== "naming")) continue;
    seen.add(ref);
    accounts.push({ id: ref, label: typeof account.label === "string" && account.label.trim() !== "" ? account.label.trim() : `Account ${index + 2}` });
   }
   const raw = typeof value.activeAccount === "string" ? value.activeAccount.trim() : "";
   const activeId = raw !== "" && accounts.some(account => account.id === raw) ? raw : "";
   return { mode: activeId === "" ? "auto" : "fixed", activeId, accounts: accounts.map(account => ({ ...account, active: account.id === activeId })) };
  } catch { return null; }
 }
 /**
  * 自动轮换模式下的**轮换池健康摘要**：UI 通道（read/refresh）默认只回顶层 Key 单账户，
  * 用户看到的是乐观数字，但实际请求会落到池中任意账户——默认账户健康不代表池健康
  * （其余账户可能已全部 5h 限额）。这里复用各账户自己的缓存并行读一遍，把摘要挂到默认
  * 账户 entry 上，Client 仅在 auto 模式渲染。固定模式（activeId 非空）返回 null。
  *
  * 业务口径（不能简单取「池中最紧张账户」）：各账户是**独立配额**，轮换器会避开已限额的
  * 账户，所以单账户限额不是立即失败信号。只有「所有有凭据的账户都限额」才是池耗尽：
  *   healthy  = ok 且没有 rate-limited 窗口
  *   blocked  = ok 但至少一个窗口 rate-limited（容量降级，仍可能成功）
  *   unusable = no-key/no-cookie/disabled/error（读不到或没凭据，不计入有效容量）
  * 池里没有任何有凭据的账户时 exhausted=false（那是「未配置」，由默认 entry 的 no-key 表达）。
  */
 async commandCodePool(settings, force, defaultEntry) {
  const plan = this.commandCodeAccountPlan();
  if (!plan || plan.mode !== "auto") return null;
  // 默认账户那条 entry 已由调用方读过（避免重复一发），其余账户各自命中 provider() 的 TTL/
  // inflight 缓存，因此每分钟的自动刷新不会真的打 N 次计费接口。
  const readOne = async (account) => {
   if (account.id === "default") return defaultEntry;
   try { return await this.provider("commandcode", settings, force, account.id); }
   catch { return { ...this.base("commandcode", "none", settings, account.id), state: "error", errorCode: "subusage/internal", error: "读取用量失败", windows: [], extras: [] }; }
  };
  const entries = await Promise.all(plan.accounts.map(account => readOne(account)));
  const accounts = plan.accounts.map((account, index) => {
   const entry = entries[index];
   const windows = Array.isArray(entry?.windows) ? entry.windows : [];
   const ok = entry?.state === "ok";
   const paid = entry?.availability === "paygo";
   const limited = entry?.availability === "blocked" || windows.some(w => w.status === "rate-limited");
   const known = paid || entry?.coverage !== "partial" && windows.length > 0;
   return {
    id: account.id, label: account.label, active: account.active === true,
    state: entry?.state ?? "error", errorCode: entry?.errorCode, windows,
    // usable：读到了且没有任何限额窗口；blocked：读到了但有窗口限额（容量降级，仍可能成功）。
    usable: ok && (paid || known && !limited),
     ...(ok && !known && !limited ? { availability: "unknown" } : entry?.availability ? { availability: entry.availability } : {}),
    blocked: ok && !paid && limited
   };
  });
  // 「有效容量」= usable + blocked（真的有凭据且读到了额度的账户）；no-key/error/disabled 不算。
  const capable = accounts.filter(a => a.usable || a.blocked);
  const available = accounts.filter(a => a.usable).length;
  const blockedCount = accounts.filter(a => a.blocked).length;
  const unusableCount = accounts.length - available - blockedCount;
  const exhausted = capable.length > 0 && capable.every(a => a.blocked) && !accounts.some(a => a.state === "error" || a.availability === "unknown");
  return { mode: "auto", total: accounts.length, available, blockedCount, unusableCount, exhausted, accounts };
 }
 invalidateCacheKey(key) {
  this.generations.set(key, (this.generations.get(key) ?? 0) + 1);
  this.cache.delete(key);
  this.inflight.delete(key);
  this.fingerprints.delete(key);
  this.snapshot?.delete(key);
  this.clearRetry(key);
 }
 /** 额外引用可能还在解析，或仅有一路暂存、没有成功条目。一起失效。 */
 invalidateProvider(id) {
  const keys = new Set([id]);
  for (const map of [this.cache, this.inflight, this.fingerprints, this.generations, this.snapshot?.sources]) {
   if (map) for (const key of map.keys()) if (key.startsWith(id + "@")) keys.add(key);
  }
  for (const key of keys) this.invalidateCacheKey(key);
 }
 /** 注册查询身份时同时检查启动时恢复的行，避免换号后第一次失败仍留下旧账号的磁盘数据。 */
 selectCache(cacheKey, fingerprint) {
  const prior = this.fingerprints.get(cacheKey) ?? this.cache.get(cacheKey)?.fingerprint;
  if (prior !== undefined && prior !== fingerprint) this.invalidateCacheKey(cacheKey);
  this.fingerprints.set(cacheKey, fingerprint);
  return { generation: this.generations.get(cacheKey) ?? 0, cached: this.cache.get(cacheKey) };
 }
 /** 内置和自定义连接共享同一套暂存、认证失效及退避规则。 */
 rememberQuota(cacheKey, row, rerun) {
  this.cache.set(cacheKey, row);
  this.scheduleRetry(cacheKey, rerun);
  if (!this.snapshot) return;
  const { entry, fingerprint, at } = row;
  if (entry.keySource === "account-service" || ["no-key", "no-cookie", "disabled"].includes(entry.state)
   || ["subusage/auth", "subusage/mimo-renew-failed"].includes(entry.errorCode)) {
   this.snapshot.delete(cacheKey);
   return;
  }
  if (entry.state !== "ok") return;
  // 部分成功可能还带本轮的错误说明，失败元数据不落盘。
  const { error, errorCode, retryable, ...data } = entry;
  const forDisk = wireJson({ ...data, retryable: false });
  if (hasSecretShape(forDisk)) {
   this.snapshot.delete(cacheKey);
   this.ctx.logger?.warn?.("dsh-subusage: 条目含疑似凭据形态，跳过暂存落盘");
  } else this.snapshot.put(cacheKey, { entry: forDisk, at, fingerprint });
 }
 /**
  * 可重试失败的自动重拉调度：retryAt 只回答「多久以内别再来」，本身没有任何人到点去执行它——
  * 打开设置一片红、非得手动刷新，缺的就是这一半。每次写缓存行后调用本方法：retryAt>0 就排一个
  * 计时器到点重拉（走 provider()/instanceProvider() 全链路：缓存命中、退避、inflight 去重、代次
  * 保护原样生效，与 UI 触发的刷新共用同一份记账）；retryAt<=0（成功或非可重试错误）与缓存行
  * 被删（禁用/凭据变化/失效/暂存无此行）即撤销。重拉失败会再次走这里按失败计数递增退避。
  * 计时器句柄存入 map 便于比对：clearTimeout 在回调已在途时拦不住，已排队的回调跑进来发现
  * 自己不是最新登记的那只就丢弃——「新排期覆盖旧排期」靠这句保证幂等。
  */
 clearRetry(cacheKey) {
  const pending = this.retryTimers.get(cacheKey);
  if (pending !== undefined) this.clearTimer(pending);
  this.retryTimers.delete(cacheKey);
 }
 scheduleRetry(cacheKey, rerun) {
  this.clearRetry(cacheKey);
  const row = this.cache.get(cacheKey);
  if (this.disposed || !row || !(row.retryAt > 0)) return;
  // 延迟取 max(retryAt, at+TTL)：缓存命中条件是 retryAt 未到 || 年龄在 TTL 内——在 retryAt 单独
  // 触发会撞上 TTL 照样命中缓存空跑；两者都过了才是「正常读取真的会再发请求」的时刻。
  const due = Math.max(row.retryAt, row.at + TTL);
  const handle = this.scheduleTimer(() => {
   if (this.retryTimers.get(cacheKey) !== handle) return;
   this.retryTimers.delete(cacheKey);
   return Promise.resolve().then(rerun).catch(() => {});
  }, Math.max(0, due - this.now()));
  handle?.unref?.(); // 额度重试不该把宿主进程吊着不退
  this.retryTimers.set(cacheKey, handle);
 }
 /**
  * 后台扫描：拉取不再挂在 UI 事件上（打开设置页 / 点刷新）才有第一次上游请求。插件启动后
  * sweepWarmupMs 做一轮全量，之后每 sweepIntervalMs 续一轮，让缓存自己保鲜、可重试失败的
  * 退避计时器自己长出来——UI 只读暂存，永远不背「第一次拉取」的责任。默认关、apply() 开启。
  */
 clearSweep() {
  if (this.sweepTimer !== undefined) this.clearTimer(this.sweepTimer);
  this.sweepTimer = undefined;
 }
 startSweep() {
  this.clearSweep();
  if (this.disposed || !(this.sweepIntervalMs > 0)) return;
  const handle = this.scheduleTimer(() => { this.sweepTimer = undefined; return this.sweep(); }, Math.max(0, this.sweepWarmupMs));
  handle?.unref?.();
  this.sweepTimer = handle;
 }
 sweepSkip(id, settings) {
  if (isIngestId(id)) return true;
  const inst = (settings.instances ?? []).find(item => item.id === id);
  if (inst ? inst.enabled === false : !providerEnabled(settings, id)) return true;
  // 已有结论的廉价状态不必每轮重判：凭据缺席/disabled 只随 invalidateProvider 失效（那里连缓存行一起删）；
  // 不可重试错误同理（auth 失败按既定语义不自动重试，等用户换凭据或 invalidate）。loading 不跳过——
  // 重启后暂存只回放 ok 条目，loading 恰恰是冷启动最需要补的那批。
  const entry = this.cache.get(providerCacheKey(id))?.entry;
  return entry?.state === "no-key" || entry?.state === "no-cookie" || entry?.state === "disabled" || (entry?.state === "error" && entry?.retryable === false);
 }
 async sweep() {
  if (this.disposed) return;
  try {
   const settings = this.load();
   const ids = [...IDS, ...(settings.instances ?? []).map(inst => inst.id)].filter(id => !this.sweepSkip(id, settings));
   if (ids.length) await this.refresh({ providerIds: ids, force: false });
  } catch { /* 单轮失败不影响下一轮；逐 provider 的记账由 refresh/provider 内部各自完成 */ }
  finally { if (!this.disposed && this.sweepIntervalMs > 0) { this.sweepWarmupMs = this.sweepIntervalMs; this.startSweep(); } }
 }
 /**
  * 某条目的暂存视图：内存缓存优先（启动时已用磁盘暂存回填），没有就回 loading。
  * 超出 TTL 的标记 `freshness: "stale"` 并保留 `lastSuccessAt`，让 UI 说清「这是上次的读数」。
  */
 snapshotEntry(id, settings, account = "") {
  if (isIngestId(id)) return this.ingestProvider(id, settings);
  const instance = (settings.instances ?? []).find(row => row.id === id);
  const enabled = instance ? instance.enabled !== false : providerEnabled(settings, id);
  // 本机账号服务没有稳定会话标识，不能回放上个账号的余额。
  const cached = enabled && id !== "deepseek-account" ? this.cache.get(providerCacheKey(id, account)) : null;
  const finalize = entry => {
   if (instance) return finalizeInstanceEntry(entry, instance, settings);
   const value = canonicalizeEntry(entry);
   return settings.displayProfiles?.[id] ? applyDisplayProfile(value, settings.displayProfiles[id]) : value;
  };
  if (!cached) {
   const base = instance ? buildInstanceBaseEntry(instance, { source: "none" }, this.now()) : this.base(id, "none", settings, account);
   return finalize({ ...base, state: enabled ? "loading" : "disabled", windows: [], extras: [] });
  }
  const entry = this.currentCookieStatus(cached.entry, settings);
  if (entry.state !== "ok") return finalize(entry);
  const now = this.now();
  return finalize({
   ...entry,
   freshness: now >= cached.at && now - cached.at < TTL && !resetDue(cached, now) ? entry.freshness ?? "fresh" : "stale",
   lastSuccessAt: entry.lastSuccessAt ?? new Date(cached.at).toISOString(),
   ...(cached.fromDisk ? { retainPrevious: false } : {})
  });
 }
 currentCookieStatus(entry, settings) {
  if (entry.providerId !== "xiaomi-token-plan-cn") return entry;
  const { cookieExpiresAt, cookieRenewable, ...usage } = entry;
  return { ...usage, ...this.mimoCookieStatus(settings) };
 }
 base(id, source, settings, account = "") {
  // MiMo 会话 Cookie 自签发起 24 小时有效；到期时间随每条 entry 下发，供药丸与设置页倒计时。
  // commandcode 记录本条用量所属账户（default 或额外账户引用名），供弹层标注与测试核对。
  const shown = id === "commandcode" ? { account: account !== "" ? account : "default" } : {};
  return { providerId: id, label: PROVIDERS[id].label, envName: PROVIDERS[id].envName, keySource: source, apiDetected: source === "none" ? null : true, coverage: "partial", freshness: "unknown", lastSuccessAt: null, lastAttemptAt: new Date(this.now()).toISOString(), retryable: false, retainPrevious: false, ...shown, ...(id === "xiaomi-token-plan-cn" ? this.mimoCookieStatus(settings) : {}) };
 }
 async provider(id, settings, force, account = "") {
  // 被动接入：数据在 IngestStore 里，不拉取、不缓存、不算凭据——直接按当前位置给。
  if (isIngestId(id)) return this.ingestProvider(id, settings);
  // MiMo 扫码登录留有续期材料时，控制台 Cookie 临近到期就在取数前静默续期（用户无感）；
  // 续期失败才把失败原因带到条目里，由界面提示重新扫码。
  let renewFailure;
  if (id === "xiaomi-token-plan-cn" && !account && providerEnabled(settings, id)) { const renewed = await this.mimoRenewIfDue(settings); settings = renewed.settings; renewFailure = renewed.failure; }
  // 缓存/inflight/fingerprint 都按**账户**分键：Command Code 的多账户各占一份，
  // 读取全部账户时不会互相驱逐缓存（见 providerCacheKey）。
  const cacheKey = providerCacheKey(id, account);
  const startedGeneration = this.generations.get(cacheKey) ?? 0;
  if (cacheKey !== id) this.generations.set(cacheKey, startedGeneration);
  let identity;
  // identity 解析依赖凭据服务/登录文件读取，可能像 HTTP 一样永久挂起：套上与 fetchJson 同量级
  // 的超时。超时不等于凭据失效——不清 Cookie、不用 subusage/credentials（client 的
  // /auth|credential/ 判定会把它导去重新登录/凭据编辑入口），而是独立 errorCode 的可读条目。
  // 只让这一家及时返回，不拖死整批 Promise.all；挂起的原始 promise 由 race 持有，之后
  // settle 也被静默丢弃（含其 reject，handler 已注册，不会变成 unhandledRejection）。
  try { identity = await withTimeout(this.identity(id, settings, account), this.identityTimeoutMs, () => failure("subusage/identity-timeout", `凭据解析超时（${Math.round(this.identityTimeoutMs / 1000)} 秒无响应）：凭据服务或登录文件读取未返回，请稍后重试`)); }
  catch (e) {
   const timedOut = e?.code === "subusage/identity-timeout";
   if (!this.disposed && startedGeneration === (this.generations.get(cacheKey) ?? 0)) {
    this.cache.delete(cacheKey); this.clearRetry(cacheKey);
   }
    const base = this.base(id, "none", settings, account);
    if (!providerEnabled(settings, id)) return canonicalizeEntry({ ...base, state: "disabled", windows: [], extras: [] });
    const codexHint = id === "openai-codex" && e?.code === "subusage/credential" ? "请在 Codex Subscription 或 Codex Connect 设置中检查活动账号登录" : "无法解析凭据";
    return canonicalizeEntry({ ...base, state: "error", errorCode: timedOut ? "subusage/identity-timeout" : "subusage/credentials", error: timedOut ? e.message : codexHint });
  }
  if (this.disposed) throw failure("subusage/disposed", "服务已卸载");
  if (startedGeneration !== (this.generations.get(cacheKey) ?? 0)) {
   const latest = this.load();
   if (account && id !== "commandcode" && !latest.keyRefs[id]?.includes(account)) throw failure("subusage/config-changed", "读取期间凭据引用已移除");
   return this.provider(id, latest, force, account);
  }
  if (!providerEnabled(settings, id)) {
   if (this.cache.has(cacheKey) || this.fingerprints.has(cacheKey) || this.snapshot?.sources.has(cacheKey)) this.invalidateCacheKey(cacheKey);
   return canonicalizeEntry({ ...this.base(id, identity.source, settings, account), ...(identity.ref ? { keyRef: identity.ref } : {}), state: "disabled", apiDetected: !!identity.key || identity.source === "account-service", windows: [], extras: [] });
  }
  // fingerprint 计入账户选择：切换账户后同 id 缓存/inflight 不串账（不同账户 key 必不同）；
  // 空串与 "default" 同为默认账户，归一后共享缓存。
  if (id === NEWAPI_ID) identity.root = this.newapiConnection(settings).root;
  let fingerprint = providerFingerprint(id, identity, settings, account);
  const { generation, cached } = this.selectCache(cacheKey, fingerprint);
  // 账号服务不提供会话指纹，也不读取其 token：每次查询复用其实时余额链，不跨账号复用本插件缓存。
  let previous = identity.source !== "account-service" && cached?.fingerprint === fingerprint ? cached : undefined;
  const active = this.inflight.get(cacheKey);
  if (active?.fingerprint === fingerprint && active.generation === generation) return active.promise;
  if (canReuse(previous, this.now(), force)) {
   const cachedEntry = canonicalizeEntry(this.currentCookieStatus(previous.entry, settings));
   return settings?.displayProfiles?.[id] ? applyDisplayProfile(cachedEntry, settings.displayProfiles[id]) : cachedEntry;
  }
  const promise = (async () => {
   let base = { ...this.base(id, identity.source, settings, account), ...(identity.ref ? { keyRef: identity.ref } : {}) }; let entry; let retryAt = 0; let failures = previous?.failures ?? 0;
   if (!identity.key && identity.source !== "account-service") entry = { ...base, apiDetected: false, state: id === "xiaomi-token-plan-cn" ? "no-cookie" : "no-key", error: id === "xiaomi-token-plan-cn" ? "需登录或粘贴 Cookie" : id === "commandcode" ? (account && account !== "default" ? `未检测到账户 ${account} 的 Key：确认提供方插件已保存该账户的凭据（凭据服务或启动环境中无引用 ${account}）` : "未检测到 Key：可在 设置 → Command Code 登录、运行 cmd login，或使用 COMMANDCODE_API_KEY（凭据服务/启动环境）") : account ? `未检测到引用 ${account} 的 Key：确认凭据库或环境变量里有这个引用，或在设置里删掉该监控项` : id === "deepseek-account" ? "未检测到本机 DeepSeek 账号登录：请在 DSH 设置 → 账号与余额登录；此入口不使用 API Key" : id === "xai-oauth" ? "未检测到 Grok 登录：可在 设置 → Grok Kit（xAI OAuth）登录、运行 grok login（共享登录文件 ~/.grok/auth.json）" : id === "openai-codex" ? "未检测到 Codex 订阅登录：在 Codex Subscription 或 Codex Connect 设置页登录，或运行 codex login 完成 ChatGPT 登录（登录文件需为 $CODEX_HOME/auth.json 或 ~/.codex/auth.json，且 auth_mode 为 chatgpt；API Key 模式取不到订阅额度）" : id === "github-copilot" ? "未检测到 GitHub Copilot 登录：在 设置 → GitHub Copilot（dsh-copilot-auth）完成设备码登录；额度读取复用该登录的 OAuth 记录，本插件不保存凭据" : id === "devin" ? "未检测到 Devin 登录：在 设置 → Devin Provider 完成登录（浏览器 PKCE、devin CLI 或 API Key 任一种），本插件复用它的登录态读取额度" : PROVIDERS[id].credentialKind === "volc" ? "未配置火山方舟 AK/SK：额度查询要 IAM Access Key（VOLC_ACCESSKEY / VOLC_SECRETKEY，或在本页填写），不是推理用的方舟 API Key" : "未配置 API Key", errorCode: "subusage/no-key" };
   // 续期失败且控制台 Cookie 已经过期：不再拿过期 Cookie 去请求上游，直接给出续期失败的原因。
   else if (renewFailure && settings.xiaomi.expiresAt > 0 && settings.xiaomi.expiresAt <= this.now()) {
    const network = renewFailure.code !== "auth"; // 网络 / 接口形状异常都会自动重试，只有 passToken 被拒才要求重新扫码
    entry = { ...base, state: "error", errorCode: network ? "subusage/mimo-renew-network" : "subusage/mimo-renew-failed", error: renewFailure.message, retryable: network, retainPrevious: false, ...(network ? {} : { renewFailed: true }) };
    if (network) retryAt = Math.max(renewFailure.until ?? 0, this.now() + 2000);
   }
   else try {
    let data;
    const sources = this.sourceChannel(cacheKey, fingerprint, generation, identity);
    try { data = await this.fetchProvider(id, identity, settings, undefined, sources); }
    catch (rejected) {
     sources?.close();
     // 上游拒绝 Cookie（早于 24 小时被撤销、或本地计时不准）：有续期材料就换一张新的再读一次，只重试这一次。
     if (id !== "xiaomi-token-plan-cn" || account || rejected?.code !== "subusage/auth") throw rejected;
     // 已被拒绝的会话不能在换票失败时再拿来兜底，迟到的旧请求也不能删除新会话的读数。
     if (this.disposed || generation !== (this.generations.get(cacheKey) ?? 0)) throw rejected;
     this.snapshot?.delete(cacheKey);
     this.cache.delete(cacheKey);
     this.clearRetry(cacheKey);
     previous = undefined;
     const renewed = await this.mimoRenewIfDue(settings, "rejected");
     if (this.disposed || generation !== (this.generations.get(cacheKey) ?? 0)) throw rejected;
     if (!renewed.renewed) throw renewed.failure ? failure(renewed.failure.code !== "auth" ? "subusage/mimo-renew-network" : "subusage/mimo-renew-failed", renewed.failure.message, renewed.failure.code !== "auth") : rejected;
     settings = renewed.settings;
     identity = { key: settings.xiaomi.cookie.trim(), source: "cookie" };
     fingerprint = providerFingerprint(id, identity, settings, account);
     this.fingerprints.set(cacheKey, fingerprint);
     const pending = this.inflight.get(cacheKey);
     if (pending?.generation === generation) pending.fingerprint = fingerprint;
     base = this.base(id, "cookie", settings, account);
     const retrySources = this.sourceChannel(cacheKey, fingerprint, generation, identity);
     try { data = await this.fetchProvider(id, identity, settings, undefined, retrySources); }
     finally { retrySources?.close(); }
    }
    const usageError = data.usageError; delete data.usageError;
    entry = { ...base, ...data, state: "ok", coverage: data.coverage ?? "complete", freshness: "fresh", lastSuccessAt: new Date(this.now()).toISOString() }; failures = 0;
    if (usageError) { entry.errorCode = usageError.code; entry.error = usageError.message; entry.retryable = usageError.details?.retryable === true; if (entry.retryable) retryAt = this.now() + Math.max(2000, usageError.details?.retryAfterMs ?? 0); }
   } catch (e) {
    const temporary = e instanceof RemoteError && e.details?.retryable === true;
    const retain = temporary && !!previous?.entry.lastSuccessAt;
    entry = { ...base, state: "error", error: e instanceof RemoteError ? sanitizeUpstreamMessage(e.message, [identity?.key].filter(k => typeof k === "string" && k.trim())) : "用量响应无效", errorCode: e instanceof RemoteError ? e.code : "subusage/response", retryable: temporary, retainPrevious: retain, ...(e?.code === "subusage/mimo-renew-failed" ? { renewFailed: true } : {}) };
    if (retain) Object.assign(entry, { windows: previous.entry.windows, extras: previous.entry.extras, quotas: previous.entry.quotas, coverage: previous.entry.coverage, freshness: "stale", lastSuccessAt: previous.entry.lastSuccessAt });
    failures++;
    if (temporary) retryAt = this.now() + Math.max(e.details?.retryAfterMs ?? 0, Math.min(300000, 1000 * 2 ** Math.min(failures, 8)));
   }
   entry = canonicalizeEntry(entry);
   if (!this.disposed && generation === (this.generations.get(cacheKey) ?? 0)) {
    this.rememberQuota(cacheKey, { fingerprint, entry, at: this.now(), retryAt, failures },
     () => this.provider(id, this.load(), false, account));
   }
   if (this.disposed || generation !== (this.generations.get(cacheKey) ?? 0)) return canonicalizeEntry({ ...this.base(id, "none", settings, account), state: "error", errorCode: "subusage/config-changed", error: "读取期间配置已改变，请刷新" });
   return settings?.displayProfiles?.[id] ? applyDisplayProfile(entry, settings.displayProfiles[id]) : entry;
  })();
  this.inflight.set(cacheKey, { fingerprint, generation, promise });
  try { return await promise; } finally { if (this.inflight.get(cacheKey)?.promise === promise) this.inflight.delete(cacheKey); }
 }
 /** 声明式连接实例（ConnectionInstance：sub2api / litellm / custom-http）的统一查询与缓存。 */
 async instanceProvider(instance, settings, force, targetRef = "") {
  const id = instance.id;
  const cacheKey = providerCacheKey(id, targetRef);
  const startedGeneration = this.generations.get(cacheKey) ?? 0;
  if (cacheKey !== id) this.generations.set(cacheKey, startedGeneration);
  let identity;
  try {
   identity = await withTimeout(
    resolveInstanceIdentity(instance, settings, {
     resolveCredentialByName: async name => (await this.credentialByName(name))?.value,
     resolveEnvironment: async name => (await this.environmentByName(name))?.value
    }, targetRef),
    this.identityTimeoutMs,
    () => failure("subusage/identity-timeout", `凭据解析超时（${Math.round(this.identityTimeoutMs / 1000)} 秒无响应）`)
   );
  } catch (e) {
   const timedOut = e?.code === "subusage/identity-timeout";
   if (!this.disposed && startedGeneration === (this.generations.get(cacheKey) ?? 0)) {
    this.cache.delete(cacheKey); this.clearRetry(cacheKey);
   }
   return finalizeInstanceEntry({
    ...buildInstanceBaseEntry(instance, { source: "none" }, this.now()),
    state: "error",
    errorCode: timedOut ? "subusage/identity-timeout" : "subusage/credentials",
    error: timedOut ? e.message : "无法解析凭据",
    windows: [],
    extras: []
   }, instance, settings);
  }
  if (this.disposed) throw failure("subusage/disposed", "服务已卸载");
  // 代次不一致说明设置已变：拿最新配置重跑，但不能用旧 instance 对象
  //（它仍带着已删除的 routeIds / 已清的秘密引用）——按 id 从最新 settings 里重取。
  if (startedGeneration !== (this.generations.get(cacheKey) ?? 0)) {
   const latest = this.load();
   const freshInstance = (latest.instances ?? []).find(item => item.id === id);
   if (!freshInstance || (targetRef && !freshInstance.credentialRefs.includes(targetRef))) {
    throw failure("subusage/config-changed", "读取期间连接或凭据引用已移除");
   }
   return this.instanceProvider(freshInstance, latest, force, targetRef);
  }
  if (instance.enabled === false) {
   if (this.cache.has(cacheKey) || this.fingerprints.has(cacheKey) || this.snapshot?.sources.has(cacheKey)) this.invalidateCacheKey(cacheKey);
   return finalizeInstanceEntry({
    ...buildInstanceBaseEntry(instance, identity, this.now()),
    state: "disabled",
    apiDetected: Boolean(identity.key) || instance.authKind === "none",
    windows: [],
    extras: []
   }, instance, settings);
  }
  const fingerprint = hash(instanceFingerprintPayload(instance, identity, settings));
  const { generation, cached: previous } = this.selectCache(cacheKey, fingerprint);
  const active = this.inflight.get(cacheKey);
  if (active?.fingerprint === fingerprint && active.generation === generation) return active.promise;
  if (canReuse(previous, this.now(), force)) {
   return finalizeInstanceEntry(previous.entry, instance, settings);
  }
  const promise = (async () => {
   const base = buildInstanceBaseEntry(instance, identity, this.now());
   let entry;
   let retryAt = 0;
   let failures = previous?.failures ?? 0;
   if (!identity.key && instance.authKind !== "none") {
    entry = {
     ...base,
     apiDetected: false,
     state: instance.authKind === "cookie" ? "no-cookie" : "no-key",
     errorCode: "subusage/no-key",
     error: targetRef ? `未检测到引用 ${targetRef} 的凭据` : instance.authKind === "cookie" ? "未配置 Cookie" : "未配置 API Key 或凭据引用",
     windows: [],
     extras: []
    };
   } else {
    try {
     const data = await fetchDeclarativeInstanceData(instance, identity, { fetch: this.fetcher, signal: this.controller.signal, now: this.now });
     entry = {
      ...base,
      ...data,
      state: "ok",
      coverage: data.coverage ?? "complete",
      freshness: "fresh",
      lastSuccessAt: new Date(this.now()).toISOString()
     };
     failures = 0;
    } catch (e) {
     const temporary = e?.retryable === true || (e instanceof RemoteError && e.details?.retryable === true);
     const retain = temporary && !!previous?.entry.lastSuccessAt;
     entry = {
      ...base,
      state: "error",
      error: typeof e?.message === "string" && e.message.trim() ? sanitizeUpstreamMessage(e.message, [identity?.key].filter(k => typeof k === "string" && k.trim())) : "用量响应无效",
      errorCode: typeof e?.code === "string" ? e.code : "subusage/response",
      retryable: temporary,
      retainPrevious: retain,
      windows: [],
      extras: []
     };
     if (retain) {
      Object.assign(entry, {
       windows: previous.entry.windows,
       extras: previous.entry.extras,
       quotas: previous.entry.quotas,
       coverage: previous.entry.coverage,
       freshness: "stale",
       lastSuccessAt: previous.entry.lastSuccessAt
      });
     }
     failures++;
     if (temporary) {
      const retryAfterMs = e?.retryAfterMs ?? e?.details?.retryAfterMs ?? 0;
      retryAt = this.now() + Math.max(retryAfterMs, Math.min(300000, 1000 * 2 ** Math.min(failures, 8)));
     }
    }
   }
   entry = canonicalizeEntry(entry);
   if (!this.disposed && generation === (this.generations.get(cacheKey) ?? 0)) {
    this.rememberQuota(cacheKey, { fingerprint, entry, at: this.now(), retryAt, failures }, () => {
     const latest = this.load();
     const fresh = (latest.instances ?? []).find(item => item.id === id);
     return fresh ? this.instanceProvider(fresh, latest, false, targetRef) : null;
    });
   }
   if (this.disposed || generation !== (this.generations.get(cacheKey) ?? 0)) {
    return finalizeInstanceEntry({
     ...base,
     state: "error",
     errorCode: "subusage/config-changed",
     error: "读取期间配置已改变，请刷新",
     windows: [],
     extras: []
    }, instance, settings);
   }
   return finalizeInstanceEntry(entry, instance, settings);
  })();
  this.inflight.set(cacheKey, { fingerprint, generation, promise });
  try { return await promise; } finally { if (this.inflight.get(cacheKey)?.promise === promise) this.inflight.delete(cacheKey); }
 }
 /**
  * 多 Key 监控：为配置了额外引用名的 provider 或自定义实例各读一遍，挂到主条目的 `keyAccounts`。
  * 主条目始终是解析链按「路由实际 apiKeyEnv → 额外引用名 → 内置名」选出的那一把 Key
  * （药丸/用量面板只认它）；额外 Key 只用于查看额度，不参与药丸选择。
  */
 async withKeyAccounts(settings, force, entry, inst) {
  const id = entry.providerId;
  const refs = (inst?.credentialRefs ?? settings.keyRefs[id] ?? []).filter(ref => ref !== entry.keyRef);
  if (!refs.length || entry.state === "disabled") return entry;
  const accounts = await Promise.all(refs.map(ref => (
   inst
    ? this.instanceProvider(inst, settings, force, ref).catch(() => ({ ...buildInstanceBaseEntry(inst, { source: "none", ref }, this.now()), state: "error", errorCode: "subusage/internal", error: "读取用量失败", windows: [], extras: [] }))
    : this.provider(id, settings, force, ref).catch(() => ({ ...this.base(id, "none", settings, ref), keyRef: ref, state: "error", errorCode: "subusage/internal", error: "读取用量失败", windows: [], extras: [] }))
  )));
  const withKeys = {
   ...entry,
   keyAccounts: accounts.map(account => canonicalizeEntry({
    ref: account.keyRef ?? "",
    state: account.state,
    keySource: account.keySource,
    subject: { kind: "key", ...(account.keyRef ? { id: account.keyRef } : {}) },
    ...(account.coverage ? { coverage: account.coverage } : {}),
    ...(account.freshness ? { freshness: account.freshness } : {}),
    ...(Array.isArray(account.quotas) ? { quotas: account.quotas } : {}),
    windows: Array.isArray(account.windows) ? account.windows : [],
    extras: Array.isArray(account.extras) ? account.extras : [],
    active: false,
    ...(account.error ? { error: account.error } : {})
   }))
  };
  const profile = settings?.displayProfiles?.[entry.providerId];
  return profile ? applyDisplayProfile(withKeys, profile) : withKeys;
 }
 /**
  * 兄弟插件联动项取数。三种结果：
  * - `null`：提供方插件没装 / 没加载 / 版本旧 / 该区域未登录，顺带读的全量查询里就不该出现这一行；
  * - 条目：按 `normalizeAntigravity` / `normalizeTrae` 折算好的额度；
  * - error 条目：被点名却没检测到取数通道、超时或抛异常——如实说「这次没读到」并给出下一步，
  *   而不是让整份报告一起失败，也不是回一个空列表。
  */
  async linkedProvider(id, force, explicit = false, quiet = false, routeId, source) {
  const meta = LINKED_PROVIDERS[id];
  if (!meta) return null;
  // 本次允许读的来源：路由绑定优先（药丸知道当前模型路由），否则主来源组；已剔除用户停用的来源。
  // 空数组 = 这轮没有可用来源（全部被停用 / 绑定到了不支持它的来源），按缺席处理。
  const sources = this.linkedSourcesFor(id, routeId);
  // 逐项联动开关（Antigravity 仍走既有独立开关）同时约束 quota() 与药丸 readLinked()；
  // 关闭与缺席同口径静默——药丸不显示条目，点名查询也不顶出「已关闭」行。
  if (!linkedEnabled(this.load(), id)) return null;
  const failed = error => {
   const message = typeof error === "string" && error.trim() ? error : error instanceof Error && error.message ? error.message : `${meta.label} 额度读取失败`;
   return canonicalizeEntry({ providerId: id, label: meta.label, state: "error", windows: [], extras: [], coverage: "partial", freshness: "unknown", error: message });
  };
  let channeled;
  try {
    channeled = await withTimeout(Promise.resolve(this.linkedSnapshot(id, force, sources, source)), this.linkedTimeoutMs, () => failure("subusage/timeout", `${meta.label} 额度读取超过 ${Math.round(this.linkedTimeoutMs / 1000)} 秒仍未返回（提供方插件首次取数可能更慢），稍后重试`));
  } catch (error) {
   // 页面代取的「还缺一条响应」不是失败：它要一路抛到 linkedStep 去换 URL。
   if (error instanceof MissingLinkedRequest) throw error;
   if (!linkedEnabled(this.load(), id)) return null;
   // 默认的全量查询遇到超时不出条目：对方冷启动可能要 45s，一次超时不该在本插件默认报告里
   // 顶出一条 error（对方的缓存随后会被后台填上，下次查询即可命中）。**点名的查询仍如实报**，
   // 否则用户问「Trae 还剩多少」会得到一个看起来像「没登录」的空结果。
   if (quiet && error?.code === "subusage/timeout") return null;
   return failed(error);
  }
   // 关闭后的成功、缺席和失败响应都不能重新带出条目。
   if (!linkedEnabled(this.load(), id)) return null;
   if (!channeled) {
   if (!explicit) return null;
     if (meta.via === "ofm") return failed("未检测到 OFM 的只读额度接口：请启用 Our Free Model，并确认宿主支持 Connection 进程内 Fetch 分发。");
       if (meta.via === "magpie") return failed("未检测到本机 Magpie 聚合网关：请安装并运行 yetone/magpie（默认 http://127.0.0.1:3425）。网关启动后上游各订阅的额度卡片会自动出现在这里。");
     if (meta.via === "local") return failed(`未检测到本机 ${meta.label} 账号；请在提供方登录后重试（本插件只读，不替你登录）。`);
     return failed(id === ANTIGRAVITY_ID
    ? "Antigravity 额度来自 Antigravity 提供方插件，但本机没有检测到可用通道：请安装并登录 dsh-tool-antigravity（antigravityAuth 服务）或 dsh-antigravity-acp（agyQuota 服务），重启 DSH 后这条会自动出现。"
     : meta.via === "workbuddy-route" ? "WorkBuddy 额度来自 dsh-connect-workbuddy 的账号查询接口，但未检测到可用入口；请在提供方启用对应区域并完成登录。"
     : meta.via === "desktop-route" ? `${meta.label} 未检测到可用额度入口；请启用 dsh-${meta.channel}-connect 并完成登录${sources.includes("ofm") ? "，或把这条路由的来源绑定到 Our Free Model" : ""}。`
     : `Trae 额度来自 dsh-connect-trae 插件的只读路由 ${TRAE_PLUGIN_USAGE_ROUTE}，但本机没有这条路由：插件未安装、未启用，或版本较旧。装好并重启 DSH 后这条会自动出现。`);
  }
  const { channel, snapshot } = channeled;
  try {
    if (channel === "desktop-route") return snapshot ? canonicalizeEntry(snapshot) : (explicit ? failed("独立插件尚未登录，请在提供方完成登录") : null);
    if (channel === "ofm-auto") {
     const entry = normalizeOfm(snapshot, `ofm-${meta.channel}`, this.now());
     if (entry) return canonicalizeEntry({ ...entry, providerId: id, linkedAccounts: entry.linkedAccounts?.map(account => ({ ...account, providerId: id })), [QUOTA_SOURCE]: `ofm:${meta.channel}` });
     return explicit ? failed("Our Free Model 此渠道没有可读账号；请在提供方登录并启用账号。") : null;
    }
    const entry = channel === "magpie" ? this.magpieEntry(snapshot)
     : channel === "ofm" ? normalizeOfm(snapshot, id, this.now())
     : channel === "agyQuota" ? normalizeAntigravity(snapshot)
     : channel === "antigravityAuth" ? normalizeAntigravityAuthView(snapshot)
     : channel === "workbuddy-route" ? normalizeWorkBuddy(snapshot, id, this.now())
     : channel === "local" ? normalizeLocalBalances(snapshot, id, LOCAL_CHANNELS[meta.channel ?? id] ?? meta.label, this.now())
     : normalizeTrae(snapshot, id, this.now());
    if (entry) return canonicalizeEntry({ ...entry, ...(channel === "local" ? { [QUOTA_SOURCE]: `local:${meta.channel ?? id}` } : channel === "ofm" ? { [QUOTA_SOURCE]: `ofm:${meta.channel}` } : {}) });
   // 认得出通道、但该区域未登录 / 没有企业账号：顺带查询里不出条目，点名时要说清为什么没有数字。
   if (!explicit) return null;
    if (meta.via === "ofm") return failed("OFM 此渠道没有启用的账号；请在提供方登录并启用账号。");
    if (meta.via === "workbuddy-route") return failed("这个区域还没有登录 WorkBuddy：请在 dsh-connect-workbuddy 设置页登录对应区域。");
   if (id === ANTIGRAVITY_ID) return failed("Antigravity 还没有登录：在 dsh-tool-antigravity 的设置卡片里完成 Google 授权（或运行 /antigravity-auth login）后即可读到额度。");
   return failed(meta.panel === "enterprise"
    ? "本机没有 Trae 企业版账号：企业租户额度只能由企业账号读取（在 设置 → Trae 卡片的企业版 tab 绑定）。"
    : "这个区域还没有登录 Trae：在 设置 → Trae 卡片登录对应区域（或在 Trae 客户端登录）后即可读到额度。");
  } catch (error) { if (error instanceof MissingLinkedRequest) throw error; return failed(error); }
 }
 /**
  * 联动项的原始快照：按通道分发，返回 `{ channel, snapshot }`；所有通道都缺席时返回 null。
  * Antigravity 有两个互不相干的提供方插件（agyQuota 信息更全，优先；antigravityAuth 回退），
  * 它们读的是同一份 Google Antigravity 配额，只取第一个在场通道，绝不并列两条。
   */
  /**
   * Magpie 快照 → 条目：cards 归一化成 linkedAccounts 行（一张上游订阅卡一行），
   * 再把 usage/requests + concurrency 折成 `routeContext` 路由上下文（药丸的模板端口）：
   * - live：concurrency.active 里 agent=dsh 的在途请求（auto 组**正在**走的实际上游）；
   * - recent：usage/requests 里最近一次 dsh 请求（auto 组的**上一次**命中，或在用固定模型的当前路由）。
   * DSH 不发 X-Magpie-Session，`/v1/magpie/route?session=` 用不了；这两份日志是唯一口径。
   * 都拿不到时置空对象：字段在场仍声明「这条通道有路由口径」，前端如实说「暂无路由记录」，不猜。
   */
  magpieEntry(snapshot) {
   const entry = normalizeMagpie(snapshot?.cards, MAGPIE_ID, LINKED_PROVIDERS.magpie.label, this.now());
   if (!entry) return null;
   const live = Array.isArray(snapshot?.concurrency?.active)
    ? snapshot.concurrency.active.find(row => row && row.agent === "dsh" && typeof row.provider === "string" && row.provider)
    : undefined;
   const recent = magpieRouteContext(snapshot?.usage, entry.linkedAccounts);
   // 同一张卡在 quota() 展开后按「来源 + accountId」去重（将来有别的 magpie 入口时不重复报）。
   entry[QUOTA_SOURCE] = "magpie";
   // 模型目录：auto/* 组模型 → owned_by 分组（按模型名归组，不是 routeContext 的
   // 上次路由 provider）；前端用它把「当前选中的模型」映射到命中卡，无路由记录时
   // 也能按模型所属分组挑卡。只下发 id/owned_by 两个必要字段。
   const models = Array.isArray(snapshot?.models?.data)
   // owned_by 缺席的模型不能写成 `owned_by: undefined`：wire 的非 lossless JSON 值。
    ? snapshot.models.data.map(m => ({ id: m?.id, ...(typeof m?.owned_by === "string" && m.owned_by ? { owned_by: m.owned_by } : {}) })).filter(m => typeof m.id === "string" && m.id)
    : [];
   if (models.length) entry.models = models;
   // routeContext 是药丸的模板端口：通道在场必设（无日志也设空对象），
   // 前端按字段在场与否决定渲染，不查 providerId。
   entry.routeContext = {};
   if (live) {
    // live 与 recent 不能逐字段拼接：上次请求的 cardId/account/model/status/at 都属于旧路由，
    // 只覆盖 provider 会把前端重新指回旧卡。concurrency 没报告的字段就缺席，不用日志补猜。
    const provider = live.provider.trim();
    const req = typeof live.model === "string" ? live.model.trim() : "";
    const account = typeof live.providerAccount === "string" ? live.providerAccount.trim() : "";
    const served = typeof live.served === "string" ? live.served.trim() : "";
    const candidates = entry.linkedAccounts.filter(row => row.providerGroup === provider);
    const card = (account ? candidates.find(row => (row.user && account.includes(row.user)) || row.account === account) : null)
     ?? (candidates.length === 1 ? candidates[0] : undefined);
    entry.routeContext = {
     live: true, provider, providerName: card?.providerName || candidates[0]?.providerName || provider,
     ...(account ? { account } : {}), ...(served ? { model: served } : {}),
     ...(req ? { req, group: /^auto\/|^group\//.test(req) } : {}),
     ...(typeof live.phase === "string" && live.phase ? { phase: live.phase } : {}),
     ...(card ? { cardId: card.accountId } : {})
    };
   } else if (recent) entry.routeContext = { ...recent };
   return entry;
  }
  /** 解一个 Trae 凭据文件里的全部账号；解密失败（客户端换了格式）返回 undefined，让直取安静回退。 */
  localTraeCredentials(file) {
   const cached = this.traeCredentials.get(file), time = this.now();
   if (cached && time >= cached.at && time - cached.at < 60000) return cached.value;
   const value = readTraeCredentials(file, { readFile: (path, encoding) => this.io.readFileSync(path, encoding) });
   if (value?.length) this.traeCredentials.set(file, { at: time, value });
   else this.traeCredentials.delete(file);
   return value;
  }
  /**
   * 直取用到的账号索引：`$DSH_HOME/channel-pack/state.json` 的 `accounts[].credentialRef`。
   * 只读文件名与 ref，不读凭据本身（凭据由凭据服务按 ref 解析）。
   * 索引缺失或损坏时返回空数组，让直取安静地让位给其它来源。
   */
  localAccountRefs(channel) {
   // Trae 的登录态在它自己客户端的 storage.json 里，不在 channel-pack 账号索引中。
   // 这里只探测文件存在性；解密与字段解析在 resolve 里做。
   if (channel === "trae") {
    for (const file of this.traeStoragePaths) {
     const rows = this.localTraeCredentials(file);
     // 国际版池没有 CN 账号时不能就此收手：CN 登录可能只在客户端 storage.json 里，继续看下一个来源。
     if (!rows?.some(row => String(row.region ?? "CN").toUpperCase() === "CN")) continue;
     return rows.map((row, index) => ({
      ref: `trae-auth:${file}#${index}`,
      accountId: row.userId ? `trae-${row.userId}` : `trae-${index}`,
      nickname: row.nickname ?? "",
     }));
    }
    return [];
   }
   try {
    const doc = JSON.parse(this.io.readFileSync(this.localAccountsFile, "utf8"));
    const rows = Array.isArray(doc?.accounts) ? doc.accounts : [];
    return rows
     // 不过滤 `enabled`：它只表示 EAC 不自动选号，凭据本身仍然可读（本机 ZCode 就是 enabled:false）。
     .filter(row => row && row.provider === channel && typeof row.credentialRef === "string" && row.credentialRef)
     .map(row => ({ ref: row.credentialRef, accountId: typeof row.id === "string" ? row.id : "", nickname: typeof row.nickname === "string" ? row.nickname : "" }));
   } catch { return []; }
  }
  /**
   * 联动项的原始快照：按**来源**分发，返回 `{ channel, snapshot }`；本次允许的来源都缺席时返回 null。
   *
   * 来源是 `resolveLinkedSources()` 算出的有序数组（local / plugin / ofm / magpie）。
   * 与改造前的关键差别：**这里不再有「自动回退」**——未绑定路由时数组里只有「本机直取 + 该条目
   * 原生来源」，缺数据就返回 null 让调用方报缺席，不会静默换成 OFM 的读数
   * 顶上一份别的账号（可能还是别的单位）的数字。要用别的来源，必须在设置里显式绑定。
   */
  async linkedSnapshot(id, force, sources, source) {
   const meta = LINKED_PROVIDERS[id];
   if (!meta) return null;
   // 未给 sources（直接调用 / 老调用点）按主来源组处理；显式给的数组照用——
   // **空数组**表示「本次没有可用来源」（全部被停用或绑定到了不支持它的来源），不能当成「没指定」。
   const plan = Array.isArray(sources) ? sources : defaultSourceOrder(meta, { id, localChannels: LOCAL_CHANNELS });
   for (const key of plan) {
    const hit = await this.linkedSource(id, meta, key, force, source);
    if (hit) return hit;
   }
   return null;
  }
  /** 单个来源的读取。缺席（未装 / 未登录 / 没有这个方法）返回 null，不抛错：缺席不是失败。 */
  async linkedSource(id, meta, key, force, source) {
   if (key === "local") {
    // 本机直取：本机凭据库里有这个渠道的账号时，自己调上游，完全不经兄弟插件的 HTTP 路由。
    // 判定用 `meta.channel`（OFM 渠道的 provider 名就是它），这样 `raccoon` 与 `ofm-raccoon`
    // 两条联动项共用同一份直取结果。
    const localChannel = Object.hasOwn(LOCAL_CHANNELS, id) ? id : Object.hasOwn(LOCAL_CHANNELS, meta.channel ?? "") ? meta.channel : undefined;
    if (!localChannel) return null;
    // 页面代取的后续轮次（source.continuation）里，首轮刚确认过「直取读不到」：短时间内不再对上游重试，
    // 否则一次刷新会在每一轮都重复请求同一个失败的上游。首轮与普通读取不受影响，重新登录后下一轮立即恢复。
    const missedAt = source?.continuation ? this.localMisses.get(localChannel) : undefined;
    const skip = missedAt !== undefined && this.now() >= missedAt && this.now() - missedAt < 15000;
    const local = skip ? undefined : await this.localRead(localChannel, force && !source?.continuation).catch(() => undefined);
    if (local) { this.localMisses.delete(localChannel); return { channel: "local", snapshot: local }; }
    if (source && !skip) this.localMisses.set(localChannel, this.now());
    return null;
   }
   if (key === "plugin") {
    // 兄弟插件的登录态。页面代取（source）与宿主直读走**同一条**归一化路径：
    // 原始响应由渲染进程带浏览器凭据取回，这里只把它当数据源，否则只要缺一次数据，
    // 药丸就会静默消失，「该去哪儿登录」那些话全都用不上。
    if (meta.via === "desktop-route") {
     if (source) {
      const raw = await source(meta.channel, "status", {});
      // 404 = 插件没装（真缺席）：返回 null，由调用方按缺席处理（**不再自动换来源**）。
      if (raw === undefined) return null;
      // 插件在场但未登录：**不换来源**，归一化返回 null 交给 linkedProvider 报「尚未登录」。
      return { channel: "desktop-route", snapshot: normalizeDesktopUsage(raw, meta.channel, this.now()) };
     }
     const snapshot = await this.desktopUsage.read(meta.channel, force);
     return snapshot !== undefined ? { channel: "desktop-route", snapshot } : null;
    }
    if (meta.via === "trae-route" || meta.via === "workbuddy-route") {
     const plugin = meta.via === "trae-route" ? "trae" : "workbuddy";
     if (source) {
      const snapshot = await this.connect.readAccounts(plugin, meta.panel, source);
      return snapshot ? { channel: meta.via, snapshot } : null;
     }
     const snapshot = meta.via === "trae-route" ? await this.traeUsage(meta.panel, force) : await this.workBuddyRead(meta.panel, force);
     // undefined 表示对方只读路由根本不存在（插件没装 / web 服务器没绑端口），与「读取失败」区分：
     // 不能包成 { channel, snapshot: undefined }，否则会被当成在场通道进入归一化并顶出错误行。
     return snapshot ? { channel: meta.via, snapshot } : null;
    }
    // Antigravity：两个互不相干的提供方插件读同一份 Google 配额（agyQuota 信息更全，优先；
    // antigravityAuth 其次），只取第一个在场通道，绝不并列两条。
    for (const channel of meta.channels ?? [meta.via]) {
     if (channel === "agyQuota") {
      const snapshot = await this.antigravityQuota(force);
      if (snapshot) return { channel, snapshot };
     } else if (channel === "antigravityAuth") {
      const snapshot = await this.antigravityAuthQuota(force);
      if (snapshot) return { channel, snapshot };
     }
    }
    return null;
   }
   if (key === "ofm") {
    const snapshot = await this.ofmRead(meta.channel, force);
    if (!snapshot) return null;
    // 原生 OFM 条目用 "ofm"（providerId 就是自己）；别的来源改读 OFM 时用 "ofm-auto"，
    // 归一化会把 providerId 改回这条联动项的 id。
    return { channel: meta.via === "ofm" ? "ofm" : "ofm-auto", snapshot };
   }
   if (key === "magpie") {
    // 网关不在场 = 通道缺席（静默 / 点名给安装指引）；在场返回 { cards, usage, concurrency } 快照。
    // 读取失败（5xx / 非 JSON）同样让位给 linkedProvider 的缺席指引：网关半挂时顶一张红卡片
    // 只会挡住「装一个就好」的答案；真实取数错误由各卡片自带的 error 字段表达。
    const snapshot = await this.magpieRead(force, this.requestSignal()).catch(() => undefined);
    return snapshot ? { channel: "magpie", snapshot } : null;
   }
   return null;
  }
  /** 某联动项本次允许读的来源（有序）：路由绑定优先，否则主来源组；已剔除停用项。 */
  linkedSourcesFor(id, routeId) {
   return resolveLinkedSources(LINKED_PROVIDERS[id], this.load()?.sources, routeId, { id, localChannels: LOCAL_CHANNELS });
  }
 /**
  * Trae 面板的用量快照（`TraeWebUsage`），带 60 秒缓存。
  * 对方路由每次都会真去上游取数，所以连问两次不该打两次；`force` 绕过缓存。
  * 返回 `undefined` 表示**通道不存在**（插件没装 / 本机 web 服务器还没绑端口），与「读取失败」区分开。
  */
 async traeUsage(panel, force) {
   return this.traeRead(panel, force);
 }
 /**
  * 生产取数路径：问**本机** web 服务器要 dsh-connect-trae 那条只读路由。
  * 路由自身只校验 loopback（`origin` 缺省或指向本机都放行），所以这里显式带上自己的回环 origin，
  * 既过它的校验，也不依赖「没有 Origin 头」这种默认行为。
  * 404 = 插件没装（通道不存在，返回 undefined）；其它非 2xx 才算一次真实失败。
  */
  async fetchTraeUsage(panel) { return this.fetchConnectUsage("trae", "usage", { region: panel }); }
  async fetchConnectUsage(plugin, endpoint, query) {
   const desktop = ["raccoon", "loomy"].includes(plugin);
   if (!(desktop ? endpoint === "status" : ["trae", "workbuddy"].includes(plugin) && ["usage", "account-status", "account-credits"].includes(endpoint))) throw failure("subusage/response", "不支持的提供方额度接口");
  const origin = this.webServerOrigin();
  if (!origin) return undefined;
   const url = new URL(`/plugins/${desktop ? `dsh-${plugin}-connect` : `dsh-connect-${plugin}`}/${endpoint}`, origin);
   for (const [key, value] of Object.entries(query || {})) if (["region", "accountId", "detail"].includes(key) && typeof value === "string") url.searchParams.set(key, value);
  // 对方的校验只看 Origin 的 hostname 是不是本机。webServer 绑在局域网地址时，带上那个 Origin
  // 反而会被判成 403，所以**只在回环时显式带**；不带 Origin 也能过（对方视缺省为放行）。
  const headers = isLoopbackOrigin(origin) ? { accept: "application/json", origin } : { accept: "application/json" };
  // 与 fetchJson 同口径：请求本身必须可取消。`linkedProvider` 的预算只是「不再等它」，
  // 没有这个 signal 的话，对方路由挂起时连接会一直挂着，`dispose()` 也收不回来。
  const response = await this.fetcher(url, { headers, signal: this.requestSignal() });
  if (response?.status === 404) return undefined;
   if (!response?.ok) throw failure("subusage/transport", `dsh-connect-${plugin} 的用量接口返回 HTTP ${response?.status ?? "?"}`);
  const text = await response.text();
  let body;
   try { body = JSON.parse(text); } catch { throw failure("subusage/response", `dsh-connect-${plugin} 的用量接口没有返回 JSON`); }
   if (body && typeof body === "object" && typeof body.error === "string") throw failure("subusage/transport", `dsh-connect-${plugin} 的用量接口读取失败`);
  return body;
 }
 /** 联动请求的取消信号：随 `dispose()` abort，并在联动预算用尽时自断。 */
 requestSignal() {
  const timeout = AbortSignal.timeout(this.linkedTimeoutMs);
  if (typeof AbortSignal.any !== "function") return timeout;
  return AbortSignal.any([this.controller.signal, timeout]);
 }
 /** 本机 web 服务器的回环 origin（如 `http://127.0.0.1:3080`）；未绑定或服务缺席时返回 undefined。 */
 webServerOrigin() {
  const web = this.ctx?.get?.("webServer", false);
  if (!web || typeof web.getOrigin !== "function") return undefined;
  try {
   const origin = web.getOrigin();
   return typeof origin === "string" && origin ? origin : undefined;
  } catch { return undefined; }
 }
 // 对外只读额度视图：供其他插件（ctx.get("subUsage").quota(...)）与 subusage_quota 工具使用。
 // **刻意不返回 settings，也不返回 keySource / apiDetected**：第三方消费者只需要额度，
 // 不需要知道本机配了哪些凭据，更不该拿到任何与 Key 相关的字段。
 /**
  * 被动接入入口：其它插件把额度数据推过来。
  *
  * 调用方式（同进程 Cordis 服务）：`ctx.get("subUsage").ingest({ source, label?, windows, extras, ttlMs? })`。
  * 数据会持久化到 `<config 目录>/dsh-subusage-ingest.json`，并作为一张独立的 provider 卡
  * （provider id = `ingest:<source>`）出现在工具报告与设置页里。本插件不主动取数、不重试、
  * 不了解对方上游；`ttlMs` 只影响卡片上的「多久没更新」标注，不会把卡片藏起来。
  *
  * 返回值永不带 undefined（调用方也是 DSH，RPC 返回值要过 lossless 校验）。
  */
 ingest(payload) {
  if (this.disposed) return { ok: false, error: "服务已卸载" };
  if (!this.ingestStore) return { ok: false, error: "被动接入未启用（ingestPath: null）" };
   try {
    if (this.load().ingest.accepting === false) return { ok: false, error: "接收其他插件上报已关闭" };
   } catch { return { ok: false, error: "无法读取额度上报设置" }; }
  const parsed = parseIngestPayload(payload, this.now);
  if (parsed.error) return { ok: false, error: parsed.error };
  const record = parsed.record;
   const committed = this.ingestStore.put(record);
   if (!committed.ok) return committed;
   return { ok: true, source: record.source, providerId: `${INGEST_PREFIX}${record.source}`, receivedAt: committed.receivedAt };
 }
 /** 撤回一个被动接入的源（数据一并删掉）。 */
 revokeIngest(source) {
   if (this.disposed) return { ok: false, error: "服务已卸载" };
  if (!this.ingestStore) return { ok: false, error: "被动接入未启用" };
  if (!isValidIngestSource(source)) return { ok: false, error: "source 非法" };
   return this.ingestStore.delete(source);
 }
 /** 当前所有被动接入的源（按 source 名排序）。 */
 listIngest() {
  if (!this.ingestStore) return { sources: [] };
  return {
   sources: this.ingestStore.list().map(record => ({
    source: record.source,
    label: record.label,
    state: record.state,
    receivedAt: record.receivedAt,
     expiresAt: record.receivedAt + INGEST_RETENTION_MS,
    ...(record.ttlMs !== undefined ? { ttlMs: record.ttlMs } : {}),
    ...(record.error ? { error: record.error } : {})
   }))
  };
 }
 /** 全量查询要带上的被动源 id（隐藏的不带）。 */
 enabledIngestIds(settings) {
  if (!this.ingestStore) return [];
  const hidden = new Set(Array.isArray(settings?.ingest?.hidden) ? settings.ingest.hidden : []);
  return this.ingestStore.list().filter(record => !hidden.has(record.source)).map(record => `${INGEST_PREFIX}${record.source}`);
 }
 /** 单条被动源 → QuotaEntry。源不存在 / 被隐藏都回一条可读的 error 条目，不静默缺席。 */
 ingestProvider(id, settings) {
  const source = ingestSourceOf(id);
  const hidden = new Set(Array.isArray(settings?.ingest?.hidden) ? settings.ingest.hidden : []);
  const record = this.ingestStore?.get(source);
  if (!record || hidden.has(source)) {
   return canonicalizeEntry({
    providerId: id,
    label: record?.label || source,
    state: "error",
    errorCode: record ? "subusage/ingest-hidden" : "subusage/ingest-missing",
    error: record ? "这个源已在设置里隐藏（订阅用量 → 外部接入）" : `没有被推送方 "${source}" 的数据`,
    windows: [],
    extras: []
   });
  }
   try { return ingestEntry(record, this.now()); }
   catch {
    return canonicalizeEntry({ providerId: id, label: source, state: "error", errorCode: "subusage/ingest-invalid", error: "无法读取该来源的上报快照", windows: [], extras: [] });
   }
 }
 async quota(request = {}) {
  if (this.disposed) throw failure("subusage/disposed", "服务已卸载");
  const settings = this.load();
  const asked = Array.isArray(request?.providerIds) ? request.providerIds.filter(id => typeof id === "string" && id.trim()) : [];
   const askedIngest = [...new Set(asked.filter(isIngestId))];
  // 被动接入的 id 不参与别名解析：它们由推送方命名，本插件只认 `ingest:` 前缀。
  const resolved = asked.length ? resolveProviderIds(asked.filter(id => !isIngestId(id))) : { ids: [...IDS], linked: [], unknown: [] };
  const matched = resolved.ids;
  const linked = resolved.linked;
  const configuredInstances = Array.isArray(settings.instances) ? settings.instances : [];
  const customMatched = [];
  const remainingUnknown = [];
  for (const name of resolved.unknown) {
   const key = normalizeProviderKey(name);
   const hits = configuredInstances.filter(inst => inst.id === name || normalizeProviderKey(inst.id) === key || normalizeProviderKey(inst.adapterId) === key);
   if (hits.length) {
    for (const h of hits) if (!customMatched.some(c => c.id === h.id)) customMatched.push(h);
   } else {
    remainingUnknown.push(name);
   }
  }
  const unknown = remainingUnknown;
   const fallbackAll = !asked.length || (!matched.length && !linked.length && !customMatched.length && !askedIngest.length && unknown.length > 0);
  // 一个名字都没认出来，说明调用方手里的是**另一套命名**（最常见的就是 DSH 的 llm 路由名）。
  // 与其只回一句「不认识」，不如把全量数据一并给出：数据先给出去，怎么判断交给调用方。
  // 混合输入（认出一部分 + 认不出一部分）则只补上认出的那些，不额外放大请求量。
  // 被动接入的源跟内置 provider 一起参与全量查询（被隐藏的不给）。
   const wanted = fallbackAll ? IDS : matched;
   const ingestWanted = fallbackAll ? this.enabledIngestIds(settings) : askedIngest;
  const customWanted = fallbackAll ? [...configuredInstances] : customMatched;
  // 联动项不点名时顺带读（兄弟插件在场才有条目），点名写法命中时只读它。
  // 「一个名字都没认出来」的全量兜底也要带上，否则兜底结果会少一家。
  const linkedWanted = (fallbackAll ? [...LINKED_IDS] : linked)
   .filter(id => linkedEnabled(settings, id));
  // 联动项「被点名」的判据：名字只指向这一条（`trae-global`、`antigravity`…）。厂商名 `trae`
  // 命中三块面板，属于「厂商名命中多条」的既有口径——那种情况下缺席静默（用户只接了国内版时，
  // 不该顶出两条「国际版/企业版没登录」的错误行）。
  const linkedAsked = explicitlyNamedLinked(asked);
  const force = request?.force === true;
  // Command Code 是多账户的：一次把**每个账户**都读一遍，并标出当前激活的是哪一个（或自动轮换）。
  // 账户清单来自提供方插件的 settings namespace（llm-commandcode）；读不到时退回单账户模式。
  const plan = wanted.includes("commandcode") ? this.commandCodeAccountPlan() : null;
  // 激活账户排最前：调用方第一眼要看的就是「现在实际在用的是哪一个」。
  const planAccounts = plan ? (plan.mode === "fixed" ? [...plan.accounts].sort((a, b) => Number(b.active) - Number(a.active)) : plan.accounts) : null;
  const read = (id, account = "") => this.provider(id, settings, force, account).catch(() => ({ ...this.base(id, "none", settings, account), state: "error", errorCode: "subusage/internal", error: "读取用量失败" }));
  const tasks = [];
  for (const id of wanted) {
   if (planAccounts && id === "commandcode") tasks.push(...planAccounts.map(account => read(id, account.id)));
   else tasks.push(read(id));
  }
   for (const id of ingestWanted) tasks.push(this.ingestProvider(id, settings));
   for (const inst of customWanted) {
   tasks.push(this.instanceProvider(inst, settings, force).catch(() => canonicalizeEntry({
    ...buildInstanceBaseEntry(inst, { source: "none" }, this.now()),
    state: "error",
    errorCode: "subusage/internal",
    error: "读取用量失败",
    windows: [],
    extras: []
   })));
  }
  // 联动项与其它家并行取数：它自己折叠错误、自己带超时，绝不会让整份报告失败。
  for (const id of linkedWanted) tasks.push(this.linkedProvider(id, force, linkedAsked.has(id), !asked.length));
  const results = await withTimeout(Promise.all(tasks), 30000, () => failure("subusage/timeout", "额度查询超过 30 秒仍未完成，请稍后重试或缩小 providers"));
  // 兄弟插件不在场时联动项返回 null，直接丢掉即可——不给「未安装的插件」占一行。
   const entries = [], seenAccounts = new Map();
   for (const result of results.filter(Boolean)) {
    const rows = result.linkedAccounts?.length ? result.linkedAccounts : [result];
    for (const entry of rows) {
     // 同一来源/渠道/账号才算重复；同名、同余额、不同区域或不同来源均不能推断为同一账号。
     const key = result[QUOTA_SOURCE] && entry.accountId ? `${result[QUOTA_SOURCE]}:${entry.accountId}` : null;
     const previous = key ? seenAccounts.get(key) : undefined;
     if (previous !== undefined) {
      // 同批请求包含原生入口与 OFM 别名时优先保留原生标签；点名单个 OFM id 仍原样返回。
      if (entries[previous].providerId.startsWith("ofm-") && !entry.providerId.startsWith("ofm-")) entries[previous] = entry;
      continue;
     }
     if (key) seenAccounts.set(key, entries.length);
     entries.push(entry);
    }
   }
   // 但「问了一家、一个条目都没有」不能是空列表：那会被读成「本机没配任何额度」，真正的原因
  // 往往是「那个区域还没登录」或「插件没在跑」。这种情况补一条说明（点名多条面板时只补一条）。
  if (!entries.length && linkedWanted.length && asked.length) {
   const labels = linkedWanted.map(id => LINKED_PROVIDERS[id].label).join(" / ");
   entries.push({
    providerId: linkedWanted[0], label: labels || LINKED_PROVIDERS[linkedWanted[0]].label, state: "error",
    windows: [], extras: [], coverage: "partial", freshness: "unknown",
      error: `${labels} 没有可报的额度：还没登录，或对应提供方插件（Antigravity、dsh-connect-trae、dsh-connect-workbuddy、dsh-raccoon-connect、dsh-loomy-connect 或 Our Free Model）没有在本机运行。请在对应插件设置里登录后重试。`
   });
  }
  // 认不出的名字要回一条**可读**条目而不是静默丢掉：调用方（尤其是模型）无从知道本插件用的是
  // 路由 id，丢掉之后它只看到空列表，会当成「本机没配任何额度」——真正的原因只是名字没对上。
  // 放在最前面，免得淹没在几十条数据后面。
  const unknownEntries = unknown.map(name => canonicalizeEntry({
   providerId: name, label: name, state: "error", windows: [], extras: [], coverage: "partial", freshness: "unknown",
    error: `不认识提供商名「${name}」${fallbackAll ? "，下面是全部提供商的额度" : ""}。可以传本插件的 provider id（例如 deepseek、zai-coding-cn、kimi-coding、xiaomi-token-plan-cn），或直接传厂商名（zai、kimi、mimo、minimax、commandcode、grok、codex、copilot、ark、deepseek、antigravity、trae …）。省略 providers 也会查询全部 ${IDS.length} 条，另外还会带上本机兄弟插件报告的联动项（antigravity；Trae 的国内版 / 国际版 / 企业版面板）：有通道才出现，没装就不占一行。`
  }));
  return {
   updatedAt: new Date(this.now()).toISOString(),
   providers: [...unknownEntries, ...entries.map(entry => {
    const account = planAccounts && entry.providerId === "commandcode" ? planAccounts.find(item => item.id === (entry.account ?? "default")) : undefined;
     const linkedAccount = LINKED_IDS.includes(entry.providerId);
    const extras = Array.isArray(entry.extras) ? entry.extras : [];
    return {
     providerId: entry.providerId,
     // 展开后的账号行没有 label（账号名在 account 里）；schema 要求 label 必填，
     // 依次回退账号名 → 联动/常规表显示名 → providerId，不留空也不写 undefined。
     label: typeof entry.label === "string" && entry.label ? entry.label
      : typeof entry.account === "string" && entry.account ? entry.account
      : LINKED_PROVIDERS[entry.providerId]?.label ?? PROVIDERS[entry.providerId]?.label ?? entry.providerId,
     state: entry.state,
     // 出边界统一过 wireJson：上游归一化里任何漏网的 undefined/非有限数/符号键
     // 都会让整条工具输出被调用方的 lossless-JSON 校验拒掉（volcengine 的
     // `resetsAt: undefined` 已实发过一次），白名单之外的兜底必须留在这层。
     windows: wireJson(Array.isArray(entry.windows) ? entry.windows : []),
     // 账户标注进 extras：单独读 JSON 也能知道这条数字属于哪个账户（文本层把它并进标题行）。
     extras: wireJson(account ? [...extras.filter(item => item?.kind !== "account"), { kind: "account", value: account.label }] : extras),
     // 激活状态是「现在实际用哪一个」的唯一答案：固定账户给 accountActive，自动轮换给 accountMode=auto。
     ...(account ? { account: account.label, accountActive: account.active === true, accountMode: plan.mode } : {}),
      ...(linkedAccount && typeof entry.account === "string" ? { account: entry.account } : {}),
      ...(linkedAccount && typeof entry.accountId === "string" ? { accountId: entry.accountId } : {}),
      ...(linkedAccount && typeof entry.accountActive === "boolean" ? { accountActive: entry.accountActive } : {}),
      ...(linkedAccount && ["auto", "fixed"].includes(entry.accountMode) ? { accountMode: entry.accountMode } : {}),
      ...(linkedAccount && typeof entry.accountEnabled === "boolean" ? { accountEnabled: entry.accountEnabled } : {}),
      ...(linkedAccount && ["present", "missing", "expired", "unknown"].includes(entry.authStatus) ? { authStatus: entry.authStatus } : {}),
      ...(linkedAccount && typeof entry.authExpiresAt === "string" ? { authExpiresAt: entry.authExpiresAt } : {}),
     // 只输出真正有值的字段：视图里带 `undefined` 的键会被调用方的 schema 校验判成型别错误
     // （DSH 就会），而且「字段缺席」本来就该表示「这家没报告」，不是「报告了空」。
     ...(typeof entry.coverage === "string" ? { coverage: entry.coverage } : {}),
      ...(typeof entry.availability === "string" ? { availability: entry.availability } : {}),
      ...(typeof entry.availabilityReason === "string" ? { availabilityReason: entry.availabilityReason } : {}),
     ...(typeof entry.freshness === "string" ? { freshness: entry.freshness } : {}),
     ...(typeof entry.lastSuccessAt === "string" ? { lastSuccessAt: entry.lastSuccessAt } : {}),
     ...(Array.isArray(entry.quotas) ? { quotas: wireJson(entry.quotas) } : {}),
      // 展示投影与主指标：displayQuotas 是带 displayProfile 效果的副本（事实 quotas 原样下发），
      // displayPrimary 供药丸大数字直接渲染，displayDegraded 说明降级回退。
      ...(Array.isArray(entry.displayQuotas) ? { displayQuotas: wireJson(entry.displayQuotas) } : {}),
      ...(Array.isArray(entry.displayWindows) ? { displayWindows: wireJson(entry.displayWindows) } : {}),
      ...(Array.isArray(entry.displayExtras) ? { displayExtras: wireJson(entry.displayExtras) } : {}),
      ...(entry.displayPrimary && typeof entry.displayPrimary === "object" ? { displayPrimary: wireJson(entry.displayPrimary) } : {}),
      ...(entry.displayDegraded && typeof entry.displayDegraded === "object" ? { displayDegraded: wireJson(entry.displayDegraded) } : {}),
      // 对外视图里不能出现内部凭据引用名：no-key 文案嵌了它，这里换成账户标签
      // （client 通道仍保留引用名——那是本机排障要用的定位信息）。
      ...(entry.error ? { error: account ? redactAccountRef(entry.error, account.id, account.label) : entry.error } : {})
    };
   })]
  };
 }
 /**
  * 联动项（antigravity / trae*）的客户端药丸取数通道。
  * 与 quota() 的区别：只接受联动 id、不读设置、结果不带 settings/configured（客户端只合 entries）；
  * 与 read/refresh 的区别：联动项不进本插件 provider 表，走兄弟插件自己的服务/路由。
  * 始终按「点名」处理：通道缺席 / 未登录也回一条带原因的条目，由客户端决定隐藏还是展示。
  */
 async readLinked(request) {
  if (this.disposed) throw failure("subusage/disposed", "服务已卸载");
  const query = parseLinkedQuery(request);
   const tasks = query.providerIds.map(id => this.linkedProvider(id, query.force, true, false, query.routeId).catch(() => null));
  const entries = (await Promise.all(tasks)).filter(Boolean);
  // 出边界净化：QUOTA_SOURCE 等符号键与 undefined 属性值不进 wire。
  return { updatedAt: new Date(this.now()).toISOString(), entries: wireJson(entries) };
 }
  /**
   * 页面代取额度的单步：页面把已取到的上游响应带回来，宿主只跑归一化。
   *
   * 存在的理由：DSH 的 `/plugins/*` 路由要求浏览器凭据（`admit()` 的 cookie 认证），
   * 宿主进程发的本机 HTTP 请求没有它，一律 403。渲染进程有 cookie，所以由页面取、
   * 宿主算——归一化仍只有这一份实现，前端不复制业务逻辑。
   *
   * 走的是 linkedProvider 的同一条路径，因此 OFM / EAC 回落、缺席指引、超时预算与
   * 工具报告口径完全一致；这里只负责把 responses 变成数据源。
   */
   async linkedStep(request) {
   if (this.disposed) throw failure("subusage/disposed", "服务已卸载");
   const step = parseLinkedStep(request);
   const id = step.providerId, meta = LINKED_PROVIDERS[id];
   if (!meta || !CLIENT_FETCH_VIA.has(meta.via)) throw failure("subusage/response", "该条目不需要页面代取额度");
   // 60 秒内存命中：页面轮询、切标签页、重挂药丸都会重新发起，而兄弟插件那条路由每次
   // 都会真去上游取数，不拦一下就把对方的额度接口打成了靶子。
    const plan = () => linkedEnabled(this.load(), id) ? this.linkedSourcesFor(id, step.routeId) : null;
    const sources = plan();
    if (!sources) return { absent: true };
    const key = JSON.stringify([id, sources]);
    const cached = this.linkedSteps.get(key), time = this.now();
    if (!step.force && cached && time >= cached.at && time - cached.at < 60000) return { entry: wireJson(cached.entry) };
    if (step.readId !== undefined && this.linkedStepRequests.get(key) !== step.readId) return { absent: true };
    const serial = step.readId ?? ++this.linkedStepSerial;
    if (step.readId === undefined && !step.responses.length) {
     this.linkedStepRequests.delete(key);
     this.linkedStepRequests.set(key, serial);
     if (this.linkedStepRequests.size > 256) this.linkedStepRequests.delete(this.linkedStepRequests.keys().next().value);
    }
   const table = new Map(step.responses.map(row => [row.key, row]));
   const source = async (plugin, endpoint, query) => {
    const row = table.get(linkedRequestKey(endpoint, query));
    if (!row) throw new MissingLinkedRequest(endpoint, query);
    // 404 = 兄弟插件没装：这条通道不存在，与「读取失败」分开。
    if (row.status === 404) return undefined;
    // 页面根本没连上本机服务（网络层失败）：这跟「上游拒绝」不是一回事，别报成 HTTP 0。
    if (!row.status) throw failure("subusage/transport", `${meta.label} 的额度接口请求失败：页面无法连接本机服务`);
    if (row.ok !== true) throw failure("subusage/transport", `${meta.label} 的额度接口返回 HTTP ${row.status}`);
    return row.body;
   };
   let entry;
   // 带着已取回响应的后续轮次：直取是否读不到已在首轮判过，见 linkedSnapshot。
   source.continuation = step.responses.length > 0;
   try {
    // explicit = true：缺席、未登录都回一条带原因的条目，而不是让药丸静默消失。
    entry = await this.linkedProvider(id, step.force, true, false, step.routeId, source);
   } catch (error) {
     if (error instanceof MissingLinkedRequest) return { missing: { key: linkedRequestKey(error.endpoint, error.query), url: linkedRouteUrl(meta, error.endpoint, error.query) }, ...(this.linkedStepRequests.get(key) === serial ? { readId: serial } : {}) };
    throw failure("subusage/transport", error instanceof Error && error.message ? error.message : `${meta.label} 额度读取失败`);
   }
    if (!entry || JSON.stringify(plan()) !== JSON.stringify(sources) || this.disposed) return { absent: true };
   // 只缓存**读到额度**的结果。缺席/未登录/失败都不缓存：用户装好插件或登录后，
   // 药丸该在下一轮就恢复，而不是被一个 60 秒的缓存按住。
    if (entry.state === "ok" && (this.linkedStepRequests.get(key) === serial || (step.readId === undefined && step.responses.length && !this.linkedStepRequests.has(key)))) {
     this.linkedSteps.set(key, { at: time, entry: structuredClone(entry) });
     if (this.linkedSteps.size > 256) this.linkedSteps.delete(this.linkedSteps.keys().next().value);
    }
   return { entry: wireJson(entry) };
  }
  /** 面板保留卡片、账号和池上下文，不使用为工具平铺的报告。 */
  async panelEntry(id, routeId, settings, force) {
   // 路由绑定到第三方插件上报额度（ingest:<source>）：被动源没有上游可拉，直接交回推送快照。
   if (isIngestId(id)) return this.ingestProvider(id, settings);
   if (LINKED_IDS.includes(id)) return this.linkedProvider(id, force, true, false, routeId);
   const instance = (settings.instances ?? []).find(row => row.id === id);
   if (instance) return this.instanceProvider(instance, settings, force);
   if (!IDS.includes(id)) return undefined;
   const cc = id === "commandcode" ? this.commandCodeAccountPlan() : null;
   const entry = await this.provider(id, settings, force, cc?.mode === "fixed" ? cc.activeId : undefined);
   if (cc?.mode !== "auto") return entry;
   const pool = await this.commandCodePool(settings, force, entry);
   return pool ? { ...entry, accountPool: pool } : entry;
  }
 async read(request) {
  if (request?.providerIds && !request.defaultQuery) return this.refresh(request);
  // 全量读取包含动态实例和未隐藏的被动源。点名请求不必重复读盘。
  const settings = this.load();
  const providerIds = [...IDS, ...(settings.instances ?? []).map(i => i.id), ...this.enabledIngestIds(settings)];
  return this.refresh({ providerIds, force: false, cachedOnly: request?.cachedOnly === true, commandCodeAccount: request?.commandCodeAccount ?? "" });
 }
 async refresh(request) {
  if (this.disposed) throw failure("subusage/disposed", "服务已卸载");
  const query = parseQuery(request), settings = this.load();
  const instanceMap = new Map((settings.instances ?? []).map(i => [i.id, i]));
  const requested = [...query.providerIds, ...query.unknown.filter(id => instanceMap.has(id))];
  const trulyUnknown = query.unknown.filter(id => !instanceMap.has(id));
  // 这里的 account 对其他订阅是「额外 Key 引用名」。Command Code 的选择只属于它自己。
  const accountFor = id => id === "commandcode" ? query.commandCodeAccount : "";
  if (query.cachedOnly) return this.result(settings, requested.map(id => this.snapshotEntry(id, settings, accountFor(id))));
  const failed = (id, config, changed) => {
   const inst = instanceMap.get(id);
   const base = inst ? buildInstanceBaseEntry(inst, { source: "none" }, this.now()) : this.base(id, "none", config, accountFor(id));
   const entry = { ...base, state: "error", ...(changed
    ? { errorCode: "subusage/config-changed", error: "读取期间配置已改变，请刷新" }
    : { errorCode: "subusage/internal", error: "读取用量失败" }) };
   return inst ? finalizeInstanceEntry({ ...entry, windows: [], extras: [] }, inst, config) : canonicalizeEntry(entry);
  };
  // 每家独立完成主查询、额外 Key 和轮换池。慢请求不阻塞其它连接启动。
  const entries = await Promise.all(requested.map(async id => {
   if (isIngestId(id)) return this.ingestProvider(id, settings);
   const inst = instanceMap.get(id), account = accountFor(id);
   const start = this.generations.get(id) ?? 0;
   try {
    const entry = inst ? await this.instanceProvider(inst, settings, query.force) : await this.provider(id, settings, query.force, account);
    if (this.disposed || entry.errorCode === "subusage/config-changed") return entry;
    // 取主条期间实例/引用可能已删除，不能再按旧配置启动附加请求。
    if (start !== (this.generations.get(id) ?? 0) && !this.settingsStable(settings, this.load(), id)) return failed(id, settings, true);
    if (id === "commandcode" && (!account || account === "default") && entry.state !== "disabled") {
     const pool = await this.commandCodePool(settings, query.force, entry);
     return pool ? { ...entry, accountPool: pool } : entry;
    }
    return await this.withKeyAccounts(settings, query.force, entry, inst);
   } catch (error) { return failed(id, settings, error?.code === "subusage/config-changed"); }
  }));
  // 客户端请求了本 Host 不认识的 provider（装了新版但还没重启 DSH）：回一条可读原因，
  // 否则它只会显示成「无数据」，用户无从判断是该重启还是该配凭据。
  // 联动项（antigravity / trae*）只走 `quota()`，不进 read/refresh 的 provider 表：第三方若把它们的 id
  // 直接发给 read/refresh，要说清「走错了通道」，而不是误报成「Host 版本旧」。
  const unknownEntries = trulyUnknown.map(id => canonicalizeEntry({ providerId: id, label: id, state: "error", errorCode: "subusage/unknown-provider", error: LINKED_IDS.includes(id) ? `「${id}」是兄弟插件联动项：只出现在 quota() 视图与 subusage_quota 工具报告里，不参与 read/refresh。用 quota({ providerIds: ["${id}"] }) 查询。` : "本机运行中的 Host 版本较旧，不认识该提供商；重启 DSH 后生效", apiDetected: null, coverage: "partial", freshness: "unknown", keySource: "none", retryable: false, retainPrevious: false, windows: [], extras: [] }));
  const latest = this.load();
  const current = entries.map(entry => {
   const id = entry.providerId;
   // 等待其他订阅时，上报源可能已经隐藏、撤回、过期或更新。
   if (isIngestId(id)) return this.ingestProvider(id, latest);
   if (!this.settingsStable(settings, latest, id)) return failed(id, latest, true);
   const instance = latest.instances?.find(item => item.id === id);
   if (instance?.label !== instanceMap.get(id)?.label || JSON.stringify(settings.displayProfiles?.[id]) !== JSON.stringify(latest.displayProfiles?.[id])) {
    const { displayQuotas, displayWindows, displayExtras, displayPrimary, displayDegraded, ...raw } = entry;
    if (instance) return finalizeInstanceEntry(raw, instance, latest);
    return latest.displayProfiles?.[id] ? applyDisplayProfile(raw, latest.displayProfiles[id]) : raw;
   }
   return entry;
  });
  return this.result(latest, [...current, ...unknownEntries]);
 }
  prepareMimoStart(request, other) {
   const parsed = parseLoginStart(request);
   const job = other.current;
   if (job && ["starting", "launching", "waiting", "verifying"].includes(job.public.state)) {
    if (parsed.expectedRevision !== hash(this.load())) throw failure("subusage/revision-conflict", "设置已被其他窗口修改，请重新读取");
    other.cancel({ jobId: job.public.jobId });
   }
   return parsed;
  }
  startMimoLogin(request) { return this.login.start(this.prepareMimoStart(request, this.mimoQr)); } getMimoLoginStatus() { return this.login.status(); }
 cancelMimoLogin(request) { return this.login.cancel(parseLoginCancel(request)); }
  startMimoQrLogin(request) { return this.mimoQr.start(this.prepareMimoStart(request, this.login)); } getMimoQrStatus() { return this.mimoQr.status(); }
 cancelMimoQrLogin(request) { return this.mimoQr.cancel(parseLoginCancel(request)); }
 startOpenDesignLogin(request) { return this.openDesignLogin.start(parseLoginStart(request)); } getOpenDesignLoginStatus() { return this.openDesignLogin.status(); }
 cancelOpenDesignLogin(request) { return this.openDesignLogin.cancel(parseLoginCancel(request)); }
 mimoMaterial(s) { const id = "xiaomi-token-plan-cn"; return hash([s.xiaomi.cookie, s.keys[id] ?? "", s.keyModes[id], s.xiaomi.renewal?.passToken ?? ""]); }
 commitMimoLogin(cookie, captured, verified, observedExpiresAt, renewal) {
  const id = "xiaomi-token-plan-cn", s = this.load();
  if (this.disposed) throw failure("subusage/disposed", "服务已卸载");
  if (this.mimoMaterial(s) !== captured) throw failure("subusage/revision-conflict", "MiMo 设置已被修改，拒绝覆盖");
  this.persist({ providerId: id, expectedRevision: hash(s), cookieUpdate: { action: "replace", value: cookie } }, observedExpiresAt, renewal);
  // 新登录换了续期材料：旧材料留下的失败记录不能挡住新材料的第一次续期。
  this.mimoRenewState = null;
  const stored = this.load(); const data = { ...verified }; const usageError = data.usageError; delete data.usageError;
  const entry = { ...this.base(id, "cookie", stored), ...data, state: "ok", coverage: data.coverage ?? "partial", freshness: "fresh", lastSuccessAt: new Date(this.now()).toISOString(), ...(usageError ? { errorCode: usageError.code, error: "额度暂时无法读取", retryable: usageError.details?.retryable === true } : {}) };
  // 响应内容也不得回显本次 Cookie（服务端字段属于不可信输入）。
  const safeEntry = canonicalizeEntry(redactSecret(entry, cookie));
  const fingerprint = providerFingerprint(id, { key: cookie, source: "cookie" }, stored);
  const retryable = usageError?.details?.retryable === true;
  this.fingerprints.set(id, fingerprint); this.cache.set(id, { fingerprint, entry: safeEntry, at: this.now(), retryAt: retryable ? this.now() + 15000 : 0, failures: 0 });
  this.scheduleRetry(id, () => this.provider(id, this.load(), false, ""));
  this.loginResultMaterial = this.mimoMaterial(stored);
  return this.result(stored, [safeEntry]);
 }
 openDesignMaterial(s) { const id = "opendesign"; return hash([s.keys[id] ?? "", s.keyModes[id]]); }
 commitOpenDesignLogin(cookie, captured, verified, observedExpiresAt) {
  const id = "opendesign", s = this.load();
  if (this.disposed) throw failure("subusage/disposed", "服务已卸载");
  if (this.openDesignMaterial(s) !== captured) throw failure("subusage/revision-conflict", "OpenDesign 设置已被修改，拒绝覆盖");
  // 与 MiMo 不同，OpenDesign 不需要独立的计时字段：会话 Cookie 直接进通用手动 Key 槽，
  // 凭据模式一并切成 manual，界面上的凭据来源与之后的手动填写完全同一条路径。
  this.persist({ providerId: id, expectedRevision: hash(s), keyUpdate: { action: "replace", value: cookie }, keyMode: "manual" });
  const stored = this.load(); const data = { ...verified }; const usageError = data.usageError; delete data.usageError;
  const entry = { ...this.base(id, "manual", stored), ...data, state: "ok", coverage: data.coverage ?? "partial", freshness: "fresh", lastSuccessAt: new Date(this.now()).toISOString(), ...(usageError ? { errorCode: usageError.code, error: "额度暂时无法读取", retryable: usageError.details?.retryable === true } : {}) };
  // 响应内容同样不得回显本次 Cookie（服务端字段属于不可信输入）。
  const safeEntry = canonicalizeEntry(redactSecret(entry, cookie));
  const fingerprint = providerFingerprint(id, { key: cookie, source: "manual" }, stored);
  const retryable = usageError?.details?.retryable === true;
  this.fingerprints.set(id, fingerprint); this.cache.set(id, { fingerprint, entry: safeEntry, at: this.now(), retryAt: retryable ? this.now() + 15000 : 0, failures: 0 });
  this.scheduleRetry(id, () => this.provider(id, this.load(), false, ""));
  this.openDesignLoginResultMaterial = this.openDesignMaterial(stored);
  return this.result(stored, [safeEntry]);
 }
 /**
  * 浏览器登录与扫码登录是两个独立的 Host 登录器，却写同一份 MiMo 凭据：同时进行时先提交的会让
  * 后提交的撞上「设置已被修改」。开始其中一种时取消另一种进行中的任务（界面本身已互斥，这里兜住多窗口）。
  */
 mimoLoginBusy() { return [this.login.current, this.mimoQr.current].some(job => job && ["starting", "launching", "waiting", "verifying"].includes(job.public.state)); }
 /** 续期材料在场且 passToken 自身未到期。 */
 mimoRenewable(settings) { const renewal = settings?.xiaomi?.renewal; return !!renewal && !(renewal.expiresAt && renewal.expiresAt <= this.now()); }
 mimoCookieStatus(settings) {
  const expiresAt = isoStamp(settings?.xiaomi?.expiresAt);
  return { ...(expiresAt ? { cookieExpiresAt: expiresAt } : {}), ...(this.mimoRenewable(settings) ? { cookieRenewable: true } : {}) };
 }
 /** 读取期间设置有没有被「别处」改动：续期引起的变化（账本里有记录）不算。 */
 settingsStable(before, latest, id) {
  const target = querySettingsHash(latest, id);
  let current = querySettingsHash(before, id);
  if (id !== "xiaomi-token-plan-cn") return current === target;
  for (let step = 0; step <= this.renewalLedger.length && current !== target; step++) {
   const next = this.renewalLedger.find(item => item.before === current);
   if (!next) return false;
   current = next.after;
  }
  return current === target;
 }
 /**
  * MiMo 控制台 Cookie 的静默续期。只有扫码登录留下了续期材料（passToken）时才会发生：
  * - `reason: "due"`：Cookie 距到期不足 MIMO_RENEW_MARGIN_MS（或已过期）时在取数前续；
  * - `reason: "rejected"`：上游已拒绝当前 Cookie，不论本地计时如何都续一次。
  * 同一时刻只有一次换票，并发调用共享结果。passToken 被拒不重试（等用户重新扫码换材料），
  * 网络 / 接口形状类失败按间隔重试；失败只在内存里记，重启后允许再试一次。
  * 返回 `{ settings, renewed, failure? }`：settings 永远是最新读到的设置；failure 仅在需要告知用户时才有。
  */
 async mimoRenewIfDue(_settings, reason = "due") {
  const s = this.load(), x = s.xiaomi, now = this.now();
  if (!x.cookie.trim() || !x.renewal) return { settings: s, renewed: false };
  const authFailure = { code: "auth", message: MIMO_RENEW_FAILED_TEXT, until: 0 };
  const lapsed = x.expiresAt > 0 && x.expiresAt <= now;
  // passToken 自己也到期了：没有东西可续，Cookie 失效后按「需要重新扫码」处理。
  if (x.renewal.expiresAt && x.renewal.expiresAt <= now) return { settings: s, renewed: false, ...(lapsed || reason === "rejected" ? { failure: authFailure } : {}) };
  const due = reason === "rejected" || (x.expiresAt > 0 && x.expiresAt - now <= MIMO_RENEW_MARGIN_MS);
  if (!due || this.mimoLoginBusy()) return { settings: s, renewed: false };
  const blocked = this.mimoRenewState;
  if (blocked && blocked.sig === hash(x.renewal.passToken) && (blocked.code === "auth" || blocked.until > now)) return { settings: s, renewed: false, failure: blocked };
  if (!this.mimoRenewing) this.mimoRenewing = this.renewMimoNow(s).finally(() => { this.mimoRenewing = null; });
  return this.mimoRenewing;
 }
 async renewMimoNow(s) {
  const id = "xiaomi-token-plan-cn", renewal = s.xiaomi.renewal, material = this.mimoMaterial(s), sig = hash(renewal.passToken);
  const fail = (code, message) => {
   this.mimoRenewState = { sig, code, message, until: code === "auth" ? 0 : this.now() + (code === "network" ? MIMO_RENEW_NETWORK_RETRY_MS : MIMO_RENEW_PROTOCOL_RETRY_MS) };
   return { settings: this.load(), renewed: false, failure: this.mimoRenewState };
  };
  let result;
  try {
   result = await renewMimoSession({ fetch: this.mimoRenewFetch, userId: renewal.userId, passToken: renewal.passToken, deviceId: renewal.deviceId, signal: this.requestSignal(), now: this.now, makeError: failure, ...this.mimoRenewOptions });
  } catch (error) {
   if (error?.code === "subusage/auth") return fail("auth", MIMO_RENEW_FAILED_TEXT);
   if (error?.code === "subusage/login-protocol") return fail("protocol", "小米登录接口返回异常，自动续期失败，稍后自动重试；仍失败请重新扫码登录");
   return fail("network", "自动续期暂时失败（无法连接小米登录服务），稍后自动重试");
  }
  const latest = this.load();
  // 等待网络期间用户重新登录 / 清除了凭据：这份结果属于旧材料，丢弃。
  if (this.disposed || this.mimoMaterial(latest) !== material) return { settings: latest, renewed: false };
  const before = querySettingsHash(latest, id);
  const next = { ...renewal, ...(result.passToken ? { passToken: result.passToken, ...(result.passTokenExpiresAt ? { expiresAt: result.passTokenExpiresAt } : {}) } : {}) };
  try { this.persist({ providerId: id, cookieUpdate: { action: "replace", value: result.cookie } }, 0, next, true); }
  catch { return fail("network", "自动续期已换到新会话但无法保存设置，稍后自动重试"); }
  const stored = this.load();
  this.renewalLedger.push({ before, after: querySettingsHash(stored, id) });
  if (this.renewalLedger.length > 16) this.renewalLedger.shift();
  this.mimoRenewState = null;
  return { settings: stored, renewed: true };
 }
 async save(settings) { return this.persist(settings); }
 persist(settings, cookieCap, renewal, silent = false) {
  if (this.disposed) throw failure("subusage/disposed", "服务已卸载");
  const patch = parseSettings(settings); const stored = this.load();
  // 未知 provider：这是「客户端已更新、Host 还没重启」的版本窗口期，给出可读原因而不是静默写入垃圾配置。
  // 只改可见性或平台扩展字段的 patch 不带 providerId，不能因此被拒。
  if (patch.providerId !== undefined && !IDS.includes(patch.providerId)) throw failure("subusage/unknown-provider", "本机运行中的 Host 版本较旧，不认识该提供商；重启 DSH 后生效");
  if (patch.expectedRevision !== undefined && patch.expectedRevision !== hash(stored)) throw failure("subusage/revision-conflict", "设置已被其他窗口修改，请重新读取");
  const id = patch.providerId;
  // 火山方舟 4 条路由共用一组 AK/SK：parseSettings 已将 volc 补丁展开为两个 update 字段，
  // 任一字段变化都要让所有 Ark 缓存失效，不能只失效当前标签页。
  const sharedVolc = patch.accessKeyUpdate !== undefined || patch.secretKeyUpdate !== undefined;
  let affected = [];
  if (patch.visibility) {
   affected = [...Object.keys(patch.visibility.providers ?? {}).filter(key => stored.visibility.providers[key] !== patch.visibility.providers[key]), ...(patch.visibility.ark !== undefined && patch.visibility.ark !== stored.visibility.ark ? ARK_PERSONAL_IDS : []), ...(patch.visibility.arkTeam !== undefined && patch.visibility.arkTeam !== stored.visibility.arkTeam ? ARK_TEAM_IDS : [])];
   // newapi 的连接继承绑定路由的 baseURL/apiKeyEnv：映射与开关是它的取数参数，
   // 变化时单独失效 newapi；其它订阅的映射仍只影响显示。
   const mappedBefore = activeNewApiRoutes(stored.visibility);
   const mappedAfter = activeNewApiRoutes({ ...stored.visibility, ...patch.visibility });
   if (JSON.stringify(mappedBefore) !== JSON.stringify(mappedAfter)) affected.push(NEWAPI_ID);
  } else if (patch.instance !== undefined) {
   const prevInst = (stored.instances ?? []).find(item => item.id === patch.instance.id);
   const secretChanged = patch.secretUpdate && patch.secretUpdate.action !== "keep";
   const queryChanged = !prevInst || secretChanged || JSON.stringify(instanceQueryFields(prevInst)) !== JSON.stringify(instanceQueryFields(patch.instance));
   affected = queryChanged ? [patch.instance.id] : [];
  } else if (patch.removeInstanceId !== undefined) {
   affected = [patch.removeInstanceId];
  } else if (patch.displayProfile !== undefined || patch.routeBindings !== undefined || patch.magpieRoutes !== undefined || patch.sources !== undefined) {
   // 展示配置、路由绑定、Magpie 分组绑定与来源偏好只改「读哪个来源 / 显示归属」，
   // 联动读数自有 60 秒缓存，不得因此让正式额度条目失效。
   affected = [];
  } else if (sharedVolc) {
   affected = ARK_IDS;
  } else if (id) {
   affected = [id];
  }
  if (patch.visibility) {
   if (patch.visibility.manualMatching !== undefined) stored.visibility.manualMatching = patch.visibility.manualMatching;
   if (patch.visibility.providerMappings !== undefined) stored.visibility.providerMappings = structuredClone(patch.visibility.providerMappings);
   if (patch.visibility.hideWithoutApi !== undefined) stored.visibility.hideWithoutApi = patch.visibility.hideWithoutApi;
   // 药丸外观：只改显示，不影响读数与缓存。
   if (patch.visibility.pillStyle !== undefined) stored.visibility.pillStyle = patch.visibility.pillStyle;
   if (patch.visibility.antigravity !== undefined) stored.visibility.antigravity = patch.visibility.antigravity;
   // 逐项联动开关：只写补丁里点名的键，没点的保持原值。
   if (patch.visibility.linked !== undefined) Object.assign(stored.visibility.linked, patch.visibility.linked);
   // 两个组开关分别落到成员，旧逐条字段保持兼容，但不会让个人版开关改到 Team。
   if (patch.visibility.ark !== undefined) { stored.visibility.ark = patch.visibility.ark; for (const key of ARK_PERSONAL_IDS) stored.visibility.providers[key] = patch.visibility.ark; }
   if (patch.visibility.arkTeam !== undefined) { stored.visibility.arkTeam = patch.visibility.arkTeam; for (const key of ARK_TEAM_IDS) stored.visibility.providers[key] = patch.visibility.arkTeam; }
   Object.assign(stored.visibility.providers, patch.visibility.providers);
  }
  if (patch.instance !== undefined) {
   stored.instances = Array.isArray(stored.instances) ? stored.instances : [];
   const idx = stored.instances.findIndex(item => item.id === patch.instance.id);
   if (idx >= 0) stored.instances[idx] = patch.instance;
   else {
    if (stored.instances.length >= MAX_CUSTOM_INSTANCES) throw invalid("已达到自定义连接数量上限");
    stored.instances.push(patch.instance);
   }
   stored.instanceSecrets = stored.instanceSecrets ?? {};
   if (patch.secretUpdate?.action === "replace") {
    stored.instanceSecrets[patch.instance.id] = patch.secretUpdate.value;
   } else if (patch.secretUpdate?.action === "clear") {
    delete stored.instanceSecrets[patch.instance.id];
    // 实例的 Key 模式字段是 credentialMode：清除手动秘密回落继承，别改到不存在的 keyMode 上。
    if (patch.instance.credentialMode === "manual") patch.instance.credentialMode = "inherit";
    stored.instances = (stored.instances ?? []).map(item =>
     item.id === patch.instance.id && item.credentialMode === "manual" ? { ...item, credentialMode: "inherit" } : item);
   }
  }
  if (patch.removeInstanceId !== undefined) {
   const rmId = patch.removeInstanceId;
   stored.instances = (stored.instances ?? []).filter(item => item.id !== rmId);
   if (stored.instanceSecrets) delete stored.instanceSecrets[rmId];
   if (stored.displayProfiles) delete stored.displayProfiles[rmId];
   if (stored.routeBindings) {
    for (const [rId, binding] of Object.entries(stored.routeBindings)) {
     if (binding === rmId || binding?.targetId === rmId) delete stored.routeBindings[rId];
    }
   }
  }
  if (patch.displayProfile !== undefined) {
   stored.displayProfiles = stored.displayProfiles ?? {};
   const { targetId, profile } = patch.displayProfile;
   if (!profile || Object.keys(profile).length === 0) delete stored.displayProfiles[targetId];
   else stored.displayProfiles[targetId] = profile;
  }
  if (patch.routeBindings !== undefined) {
   const targets = new Set([...IDS, ...LINKED_IDS, ...(stored.instances ?? []).map(inst => inst.id)]);
   try { stored.routeBindings = validateRouteBindings(patch.routeBindings, targets); }
   catch (error) { throw invalid(error.message); }
  }
  if (patch.magpieRoutes !== undefined) {
   stored.magpieRoutes = patch.magpieRoutes;
  }
   // 接收开关与逐源显隐分别保存；快照由 IngestStore 管理。
   if (patch.ingest !== undefined) stored.ingest = { ...stored.ingest, ...patch.ingest };
  if (patch.sources !== undefined) {
   stored.sources = patch.sources;
  }
  if (patch.keyMode !== undefined) stored.keyModes[id] = patch.keyMode;
  // 额外监控的引用名：空列表表示恢复默认（只认路由实际 apiKeyEnv 与内置名）。
  if (patch.keyRefs !== undefined) { if (patch.keyRefs.length) stored.keyRefs[id] = [...patch.keyRefs]; else delete stored.keyRefs[id]; }
  const update = (obj, key, op) => { if (op?.action === "replace") obj[key] = op.value; else if (op?.action === "clear") delete obj[key]; };
  if (id) update(stored.keys, id, patch.keyUpdate);
  // 清除手动 Key 后 manual 模式已无内容可用，继续留着它只会让继承的凭据/环境变量
  // 读不到（identity 不再短路，但设置页也不该停留在「手动 Key」）。直接回到继承。
  if (id && patch.keyUpdate?.action === "clear" && stored.keyModes[id] === "manual") stored.keyModes[id] = "inherit";
  if (patch.cookieUpdate?.action === "clear") { stored.xiaomi.cookie = ""; stored.xiaomi.loginAt = 0; stored.xiaomi.expiresAt = 0; delete stored.xiaomi.renewal; this.mimoRenewState = null; } else if (patch.cookieUpdate?.action === "replace") {
   // 官方会话 Cookie 自签发起 24 小时有效；浏览器报告了更早的过期时间时以更早者为准。
   // 计时只在真正写入新 Cookie 时起算：keep 是“未改动”，不能借保存动作续满倒计时。
   update(stored.xiaomi, "cookie", patch.cookieUpdate);
   const at = this.now();
   stored.xiaomi.loginAt = at;
   stored.xiaomi.expiresAt = Math.min(at + MIMO_COOKIE_TTL_MS, Number.isSafeInteger(cookieCap) && cookieCap > at ? cookieCap : Number.POSITIVE_INFINITY);
   // 续期材料只跟着「它换出来的那份 Cookie」走：手动粘贴 / 浏览器登录写入的 Cookie 可能属于另一个账号，
   // 沿用旧材料续期会把它换成旧账号的会话，所以没有明确传入新材料时一律丢弃。
   const nextRenewal = normalizeRenewal(renewal);
   if (nextRenewal) stored.xiaomi.renewal = nextRenewal; else delete stored.xiaomi.renewal;
  }
  if (patch.zai) stored.zai = patch.zai;
  if (patch.litellm) stored.litellm = patch.litellm;
  if (patch.newapi) stored.newapi = patch.newapi;
  // volc 用「置空字符串」而不是 delete：这两个字段在内存里必须始终存在（publicSettings 会读它们），
  // 空串与 parseStored 的默认值同义 = 未配置。
  const updateVolc = (key, op) => { if (op?.action === "replace") stored.volc[key] = op.value; else if (op?.action === "clear") stored.volc[key] = ""; };
  updateVolc("accessKeyId", patch.accessKeyUpdate);
  updateVolc("secretAccessKey", patch.secretKeyUpdate);
  // AK/SK 是 4 条 Ark 路由共用的一对：清掉任一字段后 manual 模式对所有 Ark 路由都不可用，
  // 一并回到继承，避免「删了 AK/SK，环境变量却读不到」。
  if (patch.accessKeyUpdate?.action === "clear" || patch.secretKeyUpdate?.action === "clear") for (const arkId of ARK_IDS) if (stored.keyModes[arkId] === "manual") stored.keyModes[arkId] = "inherit";
  // 空表/可选字段和新增字段的顺序须与重读一致，否则下一次保存会误报 revision 冲突。
  const normalized = parseStored(stored);
  try { this.io.mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 }); this.io.writeFileSync(`${this.path}.tmp`, JSON.stringify(this.encryptForDisk(normalized), null, 2), { encoding: "utf8", mode: 0o600 }); this.io.chmodSync(`${this.path}.tmp`, 0o600); this.io.renameSync(`${this.path}.tmp`, this.path); }
  catch { throw failure("subusage/config", "无法保存订阅设置"); }
   if (patch.sources !== undefined || patch.visibility?.linked !== undefined || patch.visibility?.antigravity !== undefined) {
    this.linkedSteps.clear();
    this.linkedStepRequests.clear();
   }
  for (const item of affected) if (!silent) this.invalidateProvider(item);
  return this.result(normalized, []);
 }
 /**
  * 候选端点自动探测与结构推断：只触发于配置测试时，绝不落入正式额度缓存。
  */
 async detectInstance(params = {}) {
  if (this.disposed) throw failure("subusage/disposed", "服务已卸载");
   params = parseDetectRequest(params);
  const settings = this.load();
  const existing = typeof params?.instanceId === "string"
   ? (settings.instances ?? []).find(i => i.id === params.instanceId)
   : undefined;
   if (params.instanceId !== undefined && !existing) throw failure("subusage/unknown-provider", "未找到要测试的连接实例");
  const detectRevision = hash(settings);
   const staleResult = { status: "unsupported", matched: false, confidence: "none", requiresConfirmation: true, stale: true, reason: "探测期间设置已修改，结果作废，请重新探测", suggestedMapping: {}, conflicts: [{ kind: "stale", message: "探测期间设置已修改" }], explanations: [], attempts: [] };
   const adapterId = params.adapterId?.trim() ?? existing?.adapterId;
   const sameAdapter = adapterId === existing?.adapterId;
   const baseUrl = params.baseUrl ?? existing?.baseUrl;
   const allowInsecureHttp = params.allowInsecureHttp ?? existing?.allowInsecureHttp ?? false;
   const sameSite = Boolean(existing && sameAdapter &&
    normalizeProbeBaseUrl(adapterId, baseUrl, allowInsecureHttp) === normalizeProbeBaseUrl(existing.adapterId, existing.baseUrl, existing.allowInsecureHttp));
   const secretAction = params.secretAction ?? (params.secret?.trim() ? "replace" : "keep");
   const authKind = params.authKind ?? (sameAdapter ? existing?.authKind : undefined) ?? getDeclarativeRecipe(adapterId)?.defaultAuthKind ?? "bearer";
   const sameAuth = sameAdapter && authKind === existing?.authKind;
   const draft = validateConnectionInstance({
    id: existing?.id ?? "probe", adapterId: adapterId ?? "custom-http", baseUrl, allowInsecureHttp,
    usagePath: params.usagePath ?? (sameAdapter ? existing?.usagePath : undefined), authKind,
    authScheme: params.authScheme ?? (sameAuth ? existing?.authScheme : undefined),
    customHeaderName: params.customHeaderName ?? params.authHeader ?? (sameAuth ? existing?.customHeaderName : undefined),
    headers: params.headers ?? (sameSite ? existing?.headers : undefined),
    credentialMode: secretAction === "clear" ? "inherit" : params.credentialMode ?? (params.secretAction === undefined && secretAction === "replace" ? "manual" : existing?.credentialMode),
    credentialRefs: params.credentialRefs ?? (sameSite ? existing?.credentialRefs : undefined)
   });
   // 切换站点/适配器时只允许这次新增的显式凭据，不把原部署凭据自动带过去。
   const oldEnvRefs = getDeclarativeRecipe(existing?.adapterId)?.builtinEnvs ?? [];
   const oldRefs = new Set([...(existing?.credentialRefs ?? []), ...oldEnvRefs].map(ref => ref.toLowerCase()));
   const manualSecret = secretAction === "replace" ? params.secret.trim()
    : secretAction === "keep" && sameSite ? settings.instanceSecrets?.[draft.id] : undefined;
   const credential = await withTimeout(resolveInstanceIdentity(existing && !sameSite ? {
    ...draft, adapterId: undefined, credentialRefs: draft.credentialRefs.filter(ref => !oldRefs.has(ref.toLowerCase()))
   } : draft, { instanceSecrets: { [draft.id]: manualSecret } }, {
    resolveCredentialByName: async name => (await this.credentialByName(name))?.value,
    resolveEnvironment: async name => (await this.environmentByName(name))?.value
   }), this.identityTimeoutMs, () => failure("subusage/identity-timeout", "连接测试凭据解析超时，请稍后重试"));
   if (this.disposed || hash(this.load()) !== detectRevision) return staleResult;
   const existingMapping = params.currentMapping ?? params.existingMapping ?? (sameAdapter ? existing?.mapping : undefined) ?? {};
  const result = await probeConnectionEndpoint(
   {
     baseUrl: draft.baseUrl,
     usagePath: params.usagePath ?? (sameAdapter && !params.candidatePaths?.length ? existing?.usagePath : undefined),
     adapterId,
    candidatePaths: params.candidatePaths,
     authKind: draft.authKind, authScheme: draft.authScheme, customHeaderName: draft.customHeaderName,
     credential, headers: draft.headers, allowInsecureHttp,
     existingMapping: params.mappingLock !== undefined ? { ...existingMapping, mappingLock: params.mappingLock } : existingMapping
   },
   {
    fetch: this.fetcher,
    signal: this.controller.signal,
    now: this.now
   }
  );
   if (this.disposed || hash(this.load()) !== detectRevision) return staleResult;
  return wireJson(result);
 }
 exportRecipe(request = {}) {
  const instanceId = typeof request === "string" ? request : request.instanceId;
  const settings = this.load();
  const inst = (settings.instances ?? []).find(i => i.id === instanceId);
  if (!inst) throw failure("subusage/unknown-provider", `未找到自定义连接实例 ${instanceId}`);
  return wireJson(exportInstanceRecipe(inst, settings.displayProfiles?.[instanceId]));
 }
 importRecipe(request = {}, overridesArg) {
  // 两种调用形态：RPC wire {recipe, overrides} 与直连位置参数 (recipe, overrides)。
  const rawRecipe = request.recipe !== undefined ? request.recipe : request;
  const overrides = request.recipe !== undefined
   ? (request.overrides && typeof request.overrides === "object" ? request.overrides : {})
   : (overridesArg && typeof overridesArg === "object" ? overridesArg : {});
   if (Object.keys(overrides).some(k => !["id", "label", "baseUrl", "allowInsecureHttp", "enabled", "usagePath", "authKind", "authScheme", "customHeaderName", "credentialMode", "credentialRefs", "headers", "mapping", "routeIds", "displayProfile", "save", "expectedRevision"].includes(k))) throw invalid("Invalid recipe overrides");
   const settings = this.load();
   const revision = hash(settings);
   const instance = importInstanceRecipe(rawRecipe, overrides, new Set([...IDS, ...LINKED_IDS]));
   if ((settings.instances ?? []).some(item => item.id === instance.id)) throw failure("subusage/instance-exists", "连接实例 ID 已存在，请填写新的 ID");
   if ((settings.instances ?? []).length >= MAX_CUSTOM_INSTANCES) throw invalid("已达到自定义连接数量上限");
   const displayProfile = overrides.displayProfile !== undefined ? validateDisplayProfile(overrides.displayProfile) : recipeDisplayProfile(rawRecipe.displayProfile);
   const withProfile = Object.keys(displayProfile).length ? { displayProfile } : {};
   if (overrides.save === true) this.persist({ instance, expectedRevision: overrides.expectedRevision ?? revision, ...(withProfile.displayProfile ? { displayProfile: { profile: displayProfile } } : {}) });
   return wireJson({ instance, ...withProfile, revision });
 }
 getCatalog() {
  return wireJson(buildPlatformCatalog(this.load()));
 }
  dispose() { this.ingestStore?.dispose(); this.login.dispose(); this.mimoQr.dispose(); this.openDesignLogin.dispose(); this.snapshot?.dispose(); this.disposed = true; this.controller.abort(); this.cache.clear(); this.inflight.clear(); this.fingerprints.clear(); for (const handle of this.retryTimers.values()) this.clearTimer(handle); this.retryTimers.clear(); this.clearSweep(); this.connect.dispose(); this.desktopUsage.dispose(); this.local.dispose(); this.magpie.dispose(); this.linkedSteps.clear(); this.linkedStepRequests.clear(); this.localMisses.clear(); this.traeCredentials.clear(); for (const key of [...this.generations.keys(), ...IDS]) this.generations.set(key, (this.generations.get(key) ?? 0) + 1); return this.ofm.dispose(); }
}
function registerRemotes(ctx) {
 ctx.inject(["typert"], scope => { scope.effect(() => scope.typert.register({ package: subUsageRemote.package, face: "host", schemas: [], model: { services: [], events: [], objects: [] }, invocations: subUsageRemote.descriptors })); });
}
/**
 * DSH Go 原生面板：对话详情「插件」页签（session.tab，即 Go 专属侧栏）显示当前模型
 * 提供商的订阅额度——和桌面药丸同一个问题、同一份 QuotaEntry。药丸网页版不注入 Go 岛
 * （见 lib/client.js 的岛标记检测），所以这里是 Go 上唯一的用量入口。
 *
 * 只在宿主装了 dsh-go 桥接（ctx.dshGo 服务在场）时注册：桌面 DSH 没有该服务，
 * inject 回调不触发，本函数等于零成本空操作。模型选择从会话事件还原
 * （model/selection + request/header，与官方模型选择投影同口径）。
 */
function registerGoPanel(ctx) {
 ctx.inject(["dshGo"], (scope) => {
  const dshGo = scope?.dshGo;
  if (!dshGo || typeof dshGo.panel !== "function") return;   // 弱依赖：桥接服务缺失/形状不符时静默跳过
  /** 活跃数据馈送：scopeKey → { push }，给会话事件与刷新动作找到该推送的订阅。 */
  const feeds = new Map();
  const feedKey = (panelScope, locale) => JSON.stringify({ s: panelScope?.sessionId ?? null, l: String(locale ?? "").toLowerCase() });
  const subUsage = () => ctx.get?.("subUsage", false) ?? null;
  const sessionsOf = () => ctx.get?.("sessions", false) ?? null;
  const sessionModel = (sessionId) => {
   try {
    const session = typeof sessionId === "string" ? sessionsOf()?.get?.(sessionId) : null;
    return session?.snapshotEvents ? goPanelModel(session.snapshotEvents()) : null;
   } catch { return null; }
  };
  // 模型切换（model/selection）或请求落地（request/header）时重新推送该会话的数据：
  // 两次事件都可能改变「当前路由的 provider」，而额度缓存使重读近似零成本。
  ctx.on?.("session/event", (session, event) => {
   if (event?.type !== "model/selection" && event?.type !== "request/header") return;
   for (const feed of feeds.values()) if (feed.sessionId === session?.id) void feed.push();
  });
  dshGo.panel("usage", {
   view: (panelScope, caps) => goPanelView(panelScope, caps),
   data: (panelScope, emit, caps) => {
    const locale = caps?.locale;
    const feed = { sessionId: panelScope?.sessionId ?? null, seq: 0, push: null };
    feed.push = async (force = false) => {
     const seq = ++feed.seq;
     const service = subUsage();
     const model = sessionModel(feed.sessionId);
     const providerName = model?.provider ?? "";
      let usageId = "", name = "", group;
     let entry, failed = false;
     if (!service) entry = null;
     else if (!providerName) entry = undefined;          // 还没有模型路由记录
     else try {
       const storedSettings = service.load();
        usageId = goPanelUsageId(providerName, storedSettings.visibility, storedSettings);
        name = goPanelProviderName(usageId, PROVIDERS, locale, storedSettings);
        if (usageId === "magpie") group = storedSettings.magpieRoutes?.[providerName];
        entry = await service.panelEntry(usageId, providerName, storedSettings, force);
        // 被动源不在 PROVIDERS / 联动表里：显示名取推送方自报的 label，避免面板标题露出裸 ingest: id。
        if (isIngestId(usageId) && entry?.label) name = entry.label;
     } catch { failed = true; }
     // 同一订阅的两次刷新交错时只发后一份，避免 4Hz 补丁里先新后旧闪回。
     if (seq !== feed.seq) return;
     const words = goPanelWords(locale);
      const data = goPanelData({ usageId, name, group, model: model?.model ?? "" }, failed ? null : entry, { locale });
     if (!service) { data.note = words.serviceOff; data.headline = words.serviceOff; }
     else if (!providerName) data.note = words.noModel;
     else if (!failed && entry === undefined) { data.note = words.unsupported; data.headline = name || usageId; }
     emit(data);
    };
    feeds.set(feedKey(panelScope, locale), feed);
    void feed.push();
    const timer = setInterval(() => void feed.push(), 60000);
    timer.unref?.();
     return () => { feed.seq++; if (feeds.get(feedKey(panelScope, locale)) === feed) feeds.delete(feedKey(panelScope, locale)); clearInterval(timer); };
   },
   actions: {
    // 点「刷新」：找到同一 scope/locale 的馈送，以 force 重读（穿透 60 秒缓存）。
    // locale 对不上（桥接与 GET 视图写法不同档）时退回同 sessionId 的第一份馈送。
    refresh: (panelScope, event) => {
     const feed = feeds.get(feedKey(panelScope, event?.locale))
      ?? [...feeds.values()].find(f => f.sessionId === (panelScope?.sessionId ?? null));
     if (feed) void feed.push(true);
    },
   },
  });
 });
}
function apply(ctx) { registerRemotes(ctx); ctx.plugin(SubUsageService, { sweepIntervalMs: TTL, sweepWarmupMs: 5000 }); registerQuotaTool(ctx); registerGoPanel(ctx); }
/**
 * 工具结果的人读文本：一行一个 provider，先给窗口再给余额，异常与未配置直说。
 * 这段文本才是模型真正读到的东西，所以**任何情况下都不返回空**：读不到数据时也要给出
 * 「怎么才能读到」的下一步，否则模型只会回一句「没有额度」，而原因其实是个可以修的动作项。
 * Command Code 有多个账户时按账户各给一行，标题里标出当前激活的是哪一个
 * （`accountActive`）或处于自动轮换（`accountMode === "auto"`）——「还剩多少」与
 * 「现在实际用哪个账户」本来就是同一个问题的两面。
 */
// 工具报告里的数量格式化：与 client 侧 fmtTokens 同口径（1K/1M/1B 分级，
// 上游浮点额度按两位小数收位），单独放这里是 host 不引 client 模块。
function fmtQty(v) {
 const n = Number(v) || 0;
 if (n >= 1e9) return (n / 1e9).toFixed(2) + "B";
 if (n >= 1e6) return (n / 1e6).toFixed(2) + "M";
 if (n >= 1e3) return (n / 1e3).toFixed(1) + "K";
 return String(Math.round(n * 100) / 100);
}
function formatQuotaText(value) {
 const providers = Array.isArray(value?.providers) ? value.providers : [];
 const omitted = Number.isFinite(value?.omitted) && value.omitted > 0 ? value.omitted : 0;
 const tail = omitted ? `\n（另有 ${omitted} 家未启用、未配置凭据或没有可读额度，已省略；需要时用 providers 点名查询某一家的状态。）` : "";
 if (!providers.length) return omitted
  ? `没有可显示的额度：${omitted} 家都未启用、未配置凭据或没有可读数据。用 providers 点名查询某一家的状态，或在 dsh-subusage 设置页确认「检测」开关与凭据。`
  : `没有读到任何提供商。请不带 providers 参数再调用一次以查询全部 ${IDS.length} 条；若仍为空，在设置页确认「检测」开关与凭据。`;
 const lines = providers.map((entry, index) => {
  const repeat = providers[index - 1]?.providerId === entry.providerId;
  const head = `${entry.label || entry.providerId} [${entry.state}]${accountSuffix(entry, repeat)}`;
  if (entry.state === "no-key" || entry.state === "no-cookie") return `${head}：未配置凭据`;
  if (entry.state === "disabled") return `${head}：检测已关闭`;
  if (entry.state !== "ok") return `${head}：${entry.error || "读取失败"}`;
  // 同一额度池（预算 / 能力范围 / 分组名）的多个窗口并成**一段**：池名重复两三遍只是噪音
  // （Antigravity 的三个池各带周窗与 5 小时窗、ARK 的「文本/向量」同此），而窗口本身仍各报
  // 各的 kind / 剩余 / 重置。只合并**相邻**同池窗口，跨池的顺序保持上游下发的次序。
  const parts = [], segments = [];
  for (const window of entry.windows || []) {
   const scope = window.budgetScope ? `${window.budgetScope} 预算` : ({ text: "文本/向量", "daily-capabilities": "日额度适用能力", all: "全部能力共享" }[window.detail?.scope] || window.groupLabel);
   // 剩余量按实际数量报：detail.left（magpie 回推/直接下发）→ detail.remaining →
   // used/limit 反推；数值缺席才看 leftText（「Unlimited」等非数值口径，认得的翻中文）。
   // 单位照上游原文。
   const d = window.detail || {};
   const left = Number.isFinite(d.left) ? d.left : Number.isFinite(d.remaining) ? d.remaining : Number.isFinite(d.limit) && Number.isFinite(d.used) ? Math.max(0, d.limit - d.used) : undefined;
   const leftText = typeof d.leftText === "string" ? ({ unlimited: "不限量" }[d.leftText.trim().toLowerCase()] ?? d.leftText.trim()) : "";
   const quota = left !== undefined ? `余 ${fmtQty(left)}${d.unit ? ` ${d.unit}` : ""}` : leftText ? `余 ${leftText}` : "";
   // 连坐窗口的 percent 是它自己的读数：说清「受连累」的同时保留剩余，别把它写成已达限额。
   const leftPercent = `${Math.round(Math.max(0, 100 - window.percent) * 10) / 10}% 剩余`;
   const base = window.status !== "rate-limited" ? leftPercent
    : window.cascade ? `受连累（${leftPercent}）` : "已达限额";
   const text = `${d.note || window.kind} ${base}${quota ? `（${quota}）` : ""}${window.resetsAt ? `（重置 ${window.resetsAt}）` : ""}`;
   const last = segments[segments.length - 1];
   if (scope && last && last.scope === scope) last.windows.push(text);
   else segments.push({ scope, windows: [text] });
  }
  for (const segment of segments) parts.push(`${segment.scope ? segment.scope + " · " : ""}${segment.windows.join(" / ")}`);
  // 账户名已经在标题行里了；再打一遍只会把额度挤出视野。
  // **只对多账户行跳过**（顶层 account 字段 = Command Code 的账户标注）：火山方舟的席位标注
  // 同样用 kind "account"（`席位 seat-xxx（共 N 个席位）`），那是唯一能看出「读的是哪个席位」的
  // 信息，跟着一起丢就等于把额度说成不属于任何席位。
  const skipAccountExtra = typeof entry.account === "string" && entry.account !== "";
  // 说明类（note）逐条拼进一行时能到四十多条：额度包、每条到期时间各占一段，报告本身就被噪声淹没。
  // 这里只报条数，明细留给药丸展开——报告是「还剩多少」的答案，不是账单流水。
  let noteCount = 0, singleNote = "";
  for (const extra of entry.extras || []) {
   if (skipAccountExtra && extra.kind === "account") continue;
   if (extra.kind === "note") { noteCount += 1; if (noteCount === 1) singleNote = extra.value; continue; }
    if (extra.kind === "quota-status") { parts.push(extra.value === "unlimited" ? "不限量" : extra.value); continue; }
   // 金额行照实显示读数（去掉服务器精度的尾随零）；说明/套餐等文本行原样。
   const value = MONEY_EXTRA_KINDS.includes(extra.kind) || String(extra.kind ?? "").endsWith("-spend")
    ? formatAmountText(extra.value) : extra.value;
   parts.push(`${extra.label || extra.kind}: ${value}`);
  }
  if (noteCount === 1) parts.push(`说明: ${singleNote}`);
  else if (noteCount > 1) parts.push(`说明 ${noteCount} 条（明细在药丸里展开）`);
   const auth = { present: "凭据已提供", missing: "缺少凭据", expired: "记录的登录态已到期" }[entry.authStatus];
   if (auth) parts.push(auth);
   if (typeof entry.authExpiresAt === "string") parts.push(`提供方记录到期 ${entry.authExpiresAt}`);
   const advice = { included: "接口仍允许订阅续用（基础额度可能已用尽）", paygo: "包含额度用尽时可按量续用", blocked: "账户/预算受限或包含额度已用尽", unknown: "接口未确认能否续用" };
   if (advice[entry.availability]) parts.push(advice[entry.availability]);
    if (entry.coverage === "partial") parts.push("部分额度数据");
   if (entry.freshness === "stale") parts.push("缓存数据");
  return `${head}：${parts.length ? parts.join("；") : "暂无额度数据"}`;
 });
 // 一条额度都没读到时，末尾补一句汇总原因：模型据此才能告诉用户下一步做什么。
 if (!providers.some(entry => entry.state === "ok")) {
  const missing = providers.filter(entry => entry.state === "no-key" || entry.state === "no-cookie").length;
  const off = providers.filter(entry => entry.state === "disabled").length;
   // 联动条目可能缺席，也可能超时、上游限流或协议异常；提供方 ID 不能表明失败原因。
   const linked = providers.filter(entry => entry.state === "error" && LINKED_IDS.includes(entry.providerId)).length;
  const rest = Math.max(0, providers.length - missing - off - linked);
   const tips = [];
   if (missing || off) tips.push("在 dsh-subusage 设置页检查凭据和检测开关");
   if (linked) tips.push("联动项未读到额度的原因见各条说明");
   lines.push(`（这 ${providers.length} 条都没读到额度：未配置凭据 ${missing} 条、检测已关闭 ${off} 条${linked ? `、联动项 ${linked} 条` : ""}${rest ? `；其余 ${rest} 条为读取失败` : ""}。${tips.length ? `${tips.join("；")}。` : ""}）`);
 }
 return lines.join("\n") + tail;
}
/**
 * 多账户 provider 的账户后缀：账户名 +（当前激活 | 自动轮换 | 轮换候选）。
 * 同一家的后续行不重复模式词——三行都写一遍「自动轮换」只会白占宽度。
 */
function accountSuffix(entry, repeat = false) {
 if (typeof entry?.account !== "string" || entry.account === "") return "";
 // label 兜底链最后一级就是 account（Magpie 展开行没有自己的 label）：标题行
 // 已经是账户名，后缀再拼「（账户 同名）」是重复——状态词单独留，不再拼名。
 const same = entry.label === entry.account;
 if (!["auto", "fixed"].includes(entry.accountMode) && entry.accountActive !== true) return same ? "" : `（账户 ${entry.account}）`;
 if (repeat && entry.accountMode === "auto") return same ? "（自动轮换）" : `（账户 ${entry.account}）`;
 const state = entry.accountMode === "auto" ? "自动轮换" : entry.accountActive === true ? "当前激活" : "轮换候选";
 return same ? `（${state}）` : `（账户 ${entry.account} · ${state}）`;
}
/**
 * 「这条值不值得占一行」（只在调用方**没有点名厂商**时用）。
 * 省略的是「没启用」「没配凭据」与「成功了但确实没有可读额度」三类：本机登记着三十来条路由，
 * 这三类只会把真正的数字淹掉。
 * **读取失败（state=error）刻意保留**：那是一次「没读到」，不是「没配置」——把它一起省略，
 * 一次网络抖动就会被说成「这家还没配凭据」，把排障方向带偏。
 * `plan` 是套餐名、`account` 是账户标注，都不算额度数据——「本月没有可读额度」这种占位说明
 * 正是用户不想看到的空行。但**顶层 account 才是账户标注行**：火山方舟的席位标注也用
 * kind `account`（`席位 seat-xxx（共 N 个席位）`），那是身份信息而不是账户标注，照旧算数据。
 */
function hasQuotaData(entry) {
 if (!entry) return false;
 if (entry.state === "error") return true;
 if (entry.state !== "ok") return false;
 if (typeof entry.availability === "string") return true;
  if (Array.isArray(entry.windows) && entry.windows.length) return true;
 const metadata = typeof entry.account === "string" && entry.account !== "" ? ["account", "plan"] : ["plan"];
 return (Array.isArray(entry.extras) ? entry.extras : []).some(item => !metadata.includes(item?.kind));
}
/**
 * 注册 subusage_quota 工具：模型可以直接问「额度还剩多少」，不必自己逐个厂商请求。
  * 工具只读：不写设置、不碰凭据，普通订阅缓存 60 秒，联动项沿用各来源策略。
 */
function registerQuotaTool(ctx) {
 ctx.inject(["tools"], toolCtx => {
  toolCtx.tools.register(defineTool({
   name: "subusage_quota",
    description: "Read the quota, balance or spend of AI subscriptions configured on this machine, including visible snapshots reported by other plugins. Call with no arguments for the full report. To narrow it, use provider ids or vendor names (e.g. zai, kimi, codex, ark, trae, antigravity, ofm); use the exact `ingest:<source>` id for a reported snapshot. A vendor name can match several routes. An unrecognized name gets an explanation; if none match, return the full report too. Read-only: it never returns credentials or changes settings. Pass refresh=true when the user asks for the latest numbers; reported snapshots only change when their plugin sends an update.",
   parameters: {
     providers: { type: "array", items: { type: "string" }, description: "Optional provider ids, vendor names, or exact `ingest:<source>` ids; omit for the full report." },
     refresh: { type: "boolean", description: "Request a fresh fetch from pull-based sources. Plugin-reported snapshots are read as-is." }
   },
   output: {
    schema: {
     type: "object",
     additionalProperties: false,
     properties: {
      updatedAt: { type: "string", required: true, description: "ISO timestamp of this reading." },
      providers: {
       type: "array",
       required: true,
       description: "One entry per provider/account.",
       items: {
        type: "object",
        additionalProperties: false,
        properties: {
          providerId: { type: "string", required: true, description: "Provider id, reported snapshot id (`ingest:<source>`), or the unmatched query name." },
         label: { type: "string", required: true },
         state: { type: "string", required: true, description: "ok | no-key | no-cookie | error | disabled" },
         windows: {
          type: "array", required: true, description: "Quota windows; percent is the USED percentage (0-100).",
          items: {
           // 这里刻意用 additionalProperties: true：窗口形态随厂商变化（有的给绝对量、有的给额度线标注），
           // 收紧成白名单只会让新增字段在运行时被判违规，而这里声明的字段仍照旧受型别约束。
           type: "object", additionalProperties: true,
           properties: {
            kind: { type: "string", required: true, description: "Window length: 5h | week | month | day | 7d | rolling | sub | period." },
            percent: { type: "number", required: true, description: "USED percentage 0-100; remaining = 100 - percent." },
            status: { type: "string", required: true, description: "ok | rate-limited" },
            resetsAt: { type: "string", description: "ISO reset time; absent when the provider does not report one." },
            groupLabel: { type: "string", description: "Credit line, when the provider has more than one (e.g. Volcengine AFP)." },
            cascade: { type: "boolean", description: "true when this window is only blocked by a wider exhausted window." },
            detail: {
             type: "object", additionalProperties: true, description: "Absolute amounts and scope notes, when the provider reports them.",
             properties: {
              used: { type: "number" }, limit: { type: "number" }, remaining: { type: "number" }, unit: { type: "string" },
              limitSource: { type: "string" }, note: { type: "string" }, blockedBy: { type: "array", items: { type: "string" } }
             }
            }
           }
          }
         },
         extras: {
          type: "array", required: true, description: "Non-window facts: plan name, balance, bonus, seat id, ... (kind/value/label).",
          items: { type: "object", additionalProperties: false, properties: {
           kind: { type: "string", required: true, description: "plan | balance | bonus | wallet | plan-balance | spend | account | monthly-balance | ..." },
           value: { type: "string", required: true },
            label: { type: "string", description: "Optional display name, kept separate from value." }
          } }
         },
         quotas: {
          type: "array", description: "Canonical quota elements (QuotaEntry contract): the same facts as windows/extras in composable structured form. Element types: window | amount | package | plan | status | note.",
          items: {
           type: "object", additionalProperties: true,
           properties: {
            type: { type: "string", required: true, description: "window | amount | package | plan | status | note." },
            order: { type: "number", description: "Presentation order." },
            id: { type: "string", description: "Stable element identity." },
            label: { type: "string", description: "Element name." },
            pool: { type: "string" }, poolLabel: { type: "string" },
            poolScope: { type: "string", description: "independent = separate budget pool; absent = shared constraint." },
            period: { type: "string", description: "Window period (window elements)." },
            percent: { type: "number", description: "USED percentage 0-100 (window elements)." },
            amount: {
             type: "object", additionalProperties: true,
             properties: {
              value: { type: "number" },
              unit: { type: "string" },
              unitId: { type: "string", description: "Aggregation key; sum amounts only within one unitId." }
             }
            },
            role: { type: "string", description: "amount role (balance/wallet/plan/spend/...) or package/note role." },
            componentOf: { type: "string", description: "amount element is a component of the named total; skip when summing." },
            resetsAt: { type: "string" }, expiresAt: { type: "string" },
            used: { type: "number" }, limit: { type: "number" },
            value: { type: "string" }, text: { type: "string" }
           }
          }
         },
         coverage: { type: "string", description: "complete | partial — completeness of applicable reported quota facts, not a count of windows." },
          availability: { type: "string", description: "Optional advisory: included | paygo | blocked | unknown. Window exhaustion alone need not block paid usage; absent means no separate billing-route evidence." },
          availabilityReason: { type: "string", description: "Machine-readable basis for availability; no credentials or raw upstream objects." },
         freshness: { type: "string", description: "fresh | stale" },
         lastSuccessAt: { type: "string" },
           account: { type: "string", description: "Account label this entry reports." },
          accountId: { type: "string", description: "Non-secret account identity, scoped to this provider and region." },
          accountActive: { type: "boolean", description: "Provider-reported selected account; absent when unknown." },
          accountMode: { type: "string", description: "fixed | auto; only when explicitly reported by the provider." },
          accountEnabled: { type: "boolean", description: "Whether the provider enables this account." },
          authStatus: { type: "string", description: "present | missing | expired | unknown; credential metadata, not proof of a successful authentication." },
          authExpiresAt: { type: "string", description: "Expiry time recorded by the provider; it may be a cached estimate." },
         error: { type: "string", description: "Failure reason when state is error." }
        }
       }
      },
      omitted: { type: "number", description: "How many distinct providers were left out of `providers` (counted by provider id) because detection is off, no credentials are configured, or they reported no quota data. Entries that failed to fetch, and the explanation row for an unrecognized name, are never left out. Only set when nothing was named or no name was recognized." }
     }
    },
    render: (_args, value) => [{ type: "text", text: formatQuotaText(value) }]
   },
   execute: async (args, exec) => {
    exec?.signal?.throwIfAborted?.();
    const service = toolCtx.get("subUsage");
    if (!service || typeof service.quota !== "function") throw new Error("dsh-subusage 服务尚未就绪：Host 端可能还在启动或刚更新完还没重启。请稍后重试；持续失败就重启 DSH。");
    const asked = Array.isArray(args?.providers) ? args.providers.filter(name => typeof name === "string" && name.trim() !== "") : [];
    const value = await service.quota({ providerIds: args?.providers, force: args?.refresh === true });
    if (!Array.isArray(value?.providers)) return value;
    // 点名的家原样保留（用户问的正是它，包括「为什么没数据」）；但**一个名字都没认出来**时，quota()
    // 会兜底把全量数据一并给出——那次全量仍然要过滤，否则模型拼错一个名字，换来的正是三十条
    // 未启用条目（本工具最该避免的输出）。认不出的名字自己的说明行照旧保留。
    const storedSettings = service?.load?.() ?? { instances: [] };
    const customIds = new Set((storedSettings.instances ?? []).map(i => i.id));
    const resolution = asked.length ? resolveProviderIds(asked) : { ids: [], linked: [] };
    const matchedCustom = asked.length ? resolveCustomInstanceIds(asked, storedSettings.instances).matched : [];
    const named = new Set([...resolution.ids, ...resolution.linked, ...matchedCustom]);
    // 联动项（antigravity）与自定义实例也按「有没有数据」收起：独立开关只决定是否探测，不能让它像
    // 普通 provider 一样永远占一行。认不出的名字（不在三张表里）仍保留自己的说明行。
    const kept = value.providers.filter(entry => named.has(entry.providerId) || (!IDS.includes(entry.providerId) && !LINKED_IDS.includes(entry.providerId) && !customIds.has(entry.providerId)) || hasQuotaData(entry));
    // 省略计数按**家**（providerId）去重：多账户的 Command Code 有 N 个未配置账户时报「另有 N 家」是错的。
    const omitted = new Set(value.providers.filter(entry => !kept.includes(entry)).map(entry => entry.providerId)).size;
    return omitted ? { ...value, providers: kept, omitted } : { ...value, providers: kept };
   }
  }));
 });
}
// IDS / PROVIDERS 仅供双端契约测试（test-contract.mjs）核对 Client 的 PROVIDER_META/PROVIDER_ORDER，
// 防止新增厂商只改一端：漏改 Host 药丸取不到数、漏改 Client 则设置页与药丸缺项，且都不会报错。
export { apply, inject, name, IDS, PROVIDERS, formatQuotaText, LINKED_PROVIDERS, CLIENT_FETCH_VIA };
export default { name, inject, apply };
