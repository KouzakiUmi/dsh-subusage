// 被动接入：别的插件把额度推过来，本插件只负责持久化与展示（开关只控制显不显示）。
//
// 钉六件事：
//  1. 推送形状校验：source 命名、空内容、疑似凭据一律拒绝，坏窗口跳过而不整体失败；
//  2. 推来的数据成为独立卡（provider id = `ingest:<source>`），全量查询与点名都能看到；
//  3. 落盘持久化：新实例（模拟重启）不重新推送也能看到；
//  4. 隐藏开关只影响显示，不影响数据；
//  5. ttlMs 可提前标 stale，五分钟未更新会清理；
//  6. 撤回会真的删掉数据。
import assert from "node:assert/strict";
import { loadHostModule } from "./helpers.mjs";
import { INGEST_PREFIX, IngestStore, isValidIngestSource, parseIngestPayload, ingestEntry } from "../lib/ingest.js";

const { SubUsageService, apply } = await loadHostModule();
const ID = source => `${INGEST_PREFIX}${source}`;

// ── [0] 多账号上报标签归属：跨多个 poolLabel 用账号名，单账号多指标保留指标名 ──
{
	const { legacyFromQuotas } = await import("../lib/quota-entry.js");
	const amount = (label, poolLabel, value) => ({ type: "amount", role: "balance", label, poolLabel, pool: poolLabel, order: 0, amount: { value, unit: "积分", unitId: "credit" } });
	const multi = legacyFromQuotas([amount("余额", "6947", 3219.86), amount("余额", "2717", 4600)]);
	assert.deepEqual(multi.extras.map(x => x.label), ["6947", "2717"], "多账号余额用 poolLabel 区分归属");
	const single = legacyFromQuotas([amount("u2-ocr 赠送", "云知声", 100), amount("u2-asr 赠送", "云知声", 200)]);
	assert.deepEqual(single.extras.map(x => x.label), ["u2-ocr 赠送", "u2-asr 赠送"], "单账号多指标保留各自指标名");
	console.log("PASS 上报标签归属：多账号用 poolLabel、单账号多指标保留指标名");
}

function harness({ files = new Map(), now = () => Date.parse("2026-11-20T12:00:00Z"), failRename = () => false, timers = {} } = {}) {
	const io = {
		readFileSync(path) { if (!files.has(path)) throw Object.assign(new Error("missing"), { code: "ENOENT" }); return files.get(path); },
		mkdirSync() {}, chmodSync() {},
		writeFileSync(path, value) { files.set(path, value); },
		renameSync(from, to) { if (failRename(to)) throw new Error("rename failed"); files.set(to, files.get(from)); files.delete(from); }
	};
	const service = new SubUsageService({ get() {}, llm: { listProviders: () => [] }, effect() {} }, {
		io, configPath: "memory/config", snapshotPath: "memory/cache.json", ingestPath: "memory/ingest.json", now,
		...timers,
		resolveCredentials: async () => undefined, resolveEnvironment: () => undefined,
		fetch: async () => ({ ok: true, status: 200, headers: { get: () => null }, text: async () => "{}" })
	});
	return { service, files };
}

