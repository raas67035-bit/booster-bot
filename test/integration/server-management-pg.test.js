const { test } = require("node:test");
const assert = require("node:assert/strict");
const { Client } = require("pg");
const { Collection } = require("discord.js");
const { openPostgres } = require("../../src/storage/postgres-store");
const { createServerManager } = require("../../src/features/servers/servers");

test("server blacklist survives PostgreSQL restart", { skip: !process.env.TEST_DATABASE_URL }, async (t) => {
  const base = process.env.TEST_DATABASE_URL, admin = new Client({ connectionString: base });
  await admin.connect();
  const schema = "server_panel_" + process.pid;
  await admin.query("CREATE SCHEMA " + schema);
  const url = new URL(base);
  url.searchParams.set("options", "-c search_path=" + schema);
  let store;
  t.after(async () => { await store?.close(); await admin.query("DROP SCHEMA " + schema + " CASCADE"); await admin.end(); });
  store = await openPostgres(url.href, () => ({ guilds: {}, afk: {} }));
  const owner = "100000000000000001", bot = "100000000000000002", id = "100000000000000003";
  let left = 0;
  const client = { user: { id: bot }, guilds: { cache: new Collection([[id, { id, name: "Test", leave: async () => { left++; } }]]) } };
  const make = () => createServerManager({ client, isOwner: (candidate) => candidate === owner, resolveOwner: async () => {},
    getDb: () => store.data, save: () => {}, durable: () => store.write(store.data) });
  const event = { customId: `servers:block:${owner}:joined:0:${id}`, user: { id: owner }, message: { author: { id: bot } },
    deferUpdate: async () => {}, editReply: async () => {} };
  await make().onInteraction(event);
  assert.equal(left, 1);
  await store.close();
  store = await openPostgres(url.href, () => assert.fail("must load existing data"));
  const restored = make();
  assert.equal(restored.isBlacklisted(id), true);
  await restored.leaveIfBlacklisted({ id, leave: async () => { left++; } });
  assert.equal(left, 2);
});
