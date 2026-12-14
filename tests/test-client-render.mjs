// 渲染路径回归：执行真实 client 工厂，React/DOM 打桩，不调用网络。
// 检查 Hook 顺序、reader 稳定性及空额度/失败/正常窗口渲染。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import assert from "node:assert/strict";

let spec, component;
let hooks = [], memo, stateValues = [], stateIndex = 0;
const react = {
  createElement: (type, props, ...children) => ({ type, props, children }),
  Fragment: "fragment",
  useSyncExternalStore: (_subscribe, getSnapshot) => {
    hooks.push("useSyncExternalStore");
    return getSnapshot();
  },
  useMemo: (factory, deps) => {
    hooks.push("useMemo");
    if (!memo || deps.some((dep, i) => !Object.is(dep, memo.deps[i]))) {
      memo = { deps, value: factory() };
    }
    return memo.value;
  },
  useState: (initial) => [stateIndex < stateValues.length ? stateValues[stateIndex++] : (stateIndex++, typeof initial === "function" ? initial() : initial), () => {}],
  useRef: (value) => ({ current: value }),
  useEffect: () => {}
};
const code = readFileSync(fileURLToPath(new URL("../lib/client.js", import.meta.url)), "utf8");
vm.runInNewContext(code.replace("exports.apply = apply;", "exports.__test = { SubusageSection, RouteBindingsBlock, UsageWindowRow, CommandCodePoolSummary, UsagePill, draftFor, PROVIDER_ORDER, PROVIDER_META, zh, en }; exports.apply = apply;"), {
  window: { __ModuleLoader__: { load: (value) => { spec = value; } } }, console,
  setTimeout: () => 1, clearTimeout: () => {}
});
const plugin = spec.factory((name) => {
  assert.equal(name, "react");
  return react;
});
const ctx = {
  effect() {},
  locale: { bind: () => (key) => key, getLocale: () => ({ active: "zh" }) },
  remote: { $mount: () => Promise.resolve(() => {}) },
  slots: {
    inject: (_name, factory) => factory(),
    register: (options, value) => {
      if (options.id === "subusage-usage") component = value;
      return () => {};
    }
  },
  inject: (_names, callback) => callback(ctx)
};
plugin.apply(ctx);
assert.equal(typeof component, "function");
let readerCalls = 0;
const readEntry = (provider) => { readerCalls++; return async () => ({ provider }); };
let mappingVisibility = {};
const renderWrapper = (provider) => {
  hooks = [];
  return component({
    store: { subscribe: () => () => {}, getSnapshot: () => ({ current: provider ? { provider } : null }) },
    usageStore: { subscribe: () => () => {}, getSnapshot: () => ({ settings: { visibility: mappingVisibility } }) },
    readEntry, t: (key) => key, getLocale: () => "zh"
  });
};
const first = renderWrapper("xiaomi-token-plan-cn");
const second = renderWrapper("xiaomi-token-plan-cn");
assert.equal(first.props.readEntry, second.props.readEntry);
assert.equal(readerCalls, 1, "相同 provider 不得重建 reader");
for (const provider of ["vrtx-gemini", null, "kimi-coding", "zai-coding-cn", "opencode-go", "commandcode", "xai-oauth", "minimax", "minimax-cn", null, "xiaomi-token-plan-cn", "openai-codex"]) {
  const before = readerCalls;
  const element = renderWrapper(provider);
  assert.deepEqual(hooks, ["useSyncExternalStore", "useSyncExternalStore", "useMemo"], `Hook 顺序必须稳定: ${provider}`);
  // vrtx-gemini 是本机存在但本插件不覆盖的路由：不支持的模型不得创建 reader。
  if (!provider || provider === "vrtx-gemini") {
    assert.equal(element, null);
    assert.equal(readerCalls, before, "不支持的模型不得创建 reader");
  } else assert.ok(element);
}
// 已核对两个本地提供方插件的实际注册 ID；两类 OpenDesign 端点显示同一订阅。
for (const [route, subscription] of Object.entries({
 "volcengine-agent-plan": "arkcli-agent-plan",
 "volcengine-coding-plan": "arkcli-coding-plan",
 "opendesign-corouter-plan": "opendesign",
 "opendesign-corouter-paid": "opendesign"
})) assert.equal(renderWrapper(route).props.providerId, subscription);
mappingVisibility = { manualMatching: true, providerMappings: { "kimi-coding": ["opendesign-corouter-plan"] } };
assert.equal(renderWrapper("opendesign-corouter-plan").props.providerId, "kimi-coding", "手动配置优先于内置别名");
mappingVisibility = { manualMatching: true, providerMappings: { "kimi-coding": ["custom-kimi", "custom-kimi-alt", "xiaomi-token-plan-cn"] } };
for (const route of ["custom-kimi", "custom-kimi-alt", "xiaomi-token-plan-cn"]) assert.equal(renderWrapper(route).props.providerId, "kimi-coding");
assert.equal(renderWrapper("zai-coding-cn").props.providerId, "zai-coding-cn", "未绑定路由保持自动匹配");
mappingVisibility.manualMatching = false;
assert.equal(renderWrapper("custom-kimi"), null);
assert.equal(renderWrapper("xiaomi-token-plan-cn").props.providerId, "xiaomi-token-plan-cn");
// 路由绑定到第三方插件上报额度（ingest:<source>）：药丸认得 ingest 目标，显示名取推送方 label。
{
	hooks = [];
	const ingestSettings = { visibility: { manualMatching: true }, routeBindings: { "unified-router-quwork": { targetId: "ingest:unified-router-quwork" } }, ingest: { sources: [{ source: "unified-router-quwork", label: "QuWork 上报" }] } };
	const renderIngest = (settings) => component({
		store: { subscribe: () => () => {}, getSnapshot: () => ({ current: { provider: "unified-router-quwork" } }) },
		usageStore: { subscribe: () => () => {}, getSnapshot: () => ({ settings }) },
		readEntry, t: (key) => key, getLocale: () => "zh"
	});
	const bound = renderIngest(ingestSettings);
	assert.ok(bound, "ingest 绑定路由要出药丸");
	assert.equal(bound.props.providerId, "ingest:unified-router-quwork");
	assert.equal(bound.props.label, "QuWork 上报", "药丸显示推送方自报名");
	const missing = renderIngest({ ...ingestSettings, ingest: { sources: [] } });
	assert.ok(missing, "源暂缺席仍出药丸（Host 回 error 条目）");
	assert.equal(missing.props.label, "unified-router-quwork", "缺席时退回源名");
	// 绑定编辑器目标下拉要列出上报源。
	stateValues = ["", ""]; stateIndex = 0;
	const block = plugin.__test.RouteBindingsBlock({ result: { settings: { routeBindings: {}, instances: [], ingest: { sources: [{ source: "relay-x", label: "Relay X" }] } }, availableProviders: ["relay-route"] }, text: (cn) => cn, busy: false, saveRouteBindings: async () => true, getLocale: () => "zh" });
	assert.ok(JSON.stringify(block).includes("ingest:relay-x"), "路由绑定目标含第三方上报源");
}
mappingVisibility = {};
const pill = renderWrapper("xiaomi-token-plan-cn");
function renderPill(entry, open = false, failed = null, failState) {
  stateValues = [entry ? { entry, updatedAt: 0 } : null, failed, failState, false, open];
  stateIndex = 0;
  return pill.type(pill.props);
}
const empty = { state: "ok", windows: [], extras: [{ kind: "balance", value: "10 CNY" }] };
for (const open of [false, true]) {
  const tree = renderPill(empty, open);
  // 无额度窗口但有余额时药丸显示余额（余额型 provider 只有这一条信息，比「暂无额度数据」有用）。
  assert.ok(JSON.stringify(tree).includes("balanceLabel"), "无窗口时药丸显示余额");
  if (open) assert.ok(JSON.stringify(tree).includes("10 CNY"), "仍保留余额详情");
}
// 既无窗口也无余额（或只有套餐名）时才回落到明确占位。
assert.ok(JSON.stringify(renderPill({ state: "ok", windows: [], extras: [] })).includes("noUsageData"), "空额度必须显示明确占位");
assert.ok(JSON.stringify(renderPill({ state: "ok", windows: [], extras: [{ kind: "plan", value: "Pro" }] })).includes("noUsageData"), "只有套餐名也要占位");
// 补充项：金额留在正文，积分包与到期这类逐条说明折进 details（默认收起，summary 只报条数）。
const manyNotes = {
  state: "ok", windows: [{ kind: "sub", percent: 20, status: "ok" }],
  extras: [
    { kind: "balance", value: "10 CNY" },
    { kind: "note", value: "包A：40 积分" },
    { kind: "note", value: "包A 到期：2026-12-01" },
    { kind: "note", value: "包B：5 积分" }
  ]
};
const manyTree = renderPill(manyNotes, true);
/** 收起状态的 details 内容不算可见：用户不点开就看不到。 */
function visibleWithoutCollapsed(node) {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node !== 'object') return String(node);
  if (Array.isArray(node)) return node.map(visibleWithoutCollapsed).join(' ');
  const kids = node.children || [];
  if (node.type === 'details' && node.props?.open !== true) return kids.filter(c => c?.type === 'summary').map(visibleWithoutCollapsed).join(' ');
  return kids.map(visibleWithoutCollapsed).join(' ');
}
const collapsed = visibleWithoutCollapsed(manyTree);
assert.ok(collapsed.includes('10 CNY'), '余额留在正文，不进折叠');
assert.ok(collapsed.includes('extrasMore'), '折叠摘要只报条数');
assert.ok(!collapsed.includes('包A 到期'), '收起时不在药丸里显示到期时间');
assert.ok(!collapsed.includes('包A：40 积分'), '收起时不逐条列积分包');
assert.ok(JSON.stringify(manyTree).includes('包A 到期'), '展开后仍能逐条看到明细');
// 次要赠送额度独立折叠，0 赠送不把主窗口状态判成耗尽。
const bonusEntry = { state: "ok", windows: [{ kind: "5h", percent: 20, status: "ok", detail: { note: "5 小时积分" } }], extras: [
	{ kind: "balance", value: "100 积分" },
	{ kind: "bonus", label: "u2-radimed 赠送", value: "0 Token" },
] };
const bonusTree = renderPill(bonusEntry, true);
const bonusCollapsed = visibleWithoutCollapsed(bonusTree);
assert.ok(bonusCollapsed.includes('100 积分'), '主余额留在正文');
assert.ok(bonusCollapsed.includes('secondaryExtrasMore'), '赠送额度进入次要额度折叠');
assert.ok(!bonusCollapsed.includes('u2-radimed 赠送'), '收起时不逐条展示赠送额度');
assert.ok(JSON.stringify(bonusTree).includes('u2-radimed 赠送'), '展开后显示赠送额度名字');
assert.ok(JSON.stringify(bonusTree).includes('0 Token'), '展开后显示真实赠送数值');
assert.ok(!JSON.stringify(bonusTree).includes('pillLimited'), '赠送为 0 不判主窗口耗尽');
const namedWindow = plugin.__test.UsageWindowRow({ w: bonusEntry.windows[0], t: key => plugin.__test.zh[key] || key, getLocale: () => "zh" });
assert.ok(visibleText(namedWindow).includes('5 小时积分'), '窗口标题使用可读名称');
const normal = { state: "ok", windows: [{ kind: "sub", percent: 25, status: "ok" }], extras: [] };
assert.ok(JSON.stringify(renderPill(normal)).includes("pillRemaining"));
assert.equal(renderPill({ ...normal, visible: false }), null, "隐藏药丸不渲染额度或提示");
assert.equal(renderPill({ ...normal, state: "disabled" }), null, "关闭提供商后药丸隐藏");
const limited = { ...normal, windows: [{ kind: "sub", percent: 100, status: "rate-limited" }] };
assert.ok(JSON.stringify(renderPill(limited)).includes("pillLimited"));
assert.ok(JSON.stringify(renderPill(null)).includes("loading"));
assert.ok(JSON.stringify(renderPill(null, true, "fetch failed", "error")).includes("statusError"));
function visibleText(node) {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node !== 'object') return String(node);
  if (Array.isArray(node)) return node.map(visibleText).join(' ');
  return (node.children || []).map(visibleText).join(' ');
}
const firstError = renderPill(null, true, 'fetch failed', 'error');
assert.ok(!visibleText(firstError).includes('loading'), '首次失败弹层不能继续显示加载提示');
const noKey = { ...normal, state: 'no-key', errorCode: 'subusage/no-key', retainPrevious: false, freshness: 'unknown' };
const missingKeyTree = renderPill(noKey, true, 'missing key', 'no-key');
// 窗口行的可见数字已改为「{left}% + remainWord」，不再含 pillRemaining 字面量；
// 「不得展示旧额度」必须断言 remainWord（t 为键名回显），否则旧窗口漏渲染也过得了。
assert.ok(!visibleText(missingKeyTree).includes('remainWord'), '删除凭据后不能渲染旧额度');
assert.ok(visibleText(missingKeyTree).includes('pillNeedKey'), '删除凭据后必须展示配置指引');
const stale = { ...normal, state: 'error', retainPrevious: true, freshness: 'stale', lastSuccessAt: new Date(0).toISOString(), errorCode: 'subusage/network' };
assert.ok(visibleText(renderPill(stale, true, 'temporary network failure', 'error')).includes('cacheAge'), '允许保留的网络错误必须标注缓存年龄');
assert.ok(!visibleText(renderPill({ ...stale, retainPrevious: false }, true, 'failed', 'error')).includes('remainWord'), '无保留许可不得展示旧额度');
assert.ok(!visibleText(renderPill({ ...stale, errorCode: 'subusage/auth' }, true, 'expired', 'error')).includes('remainWord'), '认证失效不得展示旧额度');
assert.ok(visibleText(renderPill({ ...empty, coverage: 'partial' })).includes('statusPartial'), '仅余额成功必须明确数据不完整、额度未知');
const monthlyEntry = { state: "ok", coverage: "complete", windows: [{ kind: "month", percent: 20.2, status: "ok", detail: { used: 14.14, limit: 70, remaining: 55.86, unit: "credits", limitSource: "plan-snapshot" } }], extras: [{ kind: "monthly-balance", value: "55.86 credits" }] };
assert.ok(visibleText(renderPill(monthlyEntry, true)).includes("monthlyBalanceLabel"));
assert.ok(visibleText(renderPill(monthlyEntry, true)).includes("55.86 credits"));
const monthlyRow = plugin.__test.UsageWindowRow({ w: monthlyEntry.windows[0], t: k => k === "detailUsed" ? "{used}/{limit} {unit}" : k, getLocale: () => "zh" });
assert.ok(visibleText(monthlyRow).includes("wmonth"));
assert.ok(visibleText(monthlyRow).includes("14.14/70 credits"));
assert.ok(visibleText(monthlyRow).includes("planSnapshotLimit"));
// OpenDesign 的美元数字分属两个池：用户反馈旧文案「月额度剩余 / 余额」像在互相比较（谁大谁小、
// 是不是同一份额度），所以按池子改名为「套餐余额 / 总额度」。通用 provider（上面 monthlyEntry 的
// 「月额度剩余」）保持原样 —— 那条确实是 Command Code 的月池。
{
  const zh = plugin.__test.zh, en = plugin.__test.en;
  assert.equal(zh.planBalanceLabel, "套餐余额");
  assert.equal(zh.totalBalanceLabel, "总额度");
  assert.equal(en.planBalanceLabel, "Plan balance");
  assert.equal(en.totalBalanceLabel, "Total balance");
  const odEntry = { providerId: "opendesign", label: "OpenDesign", state: "ok", coverage: "complete", freshness: "fresh",
    windows: [{ kind: "week", percent: 40, status: "ok" }],
    extras: [{ kind: "plan", value: "Plus" }, { kind: "monthly-balance", value: "15 USD" }, { kind: "balance", value: "16 USD" }] };
  const odPill = renderWrapper("opendesign");
  stateValues = [{ entry: odEntry, updatedAt: 0 }, null, null, false, true];
  stateIndex = 0;
  const odText = visibleText(odPill.type(odPill.props));
  assert.ok(odText.includes("planBalanceLabel"), "套餐（订阅）额度用「套餐余额」");
  assert.ok(odText.includes("totalBalanceLabel"), "钱包合计用「总额度」");
  assert.ok(odText.includes("15 USD") && odText.includes("16 USD"), "两个数字都还在，只是换了标签");
  assert.ok(!odText.includes("monthlyBalanceLabel"), "OpenDesign 不再出现「月额度剩余」");
  // 同样的 extras 在别的 provider 上仍走通用标签（Command Code 的月池确实是月额度）。
  assert.ok(visibleText(renderPill(monthlyEntry, true)).includes("monthlyBalanceLabel"));
}
// 按钮导航、提供商开关、套餐单选按钮；整个设置页不使用 select/option。
const flattenNodes = (node) => Array.isArray(node) ? node.flatMap(flattenNodes) : node && typeof node === "object" ? [node, ...flattenNodes(node.children || [])] : [];
// 药丸外观有两套（`visibility.pillStyle`），默认经典、沉浸可选：
// · classic（默认）= 改动前的全圆胶囊 + 1px 描边 + 600 粗体，一切都在 inline 里；
// · immersive = 与右侧模型选择器同一套（定高 28 / 8px 圆角 / 无边框 / 400 字重 / 次级文字色 /
//   悬停中性底）。它的几何与常态配色必须在 PILL_CSS 里——inline 写不出 `:hover`——所以
//   inline 只剩布局与告警染色。两套都要钉住，否则任一侧被"顺手统一"都没人发现。
{
	const renderWithStyle = (entry, style) => {
		const previous = pill.props.pillStyle;
		pill.props.pillStyle = style;
		try {
			return flattenNodes(renderPill(entry));
		} finally {
			if (previous === undefined) delete pill.props.pillStyle; else pill.props.pillStyle = previous;
		}
	};
	const buttonOf = nodes => nodes.find(n => n?.props?.type === "button");
	const spanOf = nodes => nodes.find(n => n?.props?.className === "dsh-subusage-pill");
	const calmEntry = { state: "ok", windows: [{ kind: "5h", percent: 30, status: "ok" }], extras: [] };
	const hotEntry = { state: "ok", windows: [{ kind: "5h", percent: 100, status: "rate-limited" }], extras: [] };

	// ① 经典（默认，且不认识的值也退回它）：保持原样。
	const classicNodes = flattenNodes(renderPill(calmEntry));
	const classic = buttonOf(classicNodes);
	assert.ok(classic, "经典药丸要渲染出来");
	assert.equal(classic.props.style.borderRadius, 999, "经典是全圆胶囊");
	assert.ok(String(classic.props.style.border).includes("1px solid"), "经典带 1px 描边");
	assert.equal(classic.props.style.fontWeight, 600, "经典是 600 粗体");
	assert.equal(classic.props.style.minHeight, 26, "经典用 minHeight 26");
	assert.equal(spanOf(classicNodes)?.props?.["data-style"], "classic", "默认标记为 classic");
	assert.equal(buttonOf(renderWithStyle(calmEntry, "no-such-style")).props.style.borderRadius, 999, "未知取值退回经典");

	// ② 沉浸：几何 / 常态配色交给 CSS，inline 不许再自带。
	const immersiveNodes = renderWithStyle(calmEntry, "immersive");
	const immersive = buttonOf(immersiveNodes);
	assert.ok(immersive, "沉浸药丸要渲染出来");
	const style = immersive.props.style || {};
	assert.equal(immersive.props["data-tinted"], undefined, "data-tinted 在 span 上");
	assert.equal(spanOf(immersiveNodes)?.props?.["data-style"], "immersive", "沉浸标记写进 data-style");
	assert.equal(spanOf(immersiveNodes)?.props?.["data-tinted"], "false", "常态标记为非告警（CSS 悬停分支据此生效）");
	assert.equal(style.borderRadius, undefined, "圆角交给 PILL_CSS（--dsw-radius-sm），inline 不写 999");
	assert.equal(style.border, undefined, "无边框由 CSS 保证");
	assert.equal(style.fontWeight, undefined, "字重交给 CSS（400）");
	assert.equal(style.height, undefined, "定高交给 CSS（28px）");
	assert.equal(style.minHeight, undefined, "不再用 minHeight 撑高（那会与模型 chip 差 1–3px）");
	assert.equal(style.background, undefined, "常态不写内联背景，否则 CSS 悬停底色永远盖不上");
	assert.equal(style.color, undefined, "常态文字色交给 CSS（次级色）");

	// ③ 告警态两套都仍内联染色：额度状态是信息，不能被「统一外观」抹成中性。
	for (const [name, nodes] of [["经典", flattenNodes(renderPill(hotEntry))], ["沉浸", renderWithStyle(hotEntry, "immersive")]]) {
		const button = buttonOf(nodes);
		assert.ok(button?.props?.style?.background, `${name}：告警态保留内联背景`);
		assert.ok(button?.props?.style?.color, `${name}：告警态保留内联文字色`);
	}
}
const settings = { revision: "public-1", zai: { type: 1 }, hasKeys: { "zai-coding-cn": true }, keyModes: {}, xiaomi: { hasCookie: true } };
const usageStore = { subscribe: () => () => {}, getSnapshot: () => ({ settings, configured: {}, entries: [] }) };
for (const provider of ["zai-coding-cn", "xiaomi-token-plan-cn", "commandcode", "xai-oauth", "opendesign"]) {
  stateValues = [provider, plugin.__test.draftFor(settings, provider), false, false, false, null, null, { jobId: null, state: "idle" }, true, provider]; stateIndex = 0;
  const section = plugin.__test.SubusageSection({ usageStore, t: (key) => key, getLocale: () => "zh" });
  const all = flattenNodes(section), selects = all.filter((n) => n.type === "select");
  assert.equal(selects.length, 0, "设置页不使用任何下拉列表");
  // 火山方舟的 4 条路由在设置页合并成一张卡片，但个人版 / Team 各有一个开关；
  // 6 家中转聚合商在「聚合商」分组，显示与匹配开关在最后一页「绑定与匹配」。
  assert.equal(all.filter(n => n.props?.role === "switch").length, 26, "模型厂区内普通提供商与 Ark Team 开关均可见");
  if (provider === "xiaomi-token-plan-cn") {
    assert.ok(visibleText(section).includes("小米扫码登录")); assert.ok(visibleText(section).includes("浏览器登录并导入")); assert.ok(visibleText(section).includes("手动导入"));
    assert.ok(visibleText(section).includes("不会自动导入")); assert.ok(visibleText(section).includes("清除登录凭据"));
  } else if (provider === "commandcode") {
    assert.ok(visibleText(section).includes("commandcodeManaged"), "Command Code 只读说明");
    assert.equal(all.filter((n) => typeof n.props?.["aria-pressed"] === "boolean").length, 0, "Command Code 无凭据编辑按钮");
  } else if (provider === "xai-oauth") {
    assert.ok(visibleText(section).includes("grokManaged"), "SuperGrok 只读说明");
    assert.ok(!visibleText(section).includes("继承变量："), "SuperGrok 无继承变量");
    assert.equal(all.filter((n) => typeof n.props?.["aria-pressed"] === "boolean").length, 0, "SuperGrok 无凭据编辑按钮");
  } else if (provider === "opendesign") {
    // 自动登录按钮在这家可用（2026-10-24 实测；0.14.2「会被 Cloudflare 挡住」的结论已证伪）：
    // 说明引导用户在弹出窗口完成人机验证，手动导入与控制台入口保留为备选。
    assert.ok(visibleText(section).includes("登录并自动导入"), "OpenDesign 提供自动登录按钮");
    assert.ok(visibleText(section).includes("Cloudflare"), "说明人机验证的完成方式");
    assert.ok(visibleText(section).includes("不会自动导入"), "保留控制台入口");
    assert.equal(all.filter((n) => typeof n.props?.["aria-pressed"] === "boolean").length, 2, "OpenDesign 保留 Key 来源模式按钮");
  } else assert.equal(all.filter((n) => typeof n.props?.["aria-pressed"] === "boolean").length, 2);
}

