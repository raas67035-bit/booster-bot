const { ActionRowBuilder, ButtonBuilder, ButtonStyle, ModalBuilder, TextInputBuilder, TextInputStyle } = require("discord.js");
const reply = content => ({ content, flags: 64, allowedMentions: { parse: [] } });

function createTicketFeedback({ client, getDb, tickets, save, now = Date.now }) {
  async function request(guild, id, ticket) {
    try {
      const user = await client.users.fetch(ticket.ownerId);
      const row = new ActionRowBuilder().addComponents([1,2,3,4,5].map(n =>
        new ButtonBuilder().setCustomId(`ticketfeedback:${guild.id}:${id}:${ticket.closedAt}:${n}`)
          .setLabel(String(n)).setStyle(ButtonStyle.Secondary)));
      await user.send({ content: `Rate ticket #${ticket.number} from 1 to 5. You can add an optional comment.`, components: [row] });
    } catch (error) { console.error("[ticket feedback DM]", error.code || error.name); }
  }

  async function run(i) {
    if (!i.customId?.startsWith("ticketfeedback:")) return false;
    const [, guildId, id, closedAt, rating, mode] = i.customId.split(":");
    const ticket = getDb().guilds?.[guildId]?.tickets?.channels?.[id], score = Number(rating);
    if (i.guild || !ticket || ticket.ownerId !== i.user?.id || i.message?.author?.id !== client.user?.id ||
        !["closed", "deleted"].includes(ticket.status) || String(ticket.closedAt) !== closedAt || !Number.isInteger(score) || score < 1 || score > 5) {
      await i.reply(reply("This feedback request is no longer available.")); return true;
    }
    if (ticket.feedback) { await i.reply(reply("Feedback for this ticket has already been submitted.")); return true; }
    if (!mode && i.isButton?.()) {
      const form = new ModalBuilder().setCustomId(`ticketfeedback:${guildId}:${id}:${closedAt}:${score}:save`).setTitle("Ticket feedback");
      form.addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("comment")
        .setLabel("Comment (optional)").setStyle(TextInputStyle.Paragraph).setRequired(false).setMaxLength(1000)));
      await i.showModal(form); return true;
    }
    if (mode !== "save" || !i.isModalSubmit?.()) return true;
    await i.deferReply({ flags: 64 });
    if (ticket.feedback) { await i.editReply(reply("Feedback has already been submitted.")); return true; }
    ticket.feedback = { score, comment: i.fields.getTextInputValue("comment").trim(), at: now(), staffId: ticket.claimedBy || ticket.firstResponder || null };
    try { await tickets.persist(); }
    catch (error) { delete ticket.feedback; save(); await i.editReply(reply("Could not save feedback. Please try again.")); return true; }
    await i.editReply(reply("Thank you for your feedback."));
    return true;
  }
  return { request, run };
}

function ticketStats(cfg) {
  const rows = Object.values(cfg.channels || {}), active = t => ["open", "claimed", "waiting"].includes(t.status);
  const avg = values => values.length ? values.reduce((a,b) => a+b,0) / values.length : null;
  const durations = (start, end) => rows.filter(t => Number.isFinite(t[start]) && Number.isFinite(t[end]) && t[end] >= t[start]).map(t => t[end]-t[start]);
  const categories = {}, agents = {};
  for (const t of rows) {
    const category = t.category || "support"; categories[category] = (categories[category] || 0) + 1;
    const agent = t.claimedBy || t.firstResponder;
    if (agent) {
      const data = agents[agent] ||= { assigned: 0, closed: 0, ratings: [] };
      data.assigned++; if (["closed","deleted"].includes(t.status)) data.closed++;
    }
    for (const rating of [...(t.feedbackHistory || []), ...(t.feedback ? [t.feedback] : [])])
      if (rating.staffId) (agents[rating.staffId] ||= { assigned: 0, closed: 0, ratings: [] }).ratings.push(rating.score);
  }
  for (const value of Object.values(agents)) { value.averageRating = avg(value.ratings); delete value.ratings; }
  return { open: rows.filter(active).length, closed: rows.filter(t => ["closed","deleted"].includes(t.status)).length,
    averageFirstResponseMs: avg(durations("openedAt","firstResponseAt")), averageResolutionMs: avg(durations("openedAt","closedAt")),
    categories, agents };
}
module.exports = { createTicketFeedback, ticketStats };
