const { test } = require("node:test");
const assert = require("node:assert/strict");
const { Collection, ChannelType, PermissionFlagsBits: P } = require("discord.js");
const { createTickets } = require("../../src/features/tickets/tickets");
const { createTicketManagement } = require("../../src/features/tickets/management");
const { createTicketFeedback, ticketStats } = require("../../src/features/tickets/feedback");
const { readHistory, renderTranscript } = require("../../src/features/tickets/transcript");

const ID = { g: "100000000000000001", bot: "100000000000000002", cat: "100000000000000003",
  role: "100000000000000004", panel: "100000000000000005", owner: "100000000000000006",
  staff: "100000000000000007", archive: "100000000000000008", msg: "100000000000000009", ticket: "100000000000000010" };
function fixture() {
  let clock = 100000, made = 0;
  const role = { id: ID.role }, everyone = { id: ID.g };
  const channels = new Collection(), roles = new Collection([[ID.role, role], [ID.g, everyone]]);
  const archive = { id: ID.archive, type: ChannelType.GuildText, permissionsFor: who => ({ has: () => who.id !== ID.g }),
    send: async () => ({ id: ID.msg }), messages: { fetch: async () => ({ id: ID.msg }) } };
  const category = { id: ID.cat, type: ChannelType.GuildCategory };
  const ticketChannel = { id: ID.ticket, name: "ticket-0001", parentId: ID.cat, type: ChannelType.GuildText,
    sent: [], permissionsFor: () => ({ has: () => true }), permissionOverwrites: {
      cache: new Collection(),
      async edit(id) { this.cache.set(id, { allow: { bitfield: P.ViewChannel | P.SendMessages | P.ReadMessageHistory }, deny: { bitfield: 0n } }); },
      async delete(id) { this.cache.delete(id); },
    },
    messages: { fetch: async () => new Collection() }, send: async x => { ticketChannel.sent.push(x); },
    delete: async () => channels.delete(ID.ticket), setName: async value => { ticketChannel.name = value; },
    setParent: async value => { ticketChannel.parentId = value; } };
  channels.set(ID.archive, archive); channels.set(ID.cat, category);
  const guild = { id: ID.g, name: "Test", roles: { cache: roles, everyone },
    channels: { cache: channels, fetch: async id => channels.get(id), create: async () => { made++; channels.set(ID.ticket,ticketChannel); return ticketChannel; } },
    members: { fetch: async id => ({ id, roles: { cache: new Collection([[ID.role,role]]) }, permissions: { has: () => false } }) } };
  const state = {}, client = { user: { id: ID.bot }, users: { fetch: async () => ({ send: async () => {} }) } };
  const tickets = createTickets({ client, getGuild: () => state, save: () => {}, durable: async () => {}, now: () => clock });
  const cfg = tickets.config(ID.g); Object.assign(cfg, { categoryId: ID.cat, staffRoleId: ID.role, panelChannelId: ID.panel,
    panelMessageId: ID.msg, archiveChannelId: ID.archive, cooldownSeconds: 0 });
  function select(value) {
    const output = { replies: [] };
    return Object.assign(output, { customId: "ticket:category", guild, channelId: ID.panel, user: { id: ID.owner },
      member: { roles: { cache: new Collection() } }, message: { id: ID.msg, author: { id: ID.bot } }, values: [value],
      isStringSelectMenu: () => true, isModalSubmit: () => false, isButton: () => false,
      showModal: async form => { output.form = form.toJSON(); }, deferReply: async () => {},
      reply: async x => output.replies.push(x), editReply: async x => output.replies.push(x) });
  }
  function manage(action, value, modal = true) {
    const output = { replies: [] };
    return Object.assign(output, { customId: modal ? `ticketmanage:save:${action}:${ID.staff}:${ID.ticket}` : "ticketmanage:choose",
      guild, channelId: ID.ticket, channel: ticketChannel, user: { id: ID.staff }, values: [action],
      member: { roles: { cache: new Collection([[ID.role,role]]) } }, memberPermissions: { has: () => false },
      message: { author: { id: ID.bot } }, isModalSubmit: () => modal, isStringSelectMenu: () => !modal,
      fields: { getTextInputValue: () => value }, deferReply: async () => {},
      reply: async x => output.replies.push(x), editReply: async x => output.replies.push(x) });
  }
  return { guild, client, state, cfg, tickets, select, manage, ticketChannel, channels, made: () => made, advance: ms => { clock += ms; }, now: () => clock };
}

