// 执行真实 client factory；测试共享状态、并发、生命周期与设置行为，无新增依赖。
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { goPanelUsageId } from "../lib/go-panel.js";
import assert from "node:assert/strict";
// 本机装着的那条 Ark 路由（其余 Ark 路由在 result() 里标成未安装，见下方 ARK_NOT_INSTALLED）。
// Codex 默认关闭：它的提供方插件自带用量药丸，两个并排是重复信息。
const ids = ["zai-coding-cn", "zai-cn", "kimi-coding", "xiaomi-token-plan-cn", "opencode-go", "commandcode", "xai-oauth", "devin", "minimax-cn", "deepseek-account", "deepseek", "arkcli-agent-plan"];
// 默认关闭的厂商：在提供商管理里可见开关、但不产生 tab。新增厂商时同步这里。
// openai-codex 默认关闭——它的提供方插件自带用量药丸。
const source = readFileSync(new URL("../lib/client.js", import.meta.url), "utf8");
let spec, clock = Date.parse("2026-10-01T10:00:00Z"), nextTimer = 0;
const intervals = new Map(), timeouts = new Map(), events = new Map();
const memory = new Map();
const document = {
  visibilityState: "visible",
  addEventListener(name, fn) { if (!events.has(name)) events.set(name, new Set()); events.get(name).add(fn); },
  removeEventListener(name, fn) { events.get(name)?.delete(fn); }
};
class FakeDate extends Date { static now() { return clock; } }
let harness;
const react = {
  createElement: (type, props, ...children) => ({ type, props: props || {}, children: children.flat(Infinity).filter((x) => x !== null && x !== false && x !== undefined) }),
  Fragment: "fragment",
  useState: (initial) => harness.state(initial),
  useRef: (value) => harness.ref(value),
  useEffect: (fn, deps) => harness.effect(fn, deps),
  useMemo: (fn, deps) => harness.memo(fn, deps),
  useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot()
};
vm.runInNewContext(source.replace("exports.apply = apply;", "exports.__test = { createUsageStore, canShowUsage, validateCookieText, settingsPatch, draftFor, SubusageSection, SubusagePillEntry, UsagePill, UsageWindowRow, computeStatus, providerVisible, parseSettings, parseQuery, localError, zh, en, PROVIDER_ORDER }; exports.apply = apply;"), {
  window: { localStorage: { getItem: (key) => memory.get(key), setItem: (key, value) => memory.set(key, value) }, __ModuleLoader__: { load: (value) => { spec = value; } } },
  document, console, Date: FakeDate,
  setInterval: (fn, ms) => { const id = ++nextTimer; intervals.set(id, { fn, ms }); return id; }, clearInterval: (id) => intervals.delete(id),
  setTimeout: (fn, ms) => { const id = ++nextTimer; timeouts.set(id, { fn, ms }); return id; }, clearTimeout: (id) => timeouts.delete(id)
});
const plugin = spec.factory(() => react), api = plugin.__test;
const t = (key) => api.zh[key] || key;
const publicSettings = (revision = "1") => ({ revision, zai: { type: 1, organization: "", project: "" }, xiaomi: { hasCookie: true }, hasKeys: {}, keyModes: {} });
const entry = (providerId, percent = 25, extra = {}) => ({ providerId, state: "ok", coverage: "complete", freshness: "fresh", windows: [{ kind: "sub", percent, status: percent >= 100 ? "rate-limited" : "ok" }], extras: [], lastAttemptAt: new FakeDate(clock).toISOString(), lastSuccessAt: new FakeDate(clock).toISOString(), ...extra });
// 真实机器上只有装了的 Ark 路由才存在。测试默认只放行 agent-plan，其余 Ark 路由视为「未安装」——
// 否则「未知路由一律放行」会让订阅未知的 Ark 路由混入标签，测试就和真实行为脱节了。
const ARK_NOT_INSTALLED = ["arkcli-coding-plan", "arkcli-agent-plan-team", "arkcli-coding-plan-team"];
const result = (entries, revision = "1") => ({ entries, settings: publicSettings(revision), configured: Object.fromEntries(ARK_NOT_INSTALLED.map(id => [id, false])), updatedAt: new FakeDate(clock).toISOString() });
const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const nodes = (tree) => tree && typeof tree === "object" ? [tree, ...tree.children.flatMap(nodes)] : [];
const textOf = (tree) => JSON.stringify(tree);
class Hooks {
  slots = []; index = 0; queue = [];
  state(initial) { const i = this.index++; if (!(i in this.slots)) this.slots[i] = { value: typeof initial === "function" ? initial() : initial }; return [this.slots[i].value, (value) => { this.slots[i].value = typeof value === "function" ? value(this.slots[i].value) : value; }]; }
  ref(value) { const i = this.index++; return this.slots[i] ||= { current: value }; }
  changed(a, b) { return !a || a.length !== b.length || a.some((v, i) => !Object.is(v, b[i])); }
  effect(fn, deps) { const i = this.index++; const prev = this.slots[i]; if (!prev || this.changed(prev.deps, deps)) { this.slots[i] = { deps, cleanup: prev?.cleanup }; this.queue.push(() => { this.slots[i].cleanup?.(); this.slots[i].cleanup = fn(); }); } }
  memo(fn, deps) { const i = this.index++; if (!this.slots[i] || this.changed(this.slots[i].deps, deps)) this.slots[i] = { deps, value: fn() }; return this.slots[i].value; }
  render(component, props, effects = true) { harness = this; this.index = 0; const tree = component(props); if (effects) for (const fn of this.queue.splice(0)) fn(); return tree; }
  unmount() { for (const slot of this.slots) slot?.cleanup?.(); }
}
// 同一联动条目的两条路由以及设置页默认来源各读各的，不能共享请求或迟到响应。
{
  const requests = [], linkedId = "raccoon";
  const sources = { disabled: {}, bindings: { routeA: { linkedId, source: "local" }, routeB: { linkedId, source: "ofm" } } };
  const store = api.createUsageStore((method, query) => {
    if (method === "read") return { ...result([]), settings: { ...publicSettings(), sources } };
    if (method === "save") return { ...result([], "2"), settings: { ...publicSettings("2"), sources: query.sources } };
    assert.equal(method, "linkedStep");
    const gate = deferred(); requests.push({ query, gate }); return gate.promise;
  });
  await store.readSettings();
  const hooks = new Hooks();
  const el = hooks.render(api.SubusagePillEntry, { store: { subscribe: () => () => {}, getSnapshot: () => ({ status: "ready", current: { provider: "routeB", model: "m" } }) }, usageStore: store, readEntry: store.reader, t, getLocale: () => "zh" });
  assert.equal(el.props.providerId, linkedId, "来源绑定可选择原本未识别的路由目标");
  const readerA = store.reader(linkedId, true, "routeA"), readerB = el.props.readEntry, defaultReader = store.reader(linkedId);
  const stopA = readerA.activate(), stopB = readerB.activate();
  const readA = readerA(), readB = readerB(), readDefault = defaultReader();
  await flush();
  assert.deepEqual(requests.map(({ query }) => query.routeId), ["routeA", "routeB", undefined]);
  const forceB = readerB(true); await flush();
  assert.equal(requests[3].query.force, true, "手动强刷不搭同路由自动请求的便车");
  assert.equal(requests[3].query.routeId, "routeB");
  requests[3].gate.resolve({ entry: entry(linkedId, 40) });
  assert.equal((await forceB).windows[0].percent, 40);
  requests[0].gate.resolve({ entry: entry(linkedId, 10) });
  requests[2].gate.resolve({ entry: entry(linkedId, 30) });
  requests[1].gate.resolve({ entry: entry(linkedId, 20) });
  assert.equal((await readA).windows[0].percent, 10);
  assert.equal((await readDefault).windows[0].percent, 30);
  assert.equal((await readB).windows[0].percent, 40, "迟到的自动请求不能覆盖强刷");
  assert.equal(store.getSnapshot().entries.find(e => e.providerId === linkedId).windows[0].percent, 30);
  [...intervals.values()].at(-1).fn(); await flush();
  assert.deepEqual(requests.slice(4).map(({ query }) => query.routeId), ["routeA", "routeB"]);
  let observed;
  const off = readerB.subscribe(next => { observed = next; });
  await store.save({ sources: { ...sources, bindings: { ...sources.bindings, routeB: { linkedId, source: "plugin" } } } }); await flush();
  assert.equal(observed.state, "loading", "来源变更不能继续显示旧来源额度");
  assert.deepEqual(requests.slice(6).map(({ query }) => query.routeId), ["routeB"], "仅变更的来源开始新查询，同路由之外的在途读取复用");
  requests[5].gate.resolve({ entry: entry(linkedId, 25) }); await flush();
  assert.equal(observed.state, "loading", "绑定变更前的在途结果不能复活");
  requests[6].gate.resolve({ entry: entry(linkedId, 70) }); await flush();
  assert.equal(observed.windows[0].percent, 70);
  requests[4].gate.resolve({ absent: true });
  off(); stopA(); stopB(); hooks.unmount(); store.dispose();
}

// 一个补丁同时修改实例与展示配置时，仍必须丢掉旧身份的读数和在途请求。
{
  const id = "custom-quota", older = deferred();
  let reads = 0;
  const settingsFor = revision => ({ ...publicSettings(revision), instances: [{ id, enabled: true }] });
  const store = api.createUsageStore((method) => {
    if (method === "read") return { ...result([entry(id)]), settings: settingsFor("1") };
    if (method === "refresh") return reads++ ? older.promise : { ...result([entry(id)]), settings: settingsFor("1") };
    return { ...result([], "2"), settings: settingsFor("2") };
  });
  await store.readSettings();
  await store.reader(id, true)();
  const pending = store.reader(id, true)(); await flush();
  const saved = await store.save({ instance: { id }, displayProfile: { targetId: id, profile: {} } });
  assert.equal(saved.entries.find(e => e.providerId === id).state, "loading");
  older.resolve({ ...result([entry(id, 80)]), settings: settingsFor("1") });
  assert.equal((await pending).state, "loading", "旧身份响应不能盖回新实例");
  store.dispose();
}

