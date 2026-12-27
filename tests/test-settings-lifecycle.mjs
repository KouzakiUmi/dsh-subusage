// 设置连续提交、查询并发与自定义连接的生命周期。内存盘和桩网络，不读本机凭据。
import assert from "node:assert/strict";
import { loadHostModule } from "./helpers.mjs";
import { MAX_CUSTOM_INSTANCES } from "../lib/platform/instances.js";
const { SubUsageService, subUsageRemote } = await loadHostModule();
const parse = subUsageRemote.descriptors.find(d => d.method === "save").parameters[0].codec.schema.parse;
const instance = { id: "relay", adapterId: "sub2api", baseUrl: "https://example.invalid", credentialRefs: ["TEAM_A", "TEAM_B"] };
const files = new Map();
const io = {
	readFileSync(path) { if (!files.has(path)) throw Object.assign(new Error("missing"), { code: "ENOENT" }); return files.get(path); },
	writeFileSync(path, data) { files.set(path, data); },
	renameSync(from, to) { files.set(to, files.get(from)); files.delete(from); },
	mkdirSync() {}, chmodSync() {}
};
const requests = [];
const service = new SubUsageService({ get() {} }, {
	io, configPath: "memory/config", resolveCredentialByName: async () => ({ value: "fixture" }),
	resolveCredentials: async () => ({ value: "fixture" }), resolveEnvironment: () => undefined,
	fetch: async (url, init) => {
		requests.push({ url, signal: init.signal });
		return { ok: true, status: 200, headers: { get: () => null }, text: async () => JSON.stringify({ balance: 9 }) };
	}
});
const settings = async () => (await service.read({ providerIds: [], force: false })).settings;
let revision = (await settings()).revision;
const save = async patch => {
	const result = await service.save(parse({ ...patch, expectedRevision: revision }));
	assert.equal(result.settings.revision, (await settings()).revision, "保存回执必须能作为下一次编辑的 revision");
	revision = result.settings.revision;
	return result.settings;
};
await save({ instance });
await save({ routeBindings: { route: instance.id } });
await save({ instance, displayProfile: { profile: { precision: 2 } } });
assert.equal((await save({ instance, displayProfile: { profile: null } })).displayProfiles.relay, undefined);
await save({ routeBindings: {} });
await save({ magpieRoutes: { group: "kimi" } });
await save({ magpieRoutes: {} });
await assert.rejects(service.save({ routeBindings: { route: "missing-connection" } }), { code: "subusage/invalid-request" });

// 慢的凭据服务在删除后才返回。不能重新使用旧实例或启动第二把 Key 查询。
const pending = Promise.withResolvers(), start = Promise.withResolvers();
service.credentialByName = async () => { start.resolve(); return pending.promise; };
const read = service.refresh({ providerIds: [instance.id], force: false });
await start.promise;
await save({ removeInstanceId: instance.id });
pending.resolve({ value: "fixture" });
assert.equal((await read).entries[0].errorCode, "subusage/config-changed");
assert.equal(requests.length, 0);
assert.ok(![...service.cache.keys()].some(key => key.startsWith(instance.id)));

// 一家改凭据不打断另一家的在途请求，混合查询里的 ingest 也不能走内置条目工厂。
const slow = Promise.withResolvers(), fetching = Promise.withResolvers();
service.fetcher = async () => { fetching.resolve(); return slow.promise; };
const mixed = service.refresh({ providerIds: ["deepseek", "ingest:absent"], force: true });
await fetching.promise;
await save({ providerId: "kimi-coding", keyUpdate: { action: "replace", value: "fixture-new" } });
slow.resolve({ ok: true, status: 200, text: async () => JSON.stringify({ is_available: true, balance_infos: [{ currency: "CNY", total_balance: "12.5" }] }) });
const { entries } = await mixed;
assert.equal(entries[0].state, "ok");
assert.equal(entries[1].errorCode, "subusage/ingest-missing");

// 普通保存和 Recipe 导入都要在写入前拒绝超限，避免重读时静默截断。
for (let i = 0; i < MAX_CUSTOM_INSTANCES; i++) await save({ instance: { ...instance, id: "instance-" + i } });
await assert.rejects(service.save({ instance }), { code: "subusage/invalid-request" });
assert.equal((await settings()).revision, revision);
await save({ instance: { ...instance, id: "instance-0", label: "renamed" } });
// 卸载要中断正式查询与探测，且不发第二个候选请求。
const ready = Promise.withResolvers(), signals = [];
service.credentialByName = async () => ({ value: "fixture" });
service.fetcher = (url, { signal }) => new Promise((resolve, reject) => {
	signals.push(signal);
	signal.addEventListener("abort", () => reject(signal.reason), { once: true });
	if (signals.length === 2) ready.resolve();
});
const query = service.refresh({ providerIds: ["instance-0"], force: true });
const probe = service.detectInstance({ instanceId: "instance-0", candidatePaths: ["/first", "/second"] });
await ready.promise;
service.dispose();
assert.ok(signals.every(signal => signal.aborted));
assert.equal((await probe).stale, true);
await query;
assert.equal(signals.length, 2);
assert.equal(service.cache.size, 0);
console.log("PASS 连续保存、删除在途连接、跨订阅并发、连接上限与卸载取消");
