const { test } = require("node:test");
const assert = require("node:assert/strict");
const { Collection, ChannelType, PermissionFlagsBits: P, ComponentType } = require("discord.js");
const { createTickets } = require("../../src/features/tickets/tickets");
const { createTicketSetup } = require("../../src/features/tickets/setup");

function fixture() {
  const ids = { guild: "100000000000000001", bot: "100000000000000002", category: "100000000000000003",
    staff: "100000000000000004", channel: "100000000000000005", owner: "100000000000000006",
    other: "100000000000000007", setupMessage: "100000000000000008" };
  const category = { id: ids.category, type: ChannelType.GuildCategory };
  let sent = [], deleted = 0, failWrites = false;
  const channel = { id: ids.channel, type: ChannelType.GuildText, send: async (payload) => {
    sent.push(payload);
    return { id: "100000000000000009", delete: async () => { deleted++; } };
  } };
  const guild = { id: ids.guild, channels: { cache: new Collection([[ids.category, category], [ids.channel, channel]]) },
    roles: { cache: new Collection([[ids.staff, { id: ids.staff }], [ids.guild, { id: ids.guild }]]) } };
  const client = { user: { id: ids.bot } }, state = {};
  const tickets = createTickets({ client, getGuild: () => state, save: () => {},
    durable: async () => { if (failWrites) throw new Error("storage error"); } });
  const setup = createTicketSetup({ client, tickets, isOwner: () => false, save: () => {} });
  const cfg = tickets.config(ids.guild);
  function interaction(action, type, value) {
    const result = { responses: [], updates: [] };
    Object.assign(result, { guild, user: { id: ids.owner }, customId: `ticketsetup:${action}:${ids.owner}` + (type === "modal" ? `:${ids.setupMessage}` : ""),
      message: { id: ids.setupMessage, author: { id: ids.bot } }, memberPermissions: { has: (perm) => perm === P.ManageGuild },
      values: value ? [value] : [], isButton: () => type === "button", isModalSubmit: () => type === "modal",
      isChannelSelectMenu: () => type === "channel", isRoleSelectMenu: () => type === "role",
      reply: async (payload) => result.responses.push(payload), deferUpdate: async () => { result.deferred = true; },
      editReply: async (payload) => result.updates.push(payload), update: async (payload) => result.updates.push(payload), showModal: async (form) => { result.modal = form.toJSON(); },
      fields: { getTextInputValue: (name) => ({ title: "  New support  ", description: "  Tell us how we can help  " })[name] },
    });
    return result;
  }
  return { ids, client, guild, cfg, tickets, setup, interaction, sent, deleted: () => deleted, failWrites: (v) => { failWrites = v; } };
}

test("setup exposes native category, role and channel menus and preserves a published destination", () => {
  const f = fixture();
  f.cfg.panelChannelId = f.ids.channel;
  const payload = f.setup.panel(f.guild, f.ids.owner);
  const components = payload.components.map((r) => r.toJSON().components);
  assert.equal(components[0][0].type, ComponentType.ChannelSelect);
  assert.deepEqual(components[0][0].channel_types, [ChannelType.GuildCategory]);
  assert.equal(components[1][0].type, ComponentType.RoleSelect);
  assert.deepEqual(components[2][0].channel_types, [ChannelType.GuildText]);
  assert.deepEqual(components[3].map((c) => c.label), ["Edit panel text", "Publish panel", "Advanced", "Refresh"]);
  assert.equal(payload.embeds[0].fields[2].value, `<#${f.ids.channel}>`);
});

test("configuration menus save settings and publishing activates the selected channel", async () => {
  const f = fixture();
  for (const [action, type, id] of [["category", "channel", f.ids.category], ["staff", "role", f.ids.staff], ["destination", "channel", f.ids.channel]]) {
    const i = f.interaction(action, type, id); await f.setup.run(i);
    assert.equal(i.deferred, true); assert.match(i.updates[0].content, /saved/);
  }
  assert.equal(f.cfg.categoryId, f.ids.category);
  assert.equal(f.cfg.staffRoleId, f.ids.staff);
  assert.equal(f.cfg.setupPanelChannelId, f.ids.channel);
  assert.equal(f.cfg.panelChannelId, null);
  const i = f.interaction("publish", "button"); await f.setup.run(i);
  assert.equal(f.sent.length, 1);
  assert.equal(f.cfg.panelMessageId, "100000000000000009");
  assert.equal(f.cfg.panelChannelId, f.ids.channel);
  assert.match(i.updates[0].content, /published/);
  assert.equal(f.sent[0].components[0].toJSON().components[0].custom_id, "ticket:category");
});