// 初始化 read 仅一次；多个药丸只请求当前 provider 并共享同一 inflight。
const calls = [];
let gate = deferred();
const store = api.createUsageStore((method, query) => { calls.push({ method, query }); if (method === "read") return result(ids.map((id) => entry(id))); return gate.promise; });
await Promise.all([store.readAll(), store.readAll()]);
assert.equal(calls.filter((c) => c.method === "read").length, 1);
// 首屏 readAll 是**只读暂存**：带 cachedOnly 且不要求 force，绝不在这里触发上游拉取。
assert.equal(calls[0].query.cachedOnly, true, "首屏只读暂存");
assert.equal(calls[0].query.force, false);
assert.equal(store.reader(ids[0]), store.reader(ids[0]), "reader 稳定");
const r1 = store.reader(ids[0])(), r2 = store.reader(ids[0])();
await flush();
assert.equal(calls.filter((c) => c.method === "refresh").length, 1);
assert.deepEqual(JSON.parse(JSON.stringify(calls.at(-1).query)), { providerIds: [ids[0]], force: false, commandCodeAccount: "" });
gate.resolve(result([entry(ids[0], 88)])); await Promise.all([r1, r2]);
assert.equal(store.getSnapshot().entries.length, ids.length, "partial merge 保留其它家");
assert.equal(store.getSnapshot().entries.find((e) => e.providerId === ids[1]).windows[0].percent, 25);
store.dispose();
// 设置页初始化只读本机元数据；反复打开不发起全量额度请求。
const settingsCalls = [];
const settingsOnly = api.createUsageStore((method, query) => { settingsCalls.push({ method, query }); return result([]); });
await Promise.all([settingsOnly.readSettings(), settingsOnly.readSettings()]);
await settingsOnly.readSettings();
assert.equal(settingsCalls.length, 1);
assert.equal(settingsCalls[0].method, "read");
assert.equal(settingsCalls[0].query.providerIds.length, 0, "空 providerIds 不发起额度网络查询");
settingsOnly.dispose();
// 客户端 query codec 与 Host 同口径：空 providerIds 合法（readSettings 依赖），未知 id / 非法 force 仍拒绝。
assert.doesNotThrow(() => api.parseQuery({ providerIds: [], force: false, commandCodeAccount: "" }), "空 providerIds 是合法的只读设置请求");
assert.throws(() => api.parseQuery({ providerIds: ["not-a-provider"], force: false }), /Invalid dsh-subusage query/);
assert.throws(() => api.parseQuery({ providerIds: [ids[0]], force: "yes" }), /Invalid dsh-subusage query/);
// 客户端冷启动/重建时，默认关闭但已由用户开启的 Codex 必须先读本机设置，不能自行过滤后永久消失。
const coldCodexCalls = [];
const coldCodexStore = api.createUsageStore((method, query) => {
  coldCodexCalls.push({ method, query });
  return { ...result(method === "read" ? [] : [entry("openai-codex", 25, { apiDetected: true, keySource: "subscription-credentials" })]), configured: { "openai-codex": true }, settings: { ...publicSettings(), visibility: { providers: { "openai-codex": true } } } };
});
const [coldCodexEntry] = await Promise.all([coldCodexStore.reader("openai-codex")(), coldCodexStore.reader("openai-codex")()]);
assert.equal(coldCodexEntry.state, "ok", "persisted enabled Codex must load without first switching to another provider");
assert.equal(coldCodexEntry.visible, true);
assert.equal(coldCodexCalls.filter(call => call.method === "read").length, 1, "local metadata initialization is shared");
assert.equal(coldCodexCalls[0].query.providerIds.length, 0, "bootstrap does not fetch all provider quotas");
assert.equal(coldCodexCalls.filter(call => call.method === "refresh").length, 1);
coldCodexStore.dispose();
const disabledCodexCalls = [];
const disabledCodexStore = api.createUsageStore((method, query) => {
  disabledCodexCalls.push({ method, query });
  return { ...result([]), settings: { ...publicSettings(), visibility: { providers: { "openai-codex": false } } } };
});
assert.equal((await disabledCodexStore.reader("openai-codex")()).visible, false, "persisted disabled Codex must stay disabled");
assert.equal(disabledCodexCalls.filter(call => call.method === "refresh").length, 0, "bootstrap does not bypass the user's switch");
disabledCodexStore.dispose();
// Codex 独立 OAuth 可查询但路由暂缺：周期传输失败必须显示错误，不能隐藏后再禁止重试。
let codexTransport = "ok", codexCalls = 0;
const codexResult = value => ({ ...result([value]), configured: { "openai-codex": false }, settings: { ...publicSettings(), visibility: { providers: { "openai-codex": true }, hideWithoutApi: true } } });
const codexStore = api.createUsageStore(method => {
  if (method === "read") return codexResult(entry("openai-codex", 25, { apiDetected: true, keySource: "subscription-credentials" }));
  codexCalls++;
  if (codexTransport === "error") return Promise.reject(new Error("connection closed"));
  if (codexTransport === "signed-out") return codexResult({ providerId: "openai-codex", apiDetected: false, keySource: "none", state: "no-key", windows: [], extras: [] });
  return codexResult(entry("openai-codex", 30, { apiDetected: true, keySource: "subscription-credentials" }));
});
await codexStore.readAll();
const codexReader = codexStore.reader("openai-codex"), codexHooks = new Hooks();
const codexProps = { providerId: "openai-codex", label: "Codex", readEntry: codexReader, t, getLocale: () => "zh" };
codexHooks.render(api.UsagePill, codexProps); await flush();
assert.ok(codexHooks.render(api.UsagePill, codexProps), "initial Codex pill visible");
codexTransport = "error";
await assert.rejects(codexReader(), /connection closed/); await flush();
assert.ok(codexHooks.render(api.UsagePill, codexProps), "transport failure must not disappear under hideWithoutApi");
assert.equal(codexStore.getSnapshot().entries[0].state, "error");
assert.ok(textOf(codexHooks.render(api.UsagePill, codexProps)).includes(t("statusError")), "failed quota renders an explicit error glyph/label, not successful stale quota");
assert.equal(codexStore.getSnapshot().entries[0].keySource, "subscription-credentials");
assert.equal(codexStore.getSnapshot().entries[0].windows.length, 0, "do not falsely retain successful quota");
assert.equal(codexStore.getSnapshot().entries[0].apiDetected, true, "transport error is not evidence credentials are absent");
codexTransport = "ok"; const callsBeforeRecovery = codexCalls;
await codexReader(); await flush();
assert.equal(codexCalls, callsBeforeRecovery + 1, "retry still sends RPC without provider remount");
assert.ok(codexHooks.render(api.UsagePill, codexProps));
// GitHub Copilot：凭据是 OAuth 记录（与 Codex 同类），路由表暂缺时只要已检测到凭据就仍可查询并显示。
{
  const copilotResult = value => ({ ...result([value]), configured: { "github-copilot": false }, settings: { ...publicSettings(), visibility: { providers: { "github-copilot": true }, hideWithoutApi: true } } });
  let copilotCalls = 0;
  const copilotStore = api.createUsageStore(method => {
    if (method === "read") return copilotResult(entry("github-copilot", 40, { apiDetected: true, keySource: "copilot-oauth" }));
    copilotCalls++;
    return copilotResult(entry("github-copilot", 42, { apiDetected: true, keySource: "copilot-oauth" }));
  });
  await copilotStore.readAll();
  const copilotReader = copilotStore.reader("github-copilot"), copilotHooks = new Hooks();
  const copilotProps = { providerId: "github-copilot", label: "GitHub Copilot", readEntry: copilotReader, t, getLocale: () => "zh" };
  copilotHooks.render(api.UsagePill, copilotProps); await flush();
  assert.ok(copilotHooks.render(api.UsagePill, copilotProps), "已检测到 Copilot 登录时，路由表暂缺也显示药丸");
  await copilotReader(); await flush();
  assert.equal(copilotCalls >= 1, true, "无路由时仍能发起刷新");
  assert.equal(copilotStore.getSnapshot().entries[0].keySource, "copilot-oauth");
  copilotStore.dispose?.();
}
assert.equal(codexStore.getSnapshot().entries[0].state, "ok");
const codexPoll = [...intervals.values()].find(timer => timer.ms === 60000);
assert.ok(codexPoll, "visible Codex owns an active polling subscription");
codexTransport = "error"; codexPoll.fn(); await flush();
assert.ok(codexHooks.render(api.UsagePill, codexProps), "idle polling error keeps pill mounted");
assert.equal(codexStore.getSnapshot().entries[0].state, "error");
codexTransport = "ok"; const callsBeforePollRecovery = codexCalls;
codexPoll.fn(); await flush();
assert.equal(codexCalls, callsBeforePollRecovery + 1, "next idle poll recovers without session/provider switching");
assert.equal(codexStore.getSnapshot().entries[0].state, "ok");
codexTransport = "signed-out"; await codexReader(); await flush();
assert.equal(codexHooks.render(api.UsagePill, codexProps), null, "explicit no-key response still honors hiding policy");
codexHooks.unmount(); codexStore.dispose();
// 后到 readAll 不能覆盖新 force refresh（相同 revision 也必须挡）。
const readGate = deferred(), forceGate = deferred();
const raceStore = api.createUsageStore((method) => method === "read" ? readGate.promise : forceGate.promise);
const slowRead = raceStore.readAll();
const force = raceStore.refresh([ids[0]], true);
forceGate.resolve(result([entry(ids[0], 90)])); await force;
readGate.resolve(result(ids.map((id) => entry(id, 10)))); await slowRead;
assert.equal(raceStore.getSnapshot().entries.find((e) => e.providerId === ids[0]).windows[0].percent, 90);
assert.equal(raceStore.getSnapshot().entries.length, ids.length, "read 的未冲突 provider 仍合并");
raceStore.dispose();
// 保存立即失效旧quota、更新revision；旧在途结果不能恢复quota或回退revision。
const oldGate = deferred(); let saveCalls = 0;
const saveStore = api.createUsageStore((method) => method === "read" ? result(ids.map((id) => entry(id))) : method === "save" ? (saveCalls++, result([], "2")) : oldGate.promise);
await saveStore.readAll();
let seen;
const unsub = saveStore.reader(ids[0]).subscribe((value) => { seen = value; });
const oldRequest = saveStore.refresh([ids[0], ids[1]], false);
await saveStore.save({ providerId: ids[0], expectedRevision: "1", keyUpdate: { action: "clear" } });
assert.equal(saveCalls, 1); assert.equal(seen.state, "loading"); assert.equal(seen.windows.length, 0);
oldGate.resolve(result([entry(ids[0], 99), entry(ids[1], 46)])); await oldRequest;
assert.equal(saveStore.getSnapshot().settings.revision, "2");
assert.equal(saveStore.getSnapshot().entries.find((e) => e.providerId === ids[0]).windows.length, 0);
assert.equal(saveStore.getSnapshot().entries.find((e) => e.providerId === ids[1]).windows[0].percent, 46, "保存单家凭据不丢弃其他厂商的在途刷新");
unsub(); saveStore.dispose();
// 传输失败不擅自显示旧成功缓存；只有 Host retainPrevious + stale 能显示。
const failedStore = api.createUsageStore((method) => method === "read" ? result([entry(ids[0])]) : Promise.reject(new Error("network down")));
await failedStore.readAll(); await assert.rejects(failedStore.refresh([ids[0]]));
assert.equal(api.canShowUsage(failedStore.getSnapshot().entries[0]), false);
const cached = entry(ids[0], 25, { state: "error", freshness: "stale", retainPrevious: true });
assert.equal(api.canShowUsage(cached), true);
assert.equal(api.canShowUsage({ ...cached, state: "ok", retainPrevious: false }), true, "已成功的旧快照不需要失败回落标记");
for (const changed of [{ retainPrevious: false }, { freshness: "unknown" }, { state: "no-key" }, { state: "no-cookie" }, { errorCode: "subusage/auth" }]) assert.equal(api.canShowUsage({ ...cached, ...changed }), false);
failedStore.dispose();
// readAll 首屏画完后自愈：暂存里 state=error 的条目补一次**非强制** refresh（穿透退避会破坏 backoff），
// 成功的条目不重复拉——否则失败条目永远等用户手点「刷新」，设置页一打开就是一片红。
const healCalls = [];
const healSettings = { ...publicSettings(), ingest: { sources: [{ source: "good", label: "Good", state: "ok", receivedAt: Date.now() }] } };
const healStore = api.createUsageStore((method, query) => {
	if (method === "refresh") { healCalls.push(JSON.parse(JSON.stringify(query))); return result(query.providerIds.map((id) => entry(id))); }
	const list = query.providerIds.includes("ingest:good")
		? [entry("ingest:good", 0, { state: "error", error: "push expired", windows: [] })]
		: [entry(ids[0], 25, { state: "error", errorCode: "subusage/network", error: "upstream timeout", windows: [], coverage: "partial" }), entry(ids[1]), entry(ids[2], 0, { state: "loading", windows: [], freshness: "unknown", lastSuccessAt: undefined })];
	return { ...result(list), settings: healSettings };
});
await healStore.readAll(); await flush();
assert.equal(healCalls.length, 2, "error 与 loading 条目各触发一次自愈刷新（refresh 按 id 逐个走 RPC）");
assert.ok(healCalls.every((call) => call.force === false), "自愈不穿透 Host 退避");
assert.deepEqual(healCalls.map((call) => call.providerIds[0]).sort(), [ids[0], ids[2]].sort(), "失败与重启后未读到的条目都被重拉，成功与 ingest 不蹭拉取");
const healStale = healStore.getSnapshot().entries.find((e) => e.providerId === ids[0]);
assert.equal(healStale.state, "ok", "刷新成功后红 ! 立即恢复为读数");
assert.equal(healStore.getSnapshot().entries.find((e) => e.providerId === ids[2]).state, "ok", "loading 条目补拉后成读数");
healStore.dispose();
// ingest 的 error 形状条目不参与拉取（数据归推送方，本插件不主动拉）。
const healIngestSettings = { ...publicSettings(), ingest: { sources: [{ source: "bad", label: "Bad", state: "ok", receivedAt: Date.now() }] } };
const healIngest = api.createUsageStore((method, query) => {
	if (method === "refresh") return result(query.providerIds.map((id) => entry(id)));
	const list = query.providerIds.includes("ingest:bad") ? [entry("ingest:bad", 0, { state: "error", error: "push expired", windows: [] })] : [];
	return { ...result(list), settings: healIngestSettings };
});
await healIngest.readAll(); await flush();
assert.equal(healIngest.getSnapshot().entries.find((e) => e.providerId === "ingest:bad").state, "error", "ingest 错误照实展示，不自动拉取");
healIngest.dispose();
// 活跃provider共享单计时器；visibility/reset只刷新活跃项，到期force不循环。
const periodicCalls = [];
const periodic = api.createUsageStore((method, query) => { if (method === "read") return result(ids.map((id) => entry(id, 25, { windows: [{ kind: "sub", percent: 25, status: "ok", resetsAt: new FakeDate(clock - 1000).toISOString() }] }))); periodicCalls.push(JSON.parse(JSON.stringify(query))); return result(query.providerIds.map((id) => entry(id))); });
await periodic.readAll();
const deactivateA = periodic.activate(ids[0]), deactivateB = periodic.activate(ids[0]);
assert.equal(intervals.size, 1);
const timer = [...intervals.values()][0]; assert.equal(timer.ms, 60000);
timer.fn(); await flush();
assert.equal(periodicCalls.length, 1); assert.equal(periodicCalls[0].force, true);
assert.deepEqual(periodicCalls[0].providerIds, [ids[0]]);
timer.fn(); await flush(); assert.equal(periodicCalls.at(-1).force, false);
document.visibilityState = "hidden"; const before = periodicCalls.length; timer.fn(); await flush(); assert.equal(periodicCalls.length, before);
document.visibilityState = "visible"; for (const fn of events.get("visibilitychange")) fn(); await flush(); assert.equal(periodicCalls.length, before + 1);
deactivateA(); assert.equal(intervals.size, 1); deactivateB(); assert.equal(intervals.size, 0); assert.equal(events.get("visibilitychange").size, 0); periodic.dispose();
// 首次失败不再loading；药丸外部props兼容；cleanup释放共享reader。
const pillProps = { providerId: ids[0], label: "Z.ai", t, getLocale: () => "zh", readEntry: async () => { throw new Error("fetch failed"); } };
{
  const base = entry("magpie", 20, { label: "Magpie", routeContext: {}, linkedAccounts: [
    { ...entry("magpie", 15), accountId: "a", account: "A", providerGroup: "antigravity", windows: [{ kind: "week", percent: 15, groupLabel: "gemini", detail: { note: "Gemini Window" } }, { kind: "week", percent: 90, groupLabel: "Gemini 4", detail: { note: "Gemini Four Window" } }] },
    { ...entry("magpie", 30), accountId: "b", account: "B", providerGroup: "other", windows: [{ kind: "week", percent: 30, groupLabel: "gemini", detail: { note: "Other Gemini Window" } }, { kind: "week", percent: 65, groupLabel: "non-gemini", detail: { note: "Manually Viewed Claude Window" } }], extras: [{ kind: "balance", value: "15 credits" }, { kind: "spend", value: "20 CNY" }] }
  ] });
  const requests = [], hooks = new Hooks(), props = { ...pillProps, providerId: "magpie", modelId: "antigravity/gemini-3", readEntry: force => {
    const gate = deferred(); requests.push({ force, gate }); return gate.promise;
  } };
  let el = hooks.render(api.UsagePill, props);
  const toggle = tree => nodes(tree).find(n => n.props["aria-haspopup"] === "dialog");
  let triggerFocus = 0, dialogFocus = 0;
  el.props.ref.current = { contains: () => true };
  toggle(el).props.ref.current = { focus: () => triggerFocus++ };
  toggle(el).props.onClick();
  el = hooks.render(api.UsagePill, props, false);
  nodes(el).find(n => n.props.role === "dialog").props.ref.current = { focus: () => dialogFocus++ };
  el = hooks.render(api.UsagePill, props);
  assert.equal(dialogFocus, 1, "打开后把焦点移入非模态弹层");
  const refresh = nodes(el).find(n => n.type === "button" && n.children.includes(t("refresh")));
  assert.equal(refresh.props.disabled, false, "自动刷新中可点击手动刷新");
  refresh.props.onClick();
  assert.deepEqual(requests.map(r => r.force), [false, true]);
  requests[1].gate.resolve(base); await flush();
  requests[0].gate.resolve({ ...base, label: "Outdated auto result" }); await flush();
  el = hooks.render(api.UsagePill, props);
  assert(!textOf(el).includes("Outdated auto result"));
  assert(!textOf(el).includes("Gemini Four Window"), "Gemini 3 不命中 Gemini 4 的专用池");
  const ambiguous = hooks.render(api.UsagePill, { ...props, modelId: "antigravity/gemini-4" });
  assert(textOf(ambiguous).includes("Gemini Window") && textOf(ambiguous).includes("Gemini Four Window"), "两个池都匹配时保留整卡，不猜上游归属");
  const oldSummary = toggle(el).props["aria-label"];
  nodes(el).find(n => n.type === "button" && n.props["aria-label"]?.startsWith("B ·")).props.onClick();
  el = hooks.render(api.UsagePill, props);
  assert(textOf(el).includes("Manually Viewed Claude Window"), "手选账号看全池，不按服务模型收窄");
  assert(textOf(el).includes("20 CNY"), "手选不可吞掉花费");
  assert.equal(toggle(el).props["aria-label"], oldSummary, "手选详情不改收起药丸");
  let prevented = false;
  for (const fn of events.get("keydown")) fn({ key: "Escape", target: {}, preventDefault: () => { prevented = true; } });
  assert(prevented && triggerFocus === 1, "Esc 关闭并恢复触发器焦点");
  assert(!nodes(hooks.render(api.UsagePill, props)).some(n => n.props.role === "dialog"));
  hooks.unmount();
}
const ph = new Hooks(); ph.render(api.UsagePill, pillProps); await flush();
let tree = ph.render(api.UsagePill, pillProps);
assert.ok(textOf(tree).includes("拉取失败")); assert.ok(!textOf(tree).includes("正在读取用量")); ph.unmount();
const sharedPill = api.createUsageStore(() => result([entry(ids[0])]));
const sh = new Hooks(); sh.render(api.UsagePill, { ...pillProps, readEntry: sharedPill.reader(ids[0]) }); await flush();
assert.equal(intervals.size, 1); sh.unmount(); assert.equal(intervals.size, 0); assert.equal(events.get("visibilitychange").size, 0); sharedPill.dispose();
// 设置：7col短label、公共凭据不回填、dirty保存/取消、键盘与持久化、MiMo无Key/桥。
// 其余 3 条 Ark 路由在这里显示为「没有可用的 AK/SK」（apiDetected:false），让本文件的
// 断言集中在非 Ark 交互；Ark 按订阅结果显示、个人版 / Team 独立开关由专门用例覆盖。
const ARK_NO_CREDENTIAL = ARK_NOT_INSTALLED.map(id => entry(id, 0, { state: "no-key", apiDetected: false, windows: [] }));
const uiGate = deferred(); let uiSnapshot = result([...ids.map((id) => entry(id)), ...ARK_NO_CREDENTIAL]); let savedPatch;
const uiStore = { getSnapshot: () => uiSnapshot, subscribe: () => () => {}, readAll: async () => uiSnapshot, activate: () => () => {}, save: async (patch) => { savedPatch = patch; uiSnapshot = result([], "2"); return uiSnapshot; }, refresh: async () => uiGate.promise };
const uh = new Hooks(), props = { usageStore: uiStore, t, getLocale: () => "zh" };
tree = uh.render(api.SubusageSection, props);
let tabs = nodes(tree).filter((n) => n.props.role === "tab" && String(n.props.id || "").startsWith("subusage-tab-"));
assert.equal(tabs.length, ids.length); assert.deepEqual(tabs.map((n) => n.children.at(-1)), ["Z.ai", "Z.ai 通用", "Kimi", "MiMo", "OpenCode Go", "Command", "Grok", "Devin", "MiniMax CN", "DeepSeek 账号", "DeepSeek API", "ARK Plan"]);
assert.equal(nodes(tree).find((n) => n.props.role === "tablist").props.style.flexWrap, "wrap");
assert.ok(!nodes(tree).some(n => n.type === "select" || n.type === "option"));
// 模型厂分组：普通提供商与 Ark 两组开关；聚合商在「聚合商」分组，匹配/绑定开关在最后一页。
assert.equal(nodes(tree).filter(n => n.props.role === "switch").length, 26); assert.ok(!textOf(tree).includes("保存设置"));
let focused; tabs[0].props.onKeyDown({ key: "End", preventDefault() {}, currentTarget: { parentElement: { querySelectorAll: () => tabs.map((_, i) => ({ focus() { focused = i; } })) } } });
assert.equal(focused, ids.length - 1); tree = uh.render(api.SubusageSection, props); assert.equal(memory.get("dsh-subusage:last-provider"), ids.at(-1));
// End 键跳到最后一个 tab，其技术信息应显示该 provider 的继承变量名。
assert.ok(textOf(tree).includes(`${ids.at(-1).replace(/-/g, "_").toUpperCase()}_API_KEY`));
// MiniMax 的技术信息要说明「需要订阅 Key 而不是按量 Key」：显式点开该 tab，不依赖它是第几个/是否在末尾。
nodes(tree).find(n => n.props.role === "tab" && n.props.id === "subusage-tab-minimax-cn").props.onClick(); tree = uh.render(api.SubusageSection, props);
assert.ok(textOf(tree).includes("订阅 Key"));
tabs = nodes(tree).filter((n) => n.props.role === "tab" && String(n.props.id || "").startsWith("subusage-tab-")); tabs[5].props.onClick(); tree = uh.render(api.SubusageSection, props);
assert.ok(textOf(tree).includes("直接拉取"), "Command Code 标签展示只读说明");
assert.ok(!nodes(tree).some((n) => n.type === "input" && n.props.type === "password"), "Command Code 不提供本地 Key 输入");
tabs = nodes(tree).filter((n) => n.props.role === "tab" && String(n.props.id || "").startsWith("subusage-tab-")); tabs[4].props.onClick(); tree = uh.render(api.SubusageSection, props); assert.equal(memory.get("dsh-subusage:last-provider"), ids[4]);
// opencode-go 是中转聚合商，管理卡片在「聚合商」分组而不是默认的模型厂分组。
nodes(tree).find(n => n.props.id === "subusage-section-aggregators").props.onClick(); tree = uh.render(api.SubusageSection, props);
nodes(tree).find((n) => n.type === "button" && n.children.includes("更换")).props.onClick();
tree = uh.render(api.SubusageSection, props);
const password = nodes(tree).find((n) => n.type === "input" && n.props.type === "password"); assert.equal(password.props.value, ""); password.props.onChange({ target: { value: "secret-new" } });
tree = uh.render(api.SubusageSection, props);
const saveButton = nodes(tree).find((n) => n.type === "button" && n.children.includes("保存设置")); const saving = saveButton.props.onClick(); await flush();
assert.equal(savedPatch.expectedRevision, "1"); assert.equal(savedPatch.providerId, ids[4]); assert.equal(savedPatch.keyUpdate.value, "secret-new");
tree = uh.render(api.SubusageSection, props); assert.ok(textOf(tree).includes("已保存")); assert.ok(!textOf(tree).includes("secret-new"));
uiGate.resolve(result([entry(ids[4], 0, { state: "error", windows: [], error: "verification failed" })], "2")); await saving;
tree = uh.render(api.SubusageSection, props); assert.ok(textOf(tree).includes("已保存；验证获取失败")); assert.ok(!textOf(tree).includes("保存设置"));
// 凭据编辑器挂在各分组的提供商卡片里：回到模型厂分组才能编辑 xiaomi。
nodes(tree).find(n => n.props.id === "subusage-section-subscriptions").props.onClick(); tree = uh.render(api.SubusageSection, props);
tabs = nodes(tree).filter((n) => n.props.role === "tab" && String(n.props.id || "").startsWith("subusage-tab-")); tabs[3].props.onClick(); tree = uh.render(api.SubusageSection, props);
assert.ok(!nodes(tree).some((n) => n.type === "input" && n.props.type === "password"));
// MiMo 的手动入口必须直达控制台套餐页：站点首页不触发登录，用户还得自己点进控制台。
const link = nodes(tree).find((n) => n.type === "a"); assert.equal(link.props.href, "https://platform.xiaomimimo.com/console/plan-manage"); assert.equal(link.props.rel, "noopener noreferrer"); assert.equal(link.props.target, "_blank");
nodes(tree).find((n) => n.type === "button" && n.children.includes("手动导入")).props.onClick(); tree = uh.render(api.SubusageSection, props);
const textarea = nodes(tree).find((n) => n.type === "textarea"); assert.equal(textarea.props.value, ""); assert.equal(textarea.props.onBlur, undefined);
textarea.props.onChange({ target: { value: "[{invalid" } }); tree = uh.render(api.SubusageSection, props);
nodes(tree).find((n) => n.type === "button" && n.children.includes("验证并规范化导入")).props.onClick(); tree = uh.render(api.SubusageSection, props);
assert.equal(nodes(tree).find((n) => n.type === "textarea").props.value, "[{invalid"); assert.ok(textOf(tree).includes("解析失败"));
nodes(tree).find((n) => n.type === "button" && n.children.includes("取消编辑")).props.onClick(); tree = uh.render(api.SubusageSection, props); assert.ok(!textOf(tree).includes("保存设置")); uh.unmount();
// 初次读取未就绪时字段禁用，而且人为触发change也不能dirty；revision缺省拒绝patch。
const emptyUi = new Hooks(); const emptyStore = { ...uiStore, getSnapshot: () => ({ entries: [], configured: {}, settings: null }), readAll: () => new Promise(() => {}), refresh: () => new Promise(() => {}) };
tree = emptyUi.render(api.SubusageSection, { ...props, usageStore: emptyStore });
assert.equal(nodes(tree).find((n) => n.type === "fieldset").props.disabled, true);
nodes(tree).find((n) => n.type === "button" && n.children.includes("手动导入")).props.onClick(); tree = emptyUi.render(api.SubusageSection, { ...props, usageStore: emptyStore }); assert.ok(!textOf(tree).includes("保存设置")); emptyUi.unmount();
assert.throws(() => api.settingsPatch(ids[0], api.draftFor(publicSettings(), ids[0]), null));
assert.deepEqual(Object.keys(api.settingsPatch(ids[5], api.draftFor(publicSettings(), ids[5]), "1")).sort(), ["expectedRevision", "providerId"], "managed 提供方不产生凭据补丁");
assert.throws(() => api.validateCookieText("userId=42")); assert.equal(api.validateCookieText("api-platform_serviceToken=abc==\nuserId=42"), "api-platform_serviceToken=abc==; userId=42");
assert.ok(!/webview|MimoBridge|executeJavaScript|persist:subusage/.test(source), "失效桥及自动创建行为全部移除");
// 所有剩余 native option 显式配对系统主题色；凭据/来源不再使用 dropdown。
memory.set("dsh-subusage:last-provider", ids[0]);
let buttonSnapshot = result(ids.map((id) => entry(id)));
buttonSnapshot.settings.hasKeys[ids[0]] = true;
let buttonPatch, buttonSaves = 0;
const buttonStore = { ...uiStore, getSnapshot: () => buttonSnapshot, refresh: async () => buttonSnapshot, save: async (patch) => { buttonPatch = patch; buttonSaves++; return buttonSnapshot = result([], "buttons-2"); } };
const bh = new Hooks(), bp = { ...props, usageStore: buttonStore };
bh.render(api.SubusageSection, bp); tree = bh.render(api.SubusageSection, bp);
assert.ok(!nodes(tree).some((n) => n.type === "select" && ["keep", "inherit", "manual", "replace", "clear"].includes(n.props.value)));
for (const option of nodes(tree).filter((n) => n.type === "option")) assert.deepEqual(JSON.parse(JSON.stringify(option.props.style)), { color: "CanvasText", backgroundColor: "Canvas" });
for (const select of nodes(tree).filter((n) => n.type === "select")) assert.equal(select.props.style.colorScheme, "light dark");
const button = (label) => nodes(tree).find((n) => n.type === "button" && n.children.includes(label));
button("更换").props.onClick(); tree = bh.render(api.SubusageSection, bp);
assert.equal(nodes(tree).find((n) => n.props["aria-pressed"] && n.children.includes("✓ 手动 Key")).props["aria-pressed"], true);
button("取消编辑").props.onClick(); tree = bh.render(api.SubusageSection, bp);
assert.ok(!nodes(tree).some((n) => n.type === "input" && n.props.type === "password"));
const manualMode = nodes(tree).find((n) => n.props["aria-pressed"] === false && n.children.includes("手动 Key")); manualMode.props.onClick(); tree = bh.render(api.SubusageSection, bp);
button("清除").props.onClick(); tree = bh.render(api.SubusageSection, bp);
assert.equal(buttonSaves, 0, "清除只进入dirty，不立即落盘"); assert.ok(textOf(tree).includes("保存设置后将删除"));
const clearedDraft = api.settingsPatch(ids[0], { ...api.draftFor(publicSettings(), ids[0]), keyMode: "manual", keyAction: "clear" }, "1");
assert.equal(clearedDraft.keyMode, "manual"); assert.equal(clearedDraft.keyUpdate.action, "clear");
await button("保存设置").props.onClick(); assert.equal(buttonPatch.keyMode, "manual"); assert.equal(buttonPatch.keyUpdate.action, "clear");
// 多 Key 监控：草稿与保存补丁只携带引用名数组；由提供方插件管理凭据的 provider 不接受该字段。
const keyRefDraft = api.draftFor({ keyRefs: { [ids[0]]: ["EXTRA_KEY"] } }, ids[0]);
assert.deepEqual(JSON.parse(JSON.stringify(keyRefDraft.keyRefs)), ["EXTRA_KEY"]);
assert.deepEqual(JSON.parse(JSON.stringify(api.settingsPatch(ids[0], { ...keyRefDraft, keyRefs: ["EXTRA_KEY", "EXTRA_KEY_2"] }, "1").keyRefs)), ["EXTRA_KEY", "EXTRA_KEY_2"]);
assert.equal(api.settingsPatch("commandcode", { ...api.draftFor(publicSettings(), "commandcode"), keyRefs: ["EXTRA_KEY"] }, "1").keyRefs, undefined, "提供方管理的凭据不提交自定义引用名");
bh.unmount();
// 自动成功只合并一次，更新公开revision/sequence，旧额度不能复活旧账号。
const staleLoginQuota = deferred(); let loginStatus = { jobId: "login-A", state: "waiting" }; const loginCalls = [];
const loginStore = api.createUsageStore((method, request) => { loginCalls.push({ method, request }); if (method === "read") return result(ids.map((id) => entry(id))); if (method === "refresh") return staleLoginQuota.promise; if (method === "startMimoLogin") return { jobId: "login-A", state: "launching" }; if (method === "getMimoLoginStatus") return loginStatus; if (method === "cancelMimoLogin") return { jobId: request.jobId, state: "cancelled" }; });
await loginStore.readAll(); const staleQuota = loginStore.refresh([ids[3]]); await flush();
await loginStore.startMimoLogin({ expectedRevision: "1" });
loginStatus = { jobId: "login-A", state: "success", result: result([entry(ids[3], 3)], "login-2") };
await loginStore.getMimoLoginStatus(); const mergedSnapshot = loginStore.getSnapshot();
assert.equal(mergedSnapshot.settings.revision, "login-2"); assert.equal(mergedSnapshot.entries.find((e) => e.providerId === ids[3]).windows[0].percent, 3);
await loginStore.getMimoLoginStatus(); assert.equal(loginStore.getSnapshot(), mergedSnapshot, "同job success不重复emit/merge");
staleLoginQuota.resolve(result([entry(ids[3], 99)])); await staleQuota;
assert.equal(loginStore.getSnapshot().settings.revision, "login-2"); assert.equal(loginStore.getSnapshot().entries.find((e) => e.providerId === ids[3]).windows[0].percent, 3);
loginStore.dispose();
// 任意provider保存推进epoch后，在途login成功快照不得回放旧账号/旧公开revision。
for (const savedProvider of [ids[3], ids[0]]) {
  const delayedSuccess = deferred(); let statusReply = delayedSuccess.promise;
  const epochLoginStore = api.createUsageStore((method) => {
    if (method === "read") return result(ids.map((id) => entry(id)));
    if (method === "startMimoLogin") return { jobId: "epoch-job", state: "waiting" };
    if (method === "getMimoLoginStatus") return statusReply;
    if (method === "save") { const value = result([entry(ids[3], 0, { state: "no-cookie", windows: [] })], "after-clear"); value.settings.xiaomi.hasCookie = false; return value; }
  });
  await epochLoginStore.readAll(); await epochLoginStore.startMimoLogin({ expectedRevision: "1" });
  const lateSuccess = epochLoginStore.getMimoLoginStatus();
  await epochLoginStore.save({ providerId: savedProvider, expectedRevision: "1", ...(savedProvider === ids[3] ? { cookieUpdate: { action: "clear" } } : { keyUpdate: { action: "clear" } }) });
  delayedSuccess.resolve({ jobId: "epoch-job", state: "success", result: result([entry(ids[3], 82)], "old-login-revision") });
  assert.equal(await lateSuccess, null);
  assert.equal(epochLoginStore.getSnapshot().settings.revision, "after-clear"); assert.equal(epochLoginStore.getSnapshot().settings.xiaomi.hasCookie, false);
  assert.equal(epochLoginStore.getSnapshot().entries.find((e) => e.providerId === ids[3]).state, "no-cookie");
  statusReply = { jobId: null, state: "idle" };
  assert.equal((await epochLoginStore.getMimoLoginStatus()).state, "idle", "Host失效旧终态后idle/null必须终止pending轮询");
  epochLoginStore.dispose();
}
// 新job启动后，旧status/旧cancel响应不能取消或覆盖新job。
const oldStatusGate = deferred(), oldCancelGate = deferred(); let nextJob = "old", statusCalls = 0, cancelCalls = 0;
const jobStore = api.createUsageStore((method, request) => { if (method === "startMimoLogin") return { jobId: nextJob, state: "launching" }; if (method === "getMimoLoginStatus") { statusCalls++; return oldStatusGate.promise; } if (method === "cancelMimoLogin") { cancelCalls++; return oldCancelGate.promise; } });
await jobStore.startMimoLogin({ expectedRevision: "1" }); const lateStatus = jobStore.getMimoLoginStatus(), lateCancel = jobStore.cancelMimoLogin({ jobId: "old" });
nextJob = "new"; await jobStore.startMimoLogin({ expectedRevision: "1" });
oldStatusGate.resolve({ jobId: "old", state: "success", result: result([], "old-revision") }); oldCancelGate.resolve({ jobId: "old", state: "cancelled" });
assert.equal(await lateStatus, null); assert.equal(await lateCancel, null);
assert.equal(await jobStore.cancelMimoLogin({ jobId: "old" }), null); assert.equal(cancelCalls, 1);
assert.equal(jobStore.getSnapshot().settings, null); jobStore.dispose();
// MiMo hooks：start立即返回pendingUI，2秒串行轮询、cancel jobId、卸载不取消Host job。
memory.set("dsh-subusage:last-provider", ids[3]);
let autoSnapshot = result([entry(ids[2])]), autoState = { jobId: null, state: "idle", providerId: "xiaomi-token-plan-cn" }, autoStartCalls = 0, autoCancelCalls = 0, autoStatusCalls = 0;
const autoStartGate = deferred();
const autoStore = { ...uiStore, getSnapshot: () => autoSnapshot, readAll: async () => autoSnapshot, refresh: async () => autoSnapshot,
  startMimoLogin: (request) => { autoStartCalls++; assert.equal(request.expectedRevision, "1"); return autoStartGate.promise; },
  getMimoLoginStatus: async () => { autoStatusCalls++; return autoState; },
  cancelMimoLogin: async (request) => { autoCancelCalls++; assert.equal(request.jobId, "UI-job"); return autoState = { jobId: "UI-job", state: "cancelled", providerId: "xiaomi-token-plan-cn" }; }
};
const ah = new Hooks(), ap = { ...props, usageStore: autoStore };
ah.render(api.SubusageSection, ap); await flush(); tree = ah.render(api.SubusageSection, ap);
button("手动导入").props.onClick(); tree = ah.render(api.SubusageSection, ap);
nodes(tree).find((n) => n.type === "textarea").props.onChange({ target: { value: "unsaved-cookie-draft" } }); tree = ah.render(api.SubusageSection, ap);
await button("浏览器登录并导入").props.onClick(); assert.equal(autoStartCalls, 0); tree = ah.render(api.SubusageSection, ap); assert.ok(textOf(tree).includes("请先保存或取消"));
button("取消编辑").props.onClick(); tree = ah.render(api.SubusageSection, ap);
const starting = button("浏览器登录并导入").props.onClick(); tree = ah.render(api.SubusageSection, ap);
assert.equal(autoStartCalls, 1); assert.ok(textOf(tree).includes("正在启动登录浏览器")); assert.ok(nodes(tree).some((n) => n.type === "progress"));
autoState = { jobId: "UI-job", state: "waiting", providerId: "xiaomi-token-plan-cn" }; autoStartGate.resolve(autoState); await starting; tree = ah.render(api.SubusageSection, ap);
assert.equal([...timeouts.values()].filter((timer) => timer.ms === 2000).length, 1);
const loginTimer = [...timeouts.entries()].find(([, timer]) => timer.ms === 2000); timeouts.delete(loginTimer[0]); loginTimer[1].fn(); await flush(); tree = ah.render(api.SubusageSection, ap);
assert.equal(autoStatusCalls, 2); assert.ok(textOf(tree).includes("请在浏览器中完成登录"));
assert.equal(button("手动导入").props.disabled, true, "MiMo 登录期间禁止手动导入");
assert.equal(button("清除登录凭据").props.disabled, true, "MiMo 登录期间禁止清除并产生误导提示");
for (const providerId of [ids[0], ids[1], ids[2]]) {
 nodes(tree).find((n) => n.props.role === "tab" && n.props.id === `subusage-tab-${providerId}`).props.onClick();
 // 凭据编辑器挂在各分组卡片里：聚合商（opencode-go）在「聚合商」分组，其余在「模型厂」。
 nodes(tree).find((n) => n.props.id === (providerId === "opencode-go" ? "subusage-section-aggregators" : "subusage-section-subscriptions")).props.onClick();
 tree = ah.render(api.SubusageSection, ap); tree = ah.render(api.SubusageSection, ap);
 assert.equal(button("更换").props.disabled, false, "后台 MiMo 登录不得阻止其他厂商更换 Key");
 button("更换").props.onClick(); tree = ah.render(api.SubusageSection, ap);
 assert.ok(nodes(tree).some((n) => n.type === "input" && n.props.type === "password"));
 button("取消编辑").props.onClick(); tree = ah.render(api.SubusageSection, ap);
}
// 上个循环停在「聚合商」分组；xiaomi 编辑器在「模型厂」，先切回。
nodes(tree).find((n) => n.props.id === "subusage-section-subscriptions").props.onClick();
nodes(tree).find((n) => n.props.role === "tab" && n.props.id === `subusage-tab-${ids[3]}`).props.onClick();
tree = ah.render(api.SubusageSection, ap); await flush(); tree = ah.render(api.SubusageSection, ap);
await button("取消登录").props.onClick(); tree = ah.render(api.SubusageSection, ap);
assert.equal(autoCancelCalls, 1); assert.equal(timeouts.size, 0); assert.ok(button("手动导入"));
// 恢复正在运行job；dirty成功结果不得覆盖用户草稿，且成功effect只处理一次。
autoState = { jobId: "recover-job", state: "waiting" }; ah.unmount(); const rh = new Hooks();
rh.render(api.SubusageSection, ap); await flush(); tree = rh.render(api.SubusageSection, ap); assert.ok(textOf(tree).includes("请在浏览器中完成登录"));
rh.unmount(); assert.equal(timeouts.size, 0); assert.equal(autoCancelCalls, 1, "unmount不擅自取消其他client/Host任务");
autoState = { jobId: null, state: "idle" }; const dh = new Hooks(); dh.render(api.SubusageSection, ap); await flush(); tree = dh.render(api.SubusageSection, ap);
button("手动导入").props.onClick(); tree = dh.render(api.SubusageSection, ap);
nodes(tree).find((n) => n.type === "textarea").props.onChange({ target: { value: "keep-my-draft" } }); tree = dh.render(api.SubusageSection, ap);
// 模拟另一client登录完成、重新激活MiMo时恢复公共状态。
const draftSlot = dh.slots.find((slot) => slot?.value?.cookie === "keep-my-draft");
const loginSlot = dh.slots.find((slot) => slot?.value?.state === "idle" && "jobId" in slot.value);
autoSnapshot = result([entry(ids[2], 5)], "auto-2"); loginSlot.value = { jobId: "recover-success", state: "success", result: autoSnapshot };
tree = dh.render(api.SubusageSection, ap); tree = dh.render(api.SubusageSection, ap);
assert.equal(draftSlot.value.cookie, "keep-my-draft"); assert.ok(textOf(tree).includes("未保存编辑已保留"));
button("取消编辑").props.onClick(); tree = dh.render(api.SubusageSection, ap); assert.ok(!textOf(tree).includes("keep-my-draft"));
loginSlot.value = { jobId: "failed-job", state: "error", message: "sanitized failure" }; tree = dh.render(api.SubusageSection, ap); assert.ok(button("手动导入")); assert.ok(textOf(tree).includes("sanitized failure")); dh.unmount();
// 本client正常成功清理secret draft并同步公开revision。
const successHooks = new Hooks(); successHooks.render(api.SubusageSection, ap); await flush(); tree = successHooks.render(api.SubusageSection, ap);
const successSlot = successHooks.slots.find((slot) => slot?.value?.state === "idle" && "jobId" in slot.value); successSlot.value = { jobId: "done-job", state: "success", result: autoSnapshot };
tree = successHooks.render(api.SubusageSection, ap); tree = successHooks.render(api.SubusageSection, ap);
assert.equal(successHooks.slots.find((slot) => slot?.value?.cookieAction === "keep").value.cookie, "");
assert.ok(successHooks.slots.some((slot) => slot?.current === "auto-2")); successHooks.unmount();
// apply scope 卸载连未完成的 remote mount deadline 也清理并拒绝等待者。
let scopedStore; const disposers = [];
const ctx = {
  effect(fn) { const value = fn(); if (typeof value === "function") disposers.push(value); else if (value?.catch) value.catch(() => {}); },
  locale: { register: () => () => {}, bind: () => t, getLocale: () => ({ active: "zh" }) },
  remote: { $mount: () => new Promise(() => {}) }, get: () => undefined,
  slots: { inject: (_name, fn) => fn(), register: (options) => { if (options.id === "subusage") scopedStore = options.inject().usageStore; return () => {}; } },
  inject: (_names, fn) => fn(ctx)
};
plugin.apply(ctx);
const waitingRead = scopedStore.readAll().then(() => null, (error) => error);
await flush(); assert.equal(timeouts.size, 1, "挂载也有20秒deadline");
for (const fn of disposers) fn();
assert.ok((await waitingRead).message.includes("卸载"));
ctx.remote.$mount = () => Promise.resolve(() => {});
ctx.get = () => ({}); // 模拟未同时更新的旧Host服务。
plugin.apply(ctx);
const mismatch = await scopedStore.refresh([ids[0]]).then(() => null, (error) => error);
assert.ok(mismatch.message.includes("契约版本不匹配")); assert.ok(mismatch.message.includes("重新加载或重启"));
for (const fn of disposers) fn();
assert.equal(intervals.size, 0); assert.equal(timeouts.size, 0);
// 提供商开关/默认隐藏/隐藏项配置入口/无下拉；只按凭据存在性过滤，不按 API 成功过滤。
const preferences = (providers = {}, hideWithoutApi = true) => ({ hideWithoutApi, providers: { ...Object.fromEntries(ids.map(id => [id, true])), ...providers } });
const withPrefs = (data, prefs = preferences()) => ({ ...data, settings: { ...data.settings, visibility: prefs } });
assert.equal(api.providerVisible({ visibility: preferences() }, ids[0], entry(ids[0], 0, { state: "no-key", apiDetected: false })), false);
assert.equal(api.providerVisible({ visibility: preferences({}, false) }, ids[0], entry(ids[0], 0, { state: "no-key", apiDetected: false })), true);
assert.equal(api.providerVisible({ visibility: preferences({ [ids[0]]: false }, false) }, ids[0], entry(ids[0])), false);
assert.equal(api.providerVisible({ visibility: preferences() }, ids[0], entry(ids[0], 0, { state: "error", apiDetected: true, errorCode: "subusage/auth" })), true);
assert.equal(api.providerVisible({ visibility: preferences() }, ids[0], entry(ids[0], 0, { state: "error", apiDetected: null, errorCode: "subusage/credentials" })), true);
{
	const arkUnknown = { configured: { "arkcli-agent-plan": true, "arkcli-coding-plan": false }, entries: [] };
	assert.equal(api.providerVisible({ visibility: preferences() }, "arkcli-agent-plan", entry("arkcli-agent-plan"), arkUnknown), true, "订阅未知时保留方舟代表卡");
	assert.equal(api.providerVisible({ visibility: preferences() }, "arkcli-coding-plan", entry("arkcli-coding-plan"), arkUnknown), false, "订阅未知时不排出其余方舟标签");
	const arkKnown = { configured: arkUnknown.configured, entries: [{ providerId: "arkcli-agent-plan", subscribed: true }, { providerId: "arkcli-coding-plan", subscribed: true }] };
	assert.equal(api.providerVisible({ visibility: preferences() }, "arkcli-coding-plan", { ...entry("arkcli-coding-plan"), subscribed: true }, arkKnown), true, "已订阅的 Coding Plan 即使没路由也显示");
	assert.equal(api.providerVisible({ visibility: preferences({}, false) }, "arkcli-coding-plan", entry("arkcli-coding-plan"), arkUnknown), true, "关掉默认隐藏后订阅未知也显示");
	const teamOnly = { ...arkUnknown, settings: { visibility: { ark: false, arkTeam: true, providers: {} } } };
	assert.equal(api.providerVisible(teamOnly.settings, "arkcli-agent-plan", entry("arkcli-agent-plan"), teamOnly), false, "Team 开启不会带出已关闭的个人版");
	assert.equal(api.providerVisible(teamOnly.settings, "arkcli-agent-plan-team", entry("arkcli-agent-plan-team"), teamOnly), true, "个人版关闭时 Team 代表标签仍独立显示");
}
let controlSnapshot = withPrefs(result([...ids.map(id => entry(id, 20, { apiDetected: id !== ids[2], ...(id === ids[2] ? { state: "no-key" } : {}) })), ...ARK_NO_CREDENTIAL]), preferences({ [ids[4]]: false }));
const controlPatches = [], controlRefreshes = [];
const controlStore = { ...uiStore, getSnapshot: () => controlSnapshot, readAll: async () => controlSnapshot, refresh: async (ids) => { controlRefreshes.push(ids); return controlSnapshot; }, save: async patch => {
 controlPatches.push(patch); const old = controlSnapshot.settings.visibility, v = patch.visibility;
 controlSnapshot = withPrefs(result(controlSnapshot.entries, String(controlPatches.length + 1)), { hideWithoutApi: v.hideWithoutApi ?? old.hideWithoutApi, ...(v.antigravity !== undefined || old.antigravity !== undefined ? { antigravity: v.antigravity ?? old.antigravity } : {}), providers: { ...old.providers, ...v.providers }, ...(v.ark !== undefined || old.ark !== undefined ? { ark: v.ark ?? old.ark } : {}), ...(v.arkTeam !== undefined || old.arkTeam !== undefined ? { arkTeam: v.arkTeam ?? old.arkTeam } : {}) });
 return controlSnapshot;
} };
memory.set("dsh-subusage:last-provider", ids[0]);
const ch = new Hooks(), cp = { ...props, usageStore: controlStore };
tree = ch.render(api.SubusageSection, cp); tree = ch.render(api.SubusageSection, cp);
const management = nodes(tree).find(n => n.props.id === "subusage-provider-management");
assert.equal(management.type, "div", "管理区为分组 tab 下的分区块（自定义连接有独立分组 tab）");
assert(nodes(tree).some(n => n.props.id === "subusage-section-subscriptions"), "默认分组是「模型厂」");
// 模型厂分组内普通提供商与 Ark 两组开关均可见；聚合商在「聚合商」分组，匹配/绑定开关在最后一页。
assert.equal(nodes(tree).filter(n => n.props.role === "switch").length, 26, "模型厂区内普通提供商与 Ark 两组开关均可见");
nodes(tree).find(n => n.props.id === "subusage-section-clients").props.onClick(); tree = ch.render(api.SubusageSection, cp);
 const antigravitySwitch = () => nodes(tree).find(n => n.props["aria-label"] === "启用 Antigravity 用量");