// MiMo 的扫码与浏览器登录共用一份任务状态：进度 / 二维码 / 失败提示只在发起它的通道下出现，
// 取消入口只有一个，另一条登录按钮在任务进行中禁用（不会出现两套进度或两条互相矛盾的失败文案）。
{
  const MIMO = "xiaomi-token-plan-cn";
  const mimoSettings = { ...settings, xiaomi: { hasCookie: false } };
  const mimoStore = { subscribe: () => () => {}, getSnapshot: () => ({ settings: mimoSettings, configured: {}, entries: [] }) };
  const sectionWith = (login) => {
    stateValues = [MIMO, plugin.__test.draftFor(mimoSettings, MIMO), false, false, false, null, null, { providerId: MIMO, ...login }, true, MIMO]; stateIndex = 0;
    const section = plugin.__test.SubusageSection({ usageStore: mimoStore, t: (key) => key, getLocale: () => "zh" });
    return { section, text: visibleText(section), buttons: flattenNodes(section).filter((n) => n.type === "button") };
  };
  const labelOf = (button) => JSON.stringify(button.children);
  const find = (view, part) => view.buttons.filter((b) => labelOf(b).includes(part));
  // 空闲：扫码是主按钮，浏览器登录是次按钮，没有取消按钮。
  const idle = sectionWith({ jobId: null, state: "idle" });
  assert.equal(find(idle, "小米扫码登录").length, 1); assert.equal(find(idle, "浏览器登录并导入").length, 1);
  assert.notEqual(find(idle, "小米扫码登录")[0].props.style.background, find(idle, "浏览器登录并导入")[0].props.style.background, "扫码与浏览器登录不能同为主按钮");
  assert.equal(find(idle, "取消").length, 0);
  // 扫码进行中：只有二维码，没有浏览器进度；一个「取消扫码」；两个登录按钮都禁用。
  const qr = sectionWith({ jobId: "j-qr", state: "waiting", channel: "qr", qr: "data:image/png;base64,AA==" });
  assert.ok(qr.text.includes("扫码登录进行中"), "扫码按钮显示进行中");
  assert.ok(!qr.text.includes("请在浏览器中完成登录"), "扫码任务下不得出现浏览器登录进度");
  assert.equal(find(qr, "取消扫码").length, 1); assert.equal(find(qr, "取消登录").length, 0, "取消入口只有一个");
  assert.ok(flattenNodes(qr.section).some((n) => n.type === "img"), "二维码出现");
  assert.equal(find(qr, "扫码登录进行中")[0].props.disabled, true); assert.equal(find(qr, "浏览器登录并导入")[0].props.disabled, true, "扫码进行中浏览器登录按钮禁用");
  // 浏览器登录进行中：只有浏览器进度，没有二维码区；扫码按钮禁用。
  const browser = sectionWith({ jobId: "j-br", state: "waiting" });
  assert.ok(browser.text.includes("请在浏览器中完成登录"));
  assert.ok(!flattenNodes(browser.section).some((n) => n.type === "img"), "浏览器任务下不出现二维码");
  assert.equal(find(browser, "取消登录").length, 1); assert.equal(find(browser, "取消扫码").length, 0);
  assert.equal(find(browser, "小米扫码登录")[0].props.disabled, true, "浏览器登录进行中扫码按钮禁用");
  // 失败提示归属：扫码失败只说扫码，浏览器失败只说浏览器。
  const qrFail = sectionWith({ jobId: "j1", state: "error", channel: "qr", message: "二维码已过期，请重新获取" });
  assert.ok(qrFail.text.includes("二维码已过期") && !qrFail.text.includes("浏览器登录失败"), "扫码失败不显示浏览器失败文案");
  const browserFail = sectionWith({ jobId: "j2", state: "error", message: "launch failed" });
  assert.ok(browserFail.text.includes("浏览器登录失败") && !browserFail.text.includes("扫码登录未完成"), "浏览器失败不显示扫码失败文案");
  // 桌面主机的快捷条：扫码主按钮 + 浏览器次按钮；手机引擎（无浏览器）只给扫码。
  const needLogin = { providerId: MIMO, label: "MiMo", state: "no-cookie", windows: [], extras: [], coverage: "partial", freshness: "unknown", lastAttemptAt: "2026-10-09T00:00:00.000Z" };
  const quick = (host) => { stateValues = [MIMO]; stateIndex = 0; const snap = { settings: { ...mimoSettings, visibility: { hideWithoutApi: false, providers: Object.fromEntries(plugin.__test.PROVIDER_ORDER.map((id) => [id, id === MIMO])) } }, configured: {}, entries: [needLogin], ...(host ? { host } : {}) }; return flattenNodes(plugin.__test.SubusageSection({ usageStore: { subscribe: () => () => {}, getSnapshot: () => snap }, t: (key) => key, getLocale: () => "zh" })).filter((n) => n.type === "button").map(labelOf); };
  const desktop = quick(null), mobile = quick({ browserLogin: false });
  assert.ok(desktop.some((l) => l.includes("小米扫码登录")) && desktop.some((l) => l.includes("浏览器登录")));
  assert.ok(mobile.some((l) => l.includes("小米扫码登录")) && !mobile.some((l) => l.includes("浏览器登录")), "没有浏览器时不给浏览器登录入口");
  // 自动续期：设置页写明已开启与登录有效期；续期失败给「重新扫码」行动条。
  const renewSettings = { ...mimoSettings, xiaomi: { hasCookie: true, loginAt: "2026-10-09T00:00:00.000Z", expiresAt: "2026-10-10T00:00:00.000Z", autoRenew: true, renewExpiresAt: "2026-11-09T00:00:00.000Z" } };
  stateValues = [MIMO, plugin.__test.draftFor(renewSettings, MIMO), false, false, false, null, null, { jobId: null, state: "idle" }, true, MIMO]; stateIndex = 0;
  const renewText = visibleText(plugin.__test.SubusageSection({ usageStore: { subscribe: () => () => {}, getSnapshot: () => ({ settings: renewSettings, configured: {}, entries: [] }) }, t: (key) => key, getLocale: () => "zh" }));
  assert.ok(renewText.includes("mimoAutoRenew"), "设置页说明自动续期已开启（t 桩返回键名）");
  assert.ok(!renewText.includes("mimoNoAutoRenew"));
  const failedEntry = { ...needLogin, state: "error", errorCode: "subusage/mimo-renew-failed", error: "小米登录已失效，自动续期失败，请重新扫码登录", renewFailed: true, cookieRenewable: true };
  stateValues = [MIMO]; stateIndex = 0;
  const failedView = visibleText(plugin.__test.SubusageSection({ usageStore: { subscribe: () => () => {}, getSnapshot: () => ({ settings: { ...renewSettings, visibility: { hideWithoutApi: false, providers: Object.fromEntries(plugin.__test.PROVIDER_ORDER.map((id) => [id, id === MIMO])) } }, configured: {}, entries: [failedEntry] }) }, t: (key) => key, getLocale: () => "zh" }));
  assert.ok(failedView.includes("自动续期失败，登录已失效，请重新扫码登录") && failedView.includes("重新扫码登录"), "续期失败时行动条给出重新扫码的提示与按钮");
}

