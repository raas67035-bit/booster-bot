const { ChannelType } = require("discord.js");
const { CATEGORIES, validQuestions } = require("./profiles");

function createConfigCommand({ tickets, save, getChannel, getRole, idOf }) {
  const say = (m, content) => m.reply({ content, allowedMentions: { parse: [] } });
  return async function configure(m, args) {
    const cfg = tickets.config(m.guild.id);
    const sub = (args[0] || "").toLowerCase();
    const { channels, ...settings } = cfg;
    const next = structuredClone(settings);
    if (sub === "limit") {
      const n = Number(args[1]);
      if (!Number.isInteger(n) || n < 1 || n > 10) return say(m, "Choose an open ticket limit from 1 to 10.");
      next.openLimit = n;
    } else if (sub === "actioncooldown") {
      const n = Number(args[1]);
      if (!Number.isInteger(n) || n < 0 || n > 60) return say(m, "Choose an action cooldown from 0 to 60 seconds.");
      next.actionCooldownSeconds = n;
    } else if (sub === "archive" || sub === "log") {
      const channel = getChannel(m, args[1]);
      if (!channel || channel.type !== ChannelType.GuildText) return say(m, "Choose a text channel.");
      if (sub === "archive" && (!m.guild.roles.everyone || !channel.permissionsFor(m.guild.roles.everyone) ||
          channel.permissionsFor(m.guild.roles.everyone).has("ViewChannel")))
        return say(m, "Choose an archive hidden from @everyone.");
      next[sub === "archive" ? "archiveChannelId" : "logChannelId"] = channel.id;
    } else if (sub === "notify") {
      if (!["on", "off"].includes(args[1])) return say(m, "Choose on or off.");
      next.notifyStaff = args[1] === "on";
    } else if (sub === "color") {
      if (!/^#?[0-9a-f]{6}$/i.test(args[1] || "")) return say(m, "Use a six-digit color such as #5865f2.");
      next.panelColor = parseInt(args[1].replace("#", ""), 16);
    } else if (sub === "image") {
      if (args[1] === "off") next.panelImage = null;
      else {
        let url;
        try { url = new URL(args[1]); } catch { return say(m, "Choose an HTTPS image URL or off."); }
        if (url.protocol !== "https:" || url.username || url.password || url.href.length > 2048)
          return say(m, "Choose an HTTPS image URL or off.");
        next.panelImage = url.href;
      }
    } else if (sub === "profile") {
      const key = (args[1] || "").toLowerCase(), field = (args[2] || "").toLowerCase();
      if (!Object.hasOwn(CATEGORIES, key)) return say(m, "Choose support, bug, partnership or other.");
      const entry = (next.profiles ||= {})[key] ||= {};
      if (field === "staff") {
        const role = getRole(m, args[3]);
        if (!role || role.id === m.guild.id) return say(m, "Choose a valid staff role other than @everyone.");
        entry.staffRoleId = role.id;
      } else if (field === "category") {
        const channel = getChannel(m, args[3]);
        if (!channel || channel.type !== ChannelType.GuildCategory) return say(m, "Choose a Discord category by ID.");
        entry.categoryId = channel.id;
      } else if (field === "questions") {
        const input = args.slice(3).join(" ").trim();
        const questions = input.toLowerCase() === "off" ? [] : input.split("|").map(q => q.trim());
        if (!validQuestions(questions)) return say(m, "Use up to five questions separated by |; each must fit in 45 characters.");
        entry.questions = questions; entry.revision = (entry.revision || 0) + 1;
      } else return say(m, "Use profile <support|bug|partnership|other> <staff|category|questions> <value>.");
    } else if (sub === "blacklist") {
      const kind = args[1], operation = args[2];
      if (!["user", "role"].includes(kind) || !["add", "remove"].includes(operation))
        return say(m, "Use blacklist <user|role> <add|remove> <mention or ID>.");
      const id = idOf(args[3]);
      if (!id || (kind === "role" && (!m.guild.roles.cache.has(id) || id === m.guild.id)))
        return say(m, "Choose a valid user or server role.");
      const key = kind === "user" ? "blacklistUsers" : "blacklistRoles";
      const values = new Set(Array.isArray(next[key]) ? next[key] : []);
      if (operation === "add") values.add(id); else values.delete(id);
      next[key] = [...values];
    } else return say(m, "Use ,ticket config <profile|limit|actioncooldown|blacklist|archive|log|notify|color|image> …");
    // Keep the ticket map object intact while other event handlers hold references.
    const keys = Object.keys(next).filter(key => JSON.stringify(next[key]) !== JSON.stringify(settings[key]));
    const previous = Object.fromEntries(keys.map(key => [key, cfg[key]]));
    for (const key of keys) cfg[key] = next[key];
    try { await tickets.persist(); }
    catch (error) {
      for (const key of keys) if (cfg[key] === next[key]) cfg[key] = previous[key];
      save(); return say(m, "Could not save the ticket configuration.");
    }
    return say(m, "Ticket configuration saved. Republish the panel to apply appearance changes.");
  };
}
module.exports = { createConfigCommand };