assert.equal(antigravitySwitch().props["aria-checked"], true, "Antigravity 联动默认开启");
await antigravitySwitch().props.onClick(); tree = ch.render(api.SubusageSection, cp);
assert.deepEqual(JSON.parse(JSON.stringify(controlPatches.at(-1).visibility)), { antigravity: false }, "按钮只提交独立开关，不夹带凭据或普通 provider");
assert.equal(antigravitySwitch().props["aria-checked"], false);
await antigravitySwitch().props.onClick(); tree = ch.render(api.SubusageSection, cp);
assert.equal(controlPatches.at(-1).visibility.antigravity, true);
assert.deepEqual(JSON.parse(JSON.stringify(controlRefreshes.at(-1))), ["antigravity"], "重新开启后立即刷新联动额度");
assert.deepEqual(nodes(tree).filter(n => n.props.role === "tab" && String(n.props.id || "").startsWith("subusage-tab-")).map(n => n.props.id), ids.filter(id => ![ids[2], ids[4]].includes(id)).map(id => `subusage-tab-${id}`));
assert(!nodes(tree).some(n => n.type === "select" || n.type === "option"));
nodes(tree).find(n => n.props.id === "subusage-section-subscriptions").props.onClick(); tree = ch.render(api.SubusageSection, cp);
 nodes(tree).find(n => n.props["aria-label"] === "连接与凭据 Kimi").props.onClick(); tree = ch.render(api.SubusageSection, cp);
