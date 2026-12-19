const { ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType, PermissionFlagsBits: P } = require("discord.js");

const noMentions = { parse: [] };
const FIRST_MESSAGE_TIMEOUT_MS = 20 * 60 * 1000;
const reply = (content) => ({ content, flags: 64, allowedMentions: noMentions });
const buttons = (...items) => new ActionRowBuilder().addComponents(items.map(([id, label, style]) =>
  new ButtonBuilder().setCustomId("ticket:" + id).setLabel(label).setStyle(style)));
const panelComponents = () => [buttons(["open", "Open ticket", ButtonStyle.Primary])];
const controls = (closed) => [buttons(
  ...(closed ? [["reopen", "Reopen", ButtonStyle.Success], ["delete", "Delete", ButtonStyle.Danger]]
    : [["claim", "Claim", ButtonStyle.Secondary], ["close", "Close", ButtonStyle.Danger]]),
)];
const stateFor = (guild) => (guild.tickets ||= {
  categoryId: null, staffRoleId: null, panelChannelId: null, panelMessageId: null,
  title: "Support", description: "Press the button below to open a private ticket.", next: 1, channels: {},
});

function createTickets({ getGuild, save, durable, client, now = Date.now }) {
  const pending = new Set();
  const config = (id) => {
    const state = stateFor(getGuild(id));
    state.channels ||= {};
    return state;
  };
  const persist = async () => { save(); await durable(); };
  const staff = (i, roleId) => Boolean(i.memberPermissions?.has(P.ManageGuild) ||
    (roleId && i.member?.roles?.cache?.has(roleId)));

  async function publish(guild, channel) {
    const cfg = config(guild.id);
    if (!guild.channels.cache.get(cfg.categoryId) || guild.channels.cache.get(cfg.categoryId).type !== ChannelType.GuildCategory)
      throw new Error("Choose a valid ticket category first.");
    if (!cfg.staffRoleId || !guild.roles.cache.has(cfg.staffRoleId) || cfg.staffRoleId === guild.id)
      throw new Error("Choose a valid staff role first.");
    const sent = await channel.send({ embeds: [{ title: cfg.title, description: cfg.description, color: 0x5865f2 }],
      components: panelComponents(), allowedMentions: noMentions });
    const previous = [cfg.panelChannelId, cfg.panelMessageId];
    cfg.panelChannelId = channel.id; cfg.panelMessageId = sent.id;
    try { await persist(); }
    catch (error) {
      [cfg.panelChannelId, cfg.panelMessageId] = previous;
      save();
      await sent.delete().catch(() => {});
      throw error;
    }
    return sent;
  }
  async function postControls(guild, channel) {
    const ticket = config(guild.id).channels[channel.id];
    if (!ticket) throw new Error("This channel is not a registered ticket.");
    await channel.send({ content: ticket.status === "closed" ? "Ticket closed." : "Ticket open.",
      components: controls(ticket.status === "closed"), allowedMentions: noMentions });
  }

  function onMessage(message) {
    const ticket = getGuild(message.guild.id).tickets?.channels?.[message.channelId];
    if (ticket?.status === "open" && ticket.firstMessageDueAt && message.author.id === ticket.ownerId &&
        !message.author.bot && !message.webhookId && !message.system) {
      delete ticket.firstMessageDueAt;
      save();
    }
  }

  async function expireUnanswered(guild) {
    const entries = getGuild(guild.id).tickets?.channels;
    const key = guild.id + ":mutation";
    for (const [id, ticket] of Object.entries(entries || {})) {
      const due = () => ticket.status === "open" && ticket.firstMessageDueAt > 0 && ticket.firstMessageDueAt <= now();
      if (!due() || pending.has(key)) continue;
      pending.add(key);
      try {
        const channel = await guild.channels.fetch(id);
        if (channel?.type !== ChannelType.GuildText ||
            !channel.permissionsFor(client.user)?.has([P.ViewChannel, P.ReadMessageHistory])) continue;
        // Recover owner messages sent while the bot was offline. Fail open if history cannot be read.
        let before;
        while (due()) {
          const messages = await channel.messages.fetch({ limit: 100, before, cache: false });
          if (messages.some((m) => m.author.id === ticket.ownerId && !m.author.bot && !m.webhookId && !m.system)) {
            delete ticket.firstMessageDueAt;
            await persist();
            break;
          }
          if (messages.size < 100) break;
          before = messages.reduce((oldest, m) => oldest === undefined || BigInt(m.id) < BigInt(oldest) ? m.id : oldest, undefined);
        }
        if (!due()) continue;
        await channel.permissionOverwrites.edit(ticket.ownerId, { ViewChannel: false, SendMessages: false });
        const restore = () => channel.permissionOverwrites.edit(ticket.ownerId, { ViewChannel: true, SendMessages: true });
        if (!due()) { await restore(); continue; }
        ticket.status = "closed";
        try { await persist(); }
        catch (e) { ticket.status = "open"; save(); await restore(); throw e; }
        await channel.send({ content: "Ticket closed automatically: the creator did not send a first message within 20 minutes.",
          components: controls(true), allowedMentions: noMentions });
      } catch (e) {
        if (e.code === 10003) { delete entries[id]; save(); }
        else console.error("[ticket inactivity]", id, e.code || e.name);
      } finally { pending.delete(key); }
    }
  }

  async function run(i) {
    if (!i.customId?.startsWith("ticket:")) return false;
    if (!i.guild || !i.user || !i.isButton?.()) return true;
    const cfg = config(i.guild.id), action = i.customId.slice(7);
    if (action === "open") {
      if (i.channelId !== cfg.panelChannelId || i.message?.id !== cfg.panelMessageId ||
          i.message?.author?.id !== client.user?.id) {
        await i.reply(reply("This ticket panel is no longer active.")); return true;
      }
      const key = i.guild.id + ":mutation";
      if (pending.has(key)) { await i.reply(reply("A ticket request is already in progress.")); return true; }
      pending.add(key);
      try {
        await i.deferReply({ flags: 64 });
        for (const [id, ticket] of Object.entries(cfg.channels)) {
          if (ticket.ownerId !== i.user.id || ticket.status !== "open") continue;
          try {
            const channel = await i.guild.channels.fetch(id);
            if (channel) { await i.editReply(reply(`You already have an open ticket: <#${id}>`)); return true; }
          } catch (e) {
            if (e.code !== 10003) { await i.editReply(reply("Unable to check your existing tickets. Please try again.")); return true; }
          }
          delete cfg.channels[id]; await persist();
        }
        const parent = i.guild.channels.cache.get(cfg.categoryId), role = i.guild.roles.cache.get(cfg.staffRoleId);
        if (!parent || parent.type !== ChannelType.GuildCategory || !role || role.id === i.guild.id) {
          await i.editReply(reply("Ticket configuration is incomplete. Please contact a server administrator.")); return true;
        }
        const channel = await i.guild.channels.create({
          name: `ticket-${String(cfg.next || 1).padStart(4, "0")}`, type: ChannelType.GuildText,
          parent: parent.id, topic: `Private support ticket for ${i.user.id}`,
          permissionOverwrites: [
            { id: i.guild.id, deny: [P.ViewChannel] },
            { id: i.user.id, allow: [P.ViewChannel, P.SendMessages, P.ReadMessageHistory, P.AttachFiles] },
            { id: role.id, allow: [P.ViewChannel, P.SendMessages, P.ReadMessageHistory, P.AttachFiles] },
            { id: client.user.id, allow: [P.ViewChannel, P.SendMessages, P.ReadMessageHistory, P.ManageChannels] },
          ],
          reason: "Private support ticket",
        });
        const number = cfg.next || 1;
        cfg.channels[channel.id] = { ownerId: i.user.id, staffRoleId: role.id, status: "open", claimedBy: null, number,
          firstMessageDueAt: now() + FIRST_MESSAGE_TIMEOUT_MS };
        cfg.next = number + 1;
        try { await persist(); }
        catch (error) {
          delete cfg.channels[channel.id]; cfg.next = number; save();
          await channel.delete("Ticket storage failed").catch((e) => console.error("[ticket cleanup]", channel.id, e.code || e.name));
          throw error;
        }
        try {
          await channel.send({ content: `<@${i.user.id}> Your ticket is open. Send your first message within 20 minutes to keep it open.`,
            components: controls(false), allowedMentions: { parse: [], users: [i.user.id] } });
        } catch (e) {
          console.error("[ticket welcome]", channel.id, e.code || e.name);
          await i.editReply(reply(`Ticket created: <#${channel.id}>. The bot could not send its controls; contact staff.`)); return true;
        }
        await i.editReply(reply(`Ticket created: <#${channel.id}>`));
      } catch (e) {
        console.error("[ticket open]", e.code || e.name);
        await i.editReply(reply("Could not create the ticket. Check the bot's permissions and storage.")).catch(() => {});
      } finally { pending.delete(key); }
      return true;
    }
    const entry = cfg.channels[i.channelId];
    if (!entry || i.message?.author?.id !== client.user?.id) {
      await i.reply(reply("This is not an active ticket.")); return true;
    }
    const isStaff = staff(i, entry.staffRoleId || cfg.staffRoleId);
    if (!isStaff && !(action === "close" && entry.ownerId === i.user.id)) {
      await i.reply(reply("Only ticket staff can do that.")); return true;
    }
    if (action === "delete") {
      if (entry.status !== "closed") { await i.reply(reply("Close the ticket first.")); return true; }
      await i.reply({ ...reply("Delete this ticket permanently?"), components: [buttons(["confirmdelete", "Confirm delete", ButtonStyle.Danger])] });
      return true;
    }
    if (!["claim", "close", "reopen", "confirmdelete"].includes(action)) return true;
    const key = i.guild.id + ":mutation";
    if (pending.has(key)) { await i.reply(reply("A ticket action is already in progress.")); return true; }
    pending.add(key);
    try {
      await i.deferReply({ flags: 64 });
      if (action === "claim") {
        if (entry.status !== "open") { await i.editReply(reply("This ticket is closed.")); return true; }
        if (entry.claimedBy) { await i.editReply(reply(`Already claimed by <@${entry.claimedBy}>.`)); return true; }
        entry.claimedBy = i.user.id;
        try { await persist(); } catch (e) { entry.claimedBy = null; save(); throw e; }
        await i.channel.send({ content: `Ticket claimed by <@${i.user.id}>.`, allowedMentions: noMentions })
          .catch((e) => console.error("[ticket claim notice]", e.code || e.name));
        await i.editReply(reply("Ticket claimed.")); return true;
      }
      if (action === "confirmdelete") {
        if (entry.status !== "closed") { await i.editReply(reply("Close the ticket first.")); return true; }
        await i.channel.delete("Ticket deleted by staff");
        delete cfg.channels[i.channelId]; await persist();
        return true;
      }
      const closing = action === "close";
      if (entry.status !== (closing ? "open" : "closed")) {
        await i.editReply(reply(closing ? "This ticket is already closed." : "This ticket is already open.")); return true;
      }
      if (!closing) {
        for (const [id, row] of Object.entries(cfg.channels)) {
          if (id === i.channelId || row.ownerId !== entry.ownerId || row.status !== "open") continue;
          try {
            if (await i.guild.channels.fetch(id)) {
              await i.editReply(reply("This member already has an open ticket.")); return true;
            }
          } catch (e) {
            if (e.code !== 10003) {
              await i.editReply(reply("Unable to check existing tickets. Please try again.")); return true;
            }
          }
          delete cfg.channels[id]; await persist();
        }
      }
      await i.channel.permissionOverwrites.edit(entry.ownerId, { ViewChannel: !closing, SendMessages: !closing });
      const old = entry.status; entry.status = closing ? "closed" : "open";
      const previousDeadline = entry.firstMessageDueAt;
      if (!closing) delete entry.firstMessageDueAt;
      try { await persist(); }
      catch (e) {
        entry.status = old;
        if (!closing && previousDeadline) entry.firstMessageDueAt = previousDeadline;
        save();
        await i.channel.permissionOverwrites.edit(entry.ownerId, { ViewChannel: closing, SendMessages: closing }).catch(() => {});
        throw e;
      }
      try {
        await i.channel.send({ content: closing ? "Ticket closed." : "Ticket reopened.", components: controls(closing), allowedMentions: noMentions });
      } catch (e) {
        console.error("[ticket controls]", e.code || e.name);
        await i.editReply(reply("Ticket updated, but controls could not be posted. Staff can use ,ticket controls."));
        return true;
      }
      await i.editReply(reply(closing ? "Ticket closed." : "Ticket reopened."));
    } catch (e) {
      console.error("[ticket action]", e.code || e.name);
      await i.editReply(reply("Could not complete the action. Check permissions and storage.")).catch(() => {});
    } finally { pending.delete(key); }
    return true;
  }
  return { config, persist, publish, postControls, run, onMessage, expireUnanswered };
}
module.exports = { createTickets };