// ── [1] 形状校验 ──────────────────────────────────────────────────────────
{
	assert.equal(isValidIngestSource("relay-a"), true);
	assert.equal(isValidIngestSource("a.b_c-1"), true);
	assert.equal(isValidIngestSource("Bad Name"), false, "不允许空格");
	assert.equal(isValidIngestSource("has:colon"), false, "不允许冒号（会破坏 provider id）");
	assert.equal(isValidIngestSource(""), false);
	assert.equal(isValidIngestSource("x".repeat(65)), false, "超长拒绝");
	for (const source of ["x".repeat(65), " relay", "relay\n"]) {
		assert.match(parseIngestPayload({ source, windows: [{ percent: 9 }] }).error, /source/);
	}
	for (const receivedAt of [0, -1, 1.25, 9e15, Infinity, null]) {
		assert.match(parseIngestPayload({ source: "relay", windows: [{ percent: 9 }], receivedAt }).error, /receivedAt/);
	}

	const ok = parseIngestPayload({ source: "re", windows: [{ kind: "5h", percent: 42 }] }, () => 1);
	assert.equal(ok.record.source, "re");
	assert.equal(ok.record.windows[0].status, "ok");
	const done = parseIngestPayload({ source: "re", windows: [{ percent: 100 }] }, () => 1);
	assert.equal(done.record.windows[0].status, "rate-limited", "100% 即限流");

	// 坏窗口跳过、好窗口留下，并留下诊断
	const mixed = parseIngestPayload({ source: "re", windows: [{ percent: 20 }, { percent: 200 }, { nope: 1 }] }, () => 1);
	assert.equal(mixed.record.windows.length, 1, "非法窗口被跳过");
	assert.ok(mixed.record.diagnostics.length >= 2, "跳过要留诊断");

	assert.match(parseIngestPayload({ source: "ok-one" }, () => 1).error, /没有任何可展示的额度/);
	assert.match(parseIngestPayload({ source: "x", extras: [{ kind: "note", value: "Bearer abcdefghijklmnopqrstuvwxyz" }] }, () => 1).error, /疑似凭据/, "秘密闸门");
	assert.match(parseIngestPayload(null, () => 1).error, /必须是一个对象/);
	console.log("PASS 推送形状：source 命名、空内容、秘密闸门、坏窗口跳过");
}

// 结构化额度是权威；坏元素和未知字段不进仓库，不让旧格式复活数字。
{
	const { service, files } = harness();
	const source = "relay-structured";
	const legacy = [{ kind: "day", percent: 91 }];
	const publish = quotas => service.ingest({ source, windows: legacy, quotas });
	assert.equal(publish([]).ok, false);
	assert.equal(publish([{ type: "not-a-quota" }, { type: "window", percent: 105 }, { type: "amount" }]).ok, false);
	assert.equal(publish([{ type: "window", period: "day", used: 3, limit: 4, ignored: { noisy: true } }, { type: "window", percent: "bad" }]).ok, true);
	const cached = (await service.read({ providerIds: [ID(source)], force: false, cachedOnly: true })).entries[0];
	assert.equal(cached.windows[0].percent, 75);
	assert.equal(cached.quotas[0].percent, 75);
	assert.equal(cached.quotas.length, 1);
	assert.ok(cached.diagnostics.length >= 2);
	assert.ok(!files.get("memory/ingest.json").includes("noisy"));
	assert.equal(publish([{ type: "window", percent: 15, note: "Bearer synthetic-secret" }]).ok, false);
	assert.equal((await service.quota({ providerIds: [ID(source)] })).providers[0].windows[0].percent, 75);
	assert.equal(service.ingest({ source, state: "error", windows: legacy, quotas: [] }).ok, true);
	assert.deepEqual((await service.quota({ providerIds: [ID(source)] })).providers[0].windows, []);
	service.dispose();
}

// 次要赠送额度保持 bonus 角色与独立标签，不被折成主余额或耗尽窗口。
{
	const parsed = parseIngestPayload({ source: "unisound", quotas: [
		{ type: "window", period: "5h", label: "5 小时积分", percent: 10, pool: "unisound", poolLabel: "云知声", poolScope: "independent" },
		{ type: "amount", role: "bonus", label: "u2-radimed 赠送", amount: { value: 0, unit: "Token", unitKind: "token" }, pool: "unisound", poolLabel: "云知声" },
	] }, () => 1);
	assert.ok(parsed.record);
	const entry = ingestEntry(parsed.record);
	assert.equal(entry.windows.length, 1);
	assert.equal(entry.extras.find(x => x.kind === "bonus").label, "u2-radimed 赠送");
	assert.equal(entry.extras.find(x => x.kind === "bonus").value, "0 Token");
	assert.equal(entry.extras.some(x => x.kind === "balance"), false);
	const legacy = parseIngestPayload({ source: "legacy", extras: [{ kind: "bonus", label: "赠送", value: "0 Token" }] }, () => 1);
	assert.equal(legacy.record.extras[0].label, "赠送");
}