const kimiEditor = nodes(tree).find(n => n.props.id === `subusage-credentials-${ids[2]}`);
assert.equal(kimiEditor.props.hidden, false); assert(nodes(kimiEditor).some(n => n.props.role === "group"), "自动隐藏项可在本行编辑凭据");
assert(nodes(tree).some(n => n.props.role === "tabpanel" && n.props.id === "subusage-provider-panel" && n.props["aria-labelledby"] === "subusage-tab-zai-coding-cn"), "展开隐藏厂商不会切换上方用量");
assert(!nodes(nodes(tree).find(n => n.props.role === "tabpanel")).some(n => n.type === "fieldset" || n.type === "input"), "上方详情只展示用量");
assert(nodes(tree).some(n => n.type === "button" && n.children.includes("收起") && n.props["aria-expanded"] === true), "当前配置入口明确显示展开状态");
assert(!nodes(tree).some(n => n.type === "summary" && n.props["aria-label"] === "连接与凭据 Kimi"), "凭据区不再使用点击行为含混的嵌套 Summary");
await nodes(tree).find(n => n.props["aria-label"] === "启用 MiniMax CN").props.onClick(); tree = ch.render(api.SubusageSection, cp);
assert.equal(controlPatches.at(-1).visibility.providers["minimax-cn"], false); assert.equal(controlPatches.at(-1).expectedRevision, String(controlPatches.length), "开关使用保存后的最新 revision");
assert(!nodes(tree).some(n => n.props.role === "tab" && n.props.id === "subusage-tab-minimax-cn"));
// 「显示与匹配」开关在最后一页「绑定与匹配」分组。
nodes(tree).find(n => n.props.id === "subusage-section-custom").props.onClick(); tree = ch.render(api.SubusageSection, cp);
await nodes(tree).find(n => n.props["aria-label"] === "没配 Key 或登录的，默认不显示").props.onClick(); tree = ch.render(api.SubusageSection, cp);
assert.equal(controlPatches.at(-1).visibility.hideWithoutApi, false); assert(nodes(tree).some(n => n.props.role === "tab" && n.props.id === `subusage-tab-${ids[2]}`));
nodes(tree).find(n => n.props.id === "subusage-section-subscriptions").props.onClick(); tree = ch.render(api.SubusageSection, cp);
await nodes(tree).find(n => n.props["aria-label"] === "启用 MiniMax CN").props.onClick(); tree = ch.render(api.SubusageSection, cp);
assert.equal(controlPatches.at(-1).visibility.providers["minimax-cn"], true); assert.deepEqual(JSON.parse(JSON.stringify(controlRefreshes.at(-1))), ["minimax-cn"], "手工重新开启立即刷新");
assert(nodes(tree).some(n => n.props.role === "tab" && n.props.id === "subusage-tab-minimax-cn"));
// Ark 个人版开关只刷新个人版两条；Team 由独立开关控制，默认不随个人版开启。
const arkSwitch = () => nodes(tree).find((n) => n.props["aria-label"] === "启用 火山方舟（Ark）");
const arkTeamSwitch = () => nodes(tree).find((n) => n.props["aria-label"] === "启用 火山方舟 Team 检测");
const arkRefreshCount = controlRefreshes.length;
await arkSwitch().props.onClick(); tree = ch.render(api.SubusageSection, cp);
assert.equal(controlPatches.at(-1).visibility.ark, false); assert.equal(controlRefreshes.length, arkRefreshCount, "关闭个人版不追加刷新");
assert(!nodes(tree).some(n => n.props.role === "tab" && n.props.id === "subusage-tab-arkcli-agent-plan"), "关闭个人版后 Ark 个人版标签收起");
await arkSwitch().props.onClick(); tree = ch.render(api.SubusageSection, cp);
assert.equal(controlPatches.at(-1).visibility.ark, true);
assert.deepEqual(JSON.parse(JSON.stringify(controlRefreshes.at(-1))), ["arkcli-agent-plan", "arkcli-coding-plan"], "开启个人版只刷新两条个人版路由");
assert.equal(arkTeamSwitch().props["aria-checked"], false, "个人版开启不得顺带开启 Team");
assert(nodes(tree).some(n => n.props.role === "tab" && n.props.id === "subusage-tab-arkcli-agent-plan"), "重新开启后 Ark 个人版标签恢复");
await arkTeamSwitch().props.onClick(); tree = ch.render(api.SubusageSection, cp);
assert.equal(controlPatches.at(-1).visibility.arkTeam, true);
assert.deepEqual(JSON.parse(JSON.stringify(controlRefreshes.at(-1))), ["arkcli-agent-plan-team", "arkcli-coding-plan-team"], "Team 开关只刷新两条团队路由");
assert.equal(arkSwitch().props["aria-checked"], true, "Team 开关不改变个人版状态");
await arkSwitch().props.onClick(); tree = ch.render(api.SubusageSection, cp);
assert.equal(arkSwitch().props["aria-checked"], false, "仅 Team 开启时个人版开关仍显示关闭");
await arkSwitch().props.onClick(); tree = ch.render(api.SubusageSection, cp);
assert.equal(controlPatches.at(-1).visibility.ark, true, "仅 Team 开启时能够重新开启个人版");
assert.equal(arkTeamSwitch().props["aria-checked"], true, "重新开启个人版不改变 Team");
await arkTeamSwitch().props.onClick(); tree = ch.render(api.SubusageSection, cp);
assert.equal(controlPatches.at(-1).visibility.arkTeam, false);
nodes(tree).find(n => n.type === "button" && n.children.includes("更换")).props.onClick(); tree = ch.render(api.SubusageSection, cp);
assert(nodes(tree).filter(n => n.props.role === "switch").every(n => !n.props.disabled), "凭据脏草稿不再静默禁用开关；点击由保存守卫弹提示（与绑定删除同口径）");
assert.equal(nodes(kimiEditor).find(n => n.type === "fieldset").props.disabled, false, "行内凭据不能被开关锁定误禁用");
const editedKey = nodes(tree).find(n => n.type === "input" && n.props.type === "password"); editedKey.props.onChange({ target: { value: "fixture-inline-draft" } }); tree = ch.render(api.SubusageSection, cp);
// 切到 MiniMax CN（国际版现为默认关闭，不可见）。
nodes(tree).find(n => n.props.id === "subusage-tab-minimax-cn").props.onClick(); tree = ch.render(api.SubusageSection, cp);
assert(nodes(tree).some(n => n.props.role === "tabpanel" && n.props.id === "subusage-provider-panel" && n.props["aria-labelledby"] === "subusage-tab-minimax-cn"), "用量切换与编辑厂商独立");
assert.equal(nodes(tree).find(n => n.type === "input" && n.props.type === "password").props.value, "fixture-inline-draft", "切换用量不丢失行内草稿");
assert(nodes(tree).some(n => n.props.id === `subusage-credentials-${ids[1]}`), "当前编辑器保持展开");
nodes(tree).find(n => n.props["aria-label"] === "连接与凭据 MiniMax").props.onClick(); tree = ch.render(api.SubusageSection, cp);
assert(nodes(tree).some(n => n.props.id === `subusage-credentials-${ids[1]}`), "切换其他编辑器必须先保存或取消草稿");
const beforeToggle = controlPatches.length; await nodes(tree).find(n => n.props["aria-label"] === "启用 MiniMax").props.onClick(); assert.equal(controlPatches.length, beforeToggle); tree = ch.render(api.SubusageSection, cp); assert(textOf(tree).includes("请先保存或取消凭据编辑"), "脏草稿期间点开关给出提示而不是静默无效");
ch.unmount();
controlSnapshot = withPrefs(result(controlSnapshot.entries), preferences(Object.fromEntries(ids.map(id => [id, false]))));
const emptyControls = new Hooks(); tree = emptyControls.render(api.SubusageSection, cp);
// 空状态仍列出全部管理开关：模型厂分组 22 张卡片加 Ark Team 开关；Antigravity 在「客户端代理」分组。
assert.equal(nodes(tree).filter(n => n.props.role === "tab" && String(n.props.id || "").startsWith("subusage-tab-")).length, 0); assert.equal(nodes(tree).filter(n => n.props.role === "switch").length, 26);
assert(nodes(tree).some(n => n.props.id === "subusage-section-subscriptions"), "空状态保留订阅分组入口");
assert(textOf(tree).includes("没有可显示的提供商")); assert(!nodes(tree).some(n => n.props.id === "subusage-provider-panel"));
nodes(tree).find(n => n.props["aria-label"] === "连接与凭据 Z.ai").props.onClick(); tree = emptyControls.render(api.SubusageSection, cp);
assert(nodes(tree).some(n => n.props.id === `subusage-credentials-${ids[0]}`), "全部关闭仍能行内配置");
assert(!nodes(tree).some(n => n.props.id === "subusage-provider-panel"), "关闭项不会被配置操作强制带回用量区"); emptyControls.unmount();
// 共享 store：关闭时暂停轮询请求和药丸；隐藏开关立即影响现有订阅，不能让迟到旧响应回滚。
let sharedControl = withPrefs(result(ids.map(id => entry(id, 20, { apiDetected: id !== ids[1], ...(id === ids[1] ? { state: "no-key" } : {}) }))));
const storeCalls = [], oldControlGate = deferred(); let blockRefresh = false;
const managedStore = api.createUsageStore((method, patch) => {
 storeCalls.push({ method, patch });
 if (method === "save") { const old = sharedControl.settings.visibility; sharedControl = withPrefs(result(sharedControl.entries, "controls-2"), { hideWithoutApi: patch.visibility.hideWithoutApi ?? old.hideWithoutApi, providers: { ...old.providers, ...patch.visibility.providers } }); return { ...sharedControl, entries: [] }; }
 return method === "refresh" && blockRefresh ? oldControlGate.promise : sharedControl;
});
await managedStore.readAll(); assert.equal((await managedStore.reader(ids[1])()).visible, false);
let observed; const offObserve = managedStore.reader(ids[0]).subscribe(e => observed = e);
blockRefresh = true; const lateControl = managedStore.refresh([ids[0]], true); await flush();
await managedStore.save({ expectedRevision: "1", visibility: { providers: { [ids[0]]: false }, hideWithoutApi: false } });
assert.equal(observed.visible, false); assert.equal(managedStore.getSnapshot().entries.find(e => e.providerId === ids[2]).windows[0].percent, 20, "全局可见性保存保留其他厂商用量");
const closedCalls = storeCalls.length; await managedStore.refresh([ids[0]], true); assert.equal(storeCalls.length, closedCalls, "关闭后客户端不发用量 RPC");
assert.equal((await managedStore.reader(ids[0])()).visible, false);
oldControlGate.resolve(withPrefs(result([entry(ids[0], 99)], "old-controls"))); await lateControl;
assert.equal(managedStore.getSnapshot().settings.visibility.providers[ids[0]], false); assert.equal(managedStore.getSnapshot().settings.revision, "controls-2");
blockRefresh = false; assert.equal((await managedStore.reader(ids[1])()).visible, true, "关闭默认隐藏后缺 API 的配置指引恢复");
offObserve(); managedStore.dispose();
// First read fails: the visible toolbar retries initialization, rather than leaving switches locked.
let initCalls = 0, retryAllowed = false, retrySnapshot = { settings: null, configured: {}, entries: [] };
const retryStore = { subscribe: () => () => {}, getSnapshot: () => retrySnapshot, activate: () => () => {}, refresh: async () => retrySnapshot, readAll: async () => { initCalls++; if (!retryAllowed) throw new Error("fixture initial read failed"); return retrySnapshot = result([entry(ids[0])]); } };
const retryHooks = new Hooks();
tree = retryHooks.render(api.SubusageSection, { ...props, usageStore: retryStore }); await flush();
tree = retryHooks.render(api.SubusageSection, { ...props, usageStore: retryStore });
assert(nodes(tree).some(n => n.props.role === "alert" && n.children.includes("fixture initial read failed")));
retryAllowed = true; const beforeRetry = initCalls;
await nodes(tree).find(n => n.type === "button" && n.children.includes("刷新全部")).props.onClick();
tree = retryHooks.render(api.SubusageSection, { ...props, usageStore: retryStore }, false);
assert.equal(retrySnapshot.settings.revision, "1");
assert.equal(initCalls, beforeRetry + 1);
assert(!nodes(tree).some(n => n.props.role === "alert")); retryHooks.unmount();
// 刷新不得锁其它提供商开关：busy 只留给保存。refresh 按家 RPC，单家不等另一家 inflight。
const refreshGate = deferred();
const freezeSnapshot = result(ids.map((id) => entry(id)));
const freezeStore = { ...uiStore, getSnapshot: () => freezeSnapshot, readAll: async () => freezeSnapshot, refresh: async () => refreshGate.promise };
const fh = new Hooks(), fp = { ...props, usageStore: freezeStore };
tree = fh.render(api.SubusageSection, fp); await flush(); tree = fh.render(api.SubusageSection, fp);
const freezeRefresh = nodes(tree).find(n => n.type === "button" && n.children.includes("刷新全部")).props.onClick();
await flush(); tree = fh.render(api.SubusageSection, fp);
assert.equal(nodes(tree).filter(n => n.type === "button" && n.children.includes("正在刷新全部…")).length, 1, "刷新全部进行中只改自己的文案");
assert(nodes(tree).some(n => n.type === "button" && n.children.includes("刷新当前") && n.props.disabled), "另一枚刷新按钮禁用但不假装自己在刷");
assert(nodes(tree).filter(n => n.type === "button" && (n.children.includes("正在刷新全部…") || n.children.includes("刷新当前"))).every(n => n.props.disabled), "两枚刷新按钮自身禁用");
assert(nodes(tree).filter(n => n.props.role === "switch").every(n => !n.props.disabled), "刷新期间其它提供商开关仍可点");
nodes(tree).find(n => n.props["aria-label"] === "连接与凭据 Kimi").props.onClick();
tree = fh.render(api.SubusageSection, fp);
assert(nodes(tree).some(n => n.props.id === `subusage-credentials-${ids[1]}`), "刷新期间仍可展开其它厂商凭据");
refreshGate.resolve(freezeSnapshot); await freezeRefresh;
tree = fh.render(api.SubusageSection, fp);
assert(nodes(tree).some(n => n.type === "button" && n.children.includes("刷新全部") && !n.props.disabled), "刷新结束后解除禁用");
fh.unmount();
const aGate = deferred(), bGate = deferred(), splitCalls = [];
const splitStore = api.createUsageStore((method, query) => {
	splitCalls.push({ method, query: JSON.parse(JSON.stringify(query)) });
	if (method === "read") return result(ids.map((id) => entry(id)));
	if (query.providerIds[0] === ids[0]) return aGate.promise;
	if (query.providerIds[0] === ids[1]) return bGate.promise;
	return result([entry(query.providerIds[0])]);
});
await splitStore.readAll(); splitCalls.length = 0;
const pendingB = splitStore.refresh([ids[1]], true); await flush();
const pendingA = splitStore.refresh([ids[0]], true);
aGate.resolve(result([entry(ids[0], 77)])); await pendingA;
assert.equal(splitStore.getSnapshot().entries.find(e => e.providerId === ids[0]).windows[0].percent, 77);
assert.equal(splitStore.getSnapshot().entries.find(e => e.providerId === ids[1]).windows[0].percent, 25, "B 仍在途不得被 A 覆盖");
assert.deepEqual(splitCalls.filter(c => c.method === "refresh").map(c => c.query.providerIds), [[ids[1]], [ids[0]]], "按家 RPC 而不是一批");
bGate.resolve(result([entry(ids[1], 11)])); await pendingB;
assert.equal(splitStore.getSnapshot().entries.find(e => e.providerId === ids[1]).windows[0].percent, 11);
splitStore.dispose();
const bothA = deferred(), bothB = deferred(), bothCalls = [];
const bothStore = api.createUsageStore((method, query) => {
	bothCalls.push(query && query.providerIds ? query.providerIds.slice() : []);
	if (method === "read") return result(ids.map((id) => entry(id)));
	if (query.providerIds[0] === ids[0]) return bothA.promise;
	if (query.providerIds[0] === ids[1]) return bothB.promise;
	return result([entry(query.providerIds[0])]);
});
await bothStore.readAll(); bothCalls.length = 0;
const pendingBoth = bothStore.refresh([ids[0], ids[1]], true); await flush();
assert.deepEqual(bothCalls.filter(ids => ids.length === 1).sort().map(x => x[0]).sort(), [ids[0], ids[1]].sort(), "多家一次 refresh 拆成按家 RPC");
bothA.reject(new Error("A down"));
await flush();
assert.equal(bothStore.getSnapshot().entries.find(e => e.providerId === ids[0]).state, "error");
assert.equal(bothStore.getSnapshot().entries.find(e => e.providerId === ids[1]).windows[0].percent, 25, "A 失败不得结束 B 的等待");
bothB.resolve(result([entry(ids[1], 42)]));
await pendingBoth;
assert.equal(bothStore.getSnapshot().entries.find(e => e.providerId === ids[1]).windows[0].percent, 42);
bothStore.dispose();
// 刷新在途时拨可见性开关：保存只更新 settings，不丢在途用量、不回退本地 revision。
let visGate = deferred(); let visSaveCalls = 0;
const visStore = api.createUsageStore((method, query) => {
	if (method === "read") return result(ids.map((id) => entry(id)));
	if (method === "save") { visSaveCalls++; return result([], `vis-${visSaveCalls + 1}`); }
	if (query.providerIds[0] === ids[0]) return visGate.promise;
	return result([entry(query.providerIds[0])]);
});
await visStore.readAll();
const pendingVis = visStore.refresh([ids[0]], true); await flush();
await visStore.save({ expectedRevision: "1", visibility: { providers: { [ids[1]]: false } } });
assert.equal(visSaveCalls, 1); assert.equal(visStore.getSnapshot().settings.revision, "vis-2");
visGate.resolve(result([entry(ids[0], 66)], "vis-stale"));
await pendingVis;
assert.equal(visStore.getSnapshot().entries.find(e => e.providerId === ids[0]).windows[0].percent, 66, "在途刷新结果不被可见性保存丢弃");
assert.equal(visStore.getSnapshot().settings.revision, "vis-2", "过期响应的 settings 不回退本地 revision");
assert.equal(visStore.getSnapshot().entries.find(e => e.providerId === ids[1]).windows[0].percent, 25, "被关闭厂商的存量用量保留");
assert.equal(visStore.getSnapshot().entries.find(e => e.providerId === ids[2]).windows[0].percent, 25, "其它厂商用量不受影响");
// magpieRoutes 保存同口径：只更新 settings，不丢在途用量、不推进 epoch。
visGate = deferred();
const pendingVis2 = visStore.refresh([ids[0]], true); await flush();
await visStore.save({ expectedRevision: "vis-2", magpieRoutes: { mygroup: "kimi" } });
visGate.resolve(result([entry(ids[0], 77)], "vis-stale2"));
await pendingVis2;
assert.equal(visStore.getSnapshot().entries.find(e => e.providerId === ids[0]).windows[0].percent, 77, "在途刷新结果不被 magpieRoutes 保存丢弃");
visStore.dispose();
// 另一窗口改 revision：当前代 refresh 采用新 settings，但不把其它家打成 loading。
const extStore = api.createUsageStore((method) => method === "read" ? result(ids.map((id) => entry(id))) : result([entry(ids[0], 91)], "other-window"));
await extStore.readAll();
assert.equal(extStore.getSnapshot().settings.revision, "1");
await extStore.refresh([ids[0]], true);
assert.equal(extStore.getSnapshot().settings.revision, "other-window", "当前代 refresh 跟随 Host 新 revision");
assert.equal(extStore.getSnapshot().entries.find(e => e.providerId === ids[0]).windows[0].percent, 91);
assert.equal(extStore.getSnapshot().entries.find(e => e.providerId === ids[1]).windows[0].percent, 25, "其它家用量保留");
assert.notEqual(extStore.getSnapshot().entries.find(e => e.providerId === ids[1]).state, "loading");
extStore.dispose();
// 火山 AK/SK 保存必须整组失效，不能只 loading 当前 tab。
const arkA = "arkcli-agent-plan", arkB = "arkcli-coding-plan";
const volcStore = api.createUsageStore((method) => method === "read" ? result([...ids, arkA, arkB].map((id) => entry(id))) : method === "save" ? result([], "volc-2") : result([entry(arkA)]));
await volcStore.readAll();
await volcStore.save({ providerId: arkA, expectedRevision: "1", volc: { accessKeyId: { action: "replace", value: "AKLT" } } });
assert.equal(volcStore.getSnapshot().entries.find(e => e.providerId === arkA).state, "loading");
assert.equal(volcStore.getSnapshot().entries.find(e => e.providerId === arkB).state, "loading", "共享 AK/SK 变更失效整组 Ark");
assert.equal(volcStore.getSnapshot().entries.find(e => e.providerId === ids[0]).state, "ok", "非 Ark 不受牵连");
volcStore.dispose();
// New providers stay off even with missing visibility fields from an older settings snapshot.
for (const id of ["zai-coding", "synthetic", "nanogpt"]) assert.equal(api.providerVisible(publicSettings(), id, entry(id)), false);
// Ark 账号级订阅不按推理路由收起：未安装 arkcli 路由时单家刷新仍要发 RPC（刷新过滤器必须与
// providerVisible 的 volc 豁免同口径），而启用但未安装路由的普通厂商照旧被过滤。
const arkFilterCalls = [];
const allEnabledSettings = { revision: "ark-r1", keyModes: {}, hasKeys: {}, xiaomi: {}, volc: {}, visibility: { hideWithoutApi: true, ark: true, arkTeam: true, providers: Object.fromEntries(api.PROVIDER_ORDER.map(id => [id, true])) } };
const noRoutes = Object.fromEntries(api.PROVIDER_ORDER.map(id => [id, false]));
const arkFilterStore = api.createUsageStore((method, query) => {
	arkFilterCalls.push({ method, id: query?.providerIds?.[0] });
	const body = { entries: method === "read" ? [] : [entry(query.providerIds[0])], settings: allEnabledSettings, configured: noRoutes, updatedAt: new FakeDate(clock).toISOString() };
	return Promise.resolve(body);
});
await arkFilterStore.readAll();
arkFilterCalls.length = 0;
await arkFilterStore.refresh(["arkcli-agent-plan"], false);
await arkFilterStore.refresh(["kimi-coding"], false);
assert.ok(arkFilterCalls.some(c => c.method === "refresh" && c.id === "arkcli-agent-plan"), "未安装路由的 Ark 仍发单家刷新 RPC");
assert.ok(!arkFilterCalls.some(c => c.method === "refresh" && c.id === "kimi-coding"), "未安装路由的普通厂商仍被过滤");
arkFilterStore.dispose();
// 客户端 save 校验器必须接受 Host 合法的火山组开关补丁（双端 schema 对齐），非法类型仍拒绝。
assert.doesNotThrow(() => api.parseSettings({ expectedRevision: "ark-r1", visibility: { ark: false } }), "火山组开关补丁必须被客户端接受");
assert.doesNotThrow(() => api.parseSettings({ expectedRevision: "ark-r1", visibility: { antigravity: false } }), "Antigravity 独立开关补丁必须被客户端接受");
assert.throws(() => api.parseSettings({ expectedRevision: "ark-r1", visibility: { antigravity: "yes" } }), "Antigravity 非布尔必须拒绝");
assert.doesNotThrow(() => api.parseSettings({ expectedRevision: "ark-r1", visibility: { arkTeam: true } }), "火山 Team 独立开关补丁必须被客户端接受");
assert.doesNotThrow(() => api.parseSettings({ expectedRevision: "ark-r1", visibility: { hideWithoutApi: false, ark: true, arkTeam: false } }), "混合可见性补丁必须被客户端接受");
assert.throws(() => api.parseSettings({ expectedRevision: "ark-r1", visibility: { arkTeam: "yes" } }), "arkTeam 非布尔必须拒绝");
assert.throws(() => api.parseSettings({ expectedRevision: "ark-r1", visibility: { ark: "yes" } }), "ark 非布尔必须拒绝");
// Host 失败原因按 errorCode 本地化：英文界面不再直接显示中文 Host message；无 code / 未知 code 回退原文。
const enT = (k) => api.en[k] || k, zhT = (k) => api.zh[k] || k;
assert.equal(api.localError("subusage/auth", "登录或凭据已失效", enT), api.en.errAuth, "已知 code 出英文文案");
assert.equal(api.localError("subusage/auth", "登录或凭据已失效", zhT), api.zh.errAuth, "已知 code 出中文文案");
assert.equal(api.localError(undefined, "HTTP 502", t), "HTTP 502", "传输层无 code 保留原文");
assert.equal(api.localError("subusage/brand-new-code", "新错误", t), "新错误", "未知 code 保留原文");
assert.equal(api.localError("subusage/network", "", t), t("errNetwork"), "原文为空仍按 code 出文案");
// 模型目录重建暂态不卸载 Codex；显式换模型/ready 空选择不显示旧厂商。
let directoryState = {status:"ready",current:{provider:"openai-codex"}};
const directory = {subscribe:()=>()=>{},getSnapshot:()=>directoryState};
const wrapper = new Hooks();
const wrapperProps = {usageStore: { subscribe: () => () => {}, getSnapshot: () => ({}), readSettings: async () => ({}) },store:directory,readEntry:id=>id,t,getLocale:()=>"zh"};
assert.equal(wrapper.render(api.SubusagePillEntry,wrapperProps).props.providerId,"openai-codex");
for(const status of ["loading","error"]){directoryState={status,current:null};assert.equal(wrapper.render(api.SubusagePillEntry,wrapperProps).props.providerId,"openai-codex");}
directoryState={status:"ready",current:{provider:"kimi-coding"}};
assert.equal(wrapper.render(api.SubusagePillEntry,wrapperProps).props.providerId,"kimi-coding");
directoryState={status:"ready",current:{provider:"unsupported-model"}};assert.equal(wrapper.render(api.SubusagePillEntry,wrapperProps),null);
directoryState={status:"ready",current:null};assert.equal(wrapper.render(api.SubusagePillEntry,wrapperProps),null);wrapper.unmount();
// 同一路由的多个匹配条件在桌面和 Go 之间必须保持优先级一致。
{
 const route = "kimi-coding";
 const settings = { instances: [{ id: "relay", enabled: false, routeIds: [route] }], visibility: { manualMatching: true } };
 const hooks = new Hooks();
 const props = { ...wrapperProps, usageStore: { ...wrapperProps.usageStore, getSnapshot: () => ({ settings }) } };
 directoryState = { status: "ready", current: { provider: route } };
 const expectBoth = id => {
  assert.equal(hooks.render(api.SubusagePillEntry, props).props.providerId, id);
  assert.equal(goPanelUsageId(route, settings.visibility, settings), id);
 };
 expectBoth(route);
 settings.visibility.providerMappings = { deepseek: [route] };
 expectBoth("deepseek");
 settings.instances[0].enabled = true;
 expectBoth("relay");
 settings.routeBindings = { [route]: { targetId: "opencode-go" } };
 expectBoth("opencode-go");
 settings.sources = { bindings: { [route]: { linkedId: "raccoon", source: "ofm" } } };
 expectBoth("raccoon");
 hooks.unmount();
}
// Magpie 分组绑定的键是路由 provider id：自建 magpie-* 路由绑定在场即解析到 magpie 联动项，
// 不需要逐个加 routeBinding，也不受 manualMatching 门控；原始路由 id 传入药丸做分组收窄。
{
 const mgStore = { subscribe: () => () => {}, getSnapshot: () => ({ settings: { magpieRoutes: { "magpie-devin": "devin" } } }), readSettings: async () => ({}) };
 const mgDirectory = { subscribe: () => () => {}, getSnapshot: () => ({ status: "ready", current: { provider: "magpie-devin", model: "devin/swe-2" } }) };
 const mgHooks = new Hooks();
 const entry = mgHooks.render(api.SubusagePillEntry, { ...wrapperProps, usageStore: mgStore, store: mgDirectory });
 assert.equal(entry?.props?.providerId, "magpie", "magpie-devin 绑定路由解析到 magpie 联动项");
 assert.equal(entry?.props?.routeProviderId, "magpie-devin", "原始路由 id 传给 UsagePill 做分组收窄");
 const mgDirectory2 = { subscribe: () => () => {}, getSnapshot: () => ({ status: "ready", current: { provider: "magpie-unbound", model: "x/y" } }) };
 assert.equal(mgHooks.render(api.SubusagePillEntry, { ...wrapperProps, usageStore: mgStore, store: mgDirectory2 }), null, "未绑定的自建路由仍不显示");
 mgHooks.unmount();
}
// 切会话 = 换了会话模型目录 store：新会话目录还在 loading 时不得沿用上一个会话的厂商，
// 否则会把别的对话的订阅额度画到本会话的药丸上。同一会话内的 loading 暂态仍保留已知选择。
{
 const snapA={status:"ready",current:{provider:"openai-codex"}},snapB={status:"loading",current:null};
 const storeA={subscribe:()=>()=>{},getSnapshot:()=>snapA},storeB={subscribe:()=>()=>{},getSnapshot:()=>snapB};
 const switcher=new Hooks();
 const props={...wrapperProps,store:storeA};
 assert.equal(switcher.render(api.SubusagePillEntry,props).props.providerId,"openai-codex");
 assert.equal(switcher.render(api.SubusagePillEntry,{...props,store:storeB}),null,"切到新会话且其目录未就绪时不得沿用上一个会话的厂商");
 snapB.status="ready";snapB.current={provider:"kimi-coding"};
 assert.equal(switcher.render(api.SubusagePillEntry,{...props,store:storeB}).props.providerId,"kimi-coding","新会话就绪后按它自己的选择显示");
 snapA.status="loading";snapA.current=null;
 assert.equal(switcher.render(api.SubusagePillEntry,props),null,"切回原会话且其目录 loading 时同样不沿用另一个会话的厂商");
 switcher.unmount();
}
console.log("PASS provider management switches/no-dropdown/filtering/persistence payloads/dirty guard/pill subscription/race + refresh lock isolation");