// 用量面板内联行动条：MiMo Cookie 失效时，修复入口就在当前卡片上（不必去下面的管理区找）。
{
  const mimoEntry = { providerId: "xiaomi-token-plan-cn", label: "MiMo", state: "no-cookie", windows: [], extras: [], coverage: "partial", freshness: "unknown", lastAttemptAt: "2026-10-09T00:00:00.000Z" };
  // 只让 MiMo 可见，否则用量面板会落到第一家可见 provider 上。
  const providers = Object.fromEntries(plugin.__test.PROVIDER_ORDER.map(id => [id, id === "xiaomi-token-plan-cn"]));
  const settings = { revision: "r", zai: { type: 1 }, hasKeys: {}, keyModes: {}, xiaomi: { hasCookie: false }, visibility: { hideWithoutApi: false, providers } };
  const sectionFor = (entry) => {
    stateValues = ["xiaomi-token-plan-cn"]; stateIndex = 0;
    return plugin.__test.SubusageSection({ usageStore: { subscribe: () => () => {}, getSnapshot: () => ({ settings, configured: {}, entries: [entry] }) }, t: (key) => key, getLocale: () => "zh" });
  };
  const section = sectionFor(mimoEntry), txt = visibleText(section);
  assert.ok(txt.includes("需要登录 MiMo"), "面板内给出行动提示");
  assert.ok(txt.includes("小米扫码登录") && txt.includes("浏览器登录"), "面板内直接给扫码与浏览器两个登录入口");
  assert.ok(txt.includes("手动填写"), "保留手动入口");
  assert.ok(flattenNodes(section).some(n => n.props?.["aria-label"] === "建议操作"), "行动条带无障碍名");
  // 正常状态不得出现行动条，否则就是噪音。
  assert.ok(!visibleText(sectionFor({ ...mimoEntry, state: "ok" })).includes("需要登录 MiMo"), "正常状态不打扰");
  const soon = sectionFor({ ...mimoEntry, state: "ok", cookieExpiresAt: new Date(Date.now() + 90 * 60 * 1000).toISOString(), windows: [{ kind: "sub", percent: 25, status: "ok" }], coverage: "complete", freshness: "fresh" });
  assert.ok(visibleText(soon).includes("Cookie 即将到期"), "临近到期提示续期，不说需要登录");
  assert.ok(!visibleText(soon).includes("需要登录 MiMo"), "Cookie 还没失效时不说需要登录");
}
// 待处理项排到前面 + 顶部计数变跳转入口。
{
  const order = plugin.__test.PROVIDER_ORDER;
  const providers = Object.fromEntries(order.map(id => [id, true]));
  const settings = { revision: "r", zai: { type: 1 }, hasKeys: {}, keyModes: {}, xiaomi: { hasCookie: true }, visibility: { hideWithoutApi: false, arkTeam: true, providers } };
  const broken = order.at(-1);
  const entries = order.map(id => ({ providerId: id, state: id === broken ? "error" : "ok", windows: [], extras: [], coverage: "complete", freshness: "fresh", lastAttemptAt: "2026-10-09T00:00:00.000Z" }));
  stateValues = []; stateIndex = 0;
  const section = plugin.__test.SubusageSection({ usageStore: { subscribe: () => () => {}, getSnapshot: () => ({ settings, configured: {}, entries }) }, t: (key) => key, getLocale: () => "zh" });
  const tabs = flattenNodes(section).filter(n => n.props?.role === "tab" && String(n.props?.id || "").startsWith("subusage-tab-"));
  assert.equal(tabs.length, order.length, "所有可见 provider 都还在");
  assert.equal(tabs[0].props.id, `subusage-tab-${broken}`, "出错的那家排到最前");
  const restIds = tabs.slice(1).map(n => n.props.id);
  assert.equal(restIds.length, order.length - 1, `其余 provider 数量：${restIds.length} vs ${order.length - 1}`);
  // order 来自 vm realm：跨 realm 数组不能直接 deepEqual，统一用 JSON 比较。
  assert.equal(JSON.stringify(restIds), JSON.stringify(order.slice(0, -1).map(id => `subusage-tab-${id}`)), "其余保持登记顺序，组内不抖动");
  // 顶部计数可点击，直达第一家待处理的。
  const counter = flattenNodes(section).find(n => n.type === "button" && JSON.stringify(n.children).includes("家数据获取成功"));
  assert.ok(counter, "顶部计数是可点击按钮");
  assert.equal(counter.props.disabled, false, "有待处理项时可点");
  assert.ok(counter.props["aria-label"].includes(plugin.__test.PROVIDER_META[broken].short), "无障碍名说明会跳到哪家");
  // 全部正常时按钮禁用，不做无意义的跳转。
  stateValues = []; stateIndex = 0;
  const healthy = plugin.__test.SubusageSection({ usageStore: { subscribe: () => () => {}, getSnapshot: () => ({ settings, configured: {}, entries: entries.map(e => ({ ...e, state: "ok" })) }) }, t: (key) => key, getLocale: () => "zh" });
  const healthyCounter = flattenNodes(healthy).find(n => n.type === "button" && JSON.stringify(n.children).includes("家数据获取成功"));
  assert.equal(healthyCounter.props.disabled, true, "全部正常时不可点");
  assert.equal(JSON.stringify(flattenNodes(healthy).filter(n => n.props?.role === "tab" && String(n.props?.id || "").startsWith("subusage-tab-")).map(n => n.props.id)), JSON.stringify(order.map(id => `subusage-tab-${id}`)), "没有待处理项时保持登记顺序");}