test("category questions precede creation and stale forms or blacklisted roles cannot create tickets", async () => {
  const f = fixture();
  f.cfg.profiles = { bug: { questions: ["What happened?"], revision: 2 } };
  const picker = f.select("bug"); await f.tickets.run(picker);
  assert.equal(f.made(), 0); assert.match(picker.form.custom_id, /answers:bug/);
  const modal = { ...f.select("bug"), customId: picker.form.custom_id, isModalSubmit: () => true,
    fields: { getTextInputValue: () => "An error" } };
  f.cfg.profiles.bug.revision = 3;
  await f.tickets.run(modal); assert.equal(f.made(), 0);
  f.cfg.profiles.bug.revision = 2; f.cfg.blacklistRoles = [ID.role];
  modal.member.roles.cache.set(ID.role, {});
  await f.tickets.run(modal); assert.equal(f.made(), 0);
  modal.member.roles.cache.clear(); await f.tickets.run(modal);
  assert.equal(f.made(), 1);
  assert.equal(f.cfg.channels[ID.ticket].category, "bug");
  assert.equal(f.cfg.channels[ID.ticket].answers[0].answer, "An error");
  assert.equal(f.ticketChannel.sent[0].embeds[0].fields[0].value, "An error");
});

test("staff notes are private and staff actions respect authorization", async () => {
  const f = fixture();
  f.cfg.channels[ID.ticket] = { number: 1, ownerId: ID.owner, staffRoleId: ID.role, status: "open" };
  const manager = createTicketManagement({ client: f.client, tickets: f.tickets, save: () => {}, now: f.now });
  const denied = f.manage("note", "secret"); denied.member.roles.cache.clear();
  await manager.run(denied); assert.match(denied.replies[0].content, /Only/);
  await manager.run(f.manage("note", "private internal note"));
  assert.equal(f.cfg.channels[ID.ticket].notes[0].text, "private internal note");
  assert.equal(f.ticketChannel.sent.length, 0);
  f.advance(2000);
  await manager.run(f.manage("priority", "urgent"));
  assert.equal(f.cfg.channels[ID.ticket].priority, "urgent");
  f.advance(2000);
  await manager.run(f.manage("waiting", "", false));
  assert.equal(f.cfg.channels[ID.ticket].status, "waiting");
  f.tickets.onMessage({ guild: f.guild, channelId: ID.ticket, author: { id: ID.owner } });
  assert.equal(f.cfg.channels[ID.ticket].status, "open");
});

test("history export escapes content and includes references, embeds, attachments and observed edits", async () => {
  const message = { id: "10", author: { id: "123", username: "user" }, createdTimestamp: 1000,
    content: '<script>alert("x")</script>', reference: { messageId: "9" },
    attachments: new Collection([["a", { name: "file.png", url: "https://cdn.example/file", size: 1 }]]),
    embeds: [{ title: "Example" }] };
  const channel = { id: ID.ticket, messages: { fetch: async () => new Collection([["10", message]]) } };
  const history = await readHistory(channel);
  const html = renderTranscript({ name: "Test" }, { number: 1, ownerId: ID.owner, edits: [{ before: "old" }] }, channel, history).toString();
  assert.match(html, /&lt;script&gt;/); assert.doesNotMatch(html, /<script>alert/);
  assert.match(html, /Reply to: 9/); assert.match(html, /file.png/); assert.match(html, /Example/); assert.match(html, /old/);
});

test("feedback only accepts the ticket creator and contributes to statistics", async () => {
  const f = fixture(); f.cfg.channels[ID.ticket] = { number: 1, ownerId: ID.owner, claimedBy: ID.staff,
    category: "bug", status: "closed", openedAt: 1000, firstResponseAt: 2000, closedAt: 4000 };
  const api = createTicketFeedback({ client: f.client, tickets: f.tickets, save: () => {}, getDb: () => ({ guilds: { [ID.g]: f.state } }) });
  let response;
  const i = { customId: `ticketfeedback:${ID.g}:${ID.ticket}:4000:5:save`, user: { id: ID.owner },
    message: { author: { id: ID.bot } }, isModalSubmit: () => true, fields: { getTextInputValue: () => "Good" },
    deferReply: async () => {}, editReply: async x => { response = x; }, reply: async x => { response = x; } };
  await api.run(i);
  assert.match(response.content, /Thank you/);
  assert.equal(ticketStats(f.cfg).agents[ID.staff].averageRating, 5);
  assert.equal(ticketStats(f.cfg).averageFirstResponseMs, 1000);
});

test("additional inactivity only applies when configured and warns before closure", async () => {
  const f = fixture();
  f.channels.set(ID.ticket, f.ticketChannel);
  f.cfg.channels[ID.ticket] = { number: 1, ownerId: ID.owner, staffRoleId: ID.role, status: "open", lastActivityAt: f.now() };
  f.advance(4 * 3600000);
  await f.tickets.expireInactive(f.guild);
  assert.equal(f.cfg.channels[ID.ticket].status, "open");
  f.cfg.inactivityHours = 1; f.cfg.warningMinutes = 30;
  await f.tickets.expireInactive(f.guild);
  assert.match(f.ticketChannel.sent[0].content, /will close/);
  assert.equal(f.cfg.channels[ID.ticket].status, "open");
  f.advance(30 * 60000);
  await f.tickets.expireInactive(f.guild);
  assert.equal(f.cfg.channels[ID.ticket].status, "closed");
});