// 完整包装层 + store：模型已选中即证明路由存在，但不能放宽设置页或检测开关。
for (const [target, routes] of [["kimi-coding", ["custom-kimi", "custom-kimi-alt"]], ["opendesign", ["opendesign-corouter-plan", "opendesign-corouter-paid"]]]) {
 const requestLog = [];
 const settings = { ...publicSettings(), visibility: { hideWithoutApi: true, manualMatching: target === "kimi-coding", providerMappings: { [target]: routes }, providers: { [target]: true } } };
 let missingKey = false;
 const response = rows => ({ ...result(rows), settings, configured: { [target]: false }, availableProviders: routes });
 const mapped = api.createUsageStore(async (method, query) => { requestLog.push({ method, query }); return response(method === "read" ? [] : [entry(target, 25, missingKey ? { state: "no-key", apiDetected: false } : { apiDetected: true })]); });
 const hook = new Hooks();
 let currentRoute = routes[0];
 const props = { store: { subscribe: () => () => {}, getSnapshot: () => ({ status: "ready", current: { provider: currentRoute } }) }, usageStore: mapped, readEntry: (id, selected) => mapped.reader(id, selected), t, getLocale: () => "zh" };
 hook.render(api.SubusagePillEntry, props); await flush();
 const first = hook.render(api.SubusagePillEntry, props);
 assert.equal(first.props.providerId, target);
 assert.equal(requestLog.filter(call => call.method === "read").length, 1, "冷启动读取映射元数据");
 await mapped.refresh([target]);
 assert.equal(requestLog.filter(call => call.method === "refresh").length, 0, "普通设置页仍遵守原路由判断");
 currentRoute = routes[1];
 const second = hook.render(api.SubusagePillEntry, props);
 assert.equal(second.props.readEntry, first.props.readEntry, "同订阅多个模型路由共用reader");
 const [one, two] = await Promise.all([first.props.readEntry(), second.props.readEntry()]);
 assert.equal(one.visible, true); assert.equal(two.visible, true);
 assert.equal(requestLog.filter(call => call.method === "refresh").length, 1, "双路由共享在途请求");
 assert.equal(mapped.getSnapshot().configured[target], false, "不改写全局路由检测");
 assert.equal(api.providerVisible(settings, target, entry(target), mapped.getSnapshot()), false, "普通设置页可见性保持不变");
 const beforeTimers = new Set(intervals.keys());
 const stop = first.props.readEntry.activate();
 const timer = [...intervals].find(([key]) => !beforeTimers.has(key));
 assert.ok(timer, "药丸注册轮询"); timer[1].fn(); await flush();
 assert.equal(requestLog.filter(call => call.method === "refresh").length, 2, "轮询保留选中路由上下文");
 stop();
 assert.equal(intervals.has(timer[0]), false, "卸载清理轮询及路由活动计数");
 await mapped.refresh([target]);
 assert.equal(requestLog.filter(call => call.method === "refresh").length, 2, "卸载后不放宽普通刷新");
 missingKey = true;
 assert.equal((await first.props.readEntry(true)).visible, false, "选中路由也不能绕过缺凭据隐藏");
 settings.visibility.providers[target] = false;
 const count = requestLog.length;
 assert.equal((await first.props.readEntry(true)).visible, false, "仍遵守订阅检测开关");
 assert.equal(requestLog.length, count, "关闭检测后不发请求");
 hook.unmount(); mapped.dispose();
}