// 首次加载 gate：settings 未读到（readAll 在飞）时不闪现默认提供商。
{
  const order = plugin.__test.PROVIDER_ORDER;
  const render = (snapshot) => { stateValues = []; stateIndex = 0; return plugin.__test.SubusageSection({ usageStore: { subscribe: () => () => {}, getSnapshot: () => snapshot }, t: (key) => key, getLocale: () => "zh" }); };
  // a. 初始快照：不渲染标签栏/标签、空状态与计数，但刷新按钮仍在。
  const initial = render({ updatedAt: null, settings: null, configured: {}, entries: [] });
  const nodes = flattenNodes(initial);
  assert.equal(nodes.filter(n => n.props?.role === "tab" && String(n.props?.id || "").startsWith("subusage-tab-")).length, 0, "未初始化时不渲染任何提供商标签");
  assert.equal(nodes.filter(n => n.props?.role === "tablist").length, 0, "未初始化时不渲染标签栏");
  assert.ok(!visibleText(initial).includes("没有可显示的提供商"), "未初始化时不显示空状态文案");
  assert.equal(nodes.filter(n => n.type === "button" && JSON.stringify(n.children).includes("家数据获取成功")).length, 0, "未初始化时不渲染计数");
  assert.ok(visibleText(initial).includes("刷新全部"), "刷新按钮在未初始化时保持可用");
  // b. settings 已加载（哪怕 entries 为空）：标签栏照常出现，gate 不误伤正常加载后的界面。
  const providers = Object.fromEntries(order.map(id => [id, true]));
  const loaded = render({ updatedAt: 1, settings: { revision: "r", zai: { type: 1 }, hasKeys: {}, keyModes: {}, xiaomi: { hasCookie: false }, visibility: { hideWithoutApi: false, arkTeam: true, providers } }, configured: {}, entries: [] });
  assert.equal(flattenNodes(loaded).filter(n => n.props?.role === "tab" && String(n.props?.id || "").startsWith("subusage-tab-")).length, order.length, "settings 加载后全部提供商标签照常出现");
}
// 按「本机实际装了什么路由」判定默认可见性 + 管理列表把已启用的排到前面。
{
  const order = plugin.__test.PROVIDER_ORDER, meta = plugin.__test.PROVIDER_META;
  // 用户只持有 Agent Plan：arkcli helper 不会为没订阅的套餐写路由，所以本机没有 Coding Plan 路由。
  const configured = { ...Object.fromEntries(order.map(id => [id, true])), "arkcli-coding-plan": false, "arkcli-coding-plan-team": false, "zai-coding": false };
  // 靠前的两家设为关闭，用来检验管理列表的排序确实把已启用项提前、关闭项后置。
  const off = new Set(["zai-coding-cn", "kimi-coding"]);
  const settings = { revision: "r", zai: { type: 1 }, hasKeys: {}, keyModes: {}, xiaomi: { hasCookie: true }, visibility: { hideWithoutApi: true, providers: Object.fromEntries(order.map(id => [id, !off.has(id)])) } };
  const entries = order.map(id => ({ providerId: id, state: "ok", apiDetected: true, keySource: "env", windows: [], extras: [], coverage: "complete", freshness: "fresh", lastAttemptAt: "2026-10-09T00:00:00.000Z" }));
  const render = (over) => { stateValues = []; stateIndex = 0; return plugin.__test.SubusageSection({ usageStore: { subscribe: () => () => {}, getSnapshot: () => ({ settings, configured, entries, ...over }) }, t: (key) => key, getLocale: () => "zh" }); };
  const tabIds = (node) => flattenNodes(node).filter(n => n.props?.role === "tab" && String(n.props?.id || "").startsWith("subusage-tab-")).map(n => n.props.id.replace("subusage-tab-", ""));

  const allOn = { ...settings, visibility: { ...settings.visibility, arkTeam: true, providers: Object.fromEntries(order.map(id => [id, true])) } };
  const tabs = tabIds(render({ settings: allOn }));
  // 订阅结论还没回来时，方舟只留管理区那张代表卡，避免四个「待检测」灰标签。
  assert.ok(tabs.includes("arkcli-agent-plan"), "订阅未知时保留代表路由");
  assert.ok(!tabs.includes("arkcli-coding-plan"), "订阅未知时不排出其余方舟标签");
  assert.ok(!tabs.includes("arkcli-coding-plan-team"), "订阅未知时不排出团队版标签");
  // 其余**按路由取数**的提供商仍按「本机没装这条路由」收起（这里拿 Z.ai 国际版作样本）。
  assert.ok(!tabs.includes("zai-coding"), "按路由取数的提供商仍按路由收起");
  const subscribedEntries = entries.map(e => meta[e.providerId]?.volc ? { ...e, subscribed: e.providerId === "arkcli-agent-plan" || e.providerId === "arkcli-coding-plan" } : e);
  const afterFetch = tabIds(render({ settings: allOn, entries: subscribedEntries }));
  assert.ok(afterFetch.includes("arkcli-coding-plan"), "已订阅的 Coding Plan 即使没路由也显示");
  assert.ok(afterFetch.includes("arkcli-agent-plan"), "已订阅的 Agent Plan 照常显示");
  assert.ok(!afterFetch.includes("arkcli-coding-plan-team"), "未订阅的团队版收起");
  // 两个套餐**可以共存**：都已订阅时两条都要显示，不能做成二选一。
  const bothEntries = entries.map(e => meta[e.providerId]?.volc ? { ...e, subscribed: true } : e);
  const both = tabIds(render({ settings: allOn, configured: Object.fromEntries(order.map(id => [id, true])), entries: bothEntries }));
  assert.ok(both.includes("arkcli-agent-plan") && both.includes("arkcli-coding-plan"), "Agent Plan 与 Coding Plan 共存时都显示");
  // 关掉「没配 Key 或登录的，默认不显示」= 用户要看全部，连缺路由、订阅未知的也不再收起。
  assert.equal(tabIds(render({ settings: { ...allOn, visibility: { ...allOn.visibility, hideWithoutApi: false } } })).length, order.length, "关掉默认隐藏后连缺路由的也显示");
  // 拿不到路由表且订阅未知：仍只留代表卡，不能把四个灰标签全铺出来。
  const unknownRoutes = tabIds(render({ settings: allOn, configured: undefined }));
  assert.ok(unknownRoutes.includes("arkcli-agent-plan"), "路由表未知时代表卡仍在");
  assert.ok(!unknownRoutes.includes("arkcli-coding-plan"), "路由表未知且订阅未知时不排出其余方舟标签");

  // 管理列表：已启用的在前，关闭项沉到末尾，组内各自保持既有顺序。
  const listed = flattenNodes(render()).filter(n => n.props?.role === "switch" && String(n.props["aria-label"] ?? "").startsWith("启用 ") && !["Team 检测", "Antigravity 用量"].some(label => String(n.props["aria-label"]).includes(label))).map(n => String(n.props["aria-label"]).slice("启用 ".length));
  // Ark 剩下的 4 条路由合并成一张卡片（-3），6 家中转聚合商在「聚合商」分组不进本列表（-6）。
  assert.equal(listed.length, order.length - 9, "管理列表列出全部模型厂订阅（Ark 组合并一张卡，聚合商在聚合商分组）");
  assert.equal(listed.at(-2), meta["zai-coding-cn"].short, "关闭的 Z.ai 沉到末尾组");
  assert.equal(listed.at(-1), meta["kimi-coding"].short, "关闭项在组内保持既有顺序");
  assert.ok(listed.slice(0, -2).every(short => !off.has(order.find(id => meta[id].short === short))), "前面的都是已启用的");
}
// AFP 的两条额度线：分组标注必须在渲染层真的变成标题，用量与重置必须各占一行。
// 这两条都曾静默失效：Host 侧重装窗口对象时丢了 groupLabel（前端因此永远没有标题可插），
// 明细行又把用量和重置挤在同一个 join(" · ") 里，窄弹层会从「重置于 …（还有 …）」中间折断。
{
	// 日配额（50.0K）比 5 小时（10.0K）高是官方口径：这条线只覆盖视觉 / 语音模型与 Harness。
	const afpWindows = [
		{ kind: "5h", percent: 2.6, status: "ok", resetsAt: "2026-10-10T01:34:25.000Z", groupLabel: "afpGroupText", detail: { used: 0.2587, limit: 10000, unit: "AFP" } },
		{ kind: "week", percent: 0.7, status: "ok", resetsAt: "2026-10-12T00:00:00.000Z", groupLabel: "afpGroupText", detail: { used: 0.2587, limit: 35000, unit: "AFP" } },
		{ kind: "month", percent: 0.3, status: "ok", resetsAt: "2026-11-09T23:59:59.000Z", groupLabel: "afpGroupText", detail: { used: 0.2587, limit: 100000, unit: "AFP" } },
		{ kind: "day", percent: 0, status: "ok", resetsAt: "2026-10-10T00:00:00.000Z", groupLabel: "afpGroupVision", detail: { used: 0, limit: 50000, unit: "AFP" } }
	];
	const afpEntry = { providerId: "arkcli-agent-plan", label: "ARK Agent Plan", state: "ok", coverage: "complete", freshness: "fresh", windows: afpWindows, extras: [{ kind: "plan", value: "medium" }], lastAttemptAt: "2026-10-09T23:51:45.000Z" };
	const count = (haystack, needle) => haystack.split(needle).length - 1;
	const arkPill = renderWrapper("arkcli-agent-plan");
	stateValues = [{ entry: afpEntry, updatedAt: 0 }, null, null, false, true]; stateIndex = 0;
	const pillTree = arkPill.type(arkPill.props), pillText = visibleText(pillTree);
	assert.equal(count(pillText, "afpGroupText"), 1, "同一条额度线的组标题只插一次，不逐行重复");
	assert.equal(count(pillText, "afpGroupVision"), 1, "日限额的适用范围必须标出来");
	assert.ok(pillText.indexOf("afpGroupVision") > pillText.indexOf("afpGroupText"), "分组顺序跟随窗口顺序（日限额在最后）");
	assert.equal(flattenNodes(pillTree).filter(n => n.type === plugin.__test.UsageWindowRow).length, afpWindows.length, "四个窗口各渲染一行");

	// 设置页与弹层共用同一个列表组件：分组不能只在其中一处出现。
	// Ark 不按推理路由收起（额度是账号级订阅）。要让面板落到 Agent Plan，
	// 让其余 3 条明确「没有可用的 AK/SK」（apiDetected:false），不依赖组开关。
	const afpMeta = plugin.__test.PROVIDER_META;
	const otherArk = plugin.__test.PROVIDER_ORDER.filter(id => id !== "arkcli-agent-plan" && afpMeta[id]?.volc);
	const afpSettings = { revision: "r", zai: { type: 1 }, hasKeys: {}, keyModes: {}, xiaomi: { hasCookie: true },
		visibility: { ark: true, hideWithoutApi: true, providers: Object.fromEntries(plugin.__test.PROVIDER_ORDER.map(id => [id, id === "arkcli-agent-plan"])) } };
	const afpConfigured = Object.fromEntries(plugin.__test.PROVIDER_ORDER.map(id => [id, id === "arkcli-agent-plan"]));
	const afpEntries = [afpEntry, ...otherArk.map(id => ({ providerId: id, label: id, state: "no-key", apiDetected: false, windows: [], extras: [], coverage: "partial", freshness: "unknown" }))];
	stateValues = ["arkcli-agent-plan"]; stateIndex = 0;
	const section = plugin.__test.SubusageSection({ usageStore: { subscribe: () => () => {}, getSnapshot: () => ({ settings: afpSettings, configured: afpConfigured, entries: afpEntries }) }, t: (key) => key, getLocale: () => "zh" });
	assert.ok(visibleText(section).includes("afpGroupVision"), "设置页同样标出日限额的适用范围");

	// 明细拆行：首行只放用量与适用范围，次行只放重置时间。
	const row = plugin.__test.UsageWindowRow({ w: { ...afpWindows[0], resetsAt: "2099-10-10T01:34:25.000Z" }, t: (key) => ({ detailUsed: "已用 {used} / 总计 {limit} {unit}", detailResetIn: "重置于 {time}（还有 {rest}）" })[key] ?? key, getLocale: () => "zh" });
	const detailBox = row.children.at(-1);
	assert.equal(detailBox.children.length, 2, "用量与重置拆成两行");
	assert.ok(visibleText(detailBox.children[0]).includes("总计 10.0K AFP"), "首行是用量");
	assert.ok(!visibleText(detailBox.children[0]).includes("重置于"), "用量行不夹带重置时间");
	assert.ok(visibleText(detailBox.children[1]).includes("重置于"), "次行是重置时间");
	assert.ok(!visibleText(detailBox.children[1]).includes("总计"), "重置行不夹带用量");
	const bar = flattenNodes(row).find(n => n.props?.role === "progressbar");
	assert.equal(bar.props["aria-valuenow"], 97.4, "进度条按剩余填充：已用 2.6% → 余 97.4");
	assert.equal(bar.children[0].props.style.width, "97.4%");
	const emptyBar = flattenNodes(plugin.__test.UsageWindowRow({ w: { kind: "week", percent: 100, status: "rate-limited" }, t: k => k, getLocale: () => "zh" })).find(n => n.props?.role === "progressbar");
	assert.equal(emptyBar.props["aria-valuenow"], 0, "已达限额进度条为空槽");
	assert.equal(emptyBar.children[0].props.style.width, "0%");
	const cascadeRow = plugin.__test.UsageWindowRow({
		w: { kind: "5h", percent: 1, status: "rate-limited", cascade: true, detail: { blockedBy: ["week"] }, resetsAt: "2099-10-04T18:21:32.000Z" },
		t: (key) => plugin.__test.zh[key] || key, getLocale: () => "zh"
	});
	assert.ok(visibleText(cascadeRow).includes("每周"), "连坐来源用窗口名而不是 [week]");
	assert.ok(!visibleText(cascadeRow).includes("[week]"), "连坐说明不得泄漏内部 kind");
	// 连坐 ≠ 自身用尽：窗口自己的读数必须保留，否则「本来还剩 99%」会被显示成 100% 已用。
	const cascadeBar = flattenNodes(cascadeRow).find(n => n.props?.role === "progressbar");
	assert.equal(cascadeBar.props["aria-valuenow"], 99, "连坐窗口的进度条按自己的剩余填充，不压成 0");
	assert.ok(visibleText(cascadeRow).includes("99%"), "连坐窗口的大数字仍报自己的剩余百分比");
	assert.ok(visibleText(cascadeRow).includes(plugin.__test.zh.badgeBlocked), "连坐用「受连累」徽标，而不是「已用尽」");
}
// Command Code 自动轮换池健康摘要：三态文案 + 池耗尽时药丸染红。
{
	const PoolSummary = plugin.__test.CommandCodePoolSummary;
	const t = (key) => key;
	const mk = (over) => ({ mode: "auto", total: 3, available: 2, blockedCount: 1, unusableCount: 0, exhausted: false,
		accounts: [
			{ id: "default", label: "default", state: "ok", usable: true, blocked: false, windows: [{ kind: "5h", percent: 20, status: "ok" }] },
			{ id: "W", label: "work", state: "ok", usable: false, blocked: true, windows: [{ kind: "5h", percent: 100, status: "rate-limited" }] },
			{ id: "N", label: "none", state: "no-key", usable: false, blocked: false, windows: [] }
		], ...over });
	// 部分受限：容量文案 + 不可用账户说明，不出现「耗尽」结论。
	const partial = PoolSummary({ pool: mk({ unusableCount: 1 }), cc: null, t });
	assert.ok(visibleText(partial).includes("ccPoolCapacity"), "部分受限给容量文案");
	assert.ok(visibleText(partial).includes("ccPoolUnusable"), "无凭据账户单独说明");
	assert.ok(!visibleText(partial).includes("ccPoolExhausted"), "仍有可用账户，不下耗尽结论");
	// 全健康。
	const healthy = PoolSummary({ pool: mk({ available: 3, blockedCount: 0, unusableCount: 0, accounts: mk({}).accounts.map(a => ({ ...a, blocked: false, usable: a.state === "ok" })) }), cc: null, t });
	assert.ok(visibleText(healthy).includes("ccPoolAllHealthy"), "全健康给「均可轮换」文案");
	// 全部有凭据账户限额：耗尽结论 + alert 角色。
	const exhaustedPool = mk({ available: 0, blockedCount: 2, unusableCount: 1, exhausted: true,
		accounts: [
			{ id: "default", label: "default", state: "ok", usable: false, blocked: true, windows: [{ kind: "5h", percent: 100, status: "rate-limited" }] },
			{ id: "W", label: "work", state: "ok", usable: false, blocked: true, windows: [{ kind: "5h", percent: 100, status: "rate-limited" }] },
			{ id: "N", label: "none", state: "no-key", usable: false, blocked: false, windows: [] }
		] });
	const exhausted = PoolSummary({ pool: exhaustedPool, cc: null, t });
	assert.ok(visibleText(exhausted).includes("ccPoolExhausted"), "全部限额给耗尽文案");
	assert.equal(flattenNodes(exhausted).some(n => n.props?.role === "alert"), true, "耗尽用 alert 角色");
	// 单账户池（只有默认）不渲染——没有轮换可谈。
	assert.equal(PoolSummary({ pool: { ...mk({}), total: 1 }, cc: null, t }), null, "单账户池不渲染摘要");
	assert.equal(PoolSummary({ pool: null, cc: null, t }), null, "无池不渲染");

	// 池耗尽时药丸/横幅必须染红：默认账户本身健康，但池里所有有凭据账户都限额。
	// 直接渲染 UsagePill（hook 顺序与 renderPill 相同：snapshot/failed/failState/refreshing/open）。
	const renderCC = (entry, open) => {
		stateValues = [{ entry, updatedAt: 0 }, null, undefined, false, open];
		stateIndex = 0;
		return plugin.__test.UsagePill({
			providerId: "commandcode", label: "Command",
			readEntry: async () => entry, t: (key) => key, getLocale: () => "zh", cc: null, setCommandCodeAccount: () => {}
		});
	};
	const healthyCC = { state: "ok", coverage: "complete", freshness: "fresh", windows: [{ kind: "5h", percent: 20, status: "ok" }], extras: [], accountPool: mk({ available: 2, blockedCount: 1, exhausted: false }) };
	const healthyTree = renderCC(healthyCC, false);
	assert.ok(!JSON.stringify(healthyTree).includes("ccPoolExhausted"), "部分受限药丸不显示耗尽");
	const exhaustedCC = { state: "ok", coverage: "complete", freshness: "fresh", windows: [{ kind: "5h", percent: 20, status: "ok" }], extras: [], accountPool: exhaustedPool };
	const exhaustedTree = renderCC(exhaustedCC, true);
	assert.ok(visibleText(exhaustedTree).includes("statusExhausted") || visibleText(exhaustedTree).includes("pillLimited"), "池耗尽时药丸按限额染红");
	assert.ok(visibleText(exhaustedTree).includes("ccPoolExhausted"), "弹层给出池耗尽结论");
	// 真文案：限额必须指出层级，周连坐5h不冒充两个独立额度都耗尽。
	for (const [locale, expected] of [[plugin.__test.zh, "每周额度已用尽"], [plugin.__test.en, "Week quota used up"]]) {
		const localT = key => locale[key] || key;
		const summary = PoolSummary({ pool: mk({ accounts: [{ id: "W", state: "ok", blocked: true, usable: false, windows: [
			{ kind: "5h", percent: 1, status: "rate-limited", cascade: true, detail: { blockedBy: ["week"] } },
			{ kind: "week", percent: 100, status: "rate-limited" }
		] }] }), cc: null, t: localT });
		assert.ok(visibleText(summary).includes(expected));
		assert.ok(!visibleText(summary).includes(`${localT("w5h")} /`), "只标连坐的根限额");
	}
	const localT = key => plugin.__test.zh[key] || key;
	const rowText = windows => visibleText(PoolSummary({ pool: mk({ accounts: [{ id: "W", state: "ok", blocked: true, usable: false, windows }] }), cc: null, t: localT }));
	assert.ok(rowText([{ kind: "month", percent: 100, status: "rate-limited" }]).includes("每月额度已用尽"));
	assert.ok(rowText([{ kind: "week", percent: 100, status: "rate-limited" }, { kind: "month", percent: 100, status: "rate-limited" }]).includes("每周 / 每月额度已用尽"));
	assert.ok(rowText([{ kind: "5h", percent: 1, status: "rate-limited", cascade: true, detail: { blockedBy: ["week"] } }]).includes("每周额度已用尽"), "根窗未下发仍保留blockedBy依据");
	assert.ok(rowText([]).includes("额度受限（周期未知）"), "未知窗口不猜全部耗尽");
	const paid = PoolSummary({ pool: mk({ accounts: [{ id: "W", state: "ok", blocked: false, usable: true, availability: "paygo", windows: [{ kind: "week", percent: 100, status: "rate-limited" }] }] }), cc: null, t: localT });
	assert.ok(visibleText(paid).includes("按量续用"));
	assert.ok(!visibleText(paid).includes("每周额度已用尽"), "PAYG行仍表明实际续用路径");
	// 原生details默认收起，容量结论留在外面；多账户展开后限高滚动、仍可切换。
	const pins = [];
	const many = PoolSummary({ pool: mk({ total: 40, accounts: Array.from({ length: 40 }, (_, i) => ({ id: `A${i}`, label: `账户${i}`, state: "ok", blocked: true, usable: false, windows: [{ kind: "week", percent: 100, status: "rate-limited" }] })) }), cc: { switchTo: id => pins.push(id) }, t: localT });
	const details = flattenNodes(many).find(n => n.type === "details");
	assert.ok(details && details.props?.open !== true, "不随数量自动展开");
	assert.ok(flattenNodes(details).some(n => n.type === "summary" && visibleText(n).includes("点击查看详情")));
	assert.ok(flattenNodes(details).some(n => n.props?.style?.maxHeight === 240 && n.props.style.overflowY === "auto"));
	assert.equal(flattenNodes(details).filter(n => n.type === "button").length, 40);
	flattenNodes(details).find(n => n.type === "button").props.onClick();
	assert.deepEqual(pins, ["A0"], "折叠不破坏点击固定账户");
	console.log("PASS Command Code 轮换池状态、周期层级、中英、多限额/连坐/PAYG与默认折叠滚动");
}

