#!/usr/bin/env node
// peer 范围必须覆盖 0.2.x 每个 minor 的预发布 Core：0.8.1~0.10.7 的
// 0.2.1-alpha.x、以及 0.24.2 之后本机遇到的 0.2.2-rc.1、0.2.3-alpha.3，都因缺对应
// 下界比较符被 plain node-semver 静默排除。0.3.x 自 1.1.12 起整支放行
// （>=0.3.0-0 <0.4.0-0），不再逐个精确 pin rc——精确 pin 让每次 Core rc 更新都使
// 插件失效（rc.3 实测被拒）。DSH 启动器（dsh-app-boot evaluatePluginCompatibility）
// 用 includePrerelease:true 判定，窗口内任意补丁的预发布也放行；逐元组下界继续
// 保住 plain semver 消费方。这里只做纯文本核对，不引入 semver 依赖（工作区与 CI
// 都没有该包），真正的 semver 实测记录在 development.md。
// 0.4.x 自 1.1.14 起同样整支放行（>=0.4.0-0 <0.5.0-0）：0.4.0-alpha.1 公开导出与
// 真实 Host 组件回归均通过后才放开，0.3 窗口保留，两个分支同时兼容。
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

// 每个已出现的 0.2.x minor 都要有自己的带预发布标签的下界比较符。
// Core 升 0.2.4 / 0.3.x 时按 development.md 的规则补分支，并同步这里的清单。
const expectedLowerBounds = [">=0.2.0-rc.1", ">=0.2.1-0", ">=0.2.2-0", ">=0.2.3-0", ">=0.3.0-0", ">=0.4.0-0"];
for (const [name, range] of peers) {
	for (const bound of expectedLowerBounds) {
		if (!range.includes(bound)) fail(`${name} 的 peer 范围缺少 ${bound} 分支（会排除对应的预发布 Core）`);
	}
	if (!range.includes("<0.3.0-0")) fail(`${name} 的 peer 范围缺少 <0.3.0-0 上界`);
	if (!range.includes("<0.4.0-0")) fail(`${name} 的 peer 范围缺少 <0.4.0-0 上界（0.3 整支窗口）`);
	if (!range.includes(">=0.4.0-0 <0.5.0-0")) fail(`${name} 的 peer 范围缺少 >=0.4.0-0 <0.5.0-0（0.4 整支窗口）`);
	if (/0\.4\.0-(?:alpha|rc)\.\d+(?!\d)/.test(range.replace(/>=0\.4\.0-0/g, ""))) fail(`${name} 仍用 0.4.0 精确预发布 pin（应整支放行）`);
	if (/0\.3\.0-(?:alpha|rc)\.\d+(?!\d)/.test(range.replace(/>=0\.3\.0-0/g, ""))) fail(`${name} 仍用 0.3.0 精确预发布 pin（每次 Core rc 更新都会失效，应整支放行）`);
	if (/>=0\.2\.1-0 <0\.3\.0-0/.test(range)) fail(`${name} 仍用 >=0.2.1-0 <0.3.0-0 单分支覆盖到 0.3（会排除 0.2.2-* 预发布）`);
}
if (!process.exitCode) ok(`核心包 peer 范围均覆盖 ${expectedLowerBounds.join(" / ")} 下界`);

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