// 药丸真实订阅回调会写入 failState="ok"，成功推送不能被误判为读取失败。
{
 const fresh = { ...entry("opendesign"), freshness: "fresh", coverage: "complete" };
 let notify;
 const readEntry = async () => fresh;
 readEntry.subscribe = listener => { notify = listener; return () => { notify = null; }; };
 readEntry.activate = () => () => {};
 const hook = new Hooks();
 const props = { providerId: "opendesign", label: "OpenDesign", readEntry, openDesignRouteKind: "plan", t, getLocale: () => "zh" };
 hook.render(api.UsagePill, props); await flush();
 notify(fresh);
 let view = hook.render(api.UsagePill, props);
 assert.ok(textOf(view).includes("使用套餐额度"), "成功订阅推送应保持套餐标注");
 assert.ok(!textOf(view).includes("计费来源待确认"));
 notify({ ...fresh, windows: [{ kind: "week", percent: 100, status: "rate-limited" }] });
 view = hook.render(api.UsagePill, props);
 assert.ok(textOf(view).includes("使用余额"), "订阅推送耗尽时切换余额标注");
 assert.ok(textOf(view).includes("套餐："), "耗尽提示应明确属于套餐");
 notify(fresh);
 assert.ok(textOf(hook.render(api.UsagePill, props)).includes("使用套餐额度"), "额度恢复后恢复套餐标注");
 notify({ ...fresh, state: "error", freshness: "stale", retainPrevious: true, error: "test network failure" });
 assert.ok(textOf(hook.render(api.UsagePill, props)).includes("计费来源待确认"), "错误推送不沿用套餐计费判断");
 hook.unmount();
 assert.equal(notify, null);
}