console.log("PASS Hook/reader稳定性、空额度/缓存/失败、凭据按钮/提供商开关/无下拉布局、用量面板内联行动条、待处理排序与计数跳转、首次加载 gate、路由缺失收起与已启用前置、AFP 分组与明细拆行、CC 轮换池摘要");

// 手动匹配启用后，每个订阅提供本机路由下拉列表，已绑定路由不再重复分配。
{
 settings.visibility = { manualMatching: true, providerMappings: { "kimi-coding": ["custom-kimi", "custom-kimi-alt"] } };
 const mappingStore = { ...usageStore, getSnapshot: () => ({ settings, configured: {}, entries: [], availableProviders: ["custom-kimi", "custom-kimi-alt", "free-route"] }) };
 // 绑定类功能在最后一页「绑定与匹配」：预置 section 状态直接渲染该分组。
 stateValues = ["kimi-coding", plugin.__test.draftFor(settings, "kimi-coding"), false, false, false, null, null, { jobId: null, state: "idle" }, false, "kimi-coding", "custom"]; stateIndex = 0;
 const section = plugin.__test.SubusageSection({ usageStore: mappingStore, t: key => key, getLocale: () => "zh" });
 const all = flattenNodes(section);
 // 每个订阅一个映射下拉；同页还有来源绑定的「模型路由 / 条目 · 来源」与 Magpie 绑定的「前缀 / 分组」四个下拉
 // （候选不含已绑定路由的断言只看映射下拉）。
 assert.equal(all.filter(node => node.type === "select").length, plugin.__test.PROVIDER_ORDER.length + 4);
 const mapSelects = all.filter(node => node.type === "select" && !["本机路由", "Magpie 渠道分组", "模型路由", "条目 · 来源"].includes(node.props["aria-label"]));
 const mapOptions = mapSelects.flatMap(node => flattenNodes(node).filter(child => child.type === "option"));
 assert.ok(mapOptions.some(node => node.props.value === "free-route"));
 assert.ok(!mapOptions.some(node => node.props.value === "custom-kimi"));
 assert.ok(all.some(node => node.props?.["aria-label"] === "移除 custom-kimi-alt"));
 delete settings.visibility;
 // 来源区块：逐来源开关 + 按路由绑定来源，共用最后一页。
 settings.sources = { available: { raccoon: ["local", "ofm"], loomy: ["local"], trae: ["local", "plugin", "ofm"] }, labels: { local: "本机直取", ofm: "Our Free Model", plugin: "独立插件" }, disabled: { raccoon: ["ofm"] }, bindings: { "route-x": { linkedId: "trae", source: "ofm" } } };
 stateIndex = 0;
 stateValues = ["kimi-coding", plugin.__test.draftFor(settings, "kimi-coding"), false, false, false, null, null, { jobId: null, state: "idle" }, false, "kimi-coding", "custom"];
 const withSources = flattenNodes(plugin.__test.SubusageSection({ usageStore: mappingStore, t: key => key, getLocale: () => "zh" }));
 const sourceSwitches = withSources.filter(n => n.props?.role === "switch" && String(n.props["aria-label"] ?? "").startsWith("启用来源 "));
 // 只有「可用来源 ≥ 2」的条目出现开关（loomy 只有 1 个，不出现）；raccoon 两个、trae 三个。
 assert.deepEqual(sourceSwitches.map(n => String(n.props["aria-label"]).slice("启用来源 ".length)), ["小浣熊 · 本机直取", "小浣熊 · Our Free Model", "Trae · 本机直取", "Trae · 独立插件", "Trae · Our Free Model"]);
 // 已停用的那个开关处于关闭态（aria-checked=false），其余为开。
 assert.deepEqual(sourceSwitches.map(n => n.props["aria-checked"]), [true, false, true, true, true]);
 // 绑定行渲染成「条目 · 来源」文本，并带移除按钮。
 assert.ok(withSources.some(n => n.children?.includes?.("Trae · Our Free Model")), "已绑定行显示条目与来源名");
 assert.ok(withSources.some(n => n.props?.["aria-label"] === "移除 route-x"));
 // 来源绑定的两个下拉（模型路由 / 条目 · 来源）都在。
 const sourceSelects = withSources.filter(n => n.type === "select" && ["模型路由", "条目 · 来源"].includes(n.props["aria-label"]));
 assert.equal(sourceSelects.length, 2, "来源绑定提供路由与来源两个下拉");
 delete settings.sources;
}

