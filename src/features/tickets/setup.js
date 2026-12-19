const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelSelectMenuBuilder, RoleSelectMenuBuilder,
  ChannelType, ModalBuilder, TextInputBuilder, TextInputStyle, PermissionFlagsBits: P, StringSelectMenuBuilder,
} = require("discord.js");
const { CATEGORIES, profile, validQuestions } = require("./profiles");

const allowedMentions = { parse: [] };
const privateReply = (content) => ({ content, flags: 64, allowedMentions });
const clip = (text, max) => text.length > max ? text.slice(0, max - 1) + "…" : text;

function createTicketSetup({ client, tickets, isOwner, save }) {
  const busy = new Set();
  const row = (...components) => new ActionRowBuilder().addComponents(components);
  const selectId = (action, owner) => `ticketsetup:${action}:${owner}`;

  function panel(guild, owner, notice = "") {
    const cfg = tickets.config(guild.id);
    const category = guild.channels.cache.get(cfg.categoryId);
    const role = guild.roles.cache.get(cfg.staffRoleId);
    const destination = guild.channels.cache.get(cfg.setupPanelChannelId || cfg.panelChannelId);
    const validCategory = category?.type === ChannelType.GuildCategory;
    const validRole = role && role.id !== guild.id;
    const validDestination = destination?.type === ChannelType.GuildText;
    const channelSelect = (action, placeholder, type) => row(new ChannelSelectMenuBuilder()
      .setCustomId(selectId(action, owner)).setPlaceholder(placeholder).setChannelTypes(type).setMinValues(1).setMaxValues(1));
    return {
      content: notice || null,
      embeds: [{
        title: "🎫 Ticket setup",
        description: "Choose a category, staff role and panel channel using the menus. Edit the panel text, then publish it.",
        color: 0xeb459e,
        fields: [
          { name: "Ticket category", value: validCategory ? `<#${category.id}>` : "Not selected", inline: true },
          { name: "Staff role", value: validRole ? `<@&${role.id}>` : "Not selected", inline: true },
          { name: "Panel channel", value: validDestination ? `<#${destination.id}>` : "Not selected", inline: true },
          { name: "Panel title", value: clip(cfg.title || "Support", 256) },
          { name: "Panel description", value: clip(cfg.description || "Press the button below to open a private ticket.", 1000) },
          { name: "Published panel", value: cfg.panelChannelId ? `<#${cfg.panelChannelId}>` : "Not published" },
        ],
        footer: { text: "New tickets close after 20 minutes only if their creator never posts." },
      }],
      components: [
        channelSelect("category", "Choose ticket category", ChannelType.GuildCategory),
        row(new RoleSelectMenuBuilder().setCustomId(selectId("staff", owner)).setPlaceholder("Choose staff role").setMinValues(1).setMaxValues(1)),
        channelSelect("destination", "Choose panel channel", ChannelType.GuildText),
        row(new ButtonBuilder().setCustomId(selectId("text", owner)).setLabel("Edit panel text").setStyle(ButtonStyle.Secondary),
          new ButtonBuilder().setCustomId(selectId("publish", owner)).setLabel("Publish panel").setStyle(ButtonStyle.Primary),
          new ButtonBuilder().setCustomId(selectId("advanced", owner)).setLabel("Advanced").setStyle(ButtonStyle.Secondary),
          new ButtonBuilder().setCustomId(selectId("refresh", owner)).setLabel("Refresh").setStyle(ButtonStyle.Secondary)),
      ],
      allowedMentions,
    };
  }

  function advanced(guild, owner, notice = "") {
    const cfg = tickets.config(guild.id);
    return { content: notice || null, embeds: [{ title: "🎫 Advanced ticket setup", color: 0xeb459e,
      description: "Configure category-specific staff and questions, archival and access restrictions.",
      fields: [
        { name: "Archive", value: cfg.archiveChannelId ? `<#${cfg.archiveChannelId}>` : "Not configured", inline: true },
        { name: "Action log", value: cfg.logChannelId ? `<#${cfg.logChannelId}>` : "Not configured", inline: true },
        { name: "Open limit", value: String(cfg.openLimit || 1), inline: true },
        { name: "Staff notifications", value: cfg.notifyStaff ? "On" : "Off", inline: true },
      ] }],
      components: [
        row(new StringSelectMenuBuilder().setCustomId(selectId("profile", owner)).setPlaceholder("Configure a ticket category")
          .addOptions(Object.entries(CATEGORIES).map(([value, label]) => ({ value, label })))),
        row(new ChannelSelectMenuBuilder().setCustomId(selectId("archive", owner)).setPlaceholder("Choose private transcript archive").setChannelTypes(ChannelType.GuildText)),
        row(new ChannelSelectMenuBuilder().setCustomId(selectId("log", owner)).setPlaceholder("Choose action log channel").setChannelTypes(ChannelType.GuildText)),
        row(new ButtonBuilder().setCustomId(selectId("general", owner)).setLabel("Limits & notifications").setStyle(ButtonStyle.Secondary),
          new ButtonBuilder().setCustomId(selectId("blacklist", owner)).setLabel("Blacklist").setStyle(ButtonStyle.Secondary),
          new ButtonBuilder().setCustomId(selectId("appearance", owner)).setLabel("Color & image").setStyle(ButtonStyle.Secondary),
          new ButtonBuilder().setCustomId(selectId("back", owner)).setLabel("Back").setStyle(ButtonStyle.Secondary)),
      ], allowedMentions };
  }

  function profilePanel(guild, owner, category, notice = "") {
    const cfg = tickets.config(guild.id), data = profile(cfg, category);
    const suffix = `:${category}`;
    return { content: notice || null, embeds: [{ title: `🎫 ${data.label} settings`, color: 0xeb459e,
      description: "Choose category-specific staff and destination, then add up to five questions.",
      fields: [
        { name: "Staff role", value: data.staffRoleId ? `<@&${data.staffRoleId}>` : "Not selected", inline: true },
        { name: "Ticket category", value: data.categoryId ? `<#${data.categoryId}>` : "Not selected", inline: true },
        { name: "Questions", value: data.questions.length ? clip(data.questions.map((q, i) => `${i + 1}. ${q}`).join("\n"), 1000) : "None" },
      ] }],
      components: [
        row(new RoleSelectMenuBuilder().setCustomId(selectId("profileStaff", owner) + suffix).setPlaceholder("Choose category staff")),
        row(new ChannelSelectMenuBuilder().setCustomId(selectId("profileCategory", owner) + suffix).setPlaceholder("Choose ticket destination").setChannelTypes(ChannelType.GuildCategory)),
        row(new ButtonBuilder().setCustomId(selectId("questions", owner) + suffix).setLabel("Edit questions").setStyle(ButtonStyle.Secondary),
          new ButtonBuilder().setCustomId(selectId("advanced", owner)).setLabel("Back").setStyle(ButtonStyle.Secondary)),
      ], allowedMentions };
  }

  async function run(i) {
    if (!i.customId?.startsWith("ticketsetup:")) return false;
    const [, action, owner, source, modalProfile] = i.customId.split(":");
    const modal = i.isModalSubmit?.() === true;
    const category = modal ? modalProfile : source;
    const sourceMessage = i.message;
    if (!i.guild || !client.user?.id || !sourceMessage || sourceMessage.author?.id !== client.user.id ||
        (modal && sourceMessage.id !== source)) return true;
    if (i.user?.id !== owner || !(i.memberPermissions?.has(P.ManageGuild) || isOwner(i.user.id))) {
      await i.reply(privateReply("Only the panel owner with Manage Server can change these settings.")); return true;
    }
    const cfg = tickets.config(i.guild.id);
    if (action === "profile" && i.isStringSelectMenu?.()) {
      if (!Object.hasOwn(CATEGORIES, i.values?.[0])) { await i.reply(privateReply("Choose a valid category.")); return true; }
      await i.update(profilePanel(i.guild, owner, i.values[0])); return true;
    }
    if (["advanced", "back"].includes(action) && i.isButton?.()) {
      await i.update(action === "advanced" ? advanced(i.guild, owner) : panel(i.guild, owner)); return true;
    }
    if (action === "text" && i.isButton?.()) {
      const form = new ModalBuilder().setCustomId(`ticketsetup:save:${owner}:${sourceMessage.id}`).setTitle("Edit ticket panel");
      form.addComponents(
        row(new TextInputBuilder().setCustomId("title").setLabel("Panel title").setStyle(TextInputStyle.Short)
          .setRequired(true).setMaxLength(256).setValue(cfg.title || "Support")),
        row(new TextInputBuilder().setCustomId("description").setLabel("Panel description").setStyle(TextInputStyle.Paragraph)
          .setRequired(true).setMaxLength(2000).setValue(cfg.description || "Press the button below to open a private ticket.")),
      );
      await i.showModal(form); return true;
    }
    if (["questions", "general", "blacklist", "appearance"].includes(action) && i.isButton?.()) {
      if (action === "questions" && !Object.hasOwn(CATEGORIES, category)) return true;
      const form = new ModalBuilder().setCustomId(`ticketsetup:${action}Save:${owner}:${sourceMessage.id}${action === "questions" ? ":" + category : ""}`)
        .setTitle({ questions: "Category questions", general: "Ticket limits", blacklist: "Ticket blacklist", appearance: "Panel appearance" }[action]);
      const add = (id, label, value, max, required = false, style = TextInputStyle.Short) => {
        const field = new TextInputBuilder().setCustomId(id).setLabel(label).setStyle(style).setRequired(required).setMaxLength(max);
        if (value) field.setValue(value);
        form.addComponents(row(field));
      };
      if (action === "questions") add("questions", "One question per line (maximum five)", profile(cfg, category).questions.join("\n"), 229, false, TextInputStyle.Paragraph);
      if (action === "general") {
        add("limit", "Open tickets per user (1–10)", String(cfg.openLimit || 1), 2, true);
        add("notify", "Notify staff: on or off", cfg.notifyStaff ? "on" : "off", 3, true);
        add("cooldown", "Opening cooldown in seconds (0–3600)", String(cfg.cooldownSeconds ?? 30), 4, true);
        add("inactive", "Inactivity hours (0 disables)", String(cfg.inactivityHours || 0), 4, true);
        add("warning", "Warning minutes before closing", String(cfg.warningMinutes ?? 30), 4, true);
      }
      if (action === "blacklist") {
        add("users", "Blocked user IDs, separated by commas", (cfg.blacklistUsers || []).join(","), 1000, false, TextInputStyle.Paragraph);
        add("roles", "Blocked role IDs, separated by commas", (cfg.blacklistRoles || []).join(","), 1000, false, TextInputStyle.Paragraph);
      }
      if (action === "appearance") {
        add("color", "Panel color: hex, e.g. 5865f2", (cfg.panelColor ?? 0x5865f2).toString(16).padStart(6, "0"), 7, true);
        add("image", "Panel image URL (HTTPS, optional)", cfg.panelImage || "", 1000);
      }
      await i.showModal(form); return true;
    }
    if (!((["category", "destination"].includes(action) && i.isChannelSelectMenu?.()) ||
          (action === "staff" && i.isRoleSelectMenu?.()) ||
          (["archive", "log", "profileCategory"].includes(action) && i.isChannelSelectMenu?.()) ||
          (action === "profileStaff" && i.isRoleSelectMenu?.()) ||
          (["questionsSave", "generalSave", "blacklistSave", "appearanceSave"].includes(action) && modal) ||
          (action === "save" && modal) ||
          (["publish", "refresh"].includes(action) && i.isButton?.()))) return true;

    const key = i.guild.id;
    if (busy.has(key)) { await i.reply(privateReply("A ticket setup change is already in progress. Try again.")); return true; }
    busy.add(key);
    try {
      let changes = {};
      if (action === "category" || action === "destination") {
        const channel = i.guild.channels.cache.get(i.values?.[0]);
        if (!channel || channel.type !== (action === "category" ? ChannelType.GuildCategory : ChannelType.GuildText)) {
          await i.reply(privateReply("That channel is no longer available. Refresh and try again.")); return true;
        }
        changes[action === "category" ? "categoryId" : "setupPanelChannelId"] = channel.id;
      } else if (action === "staff") {
        const role = i.guild.roles.cache.get(i.values?.[0]);
        if (!role || role.id === i.guild.id) {
          await i.reply(privateReply("Choose a valid staff role other than @everyone.")); return true;
        }
        changes.staffRoleId = role.id;
      } else if (["archive", "log"].includes(action)) {
        const channel = i.guild.channels.cache.get(i.values?.[0]);
        if (!channel || channel.type !== ChannelType.GuildText) {
          await i.reply(privateReply("Choose a valid text channel.")); return true;
        }
        if (action === "archive" && (!i.guild.roles.everyone || !channel.permissionsFor(i.guild.roles.everyone) ||
            channel.permissionsFor(i.guild.roles.everyone).has(P.ViewChannel))) {
          await i.reply(privateReply("Choose an archive channel hidden from @everyone.")); return true;
        }
        changes[action === "archive" ? "archiveChannelId" : "logChannelId"] = channel.id;
      } else if (["profileStaff", "profileCategory", "questionsSave"].includes(action)) {
        if (!Object.hasOwn(CATEGORIES, category)) { await i.reply(privateReply("Choose a valid category.")); return true; }
        const profiles = structuredClone(cfg.profiles || {}), target = profiles[category] ||= {};
        if (action === "profileStaff") {
          const role = i.guild.roles.cache.get(i.values?.[0]);
          if (!role || role.id === i.guild.id) { await i.reply(privateReply("Choose a valid staff role.")); return true; }
          target.staffRoleId = role.id;
        } else if (action === "profileCategory") {
          const channel = i.guild.channels.cache.get(i.values?.[0]);
          if (!channel || channel.type !== ChannelType.GuildCategory) { await i.reply(privateReply("Choose a valid category.")); return true; }
          target.categoryId = channel.id;
        } else {
          const input = i.fields.getTextInputValue("questions").trim();
          const questions = input ? input.split("\n").map(q => q.trim()) : [];
          if (!validQuestions(questions)) { await i.reply(privateReply("Use up to five questions, each at most 45 characters.")); return true; }
          target.questions = questions; target.revision = (target.revision || 0) + 1;
        }
        changes.profiles = profiles;
      } else if (action === "generalSave") {
        const limit = Number(i.fields.getTextInputValue("limit"));
        const notify = i.fields.getTextInputValue("notify").trim().toLowerCase();
        const cooldown = Number(i.fields.getTextInputValue("cooldown"));
        const inactive = Number(i.fields.getTextInputValue("inactive"));
        const warning = Number(i.fields.getTextInputValue("warning"));
        if (!Number.isInteger(limit) || limit < 1 || limit > 10 || !["on", "off"].includes(notify) ||
            !Number.isInteger(cooldown) || cooldown < 0 || cooldown > 3600 ||
            !Number.isInteger(inactive) || inactive < 0 || inactive > 720 ||
            !Number.isInteger(warning) || warning < 1 || (inactive && warning >= inactive * 60) || warning > 43200) {
          await i.reply(privateReply("Check the limit, cooldown, inactivity hours and warning interval.")); return true;
        }
        changes = { openLimit: limit, notifyStaff: notify === "on", cooldownSeconds: cooldown,
          inactivityHours: inactive, warningMinutes: warning };
      } else if (action === "blacklistSave") {
        const parse = value => value.split(/[\s,]+/).filter(Boolean);
        const users = parse(i.fields.getTextInputValue("users")), roles = parse(i.fields.getTextInputValue("roles"));
        if ([...users, ...roles].some(id => !/^\d{15,20}$/.test(id)) ||
            roles.some(id => !i.guild.roles.cache.has(id) || id === i.guild.id)) {
          await i.reply(privateReply("Enter valid user and server role IDs.")); return true;
        }
        changes = { blacklistUsers: [...new Set(users)], blacklistRoles: [...new Set(roles)] };
      } else if (action === "appearanceSave") {
        const color = i.fields.getTextInputValue("color").trim().replace(/^#/, "");
        const image = i.fields.getTextInputValue("image").trim();
        let url;
        try { if (image) url = new URL(image); } catch {}
        if (!/^[0-9a-f]{6}$/i.test(color) || (image && (!url || url.protocol !== "https:" || url.username || url.password))) {
          await i.reply(privateReply("Enter a six-digit hex color and an optional HTTPS image URL.")); return true;
        }
        changes = { panelColor: parseInt(color, 16), panelImage: image || null };
      } else if (action === "save") {
        const title = i.fields.getTextInputValue("title").trim();
        const description = i.fields.getTextInputValue("description").trim();
        if (!title || title.length > 256 || !description || description.length > 2000) {
          await i.reply(privateReply("Enter a valid title and description.")); return true;
        }
        changes = { title, description };
      }

      await i.deferUpdate();
      let notice = "";
      if (Object.keys(changes).length) {
        const previous = Object.fromEntries(Object.keys(changes).map((field) => [field, cfg[field]]));
        Object.assign(cfg, changes);
        try { await tickets.persist(); }
        catch (error) {
          for (const field of Object.keys(changes)) if (cfg[field] === changes[field]) cfg[field] = previous[field];
          save(); throw error;
        }
        notice = "Settings saved. Publish the panel to apply its appearance.";
      } else if (action === "publish") {
        const destination = i.guild.channels.cache.get(cfg.setupPanelChannelId || cfg.panelChannelId);
        if (!destination || destination.type !== ChannelType.GuildText) {
          await i.editReply(panel(i.guild, owner, "Choose a valid panel channel first.")); return true;
        }
        if (i.guild.channels.cache.get(cfg.categoryId)?.type !== ChannelType.GuildCategory ||
            !i.guild.roles.cache.has(cfg.staffRoleId) || cfg.staffRoleId === i.guild.id) {
          await i.editReply(panel(i.guild, owner, "Choose a valid ticket category and staff role first.")); return true;
        }
        await tickets.publish(i.guild, destination);
        notice = `Panel published in <#${destination.id}>. The previous panel is now inactive.`;
      }
      const target = ["profileStaff", "profileCategory", "questionsSave"].includes(action)
        ? profilePanel(i.guild, owner, category, notice)
        : ["archive", "log", "generalSave", "blacklistSave", "appearanceSave"].includes(action)
          ? advanced(i.guild, owner, notice) : panel(i.guild, owner, notice);
      await i.editReply(target);
    } catch (error) {
      console.error("[ticket setup]", error.code || error.name);
      await i.editReply(panel(i.guild, owner, "Could not complete that action. Check the bot's permissions, configuration and storage.")).catch(() => {});
    } finally { busy.delete(key); }
    return true;
  }

  return { panel, run };
}
module.exports = { createTicketSetup };