test("pending or missing transcript prevents destructive deletion", async () => {
  const f = fixture(); f.channels.set(ID.ticket, f.ticketChannel);
  const entry = f.cfg.channels[ID.ticket] = { number: 1, ownerId: ID.owner, staffRoleId: ID.role, status: "closed",
    transcriptPending: true, transcript: { channelId: ID.archive, messageId: ID.msg } };
  const replies = [];
  const i = { customId: "ticket:confirmdelete", guild: f.guild, channelId: ID.ticket, channel: f.ticketChannel,
    user: { id: ID.staff }, message: { author: { id: ID.bot } }, isButton: () => true,
    member: { roles: { cache: new Collection([[ID.role, {}]]) } }, memberPermissions: { has: () => false },
    deferReply: async () => {}, reply: async x => replies.push(x), editReply: async x => replies.push(x) };
  await f.tickets.run(i);
  assert.match(replies[0].content, /saved transcript/);
  assert.ok(f.channels.has(ID.ticket));
  entry.transcriptPending = false;
  await f.tickets.run(i);
  assert.equal(f.channels.has(ID.ticket), false);
  assert.equal(entry.status, "deleted");
});

test("external deletion and member departure are retained in the audit", async () => {
  const f = fixture(); f.channels.set(ID.ticket, f.ticketChannel);
  const ticket = f.cfg.channels[ID.ticket] = { number: 1, ownerId: ID.owner, staffRoleId: ID.role, status: "open" };
  await f.tickets.onMemberLeave({ id: ID.owner, guild: f.guild });
  assert.match(f.ticketChannel.sent[0].content, /left the server/);
  await f.tickets.onChannelDelete({ id: ID.ticket, guild: f.guild });
  assert.equal(ticket.status, "deleted"); assert.equal(ticket.deletedExternally, true);
  assert.deepEqual(ticket.audit.map(e => e.type), ["owner_left", "deleted_externally"]);
});

test("attachment capture is offline-readable and rejects untrusted origins", async () => {
  const { collectAttachments } = require("../../src/features/tickets/transcript");
  const attachment = { name: "note.txt", size: 3, url: "https://cdn.discordapp.com/attachments/1/note.txt" };
  const messages = [{ attachments: new Collection([["a", attachment]]) }];
  const bytes = await collectAttachments(messages, async () => ({ ok: true, body: [Buffer.from("abc")] }));
  assert.equal(Buffer.from(bytes.get(attachment.url), "base64").toString(), "abc");
  const untrusted = [{ attachments: new Collection([["a", { ...attachment, url: "https://evil.example/x" }]]) }];
  await assert.rejects(collectAttachments(untrusted), /untrusted/);
  const oversize = [{ attachments: new Collection([["a", { ...attachment, size: 6 * 1024 * 1024 }]]) }];
  await assert.rejects(collectAttachments(oversize), /5 MiB/);
});

test("closing asks for confirmation and prevents deletion until a pending transcript is retried", async () => {
  const f = fixture(); f.channels.set(ID.ticket, f.ticketChannel);
  const ticket = f.cfg.channels[ID.ticket] = { number: 1, ownerId: ID.owner, staffRoleId: ID.role, status: "open" };
  f.cfg.archiveChannelId = null;
  const replies = [];
  const i = { customId: "ticket:close", guild: f.guild, channelId: ID.ticket, channel: f.ticketChannel,
    user: { id: ID.owner }, message: { author: { id: ID.bot } }, isButton: () => true,
    member: { roles: { cache: new Collection() } }, memberPermissions: { has: () => false },
    reply: async x => replies.push(x), deferReply: async () => {}, editReply: async x => replies.push(x) };
  await f.tickets.run(i);
  assert.equal(ticket.status, "open");
  assert.equal(replies[0].components[0].toJSON().components[0].custom_id, "ticket:confirmclose");
  i.customId = "ticket:confirmclose";
  await f.tickets.run(i);
  assert.equal(ticket.status, "closed"); assert.equal(ticket.transcriptPending, true);
  assert.match(replies.at(-1).content, /transcript is pending/);
  f.cfg.archiveChannelId = ID.archive;
  await f.tickets.retryArchive(f.guild, f.ticketChannel);
  assert.equal(ticket.transcriptPending, false);
  assert.equal(ticket.transcript.messageId, ID.msg);
});

