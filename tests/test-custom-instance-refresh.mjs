// Regression: custom connection IDs must survive the Typert query codec and a
// second parse inside SubUsageService.refresh/read.
import assert from "node:assert/strict";
import { loadHostModule } from "./helpers.mjs";

const { SubUsageService, subUsageRemote } = await loadHostModule();
const refreshDescriptor = subUsageRemote.descriptors.find(d => d.method === "refresh");
const parseQuery = refreshDescriptor.parameters[0].codec.schema.parse;

// Built-in provider IDs stay in providerIds and remain valid when re-parsed.
const builtinParsed = parseQuery({ providerIds: ["deepseek-account"], force: false });
assert.deepEqual(builtinParsed.providerIds, ["deepseek-account"]);
assert.deepEqual(parseQuery(builtinParsed).providerIds, ["deepseek-account"]);

// The gateway parses first, moving custom instance IDs to `unknown`; the
// service then parses the already-decoded query again.
const firstParse = parseQuery({ providerIds: ["custom-relay"], force: false });
assert.deepEqual(firstParse.providerIds, []);
assert.deepEqual(firstParse.unknown, ["custom-relay"]);
const secondParse = parseQuery(firstParse);
assert.deepEqual(secondParse.unknown, ["custom-relay"], "custom ID survives a second parse");

const files = new Map();
const io = {
	readFileSync(path) {
		if (!files.has(path)) {
			const error = new Error("missing");
			error.code = "ENOENT";
			throw error;
		}
		return files.get(path);
	},
	mkdirSync() {},
	writeFileSync(path, value) { files.set(path, value); },
	chmodSync() {},
	renameSync(from, to) { files.set(to, files.get(from)); files.delete(from); }
};
const requests = [];
const service = new SubUsageService(
	{ get() { return undefined; }, llm: { listProviders: () => [] }, effect() {} },
	{
		io,
		configPath: "memory/config.json",
		fetch: async (url, init) => {
			requests.push({ url, auth: init?.headers?.Authorization ?? "" });
			return {
				ok: true,
				status: 200,
				url,
				headers: { get: () => null },
				text: async () => JSON.stringify({ used: 3, limit: 12 })
			};
		}
	}
);

await service.save({
	instance: {
		id: "custom-relay",
		adapterId: "custom-http",
		label: "Custom Relay",
		baseUrl: "https://relay.example.com",
		usagePath: "/v1/usage",
		authKind: "none",
		mapping: {
			usedPointer: "/used",
			limitPointer: "/limit",
			unit: "requests",
			windowPeriod: "month"
		}
	}
});

const refreshed = await service.refresh(secondParse);
const refreshEntry = refreshed.entries.find(entry => entry.providerId === "custom-relay");
assert.ok(refreshEntry, "refresh() returns the custom instance entry after codec pre-parse");
assert.equal(refreshEntry.state, "ok");
assert.equal(refreshEntry.windows[0].percent, 25);
assert.equal(requests.length, 1);
assert.equal(requests[0].url, "https://relay.example.com/v1/usage");

const readParsed = parseQuery({ providerIds: ["custom-relay"], force: true });
const readResult = await service.read(readParsed);
const readEntry = readResult.entries.find(entry => entry.providerId === "custom-relay");
assert.ok(readEntry, "read() returns the custom instance entry after codec pre-parse");
assert.equal(readEntry.state, "ok");
assert.equal(readEntry.windows[0].percent, 25);
console.log("custom-instance refresh/read codec regression passed");
