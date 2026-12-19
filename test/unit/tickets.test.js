const { test } = require("node:test");
const assert = require("node:assert/strict");
const { Collection, ChannelType, PermissionFlagsBits: P } = require("discord.js");
const { createTickets } = require("../../src/features/tickets/tickets");

function fixture() {
  const ids = { guild: "100000000000000001", bot: "100000000000000002", category: "100000000000000003",
    staff: "100000000000000004", panel: "100000000000000005", archive: "100000000000000010", user: "100000000000000006", mod: "100000000000000007" };
  const channels = new Collection(), roles = new Collection([[ids.staff, { id: ids.staff }]]);
  channels.set(ids.category, { id: ids.category, type: ChannelType.GuildCategory });
  let created = [], sent = [], persisted = 0, failWrites = false, time = 1000;
  const panel = { id: ids.panel, type: ChannelType.GuildText,
    send: async (payload) => { sent.push(payload); return { id: "panel-message", delete: async () => {} }; } };
  channels.set(panel.id, panel);
  const archive = { id: ids.archive, type: ChannelType.GuildText,
    permissionsFor: (who) => ({ has: () => who.id !== ids.guild }),
    send: async () => ({ id: "100000000000000011" }),
    messages: { fetch: async () => ({ id: "100000000000000011" }) } };
  channels.set(ids.archive, archive);
  const guild = { id: ids.guild, name: "Test", roles: { cache: roles, everyone: { id: ids.guild } }, channels: {
    cache: channels, fetch: async (id) => channels.get(id) || null,
    create: async (options) => {
      created.push(options);
      const channel = { id: "ticket-channel", type: ChannelType.GuildText, sent: [], permissionsFor: () => ({ has: () => true }),
        messages: { fetch: async () => new Collection() }, permissionOverwrites: { edit: async (...args) => { channel.overwrite = args; } },
        send: async (payload) => { channel.sent.push(payload); }, delete: async () => channels.delete(channel.id) };
      channels.set(channel.id, channel);
      return channel;
    },
  } };
  const db = {};
  const makeManager = () => createTickets({ client: { user: { id: ids.bot }, users: { fetch: async () => ({ send: async () => {} }) } }, getGuild: () => db, now: () => time,
    save: () => {}, durable: async () => { if (failWrites) throw new Error("storage offline"); persisted++; } });
  const manager = makeManager();
  const cfg = manager.config(ids.guild); cfg.archiveChannelId = ids.archive;
  cfg.categoryId = ids.category; cfg.staffRoleId = ids.staff;
  function interaction(action, user = ids.user, ticketChannel = false) {
    const result = { replies: [] };
    Object.assign(result, {
      customId: "ticket:" + action, isButton: () => true, guild, user: { id: user },
      channelId: ticketChannel ? "ticket-channel" : ids.panel,
      channel: ticketChannel ? channels.get("ticket-channel") : panel,
      message: { id: "panel-message", author: { id: ids.bot } },
      member: { roles: { cache: new Collection(user === ids.mod ? [[ids.staff, {}]] : []) } },
      memberPermissions: { has: () => false },
      reply: async (payload) => result.replies.push(payload),
      deferReply: async () => {}, editReply: async (payload) => result.replies.push(payload),
    });
    return result;
  }
  return { ids, guild, panel, manager, cfg, interaction, created, sent, channels, get persisted() { return persisted; },
    failWrites: (value) => { failWrites = value; }, makeManager, advance: (ms) => { time += ms; } };
}

test("staff activity does not prevent automatic closure after 20 minutes; reopening has no timer", async () => {
  const f = fixture(); await f.manager.publish(f.guild, f.panel);
  await f.manager.run(f.interaction("open"));
  const channel = f.channels.get("ticket-channel");
  f.manager.onMessage({ guild: f.guild, channelId: channel.id, author: { id: f.ids.mod } });
  f.advance(20 * 60 * 1000 - 1);
  await f.manager.expireUnanswered(f.guild);
  assert.equal(f.cfg.channels[channel.id].status, "open");
  f.advance(1);
  await f.manager.expireUnanswered(f.guild);
  assert.equal(f.cfg.channels[channel.id].status, "closed");
  assert.deepEqual(channel.overwrite, [f.ids.user, { SendMessages: false }]);
  assert.match(channel.sent.at(-1).content, /closed automatically/);
  await f.manager.run(f.interaction("reopen", f.ids.mod, true));
  f.advance(40 * 60 * 1000);
  await f.manager.expireUnanswered(f.guild);
  assert.equal(f.cfg.channels[channel.id].status, "open");
});

test("the first creator message permanently cancels the initial timeout", async () => {
  const f = fixture(); await f.manager.publish(f.guild, f.panel);
  await f.manager.run(f.interaction("open"));
  f.advance(19 * 60 * 1000);
  f.manager.onMessage({ guild: f.guild, channelId: "ticket-channel", author: { id: f.ids.user } });
  f.advance(48 * 60 * 60 * 1000);
  const restarted = f.makeManager();
  await restarted.expireUnanswered(f.guild);
  assert.equal(f.cfg.channels["ticket-channel"].status, "open");
});

test("the expiry sweep defers on history errors and recovers a message sent during downtime", async () => {
  const f = fixture(); await f.manager.publish(f.guild, f.panel);
  await f.manager.run(f.interaction("open"));
  const channel = f.channels.get("ticket-channel");
  channel.messages.fetch = async () => { throw new Error("unavailable"); };
  f.advance(20 * 60 * 1000);
  const restarted = f.makeManager();
  await restarted.expireUnanswered(f.guild);
  assert.equal(f.cfg.channels[channel.id].status, "open");
  channel.messages.fetch = async () => new Collection([["message", { author: { id: f.ids.user } }]]);
  await restarted.expireUnanswered(f.guild);
  assert.equal(channel.overwrite, undefined);
  assert.equal(f.cfg.channels[channel.id].firstMessageDueAt, undefined);
});

