// 在 scripts/check-real-host.mjs 创建的临时安装树运行；不使用任何真实账户。
import assert from "node:assert/strict";
import { Context } from "@deepseek-ai/cordis";
import { TypertRegistry } from "@deepseek-ai/dsh-typert-registry";
import { TypertGatewayService } from "@deepseek-ai/dsh-api-gateway";
import ToolsService from "@deepseek-ai/dsh-tools";
const { default: plugin } = await import(process.argv[2] ?? "./lib/index.js");

let fetchCount = 0;
let customFetchCount = 0;
let customFetchEnabled = false;
globalThis.fetch = async (url) => {
  if (customFetchEnabled && url === "https://relay.example.com/v1/usage") {
    customFetchCount++;
    return { ok: true, status: 200, url, headers: { get: () => null }, text: async () => JSON.stringify({ used: 3, limit: 12 }) };
  }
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
  const instance = { id: "gateway-fixture", label: "Gateway", adapterId: "sub2api", baseUrl: "https://example.invalid" };
  await invoke("save", { settings: { instance } });
  for (const method of ["read", "refresh"]) {
    const custom = await invoke(method, { request: { ...query, providerIds: [instance.id] } });
    assert.deepEqual(custom.entries.map(e => e.providerId), [instance.id], method);
    assert.equal(custom.entries[0].state, "loading");
    const result = await invoke(method, { request: query });
    assert.ok(result.entries.some(entry => entry.providerId === "deepseek-account"), method);
  }
  const result = await tool().execute({ providers: ["deepseek-account"] }, {});
  assert.ok(result.providers.some(entry => entry.providerId === "deepseek-account"));
  assert.equal(fetchCount, 0, "no provider requests");
  // A synthetic custom HTTP entry uses the real Typert codec and gateway. No
  // actual network; only the literal fake endpoint is permitted by the stub.
  if (run === 0) {
    customFetchEnabled = true;
    await service.save({ instance: {
      id: "custom-relay", adapterId: "custom-http", label: "Custom Relay",
      baseUrl: "https://relay.example.com", usagePath: "/v1/usage",
      authKind: "none", mapping: { usedPointer: "/used", limitPointer: "/limit", unit: "requests", windowPeriod: "month" }
    }});
    const customQuery = { providerIds: ["custom-relay"], force: false, cachedOnly: true };
    const entry = result => result.entries.find(row => row.providerId === "custom-relay");
    const pending = entry(await invoke("read", { request: customQuery }));
    assert.equal(pending?.state, "loading", "cold cached-only custom read");
    assert.equal(customFetchCount, 0, "cold cached-only read must never fetch");
    const refreshed = entry(await invoke("refresh", { request: { ...customQuery, force: true, cachedOnly: false } }));
    assert.equal(refreshed?.state, "ok", "custom refresh through Typert gateway");
    assert.equal(refreshed.windows[0].percent, 25);
    assert.equal(customFetchCount, 1);
    const cached = entry(await invoke("read", { request: customQuery }));
    assert.equal(cached?.state, "ok", "warm cached-only read must keep the custom ID");
    assert.equal(cached.windows[0].percent, 25);
    assert.equal(customFetchCount, 1, "cached-only read must not make another fetch");
    const again = entry(await invoke("refresh", { request: { ...customQuery, force: true, cachedOnly: false } }));
    assert.equal(again?.state, "ok");
    assert.equal(again.windows[0].percent, 25);
    assert.equal(customFetchCount, 2, "explicit force refresh is not suppressed");
    customFetchEnabled = false;
  }
  await fiber.dispose();
  assert.equal(root.get("subUsage"), undefined, "service withdrawn on dispose");
  assert.equal(root.get("typert").local.get("subUsage/getCatalog"), undefined, "descriptor withdrawn");
  assert.equal(tool(), undefined, "tool withdrawn");
}
assert.equal(fetchCount, 0);
const errors = root.logger.buffer.filter(row => row.type === "error");
assert.equal(errors.length, 0, errors.map(row => row.args.map(arg => arg?.stack ?? String(arg)).join(" ")).join("\n"));
console.log("PASS real Cordis + Typert: catalog / built-in read / custom refresh / cached-only read / tool / unload + reload; two fake custom fetches, zero real provider requests");