// 上报与撤回都以磁盘提交为准；容量按 UTF-8 字节计。
{
	let fail = false;
	const { service, files } = harness({ failRename: path => fail && path === "memory/ingest.json" });
	const push = percent => service.ingest({ source: "persisted", windows: [{ percent }] });
	assert.equal(push(10).ok, true);
	fail = true;
	assert.equal(push(90).ok, false);
	assert.equal(service.ingest({ source: "new", windows: [{ percent: 50 }] }).ok, false);
	assert.equal(service.revokeIngest("persisted").ok, false);
	assert.deepEqual(service.listIngest().sources.map(row => row.source), ["persisted"]);
	assert.equal((await service.quota({ providerIds: [ID("persisted")] })).providers[0].windows[0].percent, 10);
	const restarted = harness({ files }).service;
	assert.equal((await restarted.quota({ providerIds: [ID("persisted")] })).providers[0].windows[0].percent, 10);
	restarted.dispose();
	fail = false;
	assert.equal(service.revokeIngest("persisted").removed, true);
	const wide = "一".repeat(200);
	assert.match(service.ingest({ source: "oversized", quotas: Array.from({ length: 16 }, () => ({ type: "window", percent: 3, label: wide, pool: wide, poolLabel: wide, note: wide, blockedBy: [wide, wide, wide] })) }).error, /64 KiB/);
	const extras = Array.from({ length: 40 }, () => ({ value: wide }));
	let count = 0;
	for (; count < 50; count++) {
		const result = service.ingest({ source: `volume-${count}`, extras });
		if (!result.ok) { assert.match(result.error, /1 MiB/); break; }
	}
	assert.ok(count > 0 && count < 50);
	assert.equal(service.listIngest().sources.length, count);
	assert.ok(Buffer.byteLength(files.get("memory/ingest.json"), "utf8") <= 1024 * 1024);
	service.dispose();
}

// ── [2] 推来的数据成为独立卡 ──────────────────────────────────────────────
{
	const { service } = harness();
	const ack = service.ingest({ source: "relay-a", label: "Relay A", windows: [{ kind: "5h", percent: 30 }, { kind: "week", percent: 80 }], extras: [{ kind: "balance", value: "12.30 CNY" }] });
	assert.equal(ack.ok, true);
	assert.equal(ack.providerId, ID("relay-a"));

	const all = await service.quota({ providerIds: [] });
	const card = all.providers.find(row => row.providerId === ID("relay-a"));
	assert.ok(card, "全量查询里出现这张卡");
	assert.equal(card.label, "Relay A");
	assert.equal(card.state, "ok");
	assert.deepEqual(card.windows.map(w => w.kind), ["5h", "week"], "窗口顺序也按短在上");
	assert.equal(card.extras.find(x => x.kind === "balance").value, "12.30 CNY");

	const named = await service.quota({ providerIds: [ID("relay-a")] });
	assert.equal(named.providers.length, 1, "点名单个被动源");
	assert.equal(named.providers[0].providerId, ID("relay-a"));

	// 没推过的源点名：给可读原因，不静默缺席
	const missing = await service.quota({ providerIds: [ID("nobody")] });
	assert.equal(missing.providers[0].state, "error");
	assert.match(missing.providers[0].error, /没有被推送方/);
	service.dispose();
	console.log("PASS 被动源成卡：全量可见、可点名、未推过的给可读原因");
}

// ── [3] 持久化：重启后不重新推送也在 ──────────────────────────────────────
{
	const files = new Map();
	const first = harness({ files });
	first.service.ingest({ source: "relay-b", label: "Relay B", windows: [{ kind: "day", percent: 10 }] });
	first.service.dispose();

	const second = harness({ files });
	const card = (await second.service.quota({ providerIds: [ID("relay-b")] })).providers[0];
	assert.equal(card.state, "ok", "新实例直接读到");
	assert.equal(card.windows[0].percent, 10);
	second.service.dispose();
	const path = "memory/ingest.json";
	const disk = JSON.parse(files.get(path));
	disk.sources["old-broken"] = { ...disk.sources["relay-b"], receivedAt: 9e15 };
	files.set(path, JSON.stringify(disk));
	const repaired = harness({ files }).service;
	const reread = await repaired.quota({ providerIds: [ID("old-broken"), ID("relay-b")] });
	assert.deepEqual(reread.providers.map(row => row.state), ["error", "ok"], "旧坏时间戳不会拖垮同批合法上报");
	repaired.dispose();
	console.log("PASS 持久化：重启后数据仍在");
}

