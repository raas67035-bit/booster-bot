const { test } = require("node:test");
const assert = require("node:assert/strict");
const { Collection } = require("discord.js");
const { createServerManager } = require("../../src/features/servers/servers");

const OWNER = "100000000000000001", OTHER = "100000000000000002", BOT = "100000000000000003";
const guildId = (n) => String(200000000000000000n + BigInt(n));

function fixture(count = 2) {
  const state = { guilds: {}, afk: {} }, actions = [], guilds = new Collection();
  for (let n = 0; n < count; n++) {
    const id = guildId(n);
    guilds.set(id, { id, name: `Server ${String(n).padStart(2, "0")}`, leave: async () => { actions.push(`leave:${id}`); guilds.delete(id); } });
  }
  const client = { user: { id: BOT }, guilds: { cache: guilds } };
  const manager = createServerManager({ client, isOwner: (id) => id === OWNER, resolveOwner: async () => {},
    getDb: () => state, save: () => actions.push("save"), durable: async () => actions.push("durable") });
  const interaction = (customId, options = {}) => {
    const result = { updates: [], replies: [], deferred: 0 };
    result.value = { customId, user: { id: OWNER }, message: { author: { id: BOT } },
      update: async (payload) => result.updates.push(payload), reply: async (payload) => result.replies.push(payload),
      deferUpdate: async () => { result.deferred++; }, editReply: async (payload) => result.updates.push(payload), ...options };
    return result;
  };
  return { state, actions, guilds, client, manager, interaction };
}

test("server panel is private and paginates more than 25 guilds", async () => {
  const f = fixture(30), sent = [], replies = [];
  await f.manager.open({ author: { id: OTHER, send: async (p) => sent.push(p) }, guild: {}, reply: async (p) => replies.push(p) });
  assert.equal(sent.length, 0);
  await f.manager.open({ author: { id: OWNER, send: async (p) => sent.push(p) }, guild: {}, reply: async (p) => replies.push(p) });
  assert.equal(sent.length, 1);
  assert.equal(replies.length, 0);
  assert.equal(sent[0].components[0].toJSON().components[0].options.length, 25);
  const next = f.interaction(`servers:next:${OWNER}:joined:0`);
  await f.manager.onInteraction(next.value);
  assert.equal(next.updates[0].components[0].toJSON().components[0].options.length, 5);
  const direct = [];
  await f.manager.open({ author: { id: OWNER }, guild: null, reply: async (p) => direct.push(p) });
  assert.equal(direct.length, 1);
});

test("every server action checks owner identity, DM context and panel author", async () => {
  const f = fixture(), target = guildId(0), custom = `servers:block:${OWNER}:joined:0:${target}`;
  for (const opts of [{ user: { id: OTHER } }, { guildId: guildId(9) }, { message: { author: { id: OTHER } } }]) {
    const event = f.interaction(custom, opts);
    await f.manager.onInteraction(event.value);
    assert.equal(event.deferred, 0);
    assert.equal(f.actions.length, 0);
    assert.equal(f.manager.isBlacklisted(target), false);
  }
});

test("selecting a server exposes the leave action for that server", async () => {
  const f = fixture(), target = guildId(1);
  const select = f.interaction(`servers:select:${OWNER}:joined:0`, { values: [target] });
  await f.manager.onInteraction(select.value);
  const controls = select.updates[0].components[2].toJSON().components;
  const leaveId = controls.find((control) => control.label === "Leave server").custom_id;
  const action = f.interaction(leaveId);
  await f.manager.onInteraction(action.value);
  assert.deepEqual(f.actions, [`leave:${target}`]);
  assert.match(action.updates[0].content, /Left/);
  assert.equal(f.manager.isBlacklisted(target), false);
});

test("blacklist is persisted before leaving, blocks rejoining, and can be removed", async () => {
  const f = fixture(), target = guildId(0);
  const block = f.interaction(`servers:block:${OWNER}:joined:0:${target}`);
  await f.manager.onInteraction(block.value);
  assert.deepEqual(f.actions, ["save", "durable", `leave:${target}`]);
  assert.deepEqual(f.state.serverBlacklist, [target]);
  assert.match(block.updates[0].content, /Blacklisted and left/);
  let left = 0;
  assert.equal(await f.manager.leaveIfBlacklisted({ id: target, leave: async () => { left++; } }), true);
  assert.equal(left, 1);
  const unblock = f.interaction(`servers:unblock:${OWNER}:blocked:0:${target}`);
  await f.manager.onInteraction(unblock.value);
  assert.equal(f.manager.isBlacklisted(target), false);
  assert.equal(await f.manager.leaveIfBlacklisted({ id: target, leave: async () => { left++; } }), false);
  assert.equal(left, 1);
});

test("storage failure does not leave a server and concurrent rejoin checks share a leave request", async () => {
  const f = fixture(), target = guildId(0), state = { guilds: {}, afk: {} };
  const broken = createServerManager({ client: f.client, isOwner: (id) => id === OWNER, resolveOwner: async () => {},
    getDb: () => state, save: () => {}, durable: async () => { throw new Error("disk error"); } });
  const event = f.interaction(`servers:block:${OWNER}:joined:0:${target}`);
  await broken.onInteraction(event.value);
  assert.equal(f.guilds.has(target), true);
  assert.equal(broken.isBlacklisted(target), false);
  assert.match(event.updates[0].content, /Could not confirm/);
  f.state.serverBlacklist = [target];
  let count = 0, finish;
  const wait = new Promise((resolve) => { finish = resolve; });
  const guild = { id: target, leave: async () => { count++; await wait; } };
  const first = f.manager.leaveIfBlacklisted(guild), second = f.manager.leaveIfBlacklisted(guild);
  await Promise.resolve();
  assert.equal(count, 1);
  finish();
  await Promise.all([first, second]);
  assert.equal(count, 1);
});
