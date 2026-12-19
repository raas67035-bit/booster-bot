const { ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType, PermissionFlagsBits: P,
  StringSelectMenuBuilder, ModalBuilder, TextInputBuilder, TextInputStyle, AttachmentBuilder } = require("discord.js");
const { CATEGORIES, profile, validQuestions } = require("./profiles");
const { readHistory, renderTranscript, messageData, collectAttachments } = require("./transcript");
const { staffMenu } = require("./management");

const noMentions = { parse: [] };
const isActive = ticket => ["open", "claimed", "waiting"].includes(ticket.status);
const FIRST_MESSAGE_TIMEOUT_MS = 20 * 60 * 1000;
const reply = (content) => ({ content, flags: 64, allowedMentions: noMentions });
const buttons = (...items) => new ActionRowBuilder().addComponents(items.map(([id, label, style]) =>
  new ButtonBuilder().setCustomId("ticket:" + id).setLabel(label).setStyle(style)));
const panelComponents = () => [new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
  .setCustomId("ticket:category").setPlaceholder("Choose a ticket category")
  .addOptions(Object.entries(CATEGORIES).map(([value, label]) => ({ label, value }))))];
const controls = (closed) => [buttons(
  ...(closed ? [["reopen", "Reopen", ButtonStyle.Success], ["delete", "Delete", ButtonStyle.Danger]]
    : [["claim", "Claim", ButtonStyle.Secondary], ["close", "Close", ButtonStyle.Danger]]),
), ...(!closed ? staffMenu() : [])];
const stateFor = (guild) => (guild.tickets ||= {
  categoryId: null, staffRoleId: null, panelChannelId: null, panelMessageId: null,
  title: "Support", description: "Press the button below to open a private ticket.", next: 1, channels: {},
});

