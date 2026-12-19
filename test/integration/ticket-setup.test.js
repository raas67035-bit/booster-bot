const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "ticket-setup-"));
process.env.CONFIG_PATH = path.join(temp, "config.json");
process.on("exit", () => fs.rmSync(temp, { recursive: true, force: true }));
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { Collection, ChannelType, PermissionFlagsBits: P } = require("discord.js");
const { client, G } = require("../../index");
const ids = { guild: "100000000000000211", user: "100000000000000212", bot: "100000000000000213",
  category: "100000000000000214", channel: "100000000000000215", message: "100000000000000216" };

test("ticket command and Discord component dispatcher configure a category", async () => {
  client.user = { id: ids.bot };
  const category = { id: ids.category, type: ChannelType.GuildCategory };
  const guild = { id: ids.guild, channels: { cache: new Collection([[ids.category, category]]) }, roles: { cache: new Collection() } };
  const replies = [];
  const message = { content: ",ticket", guild, author: { id: ids.user, bot: false }, channel: { id: ids.channel },
    member: { permissions: { has: (permission) => permission === P.ManageGuild } },
    reply: async (payload) => { replies.push(payload); } };
  await client.listeners("messageCreate")[0](message);
  assert.equal(replies[0].embeds[0].title, "🎫 Ticket setup");
  const menu = replies[0].components[0].toJSON().components[0];
  const edits = [];
  const interaction = { customId: menu.custom_id, guild, user: { id: ids.user },
    message: { id: ids.message, author: { id: ids.bot } }, memberPermissions: { has: (p) => p === P.ManageGuild },
    values: [ids.category], isChannelSelectMenu: () => true, isRoleSelectMenu: () => false,
    isButton: () => false, isModalSubmit: () => false,
    deferUpdate: async () => {}, editReply: async (payload) => edits.push(payload),
    reply: async () => { throw new Error("unexpected rejection"); } };
  await client.listeners("interactionCreate")[0](interaction);
  assert.equal(G(ids.guild).tickets.categoryId, ids.category);
  assert.match(edits[0].content, /Settings saved/);
});