// ── [4] 隐藏开关只影响显示 ────────────────────────────────────────────────
{
	const { service } = harness();
	service.ingest({ source: "relay-c", label: "Relay C", windows: [{ kind: "5h", percent: 5 }] });
	const before = await service.read();
	assert.ok(before.entries.some(row => row.providerId === ID("relay-c")), "默认显示（read 的全量兜底也带被动源）");
	assert.deepEqual(before.settings.ingest.sources.map(item => ({ source: item.source, label: item.label, state: item.state })), [{ source: "relay-c", label: "Relay C", state: "ok" }], "publicSettings.ingest.sources 投影完整源清单");
	assert.equal(typeof before.settings.ingest.sources[0].receivedAt, "number", "receivedAt 为毫秒数");
	assert.equal("ttlMs" in before.settings.ingest.sources[0], false, "缺省字段不写 undefined（lossless JSON）");
	// cachedOnly 首屏读取指定 ingest id 也能直接返回当前卡片、不触发崩溃。
	const cached = await service.refresh({ providerIds: [ID("relay-c")], force: false, cachedOnly: true });
	assert.equal(cached.entries.length, 1);
	assert.equal(cached.entries[0].providerId, ID("relay-c"));
	assert.equal(cached.entries[0].state, "ok");

	const saved = await service.save({ expectedRevision: before.settings.revision, ingest: { hidden: ["relay-c"] } });
	assert.deepEqual(saved.settings.ingest.hidden, ["relay-c"]);

	const after = await service.read();
	assert.ok(!after.entries.some(row => row.providerId === ID("relay-c")), "隐藏后不在全量结果里");
	const named = await service.quota({ providerIds: [ID("relay-c")] });
	assert.equal(named.providers[0].state, "error");
	assert.match(named.providers[0].error, /隐藏/, "点名时说明被隐藏");
	// 数据没被删：取消隐藏立刻回来
	await service.save({ expectedRevision: saved.settings.revision, ingest: { hidden: [] } });
	const back = await service.quota({ providerIds: [ID("relay-c")] });
	assert.equal(back.providers[0].state, "ok", "取消隐藏后数据还在");
	service.dispose();
	console.log("PASS 隐藏开关：只影响显示，数据保留，可随时恢复");
}

// ── [5] 短 TTL 标 stale；保留期独立，后台清理后重启不会复活 ────────────────
{
	let clock = Date.parse("2026-11-20T12:00:00Z");
	const { service } = harness({ now: () => clock });
	service.ingest({ source: "relay-d", windows: [{ kind: "5h", percent: 50 }], ttlMs: 60_000 });
	assert.equal((await service.quota({ providerIds: [ID("relay-d")] })).providers[0].freshness, "fresh");
	clock += 120_000;
	const stale = (await service.quota({ providerIds: [ID("relay-d")] })).providers[0];
	assert.equal(stale.freshness, "stale", "超过 ttl 标 stale");
	assert.equal(stale.state, "ok", "但卡片仍然在、仍然可读");
	assert.equal(stale.windows[0].percent, 50);
	service.dispose();
	console.log("PASS ttl 过期：标 stale 但不隐藏");
}

