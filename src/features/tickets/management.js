const { ActionRowBuilder, StringSelectMenuBuilder, ModalBuilder, TextInputBuilder, TextInputStyle, PermissionFlagsBits: P,
  ChannelType } = require("discord.js");
const { CATEGORIES, profile } = require("./profiles");
const active = ticket => ["open", "claimed", "waiting"].includes(ticket.status);
const privateReply = content => ({ content, flags: 64, allowedMentions: { parse: [] } });
const staff = (i, ticket) => Boolean(i.memberPermissions?.has(P.ManageGuild) || i.member?.roles?.cache?.has(ticket.staffRoleId));
const row = c => new ActionRowBuilder().addComponents(c);
const staffMenu = () => [row(new StringSelectMenuBuilder().setCustomId("ticketmanage:choose")
  .setPlaceholder("Staff actions").addOptions([
    { label: "Release claim", value: "release" }, { label: "Transfer claim", value: "transfer" },
    { label: "Add person", value: "add" }, { label: "Remove person", value: "remove" },
    { label: "Rename ticket", value: "rename" }, { label: "Set priority", value: "priority" },
    { label: "Move category", value: "move" }, { label: "Add staff note", value: "note" },
    { label: "View staff notes", value: "notes" }, { label: "Await user", value: "waiting" },
  ]))];