test("only the owner with current permission can use a bot-authored setup panel", async () => {
  const f = fixture();
  const other = f.interaction("category", "channel", f.ids.category); other.user.id = f.ids.other;
  await f.setup.run(other); assert.match(other.responses[0].content, /Only the panel owner/);
  const revoked = f.interaction("staff", "role", f.ids.staff); revoked.memberPermissions.has = () => false;
  await f.setup.run(revoked); assert.match(revoked.responses[0].content, /Only the panel owner/);
  const fake = f.interaction("destination", "channel", f.ids.channel); fake.message.author.id = f.ids.other;
  await f.setup.run(fake);
  assert.equal(f.cfg.categoryId, null); assert.equal(f.cfg.staffRoleId, null);
  assert.equal(f.cfg.setupPanelChannelId, undefined);
});

test("text modal edits both fields and rejects a foreign message", async () => {
  const f = fixture();
  const open = f.interaction("text", "button"); await f.setup.run(open);
  assert.equal(open.modal.custom_id, `ticketsetup:save:${f.ids.owner}:${f.ids.setupMessage}`);
  const fake = f.interaction("save", "modal"); fake.message.id = "100000000000000010";
  await f.setup.run(fake);
  assert.equal(f.cfg.title, "Support");
  const submit = f.interaction("save", "modal"); await f.setup.run(submit);
  assert.equal(f.cfg.title, "New support");
  assert.equal(f.cfg.description, "Tell us how we can help");
});

test("invalid selections and storage failure leave live configuration intact", async () => {
  const f = fixture();
  const invalid = f.interaction("staff", "role", f.ids.guild); await f.setup.run(invalid);
  assert.match(invalid.responses[0].content, /other than @everyone/);
  const wrongType = f.interaction("category", "channel", f.ids.channel); await f.setup.run(wrongType);
  assert.match(wrongType.responses[0].content, /no longer available/);
  f.failWrites(true);
  const broken = f.interaction("category", "channel", f.ids.category); await f.setup.run(broken);
  assert.equal(f.cfg.categoryId, null);
  assert.match(broken.updates[0].content, /Could not complete/);
  assert.equal(f.sent.length, 0);
});

test("publishing incomplete settings keeps the current panel active", async () => {
  const f = fixture();
  f.cfg.panelChannelId = f.ids.channel; f.cfg.panelMessageId = "100000000000000017";
  const i = f.interaction("publish", "button"); await f.setup.run(i);
  assert.match(i.updates[0].content, /category and staff role/);
  assert.equal(f.sent.length, 0);
  assert.equal(f.cfg.panelMessageId, "100000000000000017");
});

test("concurrent changes receive a retry response", async () => {
  const f = fixture();
  let release, started;
  const waiting = new Promise((resolve) => { release = resolve; });
  const active = new Promise((resolve) => { started = resolve; });
  f.tickets.persist = async () => { started(); await waiting; };
  const one = f.interaction("category", "channel", f.ids.category);
  const first = f.setup.run(one);
  await active;
  const two = f.interaction("staff", "role", f.ids.staff);
  await f.setup.run(two);
  assert.match(two.responses[0].content, /already in progress/);
  release(); await first;
  assert.equal(f.cfg.categoryId, f.ids.category);
  assert.equal(f.cfg.staffRoleId, null);
});

test("advanced setup saves per-category questions and invalidates older forms", async () => {
  const f = fixture();
  const choose = f.interaction("profile", "select", "bug");
  choose.isStringSelectMenu = () => true;
  await f.setup.run(choose);
  assert.match(choose.updates[0].embeds[0].title, /Bug/);
  const edit = f.interaction("questions", "button");
  edit.customId += ":bug";
  await f.setup.run(edit);
  assert.match(edit.modal.custom_id, /questionsSave/);
  const submit = f.interaction("questionsSave", "modal");
  submit.customId += ":bug";
  submit.fields.getTextInputValue = () => "What happened?\nSteps to reproduce?";
  await f.setup.run(submit);
  assert.deepEqual(f.cfg.profiles.bug.questions, ["What happened?", "Steps to reproduce?"]);
  assert.equal(f.cfg.profiles.bug.revision, 1);
});