test("panel requires private category and staff and makes older panels inactive", async () => {
  const f = fixture();
  f.cfg.staffRoleId = f.ids.guild;
  await assert.rejects(f.manager.publish(f.guild, f.panel), /staff role/);
  f.cfg.staffRoleId = f.ids.staff;
  await f.manager.publish(f.guild, f.panel);
  assert.equal(f.cfg.panelMessageId, "panel-message");
  const old = f.interaction("open"); old.message.id = "old";
  await f.manager.run(old);
  assert.match(old.replies[0].content, /no longer active/);
  assert.equal(f.created.length, 0);
});

test("opens one private ticket and prevents duplicate requests", async () => {
  const f = fixture(); await f.manager.publish(f.guild, f.panel);
  const i = f.interaction("open");
  await Promise.all([f.manager.run(i), f.manager.run(f.interaction("open"))]);
  assert.equal(f.created.length, 1);
  const options = f.created[0];
  assert.equal(options.parent, f.ids.category);
  assert.ok(options.permissionOverwrites.find((o) => o.id === f.ids.guild).deny.includes(P.ViewChannel));
  assert.ok(options.permissionOverwrites.find((o) => o.id === f.ids.user).allow.includes(P.ViewChannel));
  assert.ok(options.permissionOverwrites.find((o) => o.id === f.ids.staff).allow.includes(P.ViewChannel));
  const again = f.interaction("open"); await f.manager.run(again);
  assert.match(again.replies[0].content, /already have an open ticket/);
  assert.equal(f.created.length, 1);
});

test("only staff may claim and reopen; owner may close; deletion requires confirmation", async () => {
  const f = fixture(); await f.manager.publish(f.guild, f.panel);
  await f.manager.run(f.interaction("open"));
  const other = f.interaction("claim", "100000000000000099", true); await f.manager.run(other);
  assert.match(other.replies[0].content, /Only ticket staff/);
  const claim = f.interaction("claim", f.ids.mod, true); await f.manager.run(claim);
  assert.equal(f.cfg.channels["ticket-channel"].claimedBy, f.ids.mod);
  await f.manager.run(f.interaction("confirmclose", f.ids.user, true));
  assert.equal(f.cfg.channels["ticket-channel"].status, "closed");
  assert.deepEqual(f.channels.get("ticket-channel").overwrite, [f.ids.user, { SendMessages: false }]);
  const denied = f.interaction("reopen", f.ids.user, true); await f.manager.run(denied);
  assert.match(denied.replies[0].content, /Only ticket staff/);
  await f.manager.run(f.interaction("reopen", f.ids.mod, true));
  assert.equal(f.cfg.channels["ticket-channel"].status, "open");
  await f.manager.run(f.interaction("confirmclose", f.ids.user, true));
  const prompt = f.interaction("delete", f.ids.mod, true); await f.manager.run(prompt);
  assert.ok(f.channels.has("ticket-channel"));
  assert.equal(prompt.replies[0].components[0].toJSON().components[0].custom_id, "ticket:confirmdelete");
  await f.manager.run(f.interaction("confirmdelete", f.ids.mod, true));
  assert.equal(f.channels.has("ticket-channel"), false);
  assert.equal(f.cfg.channels["ticket-channel"].status, "deleted");
});

test("a change to the configured staff role affects new tickets only", async () => {
  const f = fixture(); await f.manager.publish(f.guild, f.panel);
  await f.manager.run(f.interaction("open"));
  f.cfg.staffRoleId = "100000000000000088";
  const i = f.interaction("claim", f.ids.mod, true);
  await f.manager.run(i);
  assert.equal(f.cfg.channels["ticket-channel"].claimedBy, f.ids.mod);
});

test("reopen discards a ticket that was deleted manually and refuses uncertain lookups", async () => {
  const f = fixture(); await f.manager.publish(f.guild, f.panel);
  await f.manager.run(f.interaction("open"));
  await f.manager.run(f.interaction("confirmclose", f.ids.user, true));
  f.cfg.channels.stale = { ownerId: f.ids.user, status: "open" };
  f.guild.channels.fetch = async () => { throw new Error("network offline"); };
  const retry = f.interaction("reopen", f.ids.mod, true); await f.manager.run(retry);
  assert.match(retry.replies[0].content, /Unable to check/);
  assert.equal(f.cfg.channels["ticket-channel"].status, "closed");
  f.guild.channels.fetch = async () => null;
  await f.manager.run(f.interaction("reopen", f.ids.mod, true));
  assert.equal(f.cfg.channels.stale, undefined);
  assert.equal(f.cfg.channels["ticket-channel"].status, "open");
});

test("failed channel lookup does not create another ticket", async () => {
  const f = fixture(); await f.manager.publish(f.guild, f.panel);
  f.cfg.channels.old = { ownerId: f.ids.user, status: "open" };
  f.guild.channels.fetch = async () => { throw new Error("network failure"); };
  const i = f.interaction("open"); await f.manager.run(i);
  assert.match(i.replies[0].content, /Unable to check/);
  assert.equal(f.created.length, 0);
});

test("storage failure cleans up a newly created channel instead of reporting success", async () => {
  const f = fixture(); await f.manager.publish(f.guild, f.panel);
  f.failWrites(true);
  const i = f.interaction("open");
  await f.manager.run(i);
  assert.equal(f.channels.has("ticket-channel"), false);
  assert.equal(f.cfg.channels["ticket-channel"], undefined);
  assert.match(i.replies[0].content, /Could not create/);
});