function createTicketManagement({ client, tickets, save, now = Date.now }) {
  async function run(i) {
    if (!i.customId?.startsWith("ticketmanage:")) return false;
    const ticket = i.guild && tickets.config(i.guild.id).channels[i.channelId];
    if (!ticket || !i.message || i.message.author?.id !== client.user?.id || !staff(i, ticket)) {
      await i.reply(privateReply("Only this ticket's staff can use these actions.")); return true;
    }
    if (!active(ticket)) { await i.reply(privateReply("This ticket is closed.")); return true; }
    const parts = i.customId.split(":"), isModal = i.isModalSubmit?.() === true;
    const action = isModal ? parts[2] : i.values?.[0];
    if (isModal && (parts[3] !== i.user.id || parts[4] !== i.channelId)) {
      await i.reply(privateReply("This form has expired.")); return true;
    }
    if (!isModal && !i.isStringSelectMenu?.()) return true;
    if (!["release","transfer","add","remove","rename","priority","move","note","notes","waiting"].includes(action)) return true;
    if (!isModal && !["release","notes","waiting"].includes(action)) {
      const labels = { transfer: "Staff user ID", add: "User ID to add", remove: "User ID to remove",
        rename: "New channel name", priority: "low, normal, high or urgent", move: "support, bug, partnership or other", note: "Private note" };
      const form = new ModalBuilder().setCustomId(`ticketmanage:save:${action}:${i.user.id}:${i.channelId}`).setTitle("Ticket staff action")
        .addComponents(row(new TextInputBuilder().setCustomId("value").setLabel(labels[action]).setRequired(true)
          .setStyle(action === "note" ? TextInputStyle.Paragraph : TextInputStyle.Short).setMaxLength(action === "note" ? 1000 : 100)));
      await i.showModal(form); return true;
    }
    if (action === "notes") {
      const notes = (ticket.notes || []).map(n => `• ${new Date(n.at).toISOString()} · ${n.author}: ${n.text}`).join("\n");
      (ticket.audit ||= []).push({ type: "notes_viewed", actor: i.user.id, at: now() });
      try { await tickets.persist(); } catch { ticket.audit.pop(); save(); await i.reply(privateReply("Could not record the action.")); return true; }
      await i.reply(privateReply(notes ? notes.slice(-1900) : "No staff notes.")); return true;
    }
    if (!tickets.begin(i.guild.id)) { await i.reply(privateReply("Another ticket action is in progress.")); return true; }
    try {
      await i.deferReply({ flags: 64 });
      const value = isModal ? i.fields.getTextInputValue("value").trim() : "";
      const previous = structuredClone(ticket);
      const cfg = tickets.config(i.guild.id);
      const last = cfg.actionCooldowns?.[i.user.id];
      const cooldown = Number.isInteger(cfg.actionCooldownSeconds) ? cfg.actionCooldownSeconds : 2;
      if (Number.isFinite(last) && last + cooldown * 1000 > now()) throw new Error("Please wait before using another ticket action.");
      const id = value.match(/^(?:<@!?)?(\d{15,20})>?$/)?.[1];
      let rollback = async () => {};
      let detail = value;
      if (action === "release") {
        if (!ticket.claimedBy) throw new Error("This ticket is not claimed.");
        if (ticket.claimedBy !== i.user.id && !i.memberPermissions?.has(P.ManageGuild)) throw new Error("Only the claimant or a server manager can release it.");
        ticket.claimedBy = null; ticket.status = "open";
      } else if (action === "waiting") {
        ticket.status = "waiting";
      } else if (action === "transfer") {
        if (!id) throw new Error("Enter a valid staff user ID.");
        const member = await i.guild.members.fetch(id);
        if (!member?.roles?.cache?.has(ticket.staffRoleId) && !member?.permissions?.has(P.ManageGuild))
          throw new Error("The selected member is not ticket staff.");
        ticket.claimedBy = id; ticket.status = "claimed";
      } else if (action === "add") {
        if (!id || id === ticket.ownerId || id === client.user.id) throw new Error("Enter another valid member ID.");
        if ((ticket.participants || []).includes(id)) throw new Error("This member already has access.");
        if (!await i.guild.members.fetch(id)) throw new Error("Member not found.");
        if (!i.channel.permissionOverwrites.cache || i.channel.permissionOverwrites.cache.has(id))
          throw new Error("This member already has a channel overwrite. Review it manually.");
        await i.channel.permissionOverwrites.edit(id, { ViewChannel: true, SendMessages: true, ReadMessageHistory: true });
        rollback = () => i.channel.permissionOverwrites.delete(id);
        (ticket.participants ||= []).push(id);
      } else if (action === "remove") {
        if (!id || !(ticket.participants || []).includes(id)) throw new Error("That member was not added to this ticket.");
        const overwrite = i.channel.permissionOverwrites.cache?.get(id);
        const expected = P.ViewChannel | P.SendMessages | P.ReadMessageHistory;
        if (!overwrite || overwrite.allow.bitfield !== expected || overwrite.deny.bitfield !== 0n)
          throw new Error("This member's channel overwrite changed. Review it manually.");
        await i.channel.permissionOverwrites.delete(id);
        rollback = () => i.channel.permissionOverwrites.edit(id, { ViewChannel: true, SendMessages: true, ReadMessageHistory: true });
        ticket.participants = ticket.participants.filter(x => x !== id);
      } else if (action === "rename") {
        if (!/^[a-z0-9-]{1,80}$/.test(value)) throw new Error("Use lowercase letters, numbers and hyphens only.");
        const oldName = i.channel.name; await i.channel.setName(value);
        rollback = () => i.channel.setName(oldName);
      } else if (action === "priority") {
        if (!["low","normal","high","urgent"].includes(value.toLowerCase())) throw new Error("Choose low, normal, high or urgent.");
        ticket.priority = value.toLowerCase();
      } else if (action === "move") {
        const target = profile(tickets.config(i.guild.id), value.toLowerCase());
        const parent = target && i.guild.channels.cache.get(target.categoryId);
        const role = target && i.guild.roles.cache.get(target.staffRoleId);
        if (!target || parent?.type !== ChannelType.GuildCategory || !role || role.id === i.guild.id)
          throw new Error("The destination category is not configured.");
        const oldParent = i.channel.parentId, oldRole = ticket.staffRoleId;
        const oldOverwrite = i.channel.permissionOverwrites.cache?.get(oldRole);
        const expected = P.ViewChannel | P.SendMessages | P.ReadMessageHistory | P.AttachFiles;
        if (oldRole !== role.id && (!i.channel.permissionOverwrites.cache ||
            i.channel.permissionOverwrites.cache.has(role.id) ||
            (i.guild.roles.cache.has(oldRole) && (!oldOverwrite || oldOverwrite.allow.bitfield !== expected || oldOverwrite.deny.bitfield !== 0n))))
          throw new Error("Staff permission overwrites changed. Review them manually before moving.");
        if (oldRole !== role.id) await i.channel.permissionOverwrites.edit(role.id, { ViewChannel: true, SendMessages: true, ReadMessageHistory: true, AttachFiles: true });
        try {
          await i.channel.setParent(parent.id, { lockPermissions: false });
          if (oldOverwrite && oldRole !== role.id) await i.channel.permissionOverwrites.delete(oldRole);
        } catch (error) {
          await i.channel.setParent(oldParent, { lockPermissions: false }).catch(() => {});
          if (oldRole !== role.id) await i.channel.permissionOverwrites.delete(role.id).catch(() => {});
          throw error;
        }
        rollback = async () => {
          if (oldOverwrite && oldRole !== role.id) await i.channel.permissionOverwrites.edit(oldRole, { ViewChannel: true, SendMessages: true, ReadMessageHistory: true, AttachFiles: true });
          await i.channel.setParent(oldParent, { lockPermissions: false });
          if (oldRole !== role.id) await i.channel.permissionOverwrites.delete(role.id);
        };
        ticket.category = target.key; ticket.staffRoleId = role.id; ticket.claimedBy = null; ticket.status = "open";
      } else if (action === "note") {
        if (!value || value.length > 1000) throw new Error("Enter a note of at most 1000 characters.");
        (ticket.notes ||= []).push({ author: i.user.id, at: now(), text: value });
        detail = undefined;
      }
      (ticket.audit ||= []).push({ type: action, actor: i.user.id, at: now(), ...(detail ? { detail } : {}) });
      const previousCooldown = cfg.actionCooldowns?.[i.user.id];
      (cfg.actionCooldowns ||= {})[i.user.id] = now();
      try { await tickets.persist(); }
      catch (error) {
        Object.keys(ticket).forEach(k => delete ticket[k]); Object.assign(ticket, previous); save();
        if (previousCooldown === undefined) delete cfg.actionCooldowns[i.user.id]; else cfg.actionCooldowns[i.user.id] = previousCooldown;
        await rollback().catch(e => console.error("[ticket action rollback]", e.code || e.name));
        throw error;
      }
      const log = i.guild.channels.cache.get(cfg.logChannelId);
      if (log) await log.send({ content: `Ticket #${ticket.number}: ${action} by ${i.user.id}`, allowedMentions: { parse: [] } })
        .catch(e => console.error("[ticket action log]", e.code || e.name));
      if (action !== "note") await i.channel.send({ content: `Ticket updated: ${action}${detail ? " · " + detail : ""} · by ${i.user.id}`,
        allowedMentions: { parse: [] } }).catch(e => console.error("[ticket action notice]", e.code || e.name));
      await i.editReply(privateReply("Ticket updated."));
    } catch (e) {
      console.error("[ticket staff action]", e.code || e.name);
      await i.editReply(privateReply(e.message || "Could not update this ticket.")).catch(() => {});
    } finally { tickets.end(i.guild.id); }
    return true;
  }
  return { run };
}
module.exports = { createTicketManagement, staffMenu };
