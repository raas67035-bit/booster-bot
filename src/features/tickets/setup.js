const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelSelectMenuBuilder, RoleSelectMenuBuilder,
  ChannelType, ModalBuilder, TextInputBuilder, TextInputStyle, PermissionFlagsBits: P,
} = require("discord.js");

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
          new ButtonBuilder().setCustomId(selectId("refresh", owner)).setLabel("Refresh").setStyle(ButtonStyle.Secondary)),
      ],
      allowedMentions,
    };
  }

  async function run(i) {
    if (!i.customId?.startsWith("ticketsetup:")) return false;
    const [, action, owner, source] = i.customId.split(":");
    const modal = i.isModalSubmit?.() === true;
    const sourceMessage = i.message;
    if (!i.guild || !client.user?.id || !sourceMessage || sourceMessage.author?.id !== client.user.id ||
        (modal && sourceMessage.id !== source)) return true;
    if (i.user?.id !== owner || !(i.memberPermissions?.has(P.ManageGuild) || isOwner(i.user.id))) {
      await i.reply(privateReply("Only the panel owner with Manage Server can change these settings.")); return true;
    }
    const cfg = tickets.config(i.guild.id);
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
    if (!((["category", "destination"].includes(action) && i.isChannelSelectMenu?.()) ||
          (action === "staff" && i.isRoleSelectMenu?.()) ||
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
      await i.editReply(panel(i.guild, owner, notice));
    } catch (error) {
      console.error("[ticket setup]", error.code || error.name);
      await i.editReply(panel(i.guild, owner, "Could not complete that action. Check the bot's permissions, configuration and storage.")).catch(() => {});
    } finally { busy.delete(key); }
    return true;
  }

  return { panel, run };
}
module.exports = { createTicketSetup };