// 药丸外观开关在「绑定与匹配」页：经典 / 沉浸式两档分段选择，只写显示设置。
{
	const pillSettings = { revision: "public-2", zai: { type: 1 }, hasKeys: {}, keyModes: {}, xiaomi: { hasCookie: true }, visibility: { hideWithoutApi: true } };
	let savedPatch = null;
	const pillStore = {
		...usageStore,
		getSnapshot: () => ({ settings: pillSettings, configured: {}, entries: [] }),
		save: async (patch) => { savedPatch = patch; return { settings: pillSettings }; }
	};
	stateValues = ["kimi-coding", plugin.__test.draftFor(pillSettings, "kimi-coding"), false, false, false, null, null, { jobId: null, state: "idle" }, false, "kimi-coding", "custom"];
	stateIndex = 0;
	const tree = plugin.__test.SubusageSection({ usageStore: pillStore, t: key => key, getLocale: () => "zh" });
	const buttons = flattenNodes(tree).filter(node => node.type === "button");
	const classic = buttons.find(b => b.props?.["aria-pressed"] === true && visibleText(b).includes("经典"));
	assert.ok(classic, "默认选中「经典」");
	const immersive = buttons.find(b => visibleText(b).includes("沉浸式"));
	assert.ok(immersive, "「沉浸式」是可选的一档");
	assert.equal(immersive.props["aria-pressed"], false, "未选中时 aria-pressed 为 false");
	// 默认设置里没有 pillStyle 时按经典处理，不能渲染成「沉浸式」已选。
	assert.equal(flattenNodes(tree).some(n => n.props?.["aria-label"] === "药丸外观"), true, "分段选择带可读 label");
}