// 顶部MiMo过期快捷按钮必须以用量面板为目标，而不是当前凭据编辑器。
for (const initialEditor of ["zai-coding-cn", "opendesign", "xiaomi-token-plan-cn"]) {
 memory.set("dsh-subusage:last-provider", initialEditor);
 const mimo = "xiaomi-token-plan-cn", startGate = deferred(), oldStatus = deferred();
 const expired = entry(mimo, 30, { apiDetected: true, cookieExpiresAt: new FakeDate(clock - 1000).toISOString() });
 const data = { ...result([expired]), settings: { ...publicSettings(), visibility: { providers: Object.fromEntries(api.PROVIDER_ORDER.map(id => [id, id === mimo])), hideWithoutApi: true } } };
 let starts = 0, wrongStarts = 0, mimoStatuses = 0;
 const loginStore = {
  subscribe: () => () => {}, getSnapshot: () => data, readSettings: async () => data,
  activate: () => () => {}, refresh: async () => data,
  startMimoLogin: request => { starts++; assert.equal(request.expectedRevision, data.settings.revision); return startGate.promise; },
  startOpenDesignLogin: async () => { wrongStarts++; throw new Error("wrong login provider"); },
  getMimoLoginStatus: () => { mimoStatuses++; return oldStatus.promise; },
  getOpenDesignLoginStatus: () => oldStatus.promise
 };
 const hook = new Hooks(), props = { usageStore: loginStore, t, getLocale: () => "zh" };
 let view = hook.render(api.SubusageSection, props); await flush(); view = hook.render(api.SubusageSection, props);
 const relogin = nodes(view).find(n => n.type === "button" && n.children.includes("浏览器登录"));
 assert.ok(relogin, "用量面板应出现过期后的浏览器登录入口");
 const pending = relogin.props.onClick();
 view = hook.render(api.SubusageSection, props);
 assert.equal(starts, 1, `编辑器停在${initialEditor}时仍启动MiMo`);
 assert.equal(wrongStarts, 0);
 assert.ok(textOf(view).includes("正在启动登录浏览器"));
 assert.ok(nodes(view).some(n => n.props["aria-controls"] === `subusage-credentials-${mimo}` && n.props["aria-expanded"] === true), "展开MiMo进度而不是隐藏错误");
 await relogin.props.onClick(); assert.equal(starts, 1, "启动中重复点击不得重复调用");
 assert.equal(mimoStatuses, initialEditor === mimo ? 1 : 0, "新启动的登录不额外用恢复状态覆盖");
 startGate.resolve({ jobId: "shortcut-job", state: "waiting", providerId: mimo }); await pending;
 oldStatus.resolve({ jobId: null, state: "idle", providerId: initialEditor }); await flush();
 view = hook.render(api.SubusageSection, props);
 assert.ok(textOf(view).includes("请在浏览器中完成登录"), "迟到的旧idle不能覆盖新任务");
 hook.unmount();
}