test("observed edits are saved for a ticket transcript", async () => {
  const f = fixture();
  const ticket = f.cfg.channels[ID.ticket] = { number: 1, ownerId: ID.owner, status: "open" };
  const before = { id: "20", channelId: ID.ticket, guild: f.guild, content: "before",
    author: { id: ID.owner }, createdTimestamp: 1000 };
  await f.tickets.onEdit(before, { ...before, content: "after", editedTimestamp: 2000 });
  assert.equal(ticket.edits[0].before.content, "before");
  assert.equal(ticket.edits[0].after.content, "after");
});

test("staff action cooldown prevents rapid repeated actions", async () => {
  const f = fixture();
  f.cfg.channels[ID.ticket] = { number: 1, ownerId: ID.owner, staffRoleId: ID.role, status: "open" };
  const manager = createTicketManagement({ client: f.client, tickets: f.tickets, save: () => {}, now: f.now });
  await manager.run(f.manage("priority", "high"));
  const second = f.manage("priority", "urgent");
  await manager.run(second);
  assert.match(second.replies[0].content, /Please wait/);
  assert.equal(f.cfg.channels[ID.ticket].priority, "high");
  f.advance(2000);
  await manager.run(f.manage("priority", "urgent"));
  assert.equal(f.cfg.channels[ID.ticket].priority, "urgent");
});

test("staff cannot overwrite or remove a manually changed participant permission", async () => {
  const f = fixture(), participant = "100000000000000099";
  const ticket = f.cfg.channels[ID.ticket] = { number: 1, ownerId: ID.owner, staffRoleId: ID.role, status: "open" };
  const manager = createTicketManagement({ client: f.client, tickets: f.tickets, save: () => {}, now: f.now });
  const overwrite = { allow: { bitfield: P.ViewChannel }, deny: { bitfield: 0n } };
  f.ticketChannel.permissionOverwrites.cache.set(participant, overwrite);
  const add = f.manage("add", participant); await manager.run(add);
  assert.match(add.replies[0].content, /overwrite/);
  assert.equal(f.ticketChannel.permissionOverwrites.cache.get(participant), overwrite);
  ticket.participants = [participant];
  const remove = f.manage("remove", participant); await manager.run(remove);
  assert.match(remove.replies[0].content, /overwrite changed/);
  assert.deepEqual(ticket.participants, [participant]);
});

test("staff can add and remove participants, rename, transfer and release, and move a ticket", async () => {
  const f = fixture();
  const ticket = f.cfg.channels[ID.ticket] = { number: 1, ownerId: ID.owner, staffRoleId: ID.role, status: "open" };
  const manager = createTicketManagement({ client: f.client, tickets: f.tickets, save: () => {}, now: f.now });
  const participant = "100000000000000099";
  await manager.run(f.manage("add", participant));
  assert.deepEqual(ticket.participants, [participant]);
  f.advance(2000);
  await manager.run(f.manage("remove", participant));
  assert.deepEqual(ticket.participants, []);
  f.advance(2000);
  await manager.run(f.manage("rename", "ticket-priority"));
  assert.equal(f.ticketChannel.name, "ticket-priority");
  f.advance(2000);
  await manager.run(f.manage("transfer", ID.staff));
  assert.equal(ticket.claimedBy, ID.staff);
  assert.equal(ticket.status, "claimed");
  f.advance(2000);
  await manager.run(f.manage("release", "", false));
  assert.equal(ticket.claimedBy, null);
  f.advance(2000);
  await manager.run(f.manage("move", "bug"));
  assert.equal(ticket.category, "bug");
  assert.deepEqual(ticket.audit.map(a => a.type), ["add", "remove", "rename", "transfer", "release", "move"]);
});

test("feedback rejects a different user and duplicate ratings", async () => {
  const f = fixture(); const ticket = f.cfg.channels[ID.ticket] = { number: 1, ownerId: ID.owner, status: "closed", closedAt: 4000 };
  const feedback = createTicketFeedback({ client: f.client, tickets: f.tickets, save: () => {}, getDb: () => ({ guilds: { [ID.g]: f.state } }) });
  let response;
  const i = { customId: `ticketfeedback:${ID.g}:${ID.ticket}:4000:5:save`, user: { id: ID.staff },
    message: { author: { id: ID.bot } }, isModalSubmit: () => true, fields: { getTextInputValue: () => "" },
    deferReply: async () => {}, editReply: async x => { response = x; }, reply: async x => { response = x; } };
  await feedback.run(i);
  assert.match(response.content, /no longer available/);
  assert.equal(ticket.feedback, undefined);
  i.user.id = ID.owner; await feedback.run(i); await feedback.run(i);
  assert.match(response.content, /already been submitted/);
  assert.equal(ticket.feedback.score, 5);
});
