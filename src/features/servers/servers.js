const { ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder } = require("discord.js");

const PAGE_SIZE = 25;
const ID = /^\d{15,20}$/;

function createServerManager({ client, isOwner, resolveOwner, getDb, save, durable }) {
  let storageTail = Promise.resolve();
  const pending = new Set();
  const leaveJobs = new Map();
  const blacklist = () => Array.isArray(getDb().serverBlacklist) ? getDb().serverBlacklist.filter((id) => ID.test(id)) : [];
  const isBlacklisted = (id) => blacklist().includes(id);

  function leave(guild) {
    if (leaveJobs.has(guild.id)) return leaveJobs.get(guild.id);
    const job = Promise.resolve().then(() => guild.leave()).finally(() => leaveJobs.delete(guild.id));
    leaveJobs.set(guild.id, job);
    return job;
  }

  async function setBlacklisted(id, blocked) {
    const job = storageTail.then(async () => {
      const state = getDb(), previous = state.serverBlacklist;
      const ids = new Set(blacklist());
      if (blocked) ids.add(id); else ids.delete(id);
      state.serverBlacklist = [...ids];
      save();
      try { await durable(); }
      catch (error) {
        if (getDb() === state) { state.serverBlacklist = previous; save(); }
        throw error;
      }
    });
    storageTail = job.catch(() => {});
    return job;
  }

  function panel(ownerId, view = "joined", requestedPage = 0, selectedId = "", notice = "") {
    const blocked = new Set(blacklist());
    const entries = view === "blocked"
      ? [...blocked].map((id) => ({ id, name: client.guilds.cache.get(id)?.name || id }))
      : [...client.guilds.cache.values()].map((guild) => ({ id: guild.id, name: guild.name }));
    entries.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
    const pages = Math.max(1, Math.ceil(entries.length / PAGE_SIZE));
    const page = Math.max(0, Math.min(Number.isSafeInteger(requestedPage) ? requestedPage : 0, pages - 1));
    if (!entries.some((entry) => entry.id === selectedId)) selectedId = "";
    const selected = entries.find((entry) => entry.id === selectedId);
    const suffix = `${ownerId}:${view}:${page}`;
    const rows = [];
    const visible = entries.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
    if (visible.length) {
      const menu = new StringSelectMenuBuilder().setCustomId(`servers:select:${suffix}`).setPlaceholder("Select a server")
        .addOptions(visible.map((entry) => ({ label: (entry.name || entry.id).slice(0, 100), value: entry.id,
          description: entry.id, default: entry.id === selectedId })));
      rows.push(new ActionRowBuilder().addComponents(menu));
    }
    const nav = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`servers:prev:${suffix}`).setLabel("Previous").setStyle(ButtonStyle.Secondary).setDisabled(page === 0),
      new ButtonBuilder().setCustomId(`servers:next:${suffix}`).setLabel("Next").setStyle(ButtonStyle.Secondary).setDisabled(page + 1 >= pages),
      new ButtonBuilder().setCustomId(`servers:joined:${suffix}`).setLabel("Joined").setStyle(view === "joined" ? ButtonStyle.Primary : ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`servers:blocked:${suffix}`).setLabel("Blacklist").setStyle(view === "blocked" ? ButtonStyle.Primary : ButtonStyle.Secondary),
    );
    rows.push(nav);
    if (selected) {
      const target = `${suffix}:${selected.id}`;
      const actions = new ActionRowBuilder();
      if (client.guilds.cache.has(selected.id)) actions.addComponents(new ButtonBuilder().setCustomId(`servers:leave:${target}`).setLabel("Leave server").setStyle(ButtonStyle.Danger));
      actions.addComponents(blocked.has(selected.id)
        ? new ButtonBuilder().setCustomId(`servers:unblock:${target}`).setLabel("Remove from blacklist").setStyle(ButtonStyle.Secondary)
        : new ButtonBuilder().setCustomId(`servers:block:${target}`).setLabel("Blacklist and leave").setStyle(ButtonStyle.Danger));
      rows.push(actions);
    }
    return { content: ["**Server management**", `${view === "joined" ? "Joined servers" : "Blacklisted servers"}: ${entries.length} · page ${page + 1}/${pages}`,
      selected ? `Selected: ${selected.name} (${selected.id})` : "Select a server to manage it.", notice].filter(Boolean).join("\n"),
      components: rows, allowedMentions: { parse: [] } };
  }

  async function open(message) {
    await resolveOwner();
    if (!isOwner(message.author.id)) return;
    const payload = panel(message.author.id);
    try { return await (message.guild ? message.author.send(payload) : message.reply(payload)); }
    catch { return; }
  }

  async function onInteraction(interaction) {
    if (!interaction.customId?.startsWith("servers:")) return false;
    if (interaction.guild || interaction.guildId || !client.user?.id || interaction.message?.author?.id !== client.user.id) return true;
    await resolveOwner();
    const [, action, ownerId, view, rawPage, target] = interaction.customId.split(":");
    if (!ID.test(ownerId || "") || interaction.user.id !== ownerId || !isOwner(ownerId) || !["joined", "blocked"].includes(view)) {
      await interaction.reply({ content: "This panel is restricted to the bot owner.", flags: 64 }).catch(() => {});
      return true;
    }
    const page = /^\d+$/.test(rawPage || "") ? Number(rawPage) : 0;
    if (action === "select") {
      const id = interaction.values?.[0];
      const allowed = view === "joined" ? client.guilds.cache.has(id) : isBlacklisted(id);
      await interaction.update(panel(ownerId, view, page, allowed ? id : ""));
      return true;
    }
    if (["prev", "next", "joined", "blocked"].includes(action)) {
      const newView = action === "joined" || action === "blocked" ? action : view;
      const newPage = newView !== view ? 0 : page + (action === "prev" ? -1 : action === "next" ? 1 : 0);
      await interaction.update(panel(ownerId, newView, newPage));
      return true;
    }
    if (!["leave", "block", "unblock"].includes(action) || !ID.test(target || "")) return true;
    const guild = client.guilds.cache.get(target);
    if ((action === "unblock" && !isBlacklisted(target)) || (action !== "unblock" && !guild)) {
      await interaction.update(panel(ownerId, view, page, "", "That server is no longer available."));
      return true;
    }
    if (pending.has(target)) {
      await interaction.reply({ content: "An action is already in progress for this server.", flags: 64 });
      return true;
    }
    pending.add(target);
    try {
      await interaction.deferUpdate();
      let notice;
      if (action === "unblock") {
        await setBlacklisted(target, false);
        notice = `Removed ${target} from the blacklist.`;
      } else {
        if (action === "block") await setBlacklisted(target, true);
        try { await leave(guild); notice = action === "block" ? `Blacklisted and left ${target}.` : `Left ${target}.`; }
        catch { notice = action === "block" ? `Blacklisted ${target}, but could not leave the server.` : `Could not leave ${target}.`; }
      }
      await interaction.editReply(panel(ownerId, view, page, "", notice));
    } catch (error) {
      console.error("[servers]", error.code || error.name);
      await interaction.editReply(panel(ownerId, view, page, "", "Could not confirm the action. Check storage and retry."));
    } finally { pending.delete(target); }
    return true;
  }

  async function leaveIfBlacklisted(guild) {
    if (!isBlacklisted(guild.id)) return false;
    try { await leave(guild); }
    catch (error) { console.error("[blacklisted server leave]", error.code || error.name); }
    return true;
  }

  return { open, onInteraction, leaveIfBlacklisted, isBlacklisted };
}

module.exports = { createServerManager };