// 启动MiMo后切到另一登录提供商的编辑器，恢复状态不能夺走活动任务锁。
{
 memory.set("dsh-subusage:last-provider", "zai-coding-cn");
 const mimo = "xiaomi-token-plan-cn", startGate = deferred(), odIdle = deferred();
 const expired = entry(mimo, 30, { apiDetected: true, cookieExpiresAt: new FakeDate(clock - 1000).toISOString() });
 const data = { ...result([expired]), settings: { ...publicSettings(), visibility: { providers: Object.fromEntries(api.PROVIDER_ORDER.map(id => [id, id === mimo])), hideWithoutApi: true } } };
 let starts = 0, odStatuses = 0, odStarts = 0;
 const store = api.createUsageStore((method) => {
  if (method === "read" || method === "refresh") return data;
  if (method === "startMimoLogin") { starts++; return startGate.promise; }
  if (method === "getOpenDesignLoginStatus") { odStatuses++; return odIdle.promise; }
  if (method === "getMimoLoginStatus") return { jobId: "active-job", state: "waiting" };
  if (method === "startOpenDesignLogin") { odStarts++; return { jobId: "wrong-job", state: "waiting" }; }
  throw new Error("Unexpected test method: " + method);
 });
 await store.readAll();
 const hook = new Hooks(), props = { usageStore: store, t, getLocale: () => "zh" };
 let view = hook.render(api.SubusageSection, props); await flush(); view = hook.render(api.SubusageSection, props);
 const shortcut = () => nodes(view).find(n => n.type === "button" && n.children.includes("浏览器登录"));
 const pending = shortcut().props.onClick();
 view = hook.render(api.SubusageSection, props);
 nodes(view).find(n => n.props["aria-controls"] === "subusage-credentials-opendesign").props.onClick();
 view = hook.render(api.SubusageSection, props); await flush();
 assert.equal(odStatuses, 0, "活动MiMo登录期间不恢复其他提供商状态");
 startGate.resolve({ jobId: "active-job", state: "waiting" }); await pending;
 odIdle.resolve({ jobId: null, state: "idle" }); await flush();
 view = hook.render(api.SubusageSection, props);
 assert.equal(shortcut().props.disabled, true, "切编辑器后顶部仍保留活动任务锁");
 await shortcut().props.onClick();
 assert.equal(starts, 1, "不重复请求MiMo启动");
 const odLogin = nodes(view).find(n => n.type === "button" && n.children.includes("登录并自动导入"));
 await odLogin.props.onClick();
 assert.equal(odStarts, 0, "不并发启动OpenDesign登录");
 hook.unmount(); store.dispose();
}

// 被动接入（ingest）首屏拉取与 save 行为：
// 1. 已有 settings 时 readAll 直接把未隐藏的 ingest:<source> 并入 providerIds；
// 2. 冷启动首次 readAll 返回新发现的 ingest.sources 时，自动补拉缺失的被动源条目（仍走 cachedOnly）。
{
 const readCalls = [];
 const ingestSettings = {
  ...result([]).settings,
  ingest: {
   hidden: ["relay-hidden"],
   sources: [
    { source: "relay-a", label: "Relay A", state: "ok", receivedAt: Date.now() },
    { source: "relay-hidden", label: "Hidden", state: "ok", receivedAt: Date.now() }
   ]
  }
 };
 const coldStore = api.createUsageStore((method, query) => {
  if (method === "read") {
   readCalls.push(query);
   const list = query.providerIds.includes("ingest:relay-a")
    ? [{ providerId: "ingest:relay-a", label: "Relay A", state: "ok", freshness: "fresh", coverage: "complete", windows: [{ kind: "5h", percent: 20, status: "ok" }], extras: [] }]
    : [];
   return { ...result(list), settings: ingestSettings };
  }
  return { ...result([]), settings: ingestSettings };
 });
 await coldStore.readAll();
 assert.equal(readCalls.length, 2, "冷启动首次 read 后自动补拉未返回的被动源");
 assert.deepEqual(readCalls[1].providerIds, ["ingest:relay-a"], "补拉仅包含未隐藏的被动源");
 assert.equal(readCalls[1].cachedOnly, true, "补拉同样保持 cachedOnly");
 assert.ok(coldStore.getSnapshot().entries.some(e => e.providerId === "ingest:relay-a"), "补拉后快照包含被动源卡片");
 coldStore.dispose();

 // 先 readSettings 再 readAll：第一次 readAll 就把 ingest:relay-a 并入 providerIds。
 const warmCalls = [];
 const warmStore = api.createUsageStore((method, query) => {
  if (method === "read") {
   warmCalls.push(query);
   const list = query.providerIds.includes("ingest:relay-a")
    ? [{ providerId: "ingest:relay-a", label: "Relay A", state: "ok", freshness: "fresh", coverage: "complete", windows: [], extras: [] }]
    : [];
   return { ...result(list), settings: ingestSettings };
  }
  return { ...result([]), settings: ingestSettings };
 });
 await warmStore.readSettings();
 await warmStore.readAll();
 assert.ok(warmCalls[1].providerIds.includes("ingest:relay-a"), "已知 settings 时 readAll 直接并入 ingest:<source>");
 assert.ok(!warmCalls[1].providerIds.includes("ingest:relay-hidden"), "已隐藏被动源不并入 readAll");
 assert.equal(warmCalls.length, 2, "已随主请求返回，不发多余补拉");
 warmStore.dispose();
}

// 已绑定上报源在隐藏后立即清掉，旧请求不能恢复。重新显示只读 Host 的当前上报值。
{
 const id = "ingest:relay", late = deferred();
 let hidden = [], calls = 0, current;
 const data = entries => ({ ...result(entries), settings: { ...publicSettings(), ingest: { hidden, sources: [
  { source: "relay", expiresAt: clock + 1000 }, { source: "expired", expiresAt: clock }
 ] } } });
 const store = api.createUsageStore((method, query) => {
  if (method === "save") { hidden = query.ingest.hidden; return data([]); }
  if (method === "refresh") return ++calls === 1 ? late.promise : data([entry(id, 55)]);
  assert.ok(!query.providerIds.includes("ingest:expired"));
  return data(query.providerIds.includes(id) ? [entry(id)] : []);
 });
 await store.readAll();
 const reader = store.reader(id, true), unsub = reader.subscribe(e => { current = e; });
 const old = reader(true); await flush();
 const obsolete = data([entry(id, 98)]);
 await store.save({ ingest: { hidden: ["relay"] } });
 assert.equal(current.visible, false);
 assert.ok(!store.getSnapshot().entries.some(e => e.providerId === id));
 await store.save({ ingest: { hidden: [] } }); await flush();
 late.resolve(obsolete); await old;
 assert.equal(current.visible, true);
 assert.equal(current.windows[0].percent, 55);
 clock += 1000;
 const release = reader.activate();
 for (const timer of intervals.values()) if (timer.ms === 60000) timer.fn();
 assert.equal(current.visible, false);
 release(); unsub(); store.dispose();
}

// 自定义实例允许冒号。它的 ID 即使恰好等于「联动项:路由」也不能共享请求代次。
for (const linkedFirst of [true, false]) {
 const linked = deferred(), custom = deferred(), id = "antigravity:demo";
 const settings = { ...publicSettings(), instances: [{ id, enabled: true }] };
 const store = api.createUsageStore(method => {
  if (method === "read") return { ...result([]), settings };
  return method === "readLinked" ? linked.promise : custom.promise;
 });
 await store.readSettings();
 const readLinked = store.reader("antigravity", true, "demo")(), readCustom = store.reader(id, true)();
 const resolveLinked = () => linked.resolve({ entries: [entry("antigravity", 33)] });
 const resolveCustom = () => custom.resolve({ ...result([entry(id, 72)]), settings });
 if (linkedFirst) { resolveLinked(); await flush(); resolveCustom(); }
 else { resolveCustom(); await flush(); resolveLinked(); }
 assert.equal((await readLinked).windows[0]?.percent, 33);
 assert.equal((await readCustom).windows[0]?.percent, 72);
 store.dispose();
}

// 先打开药丸再加载设置页，首屏的暂存请求不能把早已开始的实时刷新挤掉。
{
 const live = deferred(), id = ids[0];
 const store = api.createUsageStore(method => method === "read" ? result([entry(id, 12)]) : live.promise);
 const pending = store.refresh([id]);
 await store.readAll();
 live.resolve(result([entry(id, 67)]));
 await pending;
 assert.equal(store.getSnapshot().entries.find(row => row.providerId === id)?.windows[0].percent, 67);
 store.dispose();
}

// New API 的生效映射决定站点，切换后只重查活跃入口，旧站请求迟到也不能覆盖新站。
{
 const old = deferred(), fresh = deferred(), id = "newapi";
 const data = (route, amount) => ({ ...result(amount ? [entry(id, amount)] : [], route), settings: {
  ...publicSettings(route), visibility: { providers: { newapi: true }, manualMatching: true, providerMappings: { newapi: [route] } }
 } });
 let reads = 0;
 const store = api.createUsageStore(method => {
  if (method === "read") return data("old", 12);
  if (method === "save") return data("new");
  return reads++ ? fresh.promise : old.promise;
 });
 await store.readAll();
 const reader = store.reader(id, true), stop = reader.activate();
 const pending = reader(); await flush();
 const saved = await store.save({ visibility: { providerMappings: { newapi: ["new"] } } });
 assert.equal(saved.entries.find(e => e.providerId === id).state, "loading");
 await flush(); assert.equal(reads, 2);
 fresh.resolve(data("new", 57)); await flush();
 old.resolve(data("old", 99));
 assert.equal((await pending).windows[0].percent, 57);
 assert.equal(store.getSnapshot().settings.revision, "new");
 stop(); store.dispose();
}
console.log("PASS 路由与实例同名并发、上报源显隐、首屏与实时刷新排序、New API 映射切换");
