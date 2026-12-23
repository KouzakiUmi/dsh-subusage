// 在 scripts/check-real-host.mjs 创建的临时安装树运行；不使用任何真实账户。
import assert from "node:assert/strict";
import { Context } from "@deepseek-ai/cordis";
import { TypertRegistry } from "@deepseek-ai/dsh-typert-registry";
import { TypertGatewayService } from "@deepseek-ai/dsh-api-gateway";
import ToolsService from "@deepseek-ai/dsh-tools";
const { default: plugin } = await import(process.argv[2] ?? "./lib/index.js");

let fetchCount = 0;
globalThis.fetch = async () => {
  fetchCount++;
  throw new Error("network disabled in real-host test");
};
const root = new Context();
// Only the unrelated base services are fixtures; service registration, lookup,
// descriptor registration, Gateway dispatch and tool registry are real packages.
root.provide("llm", { listProviders: () => [] });
root.provide("remoteAccess", { decide() { throw new Error("only local owner in test"); } });
root.provide("systemPrompt", { tools: () => () => {} });
root.provide("settings", {});
await root.plugin(TypertRegistry);
await root.plugin(TypertGatewayService, {});
await root.plugin(ToolsService);

const peer = { ctx: root, signal: new AbortController().signal, principal: { kind: "owner" }, interactions: "answer" };
const invoke = (method, args = {}) => root.get("typertGateway").invoke({ namespace: "subUsage", method, args, peer });
const tool = () => root.get("tools").registrations ? root.get("tools").registrations.get("subusage_quota") : root.get("tools").get("subusage_quota");
const query = { providerIds: ["deepseek-account"], force: false, cachedOnly: true };
for (let run = 0; run < 2; run++) {
  const fiber = root.plugin(plugin);
  await fiber;
  // Class child activation is asynchronous. Wait for it, not a magic delay.
  for (let i = 0; i < 100 && !root.get("subUsage"); i++) await new Promise(resolve => setTimeout(resolve, 10));
  const service = root.get("subUsage");
  assert.equal(typeof service?.quota, "function", "subUsage child fiber must activate");
  const catalog = await invoke("getCatalog");
  assert.ok(Array.isArray(catalog.recipes) && catalog.recipes.length > 0);
  for (const method of ["read", "refresh"]) {
    const result = await invoke(method, { request: query });
    assert.ok(result.entries.some(entry => entry.providerId === "deepseek-account"), method);
  }
  const result = await tool().execute({ providers: ["deepseek-account"] }, {});
  assert.ok(result.providers.some(entry => entry.providerId === "deepseek-account"));
  assert.equal(fetchCount, 0, "no provider requests");
  await fiber.dispose();
  assert.equal(root.get("subUsage"), undefined, "service withdrawn on dispose");
  assert.equal(root.get("typert").local.get("subUsage/getCatalog"), undefined, "descriptor withdrawn");
  assert.equal(tool(), undefined, "tool withdrawn");
}
assert.equal(fetchCount, 0);
const errors = root.logger.buffer.filter(row => row.type === "error");
assert.equal(errors.length, 0, errors.map(row => row.args.map(arg => arg?.stack ?? String(arg)).join(" ")).join("\n"));
console.log("PASS real Cordis + Typert: catalog / read / refresh / tool / unload + reload; zero provider fetches");