// 被动接入（ingest）「外部接入」区块：有源渲染 label/时间/错误/陈旧与开关、点击保存正确补丁、无源空态、其它分组不渲染、顶部 tab 安全兼容。
{
	const now = Date.now();
	const ingestSources = [
		{ source: "relay-ok", label: "Relay OK", state: "ok", receivedAt: now - 5 * 60_000 },
		{ source: "relay-stale", label: "Relay Stale", state: "ok", receivedAt: now - 15 * 60_000, ttlMs: 5 * 60_000 },
		{ source: "relay-err", label: "Relay Err", state: "error", receivedAt: now - 2 * 60_000, error: "上游 503" },
		{ source: "relay-expired", label: "Expired Relay", state: "ok", receivedAt: now - 301_000, expiresAt: now - 1000 }
	];
	const ingestSettings = {
		revision: "ingest-rev-1", zai: { type: 1 }, hasKeys: {}, keyModes: {},
		xiaomi: { hasCookie: false }, visibility: { hideWithoutApi: true },
		ingest: { hidden: ["relay-err"], sources: ingestSources }
	};
	const ingestEntries = [
		{ providerId: "ingest:relay-ok", label: "Relay OK", state: "ok", freshness: "fresh", coverage: "complete", windows: [{ kind: "5h", percent: 25, status: "ok" }], extras: [] },
		{ providerId: "ingest:relay-stale", label: "Relay Stale", state: "ok", freshness: "stale", coverage: "complete", windows: [{ kind: "5h", percent: 50, status: "ok" }], extras: [] }
	];
	const savedPatches = [];
	const ingestStore = {
		...usageStore,
		getSnapshot: () => ({ settings: ingestSettings, configured: {}, entries: ingestEntries }),
		save: async (patch) => { savedPatches.push(patch); return { settings: { ...ingestSettings, revision: "ingest-rev-2", ingest: { ...ingestSettings.ingest, ...patch.ingest } } }; }
	};
	stateValues = ["kimi-coding", plugin.__test.draftFor(ingestSettings, "kimi-coding"), false, false, false, null, null, { jobId: null, state: "idle" }, false, "ingest:relay-ok", "custom"];
	stateIndex = 0;
	const tree = plugin.__test.SubusageSection({ usageStore: ingestStore, t: key => key, getLocale: () => "zh" });
	const nodes = flattenNodes(tree);
	const allText = visibleText(tree);
	for (const label of ["管理分组", "模型商"]) {
		const nav = nodes.find(n => n.props?.role === "tablist" && n.props["aria-label"] === label);
		assert.equal(nav?.props.style.flexWrap, "wrap", `${label}导航在窄容器换行`);
		assert.ok(!nav.props.style.overflowX && !nav.props.style.overflowY && !nav.props.style.overflow, `${label}导航不建立内部滚动区`);
	}
	const activeManagementTab = nodes.find(n => n.props?.id === "subusage-section-custom");
	assert.equal(activeManagementTab.props["aria-selected"], true);
	assert.ok(!(activeManagementTab.props.style.marginBottom < 0), "选中线不越过按钮行");
	assert.ok(allText.includes("外部接入"), "绑定与匹配页渲染「外部接入」分组标题");
	assert.ok(allText.includes("Relay OK") && allText.includes("relay-ok") && allText.includes("最后推送 5 分钟前"), "正常源渲染 label、source 与相对推送时间");
	assert.ok(allText.includes("Relay Stale") && allText.includes("15 分钟未更新"), "stale 源副文案补 N 分钟未更新");
	assert.ok(allText.includes("Relay Err") && allText.includes("上游 503"), "error 源副文案补失败原因");
	const ingestSwitches = nodes.filter(n => n.props?.role === "switch" && String(n.props["aria-label"] ?? "").startsWith("显示外部接入 "));
	assert.deepEqual(ingestSwitches.map(n => n.props["aria-label"]), ["显示外部接入 Relay OK", "显示外部接入 Relay Stale", "显示外部接入 Relay Err"]);
	assert.deepEqual(ingestSwitches.map(n => n.props["aria-checked"]), [true, true, false], "未隐藏为开，hidden 中为关");
	// 顶部用量 tab 兼容 ingest:<source> 且不崩溃（PROVIDER_ORDER 未被污染）。
	const tabs = nodes.filter(n => n.props?.role === "tab" && String(n.props.id ?? "").startsWith("subusage-tab-ingest:"));
	assert.deepEqual(tabs.map(n => n.props.id), ["subusage-tab-ingest:relay-stale", "subusage-tab-ingest:relay-ok"], "未隐藏的外部源进入顶部 tab（stale 排前）");
	assert.ok(!tabs.some(n => n.props.id === "subusage-tab-ingest:relay-err"), "已隐藏的外部源不出现在顶部 tab");
	assert.ok(!allText.includes("Expired Relay"), "本地快照未重读时，已过期来源也不会显示");

	// 点击正常源开关 → 写入 hidden 补丁；点击已隐藏源开关 → 从 hidden 移除。
	ingestSwitches[0].props.onClick();
	assert.deepEqual(JSON.parse(JSON.stringify(savedPatches[0])), { expectedRevision: "ingest-rev-1", ingest: { hidden: ["relay-err", "relay-ok"] } }, "关闭外部源发出正确 save 补丁");
	ingestSwitches[2].props.onClick();
	assert.deepEqual(JSON.parse(JSON.stringify(savedPatches[1])), { expectedRevision: "ingest-rev-1", ingest: { hidden: [] } }, "重新开启外部源发出移除补丁");
	const acceptanceSwitch = list => list.find(n => n.props?.role === "switch" && n.props["aria-label"] === "接收其他插件上报");
	assert.equal(acceptanceSwitch(nodes).props["aria-checked"], true);
	acceptanceSwitch(nodes).props.onClick();
	assert.deepEqual(JSON.parse(JSON.stringify(savedPatches[2])), { expectedRevision: "ingest-rev-1", ingest: { accepting: false } });

	// 无源时渲染空态且不放假开关。
	const emptyIngestSettings = { ...ingestSettings, ingest: { hidden: [], sources: [] } };
	const emptyIngestStore = { ...ingestStore, getSnapshot: () => ({ settings: emptyIngestSettings, configured: {}, entries: [] }) };
	stateValues = ["kimi-coding", plugin.__test.draftFor(emptyIngestSettings, "kimi-coding"), false, false, false, null, null, { jobId: null, state: "idle" }, false, "kimi-coding", "custom"];
	stateIndex = 0;
	const emptyTree = plugin.__test.SubusageSection({ usageStore: emptyIngestStore, t: key => key, getLocale: () => "zh" });
	const emptyNodes = flattenNodes(emptyTree);
	assert.ok(visibleText(emptyTree).includes('还没有插件推送额度数据。其他插件可以调用 ctx.get("subUsage").ingest({...})。'), "无源时显示空态指引");
	assert.equal(emptyNodes.filter(n => n.props?.role === "switch" && String(n.props["aria-label"] ?? "").startsWith("显示外部接入 ")).length, 0, "无源时不放假开关");
	assert.ok(acceptanceSwitch(emptyNodes), "无来源时仍可关闭接收");
	ingestSettings.ingest.accepting = false;
	stateValues = ["kimi-coding", plugin.__test.draftFor(ingestSettings, "kimi-coding"), false, false, false, null, null, { jobId: null, state: "idle" }, false, "ingest:relay-ok", "custom"];
	stateIndex = 0;
	const pausedNodes = flattenNodes(plugin.__test.SubusageSection({ usageStore: ingestStore, t: key => key, getLocale: () => "zh" }));
	assert.equal(acceptanceSwitch(pausedNodes).props["aria-checked"], false);
	assert.ok(pausedNodes.some(n => n.props?.id === "subusage-tab-ingest:relay-ok"), "暂停接收仍显示已有额度");
	acceptanceSwitch(pausedNodes).props.onClick();
	assert.deepEqual(JSON.parse(JSON.stringify(savedPatches[3])), { expectedRevision: "ingest-rev-1", ingest: { accepting: true } });

	// 切到其它分组不渲染「外部接入」区块。
	stateValues = ["kimi-coding", plugin.__test.draftFor(ingestSettings, "kimi-coding"), false, false, false, null, null, { jobId: null, state: "idle" }, false, "kimi-coding", "subscriptions"];
	stateIndex = 0;
	const otherTree = plugin.__test.SubusageSection({ usageStore: ingestStore, t: key => key, getLocale: () => "zh" });
	assert.equal(flattenNodes(otherTree).filter(n => n.props?.role === "switch" && String(n.props["aria-label"] ?? "").startsWith("显示外部接入 ")).length, 0, "切到订阅分组不渲染外部接入开关");
	console.log("PASS 外部接入设置区块：有源渲染/状态副文案/双向开关补丁/无源空态/分组隔离/顶部tab兼容");
}