{
	let clock = Date.parse("2026-11-20T12:00:00Z");
	const timers = new Map();
	const options = { now: () => clock, timers: {
		scheduleTimer(fn, ms) { const handle = {}; timers.set(handle, { fn, at: clock + ms }); return handle; },
		clearTimer(handle) { timers.delete(handle); }
	} };
	const advance = ms => {
		clock += ms;
		for (const [handle, job] of timers) if (job.at <= clock) { timers.delete(handle); job.fn(); }
	};
	const { service, files } = harness(options);
	const payload = source => ({ source, windows: [{ percent: 42 }], ttlMs: 7 * 86400000 });
	try {
		const start = clock;
		assert.equal(service.ingest({ ...payload("expired"), receivedAt: clock - 300_000 }).ok, false);
		assert.equal(service.ingest({ ...payload("relay-expiry"), receivedAt: clock + 60_000 }).receivedAt, start);
		assert.equal(service.listIngest().sources[0].expiresAt, start + 300_000);
		advance(240_000);
		assert.equal(service.ingest(payload("relay-renewed")).ok, true);
		assert.equal(service.ingest(payload("relay-expiry")).ok, true);
		advance(299_999);
		assert.equal(service.listIngest().sources.length, 2);
		advance(1);
		// 不调用 list/read，后台定时器已经写回磁盘。
		assert.deepEqual(JSON.parse(files.get("memory/ingest.json")).sources, {});
		assert.equal((await service.quota()).providers.some(row => row.providerId.startsWith(INGEST_PREFIX)), false);
		assert.equal((await service.quota({ providerIds: [ID("relay-expiry")] })).providers[0].state, "error");
		assert.equal(service.ingest(payload("relay-expiry")).ok, true);
	} finally { service.dispose(); }
	assert.equal(timers.size, 0, "卸载清理定时器");
	clock += 300_000;
	const restarted = harness({ ...options, files }).service;
	try {
		assert.deepEqual(JSON.parse(files.get("memory/ingest.json")).sources, {}, "启动时清理离线期间过期的条目");
		assert.equal(restarted.listIngest().sources.length, 0);
	} finally { restarted.dispose(); }
}

{
	let now = Date.parse("2026-11-20T12:00:00Z"), failRead = true, failWrite = true;
	let contents = JSON.stringify({ version: 1, savedAt: now - 301_000, sources: {
		old: { source: "old", receivedAt: now - 301_000, windows: [{ percent: 25 }] }
	} });
	let timer;
	const store = new IngestStore({ path: "memory/ingest.json", now: () => now,
		scheduleTimer(fn) { timer = fn; return fn; }, clearTimer() { timer = undefined; },
		io: {
			readFileSync() { if (failRead) throw Object.assign(new Error("unavailable"), { code: "EACCES" }); return contents; },
			writeFileSync(_path, value) { if (failWrite) throw new Error("unavailable"); contents = value; }, renameSync() {}
		}
	});
	try {
		assert.equal(store.list().length, 0);
		assert.equal(typeof timer, "function", "临时读取失败仍安排清理重试");
		failRead = false;
		timer();
		assert.equal(typeof timer, "function", "清理写入失败后重试");
		now -= 2_000;
		assert.equal(store.list().length, 0, "已经过期的记录不会因时钟回拨重新出现");
		failWrite = false;
		timer();
		assert.deepEqual(JSON.parse(contents).sources, {});
	} finally { store.dispose(); }
}

// ── [6] 撤回真的删数据 ────────────────────────────────────────────────────
{
	const files = new Map();
	const first = harness({ files });
	first.service.ingest({ source: "relay-e", windows: [{ kind: "5h", percent: 1 }] });
	assert.deepEqual(first.service.listIngest().sources.map(item => item.source), ["relay-e"]);
	const gone = first.service.revokeIngest("relay-e");
	assert.equal(gone.ok, true);
	assert.equal(gone.removed, true);
	assert.equal((await first.service.quota({ providerIds: [ID("relay-e")] })).providers[0].state, "error");
	first.service.dispose();

	const second = harness({ files });
	assert.match((await second.service.quota({ providerIds: [ID("relay-e")] })).providers[0].error, /没有被推送方/, "重启后也没回来");
	second.service.dispose();
	console.log("PASS 撤回：内存与落盘数据一起删掉");
}

