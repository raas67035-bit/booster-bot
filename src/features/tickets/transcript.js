const escape = (value) => String(value ?? "").replace(/[&<>"']/g, c =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

async function collectAttachments(messages, request = fetch) {
  const data = new Map();
  let total = 0;
  for (const message of messages) for (const attachment of message.attachments?.values?.() || []) {
    if (data.has(attachment.url)) continue;
    const url = new URL(attachment.url);
    if (url.protocol !== "https:" || !["cdn.discordapp.com", "media.discordapp.net"].includes(url.hostname) ||
        url.port || url.username || url.password)
      throw new Error("Cannot archive an attachment from an untrusted host.");
    if (!Number.isFinite(attachment.size) || attachment.size < 0 || total + attachment.size > 5 * 1024 * 1024)
      throw new Error("Attachments exceed the 5 MiB transcript limit.");
    const response = await request(url, { redirect: "error", signal: AbortSignal.timeout(15000) });
    if (!response.ok || !response.body) throw new Error("An attachment could not be downloaded.");
    const parts = [];
    for await (const chunk of response.body) {
      total += chunk.length;
      if (total > 5 * 1024 * 1024) throw new Error("Attachments exceed the 5 MiB transcript limit.");
      parts.push(Buffer.from(chunk));
    }
    data.set(attachment.url, Buffer.concat(parts).toString("base64"));
  }
  return data;
}

async function readHistory(channel) {
  const all = [];
  let before;
  do {
    const page = await channel.messages.fetch({ limit: 100, before, cache: false });
    all.push(...page.values());
    if (page.size < 100) break;
    const next = page.reduce((oldest, m) => oldest === undefined || BigInt(m.id) < BigInt(oldest) ? m.id : oldest, undefined);
    if (!next || next === before) throw new Error("Incomplete ticket history");
    before = next;
  } while (true);
  return all.sort((a, b) => BigInt(a.id) < BigInt(b.id) ? -1 : 1);
}

function messageData(m) {
  return {
    id: m.id, author: m.author?.tag || m.author?.username || "unknown", authorId: m.author?.id,
    timestamp: Number.isFinite(m.createdTimestamp) ? new Date(m.createdTimestamp).toISOString() : null,
    editedAt: m.editedTimestamp ? new Date(m.editedTimestamp).toISOString() : null,
    content: m.content || "", replyTo: m.reference?.messageId || null,
    attachments: [...(m.attachments?.values?.() || [])].map(a => ({ name: a.name, url: a.url, size: a.size })),
    embeds: (m.embeds || []).map(e => typeof e.toJSON === "function" ? e.toJSON() : e),
  };
}

function renderTranscript(guild, ticket, channel, messages, attachmentData = new Map()) {
  const data = messages.map(messageData);
  const blocks = data.map(m => `<article><header><strong>${escape(m.author)}</strong> (${escape(m.authorId)}) · ${escape(m.timestamp)}${m.editedAt ? ` · edited ${escape(m.editedAt)}` : ""}</header>
  ${m.replyTo ? `<p>Reply to: ${escape(m.replyTo)}</p>` : ""}<pre>${escape(m.content)}</pre>
  ${m.attachments.map(a => attachmentData.has(a.url)
    ? `<p>Attachment: <a download="${escape(a.name || "attachment")}" href="data:application/octet-stream;base64,${attachmentData.get(a.url)}">${escape(a.name || "attachment")}</a></p>`
    : `<p>Attachment: ${escape(a.name)} · ${escape(a.url)}</p>`).join("")}
  ${m.embeds.length ? `<pre>Embeds: ${escape(JSON.stringify(m.embeds, null, 2))}</pre>` : ""}</article>`).join("\n");
  const edits = escape(JSON.stringify(ticket.edits || [], null, 2));
  return Buffer.from(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Ticket ${escape(ticket.number)}</title>
<style>body{font:15px system-ui;max-width:900px;margin:32px auto;padding:0 16px}article{border-top:1px solid #ccc;padding:12px 0}pre{white-space:pre-wrap;overflow-wrap:anywhere}</style></head><body>
<h1>Ticket ${escape(ticket.number)} · ${escape(guild.name)}</h1><p>Channel: ${escape(channel.id)} · Creator: ${escape(ticket.ownerId)} · Created: ${escape(ticket.openedAt ? new Date(ticket.openedAt).toISOString() : "unknown")}</p>
${blocks}<h2>Observed edits</h2><p>Only edits observed while the bot was running are included.</p><pre>${edits}</pre></body></html>`, "utf8");
}

module.exports = { readHistory, renderTranscript, messageData, collectAttachments };
