const { test, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bot-servers-"));
process.env.CONFIG_PATH = path.join(dir, "config.json");
process.env.BOT_OWNER_ID = "100000000000000001";
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const { client } = require("../../index");
const OWNER = process.env.BOT_OWNER_ID, OTHER = "100000000000000002", BOT = "100000000000000003", GUILD = "100000000000000004";

test("servers dispatch works in DM and never exposes the panel to non-owners or the server", async (t) => {
  client.user = { id: BOT };
  const guild = { id: GUILD, name: "Private server", leave: async () => {} };
  client.guilds.cache.set(GUILD, guild);
  t.after(() => client.guilds.cache.delete(GUILD));
  const dispatch = client.listeners("messageCreate")[0], dms = [], replies = [];
  const author = (id) => ({ id, bot: false, send: async (p) => dms.push(p) });
  const make = (id, group) => ({ content: ",servers", guild: group, author: author(id),
    channel: { id: GUILD }, reply: async (p) => replies.push(p) });
  await dispatch(make(OTHER, null));
  await dispatch(make(OTHER, guild));
  assert.equal(dms.length, 0);
  assert.equal(replies.length, 0);
  await dispatch(make(OWNER, guild));
  assert.equal(dms.length, 1);
  assert.equal(replies.length, 0);
  assert.match(dms[0].content, /Server management/);
  await dispatch(make(OWNER, null));
  assert.equal(replies.length, 1);
  assert.match(replies[0].content, /Server management/);
});
