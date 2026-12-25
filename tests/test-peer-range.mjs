#!/usr/bin/env node
// DSH app-boot 对宿主版本使用 includePrerelease:true；只声明最低版本。
// 已知纯 npm semver 的预发布元组保留无上界的 OR 分支；独立 Cordis ABI 不变。
// 此测试守住清单形状，真实宿主回归在 scripts/check-real-host.sh。
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const peers = Object.entries(pkg.peerDependencies || {})
	.filter(([name]) => name === "@deepseek-ai/dsh" || name.startsWith("@deepseek-ai/dsh-"));
const fail = (msg) => {
	console.error(`FAIL ${msg}`);
	process.exitCode = 1;
};
const ok = (msg) => console.log(`PASS ${msg}`);

if (!pkg.peerDependencies?.["@deepseek-ai/cordis"]?.includes(">=4.2.0-0")) fail("Cordis peer 范围缺少 4.2.x");
// DSH 0.4.0-alpha.1 依赖 Cordis ~4.2.2-alpha.3；plain semver 需要同元组的带预发布下界才放行。
if (!pkg.peerDependencies?.["@deepseek-ai/cordis"]?.includes(">=4.2.2-0")) fail("Cordis peer 范围缺少 >=4.2.2-0 分支（会排除 DSH 0.4 依赖的 4.2.2 预发布）");
if (peers.length === 0) fail("peerDependencies 缺少 @deepseek-ai/* 核心包");

const minimum = ">=0.2.0-rc.1";
if (pkg.engines?.dsh !== minimum) fail(`engines.dsh 必须只声明最低要求 ${minimum}`);
const expectedLowerBounds = [minimum, ">=0.2.1-0", ">=0.2.2-0", ">=0.2.3-0", ">=0.3.0-0", ">=0.4.0-0"];
for (const [name, range] of peers) {
	const branches = range.split("||").map(value => value.trim());
	if (branches.some(value => !/^>=\d+\.\d+\.\d+(?:-[\w.]+)?$/.test(value))) {
		fail(`${name} 的 peer 应仅含开放的下界（没有上界或精确 pin）`);
	}
	for (const bound of expectedLowerBounds) {
		if (!branches.includes(bound)) fail(`${name} 的 peer 范围缺少已知预发布元组下界 ${bound}`);
	}
}
if (!process.exitCode) ok("核心包仅设下界；宿主范围开放且保留已知普通 semver 预发布兼容");

// 所有核心包的范围必须一致，避免只改其中一个。
const ranges = new Set(peers.map(([, range]) => range));
if (ranges.size !== 1) fail(`核心包 peer 范围不一致：${[...ranges].join(" | ")}`);
else ok("核心包 peer 范围一致");

// 兼容声明按实机运行证据取值：0.2.2-rc.1 本机 Desktop Core 日常运行正常
// （药丸 / 设置页 / 工具查询 + 全量回归 + 核心包公开导出静态核对），故标 compatible；
// 与上游 0.24.3 的 unknown 有意不同——上游当时只有静态核对。将来换 Core 版本时按同样口径取证。
const releases = pkg.dsh?.compatibility?.dshReleases || {};
if (releases["0.2.2-rc.1"] !== "compatible") {
	fail(`dshReleases["0.2.2-rc.1"] 应为 compatible（本机实机运行证据），实际 ${releases["0.2.2-rc.1"]}`);
} else ok('dshReleases["0.2.2-rc.1"] = compatible（本机实机运行 + 静态核对）');
for (const [version, state] of Object.entries(releases)) {
	if (!["compatible", "unknown"].includes(state)) fail(`dshReleases["${version}"] 取值只能是 compatible / unknown，实际 ${state}`);
}

// client.inject 是信息性名单，不应保留新 Core 安装树里已不存在的基座包名。
const inject = pkg.dsh?.client?.inject || [];
if (inject.includes("@deepseek-ai/dsh-client-ui-slots")) {
	fail("dsh.client.inject 仍含已失效的 @deepseek-ai/dsh-client-ui-slots");
} else ok("dsh.client.inject 无失效包名");

if (!process.exitCode) console.log("\npeer 范围与兼容声明核对全部通过 ✅");