function createTickets({ getGuild, save, durable, client, now = Date.now }) {
  const pending = new Set();
  let feedback;
  const config = (id) => {
    const state = stateFor(getGuild(id));
    state.channels ||= {};
    return state;
  };
  const persist = async () => { save(); await durable(); };
  const staff = (i, roleId) => Boolean(i.memberPermissions?.has(P.ManageGuild) ||
    (roleId && i.member?.roles?.cache?.has(roleId)));
  const audit = (ticket, type, actor, detail) => {
    (ticket.audit ||= []).push({ type, actor: actor || null, at: now(), ...(detail ? { detail } : {}) });
  };
  async function logEvent(guild, cfg, ticket, text) {
    const log = guild.channels.cache.get(cfg.logChannelId);
    if (!log) return;
    try { await log.send({ content: `Ticket #${ticket.number}: ${text}`, allowedMentions: noMentions }); }
    catch (error) { console.error("[ticket log]", error.code || error.name); }
  }

  async function archiveTicket(guild, cfg, ticket, channel) {
    const archive = guild.channels.cache.get(cfg.archiveChannelId);
    if (!archive || archive.type !== ChannelType.GuildText ||
        !archive.permissionsFor(client.user)?.has([P.ViewChannel, P.SendMessages, P.AttachFiles, P.ReadMessageHistory]))
      throw new Error("Configure an accessible staff archive channel with View, Send, Attach Files and Read History permissions.");
    if (!guild.roles.everyone || !archive.permissionsFor(guild.roles.everyone) ||
        archive.permissionsFor(guild.roles.everyone).has(P.ViewChannel))
      throw new Error("The staff archive must be hidden from @everyone.");
    if (archive.id === channel.id || !channel.permissionsFor(client.user)?.has([P.ViewChannel, P.ReadMessageHistory]))
      throw new Error("Cannot read this ticket's history or use it as the archive.");
    const messages = await readHistory(channel);
    const attachments = await collectAttachments(messages);
    const file = renderTranscript(guild, ticket, channel, messages, attachments);
    if (file.length > 8 * 1024 * 1024) throw new Error("Transcript exceeds the 8 MiB archive limit.");
    const attachment = new AttachmentBuilder(file, { name: `ticket-${ticket.number}-transcript.html` });
    const sent = await archive.send({ content: `Transcript for ticket #${ticket.number} · creator ${ticket.ownerId}`,
      files: [attachment], allowedMentions: noMentions });
    const previous = ticket.transcript;
    ticket.transcript = { channelId: archive.id, messageId: sent.id, at: now() };
    try { await persist(); }
    catch (error) { ticket.transcript = previous; save(); throw error; }
    try {
      const user = await client.users.fetch(ticket.ownerId);
      await user.send({ content: `Transcript for ticket #${ticket.number}.`,
        files: [new AttachmentBuilder(file, { name: `ticket-${ticket.number}-transcript.html` })], allowedMentions: noMentions });
      ticket.transcript.dmDelivered = true;
    } catch (error) {
      ticket.transcript.dmDelivered = false;
      console.error("[ticket transcript DM]", error.code || error.name);
    }
    await persist();
  }

  async function publish(guild, channel) {
    const cfg = config(guild.id);
    if (!guild.channels.cache.get(cfg.categoryId) || guild.channels.cache.get(cfg.categoryId).type !== ChannelType.GuildCategory)
      throw new Error("Choose a valid ticket category first.");
    if (!cfg.staffRoleId || !guild.roles.cache.has(cfg.staffRoleId) || cfg.staffRoleId === guild.id)
      throw new Error("Choose a valid staff role first.");
    const embed = { title: cfg.title, description: cfg.description, color: cfg.panelColor ?? 0x5865f2 };
    if (cfg.panelImage) embed.image = { url: cfg.panelImage };
    const sent = await channel.send({ embeds: [embed],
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
  async function retryArchive(guild, channel) {
    const cfg = config(guild.id), ticket = cfg.channels[channel.id];
    if (!ticket || ticket.status !== "closed") throw new Error("This channel is not a closed ticket.");
    const key = guild.id + ":mutation";
    if (pending.has(key)) throw new Error("Another ticket action is in progress.");
    pending.add(key);
    try {
      await archiveTicket(guild, cfg, ticket, channel);
      ticket.transcriptPending = false;
      await persist();
    } finally { pending.delete(key); }
  }

  function onMessage(message) {
    const ticket = getGuild(message.guild.id).tickets?.channels?.[message.channelId];
    if (!ticket || !isActive(ticket) || message.author.bot || message.webhookId || message.system) return;
    let changed = false;
    if (ticket.firstMessageDueAt && message.author.id === ticket.ownerId) {
      delete ticket.firstMessageDueAt; changed = true;
    }
    if (ticket.status === "waiting" && message.author.id === ticket.ownerId) {
      ticket.status = ticket.claimedBy ? "claimed" : "open"; changed = true;
    }
    const roles = message.member?.roles?.cache;
    if (!ticket.firstResponseAt && message.author.id !== ticket.ownerId &&
        (roles?.has(ticket.staffRoleId) || message.member?.permissions?.has(P.ManageGuild))) {
      ticket.firstResponseAt = now(); ticket.firstResponder = message.author.id; changed = true;
    }
    ticket.lastActivityAt = now(); ticket.inactivityWarnedFor = null; changed = true;
    if (changed) save();
  }

  async function onEdit(before, after) {
    if (!after.guild || before.content == null || before.content === after.content) return;
    const ticket = getGuild(after.guild.id).tickets?.channels?.[after.channelId];
    if (!ticket || !isActive(ticket)) return;
    (ticket.edits ||= []).push({ before: messageData(before), after: messageData(after) });
    await persist();
  }

  async function expireUnanswered(guild) {
    const entries = getGuild(guild.id).tickets?.channels;
    const key = guild.id + ":mutation";
    for (const [id, ticket] of Object.entries(entries || {})) {
      const due = () => isActive(ticket) && ticket.firstMessageDueAt > 0 && ticket.firstMessageDueAt <= now();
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
        try { await archiveTicket(guild, config(guild.id), ticket, channel); ticket.transcriptPending = false; }
        catch (e) { ticket.transcriptPending = true; console.error("[ticket transcript]", e.code || e.name); }
        if (!due()) continue;
        await channel.permissionOverwrites.edit(ticket.ownerId, { SendMessages: false });
        const restore = () => channel.permissionOverwrites.edit(ticket.ownerId, { SendMessages: true });
        if (!due()) { await restore(); continue; }
        const previousStatus = ticket.status;
        ticket.status = "closed"; ticket.closedAt = now(); audit(ticket, "auto_closed", null);
        try { await persist(); }
        catch (e) { ticket.status = previousStatus; delete ticket.closedAt; ticket.audit.pop(); save(); await restore(); throw e; }
        await logEvent(guild, config(guild.id), ticket, "closed automatically after no first message");
        await channel.send({ content: "Ticket closed automatically: the creator did not send a first message within 20 minutes.",
          components: controls(true), allowedMentions: noMentions });
        await feedback?.request(guild, id, ticket);
      } catch (e) {
        if (e.code === 10003) { delete entries[id]; save(); }
        else console.error("[ticket inactivity]", id, e.code || e.name);
      } finally { pending.delete(key); }
    }
  }

  async function expireInactive(guild) {
    const cfg = getGuild(guild.id).tickets;
    if (!cfg || !Number.isInteger(cfg.inactivityHours) || cfg.inactivityHours < 1 || cfg.inactivityHours > 720) return;
    const delay = cfg.inactivityHours * 3600000;
    const warning = (cfg.warningMinutes || 30) * 60000;
    if (warning >= delay || warning < 60000) return;
    const key = guild.id + ":mutation";
    for (const [id, ticket] of Object.entries(cfg.channels || {})) {
      if (!isActive(ticket) || ticket.firstMessageDueAt || !Number.isFinite(ticket.lastActivityAt) ||
          ticket.lastActivityAt + delay - warning > now() || pending.has(key)) continue;
      pending.add(key);
      try {
        const channel = await guild.channels.fetch(id);
        if (!channel || channel.type !== ChannelType.GuildText ||
            !channel.permissionsFor(client.user)?.has([P.ViewChannel, P.ReadMessageHistory, P.SendMessages])) continue;
        // Recover any human activity missed during downtime before warning or closing.
        const baseline = ticket.lastActivityAt;
        let before, latest = baseline;
        while (true) {
          const page = await channel.messages.fetch({ limit: 100, before, cache: false });
          for (const message of page.values()) {
            if (!message.author?.bot && !message.webhookId && !message.system && Number.isFinite(message.createdTimestamp))
              latest = Math.max(latest, message.createdTimestamp);
          }
          if (page.size < 100 || [...page.values()].some(m => m.createdTimestamp <= baseline)) break;
          const next = page.reduce((oldest, m) => oldest === undefined || BigInt(m.id) < BigInt(oldest) ? m.id : oldest, undefined);
          if (!next || next === before) throw new Error("Incomplete ticket history");
          before = next;
        }
        if (latest > ticket.lastActivityAt) { ticket.lastActivityAt = latest; ticket.inactivityWarnedFor = null; await persist(); }
        const deadline = ticket.lastActivityAt + delay;
        if (!isActive(ticket) || ticket.firstMessageDueAt || deadline - warning > now()) continue;
        if (ticket.inactivityWarnedFor !== deadline) {
          await channel.send({ content: `This ticket will close for inactivity in at least ${cfg.warningMinutes || 30} minutes. Send a message to keep it open.`,
            allowedMentions: noMentions });
          ticket.inactivityWarnedFor = deadline; ticket.inactivityCloseAt = Math.max(deadline, now() + warning); await persist();
          continue;
        }
        if (ticket.inactivityCloseAt > now()) continue;
        const activity = ticket.lastActivityAt;
        try { await archiveTicket(guild, cfg, ticket, channel); ticket.transcriptPending = false; }
        catch (e) { ticket.transcriptPending = true; console.error("[ticket transcript]", e.code || e.name); }
        if (!isActive(ticket) || ticket.lastActivityAt !== activity) continue;
        await channel.permissionOverwrites.edit(ticket.ownerId, { SendMessages: false });
        if (ticket.lastActivityAt !== activity) {
          await channel.permissionOverwrites.edit(ticket.ownerId, { SendMessages: true }); continue;
        }
        const old = ticket.status; ticket.status = "closed"; ticket.closedAt = now(); audit(ticket, "inactive_closed", null);
        try { await persist(); }
        catch (e) { ticket.status = old; delete ticket.closedAt; ticket.audit.pop(); save();
          await channel.permissionOverwrites.edit(ticket.ownerId, { SendMessages: true }); throw e; }
        await logEvent(guild, cfg, ticket, "closed after inactivity");
        await channel.send({ content: "Ticket closed automatically after inactivity.", components: controls(true), allowedMentions: noMentions });
        await feedback?.request(guild, id, ticket);
      } catch (e) { console.error("[ticket inactivity]", id, e.code || e.name); }
      finally { pending.delete(key); }
    }
  }

  async function run(i) {
    if (!i.customId?.startsWith("ticket:")) return false;
    if (!i.guild || !i.user) return true;
    const cfg = config(i.guild.id);
    let action = i.customId.slice(7), selected, answers = [];
    if (action === "category" && i.isStringSelectMenu?.()) {
      selected = profile(cfg, i.values?.[0]);
      if (i.channelId !== cfg.panelChannelId || i.message?.id !== cfg.panelMessageId ||
          i.message?.author?.id !== client.user?.id || !selected) {
        await i.reply(reply("This ticket panel is no longer active.")); return true;
      }
      if (!validQuestions(selected.questions)) { await i.reply(reply("This category is not configured correctly.")); return true; }
      if (selected.questions.length) {
        const form = new ModalBuilder().setCustomId(`ticket:answers:${selected.key}:${i.user.id}:${i.message.id}:${selected.revision}`)
          .setTitle(selected.label);
        selected.questions.forEach((q, index) => form.addComponents(new ActionRowBuilder().addComponents(
          new TextInputBuilder().setCustomId("q" + index).setLabel(q).setStyle(TextInputStyle.Paragraph)
            .setRequired(true).setMaxLength(1000))));
        await i.showModal(form); return true;
      }
      action = "open";
    } else if (action.startsWith("answers:") && i.isModalSubmit?.()) {
      const [, category, owner, messageId, revision] = action.split(":");
      selected = profile(cfg, category);
      if (!selected || owner !== i.user.id || messageId !== cfg.panelMessageId ||
          i.channelId !== cfg.panelChannelId || i.message?.id !== messageId || i.message?.author?.id !== client.user?.id ||
          String(selected.revision) !== revision || !validQuestions(selected.questions) || !selected.questions.length) {
        await i.reply(reply("This form has expired. Open the current ticket panel again.")); return true;
      }
      try { answers = selected.questions.map((q, index) => ({ question: q, answer: i.fields.getTextInputValue("q" + index).trim() })); }
      catch { await i.reply(reply("The category questions changed. Open the panel again.")); return true; }
      if (answers.some(a => !a.answer || a.answer.length > 1000)) {
        await i.reply(reply("Please answer all questions.")); return true;
      }
      action = "open";
    } else if (action.startsWith("closeReason:") && i.isModalSubmit?.()) {
      const [, owner, channel] = action.split(":");
      if (owner !== i.user.id || channel !== i.channelId) { await i.reply(reply("This form has expired.")); return true; }
      action = "confirmclose";
    } else if (!i.isButton?.()) return true;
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
        const blacklistUsers = Array.isArray(cfg.blacklistUsers) ? cfg.blacklistUsers : [];
        const blacklistRoles = Array.isArray(cfg.blacklistRoles) ? cfg.blacklistRoles : [];
        const roles = i.member?.roles?.cache ?? i.member?.roles;
        if (blacklistRoles.length && !roles) { await i.editReply(reply("Could not verify your roles. Please try again.")); return true; }
        if (blacklistUsers.includes(i.user.id) || blacklistRoles.some(id => roles?.has?.(id) || (Array.isArray(roles) && roles.includes(id)))) {
          await i.editReply(reply("You cannot open a ticket. Contact a server administrator.")); return true;
        }
        const limit = Number.isInteger(cfg.openLimit) && cfg.openLimit >= 1 && cfg.openLimit <= 10 ? cfg.openLimit : 1;
        let openCount = 0, firstOpen;
        for (const [id, ticket] of Object.entries(cfg.channels)) {
          if (ticket.ownerId !== i.user.id || !isActive(ticket)) continue;
          try {
            const channel = await i.guild.channels.fetch(id);
            if (channel) { openCount++; firstOpen ||= id; continue; }
          } catch (e) {
            if (e.code !== 10003) { await i.editReply(reply("Unable to check your existing tickets. Please try again.")); return true; }
          }
          delete cfg.channels[id]; await persist();
        }
        if (openCount >= limit) { await i.editReply(reply(`You already have an open ticket: <#${firstOpen}> (limit ${limit}).`)); return true; }
        const cooldown = Number.isInteger(cfg.cooldownSeconds) ? cfg.cooldownSeconds : 30;
        if (Number.isFinite(cfg.lastOpened?.[i.user.id]) && cfg.lastOpened[i.user.id] + cooldown * 1000 > now()) {
          await i.editReply(reply("Please wait before opening another ticket.")); return true;
        }
        const parent = i.guild.channels.cache.get(selected?.categoryId || cfg.categoryId);
        const role = i.guild.roles.cache.get(selected?.staffRoleId || cfg.staffRoleId);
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
          category: selected?.key || "support", answers, openedAt: now(), lastActivityAt: now(),
          firstMessageDueAt: now() + FIRST_MESSAGE_TIMEOUT_MS };
        audit(cfg.channels[channel.id], "opened", i.user.id);
        const previousOpen = cfg.lastOpened?.[i.user.id];
        (cfg.lastOpened ||= {})[i.user.id] = now();
        cfg.next = number + 1;
        try { await persist(); }
        catch (error) {
          delete cfg.channels[channel.id]; cfg.next = number;
          if (previousOpen === undefined) delete cfg.lastOpened[i.user.id]; else cfg.lastOpened[i.user.id] = previousOpen;
          save();
          await channel.delete("Ticket storage failed").catch((e) => console.error("[ticket cleanup]", channel.id, e.code || e.name));
          throw error;
        }
        try {
          await channel.send({ content: `<@${i.user.id}> ${cfg.notifyStaff ? `<@&${role.id}> ` : ""}Your ticket is open. Send your first message within 20 minutes to keep it open.`,
            ...(answers.length ? { embeds: [{ title: selected.label,
              fields: answers.map(a => ({ name: a.question, value: a.answer })) }] } : {}),
            components: controls(false), allowedMentions: { parse: [], users: [i.user.id], roles: cfg.notifyStaff ? [role.id] : [] } });
        } catch (e) {
          console.error("[ticket welcome]", channel.id, e.code || e.name);
          await i.editReply(reply(`Ticket created: <#${channel.id}>. The bot could not send its controls; contact staff.`)); return true;
        }
        await logEvent(i.guild, cfg, cfg.channels[channel.id], `opened by ${i.user.id} in ${channel.id}`);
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
    if (!isStaff && !(["close", "confirmclose", "reason"].includes(action) && entry.ownerId === i.user.id)) {
      await i.reply(reply("Only ticket staff can do that.")); return true;
    }
    if (action === "close") {
      if (!isActive(entry)) { await i.reply(reply("This ticket is already closed.")); return true; }
      await i.reply({ ...reply("Close this ticket?"), components: [buttons(
        ["confirmclose", "Confirm close", ButtonStyle.Danger],
        ["reason", "Close with reason", ButtonStyle.Secondary])] });
      return true;
    }
    if (action === "reason") {
      const form = new ModalBuilder().setCustomId(`ticket:closeReason:${i.user.id}:${i.channelId}`).setTitle("Close ticket");
      form.addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("reason")
        .setLabel("Reason (optional)").setStyle(TextInputStyle.Paragraph).setRequired(false).setMaxLength(1000)));
      await i.showModal(form); return true;
    }
    if (action === "delete") {
      if (entry.status !== "closed") { await i.reply(reply("Close the ticket first.")); return true; }
      await i.reply({ ...reply("Delete this ticket permanently?"), components: [buttons(["confirmdelete", "Confirm delete", ButtonStyle.Danger])] });
      return true;
    }
    if (!["claim", "confirmclose", "reopen", "confirmdelete"].includes(action)) return true;
    const key = i.guild.id + ":mutation";
    if (pending.has(key)) { await i.reply(reply("A ticket action is already in progress.")); return true; }
    pending.add(key);
    try {
      await i.deferReply({ flags: 64 });
      if (action === "claim") {
        if (!isActive(entry)) { await i.editReply(reply("This ticket is closed.")); return true; }
        if (entry.claimedBy) { await i.editReply(reply(`Already claimed by <@${entry.claimedBy}>.`)); return true; }
        const oldStatus = entry.status;
        entry.claimedBy = i.user.id; entry.status = "claimed";
        audit(entry, "claimed", i.user.id);
        try { await persist(); } catch (e) { entry.claimedBy = null; entry.status = oldStatus; entry.audit.pop(); save(); throw e; }
        await logEvent(i.guild, cfg, entry, `claimed by ${i.user.id}`);
        await i.channel.send({ content: `Ticket claimed by <@${i.user.id}>.`, allowedMentions: noMentions })
          .catch((e) => console.error("[ticket claim notice]", e.code || e.name));
        await i.editReply(reply("Ticket claimed.")); return true;
      }
      if (action === "confirmdelete") {
        if (entry.status !== "closed") { await i.editReply(reply("Close the ticket first.")); return true; }
        const archive = i.guild.channels.cache.get(entry.transcript?.channelId);
        if (entry.transcriptPending || !archive || !entry.transcript?.messageId ||
            !(await archive.messages.fetch(entry.transcript.messageId))) {
          await i.editReply(reply("A saved transcript must be available before this ticket can be deleted.")); return true;
        }
        entry.deletionPending = true; audit(entry, "delete_requested", i.user.id);
        try { await persist(); }
        catch (e) { delete entry.deletionPending; entry.audit.pop(); save(); throw e; }
        try { await i.channel.delete("Ticket deleted by staff"); }
        catch (e) {
          if (e.code !== 10003) { delete entry.deletionPending; save(); await persist(); throw e; }
        }
        entry.status = "deleted"; delete entry.deletionPending; audit(entry, "deleted", i.user.id);
        await persist();
        await logEvent(i.guild, cfg, entry, `deleted by ${i.user.id}`);
        return true;
      }
      const closing = action === "confirmclose";
      if (closing ? !isActive(entry) : entry.status !== "closed") {
        await i.editReply(reply(closing ? "This ticket is already closed." : "This ticket is already open.")); return true;
      }
      if (!closing) {
        let openCount = 0;
        const limit = Number.isInteger(cfg.openLimit) && cfg.openLimit >= 1 && cfg.openLimit <= 10 ? cfg.openLimit : 1;
        for (const [id, row] of Object.entries(cfg.channels)) {
          if (id === i.channelId || row.ownerId !== entry.ownerId || !isActive(row)) continue;
          try {
            if (await i.guild.channels.fetch(id)) {
              openCount++; continue;
            }
          } catch (e) {
            if (e.code !== 10003) {
              await i.editReply(reply("Unable to check existing tickets. Please try again.")); return true;
            }
          }
          delete cfg.channels[id]; await persist();
        }
        if (openCount >= limit) { await i.editReply(reply("This member has reached the open ticket limit.")); return true; }
      }
      if (closing) {
        await i.channel.permissionOverwrites.edit(entry.ownerId, { SendMessages: false });
        try { await archiveTicket(i.guild, cfg, entry, i.channel); entry.transcriptPending = false; }
        catch (e) { entry.transcriptPending = true; console.error("[ticket transcript]", e.code || e.name); }
      } else await i.channel.permissionOverwrites.edit(entry.ownerId, { SendMessages: true });
      const old = entry.status; entry.status = closing ? "closed" : "open";
      const previousDeadline = entry.firstMessageDueAt;
      const oldClosedAt = entry.closedAt;
      const oldFeedback = entry.feedback, historyLength = (entry.feedbackHistory || []).length;
      if (!closing && oldFeedback) { (entry.feedbackHistory ||= []).push(oldFeedback); delete entry.feedback; }
      entry.closedAt = closing ? now() : null;
      const reason = closing && i.isModalSubmit?.() ? i.fields.getTextInputValue("reason").trim() : "";
      audit(entry, closing ? "closed" : "reopened", i.user.id, reason);
      if (!closing) delete entry.firstMessageDueAt;
      try { await persist(); }
      catch (e) {
        entry.status = old;
        entry.closedAt = oldClosedAt; entry.audit.pop();
        if (!closing && oldFeedback) { entry.feedback = oldFeedback; entry.feedbackHistory.length = historyLength; }
        if (!closing && previousDeadline) entry.firstMessageDueAt = previousDeadline;
        save();
        await i.channel.permissionOverwrites.edit(entry.ownerId, { SendMessages: closing }).catch(() => {});
        throw e;
      }
      await logEvent(i.guild, cfg, entry, `${closing ? "closed" : "reopened"} by ${i.user.id}`);
      try {
        await i.channel.send({ content: closing ? "Ticket closed." : "Ticket reopened.", components: controls(closing), allowedMentions: noMentions });
      } catch (e) {
        console.error("[ticket controls]", e.code || e.name);
        await i.editReply(reply("Ticket updated, but controls could not be posted. Staff can use ,ticket controls."));
        if (closing) await feedback?.request(i.guild, i.channelId, entry);
        return true;
      }
      await i.editReply(reply(closing
        ? entry.transcriptPending ? "Ticket closed. The transcript is pending; configure the private archive before deleting."
          : entry.transcript?.dmDelivered === false ? "Ticket closed and archived. The transcript DM could not be delivered." : "Ticket closed."
        : "Ticket reopened."));
      if (closing) await feedback?.request(i.guild, i.channelId, entry);
    } catch (e) {
      console.error("[ticket action]", e.code || e.name);
      await i.editReply(reply(e.message || "Could not complete the action. Check permissions and storage.")).catch(() => {});
    } finally { pending.delete(key); }
    return true;
  }
  async function reconcileDeletes(guild) {
    const entries = getGuild(guild.id).tickets?.channels;
    for (const [id, entry] of Object.entries(entries || {})) {
      const key = guild.id + ":mutation";
      if (!entry.deletionPending || pending.has(key)) continue;
      pending.add(key);
      try {
        const channel = await guild.channels.fetch(id);
        if (channel) { delete entry.deletionPending; await persist(); continue; }
        entry.status = "deleted"; delete entry.deletionPending; await persist();
      } catch (error) {
        if (error.code === 10003) { entry.status = "deleted"; delete entry.deletionPending; await persist(); }
        else console.error("[ticket delete recovery]", error.code || error.name);
      } finally { pending.delete(key); }
    }
  }
  async function onChannelDelete(channel) {
    const cfg = getGuild(channel.guild.id).tickets, entry = cfg?.channels?.[channel.id];
    if (!entry || entry.status === "deleted" || entry.deletionPending) return;
    entry.status = "deleted"; entry.deletedExternally = true;
    audit(entry, "deleted_externally", null);
    await persist();
    await logEvent(channel.guild, cfg, entry, "channel deleted outside the ticket controls");
  }
  async function onMemberLeave(member) {
    const cfg = getGuild(member.guild.id).tickets;
    for (const [id, entry] of Object.entries(cfg?.channels || {})) {
      if (entry.ownerId !== member.id || !isActive(entry)) continue;
      audit(entry, "owner_left", member.id); await persist();
      await logEvent(member.guild, cfg, entry, "creator left the server");
      const channel = member.guild.channels.cache.get(id);
      if (channel) await channel.send({ content: "The ticket creator left the server.", allowedMentions: noMentions }).catch(() => {});
    }
  }
  return { config, persist, publish, postControls, retryArchive, run, onMessage, onEdit, onChannelDelete, onMemberLeave, expireUnanswered, expireInactive, reconcileDeletes,
    begin: guildId => { const key = guildId + ":mutation"; if (pending.has(key)) return false; pending.add(key); return true; },
    end: guildId => { pending.delete(guildId + ":mutation"); },
    setFeedback: value => { feedback = value; } };
}
module.exports = { createTickets };