// ── [7] 接收开关：只拒收，不隐藏；持久化，逐来源显隐与撤回仍独立 ───────────
{
	const { service, files } = harness();
	const source = "relay-toggle";
	const publish = (target, percent) => target.ingest({ source, windows: [{ kind: "5h", percent }] });
	const settings = async target => (await target.read({ providerIds: [], force: false, cachedOnly: true })).settings;
	try {
		const before = await settings(service);
		assert.equal(before.ingest.accepting, true);
		assert.equal(publish(service, 42).ok, true);
		const paused = await service.save({ expectedRevision: before.revision, ingest: { accepting: false } });
		assert.equal(paused.settings.ingest.accepting, false);
		assert.notEqual(paused.settings.revision, before.revision);
		assert.deepEqual(publish(service, 90), { ok: false, error: "接收其他插件上报已关闭" });
		assert.equal((await service.quota()).providers.find(row => row.providerId === ID(source)).windows[0].percent, 42);
		await service.save({ expectedRevision: paused.settings.revision, ingest: { hidden: [source] } });
	} finally { service.dispose(); }
	const restarted = harness({ files }).service;
	try {
		const before = await settings(restarted);
		assert.equal(before.ingest.accepting, false);
		assert.deepEqual(before.ingest.hidden, [source]);
		assert.equal(publish(restarted, 90).ok, false);
		assert.equal(restarted.revokeIngest(source).removed, true);
		const resumed = await restarted.save({ expectedRevision: before.revision, ingest: { accepting: true } });
		assert.deepEqual(resumed.settings.ingest.hidden, [source]);
		assert.equal(publish(restarted, 15).ok, true);
	} finally { restarted.dispose(); }
	console.log("PASS 接收开关：默认开启、拒收、持久化、逐源显隐与撤回独立");
}

// ── [8] 同进程上报 → 已注册的只读 Agent 工具 ─────────────────────────────
{
	let now = Date.parse("2026-11-20T12:00:00Z");
	const { service } = harness({ now: () => now });
	const tools = [];
	const ctx = {
		get: name => name === "subUsage" ? service : undefined,
		tools: { register: tool => tools.push(tool) },
		inject(names, callback) { if (names.includes("tools")) callback(this); },
		plugin() {},
		logger: { info() {} }
	};
	try {
		apply(ctx);
		const tool = tools.find(tool => tool.name === "subusage_quota");
		assert.ok(tool);
		const reporter = ctx.get("subUsage");
		const source = "dsh-my-relay";
		const receipt = reporter.ingest({ source, label: "My Relay", windows: [{ kind: "5h", percent: 42 }], ttlMs: 1000 });
		assert.deepEqual(receipt, { ok: true, source, providerId: ID(source), receivedAt: now });
		const args = { providers: [receipt.providerId] };
		const report = await tool.execute({}, {});
		const named = await tool.execute(args, {});
		assert.equal(named.providers.length, 1);
		assert.deepEqual(named.providers[0], report.providers.find(row => row.providerId === receipt.providerId));
		assert.match(tool.output.render(args, named)[0].text, /58% 剩余/);
		// 路由绑定到上报源后，Go 面板经 panelEntry 取回同一份推送快照（被动源没有上游可拉）。
		const panel = await reporter.panelEntry(receipt.providerId, "relay-route", reporter.load(), false);
		assert.equal(panel.providerId, receipt.providerId, "panelEntry 认得 ingest 目标");
		assert.equal(panel.windows[0].percent, 42, "面板取回推送快照");

		now += 1001;
		const stale = (await tool.execute({ ...args, refresh: true }, {})).providers[0];
		assert.equal(stale.freshness, "stale");
		assert.equal(stale.windows[0].percent, 42);
		assert.equal(reporter.ingest({ source, windows: [{ kind: "5h", percent: 25 }] }).ok, true);
		assert.equal((await tool.execute(args, {})).providers[0].windows[0].percent, 25);

		assert.deepEqual(reporter.revokeIngest(source), { ok: true, removed: true });
		assert.equal((await tool.execute(args, {})).providers[0].state, "error");
		assert.ok(!(await tool.execute({}, {})).providers.some(row => row.providerId === receipt.providerId));
		console.log("PASS Agent 工具：全量、点名、强刷、覆盖与撤回");
	} finally {
		service.dispose();
	}
}