// 使用真实事件处理器和状态重渲染验证设置页路径，不访问真实宿主或浏览器。
{
  const original = { ...react };
  const { SubusageSection, RouteBindingsBlock, PROVIDER_ORDER, zh } = plugin.__test;
  const text = cn => cn, getLocale = () => "zh", t = key => zh[key] || key;
  const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };
  const byId = (tree, id) => flattenNodes(tree).find(n => n.props?.id === id);
  const control = (tree, label) => flattenNodes(tree).find(n => n.props?.["aria-label"] === label && n.type === "select");
  const button = (tree, label) => flattenNodes(tree).find(n => n.type === "button" && n.children.includes(label));
  const mount = (component, props, initial = [], commit = () => {}) => {
    const slots = [];
    return () => {
      let index = 0, si = 0;
      const effects = [];
      react.useState = init => {
        const i = index++, j = si++;
        slots[i] ??= { value: j in initial ? initial[j] : typeof init === "function" ? init() : init };
        return [slots[i].value, next => { slots[i].value = typeof next === "function" ? next(slots[i].value) : next; }];
      };
      react.useRef = value => (slots[index++] ??= { current: value });
      react.useEffect = (fn, deps) => {
        const i = index++, prev = slots[i];
        if (!prev || deps.some((item, k) => !Object.is(item, prev.deps[k])) || prev.deps.length !== deps.length) {
          effects.push(() => { prev?.cleanup?.(); slots[i] = { deps, cleanup: fn() }; });
        }
      };
      const tree = component(props);
      commit(tree);
      effects.forEach(fn => fn());
      return tree;
    };
  };
  const mimo = "xiaomi-token-plan-cn", relay = "openrouter", first = "zai-coding-cn";
  const snapshot = id => ({ settings: { ...settings, xiaomi: { hasCookie: false }, visibility: { hideWithoutApi: false, providers: Object.fromEntries(PROVIDER_ORDER.map(v => [v, v === id])) } }, entries: [{ providerId: id, state: id === mimo ? "no-cookie" : "no-key", windows: [] }] });
  const stubStore = getSnapshot => ({ subscribe: () => () => {}, getSnapshot, readAll: async () => getSnapshot(), readSettings: async () => getSnapshot(), activate: () => () => {}, refresh: async () => getSnapshot() });
  try {
    const relayStore = stubStore(() => relayView), relayView = snapshot(relay);
    const focusCalls = [], fold = { open: false };
    const render = mount(SubusageSection, { usageStore: relayStore, t, getLocale }, [first], tree => {
      tree.props.ref.current = { querySelector: selector => {
        const node = byId(tree, selector.slice(1));
        return node && { hidden: node.props.hidden, closest: name => name === "details.sus-fold" ? fold : null, focus: () => { assert.equal(fold.open, true); focusCalls.push("focus"); }, scrollIntoView: () => focusCalls.push("scroll") };
      } };
    });
    let tree = render();
    const managementTabs = flattenNodes(tree).filter(n => n.props?.id?.startsWith("subusage-section-"));
    assert.deepEqual(managementTabs.map(n => n.props.tabIndex), [0, -1, -1, -1, -1, -1]);
    let focused, prevented;
    const press = (tab, key) => tab.props.onKeyDown({ key, preventDefault: () => { prevented = true; }, currentTarget: { parentElement: { querySelectorAll: () => managementTabs.map(n => ({ focus: () => { focused = n.props.id; } })) } } });
    press(managementTabs[0], "End"); tree = render();
    assert.equal(prevented, true); assert.equal(focused, "subusage-section-custom");
    assert.equal(byId(tree, "subusage-management-panel").props["aria-labelledby"], focused);
    press(managementTabs[5], "ArrowRight"); tree = render();
    assert.equal(focused, "subusage-section-subscriptions");
    const action = button(tree, "配置凭据");
    assert.equal(action.props.style.color, "#fff");
    const channels = action.props.style.background.slice(1).match(/../g).map(hex => parseInt(hex, 16) / 255).map(x => x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4);
    assert.ok(1.05 / (.05 + channels[0] * .2126 + channels[1] * .7152 + channels[2] * .0722) >= 4.5, "主操作文字达到 AA 对比度");
    action.props.onClick(); tree = render();
    assert.equal(byId(tree, "subusage-management-panel").props["aria-labelledby"], "subusage-section-aggregators");
    assert.equal(byId(tree, `subusage-credentials-${relay}`).props.hidden, false);
    assert.deepEqual(focusCalls, ["focus", "scroll"]);

    const mimoView = snapshot(mimo), calls = [];
    const waiting = { jobId: "qr-active", state: "waiting", providerId: mimo, channel: "qr", qr: "data:image/png;base64,dGVzdA==" };
    const mimoStore = { ...stubStore(() => mimoView), getMimoLoginStatus: async () => { calls.push("browser"); return { jobId: null, state: "idle", providerId: mimo }; }, getMimoQrStatus: async () => { calls.push("qr"); return waiting; }, cancelMimoQrLogin: async ({ jobId }) => { calls.push(jobId); return { ...waiting, state: "cancelled", message: "扫码已取消" }; } };
    const rerender = mount(SubusageSection, { usageStore: mimoStore, t, getLocale }, [first]);
    tree = rerender(); await flush(); tree = rerender();
    assert.deepEqual(calls, ["qr"], "重挂载时即使原凭据编辑器不是 MiMo，也恢复正在进行的扫码任务");
    byId(tree, "subusage-section-ofm").props.onClick(); tree = rerender();
    button(tree, "查看小米扫码进度").props.onClick(); tree = rerender();
    assert.equal(byId(tree, "subusage-management-panel").props["aria-labelledby"], "subusage-section-subscriptions");
    assert.ok(visibleText(tree).includes("取消扫码"));
    await button(tree, "取消扫码").props.onClick(); tree = rerender();
    assert.equal(calls.at(-1), "qr-active"); assert.ok(visibleText(tree).includes("扫码已取消"));

    const bindingsView = { ...snapshot(first), availableProviders: ["local"], entries: [{ providerId: "magpie", linkedAccounts: [{ providerGroup: "upstream" }] }] };
    bindingsView.settings.sources = { available: { trae: ["local", "plugin"] }, bindings: {}, disabled: {} };
    let rejectSave, pending;
    const patches = [];
    const bindingStore = { ...stubStore(() => bindingsView), save: patch => { patches.push(patch); return pending ? new Promise((_, reject) => { rejectSave = reject; }) : Promise.resolve(bindingsView); } };
    const renderBindings = mount(SubusageSection, { usageStore: bindingStore, t, getLocale }, [first]);
    tree = renderBindings(); byId(tree, "subusage-section-custom").props.onClick(); tree = renderBindings();
    for (const [from, to, target, key] of [["本机路由", "Magpie 渠道分组", "upstream", "magpieRoutes"], ["模型路由", "条目 · 来源", "trae::local", "sources"]]) {
      const group = tree => flattenNodes(tree).find(n => n.type === "section" && control(n, from));
      control(tree, from).props.onChange({ target: { value: "local" } });
      control(tree, to).props.onChange({ target: { value: target } }); tree = renderBindings();
      pending = true;
      const submit = button(group(tree), "绑定").props.onClick;
      const count = patches.length, save = submit(); await submit();
      assert.equal(patches.length, count + 1, "同一请求未完成时不重复提交");
      tree = renderBindings(); assert.ok(button(group(tree), "绑定").props.disabled);
      rejectSave(new Error("save rejected")); await save; tree = renderBindings();
      assert.equal(control(tree, from).props.value, "local"); assert.equal(control(tree, to).props.value, target);
      assert.ok(visibleText(tree).includes("save rejected"));
      pending = false; await button(group(tree), "绑定").props.onClick(); tree = renderBindings();
      assert.ok(patches.at(-1)[key]);
      assert.equal(control(tree, from).props.value, ""); assert.equal(control(tree, to).props.value, "");
    }
    let resolved = false;
    const renderRoute = mount(RouteBindingsBlock, { result: bindingsView, text, busy: false, saveRouteBindings: async () => resolved, getLocale });
    tree = renderRoute(); control(tree, "选择路由").props.onChange({ target: { value: "local" } });
    control(tree, "选择目标").props.onChange({ target: { value: first } }); tree = renderRoute();
    await button(tree, "绑定").props.onClick(); tree = renderRoute();
    assert.equal(control(tree, "选择路由").props.value, "local"); assert.equal(control(tree, "选择目标").props.value, first);
    resolved = true; await button(tree, "绑定").props.onClick(); tree = renderRoute();
    assert.equal(control(tree, "选择路由").props.value, ""); assert.equal(control(tree, "选择目标").props.value, "");
  } finally { Object.assign(react, original); }
  console.log("PASS 设置导航键盘顺序、凭据定位、扫码恢复、绑定失败保留输入、主按钮对比度");
}
