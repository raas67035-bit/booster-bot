const { test } = require("node:test");
const assert = require("node:assert/strict");
const { Collection, PermissionFlagsBits: P } = require("discord.js");
const { client, cmds, G, PAGES, helpMessage, minorCheck } = require("../../index");

const OWNER = "100000000000000066", USER = "100000000000000099", BOT = "100000000000000088";
const gid = "100000000000000011", parent = "100000000000000012", logId = "100000000000000013";
const id = "100000000000000014";

test("all canonical listed commands are documented in help and the database tool is unlisted", () => {
  const documented = Object.values(PAGES).flatMap(({ rows }) => rows.map(([name]) => name));
  assert.equal(documented.length, new Set(documented).size);
  assert.ok(cmds.has("db"));
  assert.deepEqual(documented.sort(), [...new Set([...cmds.values()].map((cmd) => cmd.name))].filter((name) => name !== "db").sort());
});

test("Tickets has a dedicated help category", async () => {
  let payload;
  await cmds.get("help").fn({ author: { id: USER }, reply: async (p) => { payload = p; } }, ["Tickets"], ",");
  assert.equal(payload.files[0].name, "help-16.png");
  assert.ok(payload.components[0].toJSON().components[0].options.some((o) => o.label === "Tickets"));
  assert.equal(cmds.get("ticket").perm, P.ManageGuild);
});

test("General opens first and is first in menu and paging for both audiences", async (t) => {
  const prior = process.env.BOT_OWNER_ID;
  process.env.BOT_OWNER_ID = OWNER;
  t.after(() => { if (prior === undefined) delete process.env.BOT_OWNER_ID; else process.env.BOT_OWNER_ID = prior; });
  for (const userId of [OWNER, USER]) {
    for (const args of [[], ["1"], ["general"]]) {
      let payload;
      await cmds.get("help").fn({ author: { id: userId }, reply: async (p) => { payload = p; } }, args, ",");
      assert.equal(payload.files[0].name, "help-2.png");
      assert.equal(payload.content, undefined);
      const menu = payload.components[0].toJSON().components[0];
      assert.equal(menu.options[0].label, "General");
      assert.equal(menu.options.some((o) => o.label === "Safety"), userId === OWNER);
      const nav = payload.components[1].toJSON().components;
      assert.match(nav[1].label, /^1 \/ /);
      const next = Number(nav[2].custom_id.split(":").at(-1));
      assert.equal(helpMessage(next, userId, ",").components[0].toJSON().components[0].placeholder, userId === OWNER ? "Booster" : "Leveling");
    }
  }
});

test("configured bot owner can navigate a menu belonging to another member", async (t) => {
  const prior = process.env.BOT_OWNER_ID;
  process.env.BOT_OWNER_ID = OWNER;
  t.after(() => { if (prior === undefined) delete process.env.BOT_OWNER_ID; else process.env.BOT_OWNER_ID = prior; });
  let edits = 0, denied = 0;
  const interaction = client.listeners("interactionCreate")[0];
  const i = { customId: `help:go:${USER}:2`, isButton: () => true, isStringSelectMenu: () => false,
    message: { createdTimestamp: Date.now() }, guild: { id: gid }, user: { id: OWNER },
    deferUpdate: async () => {}, editReply: async () => { edits++; }, reply: async () => { denied++; } };
  await interaction(i);
  assert.equal(edits, 1);
  i.user.id = "100000000000000077";
  await interaction(i);
  assert.equal(denied, 1);
});

test("help navigation clears old owner text when switching pages", async (t) => {
  const prior = process.env.BOT_OWNER_ID;
  process.env.BOT_OWNER_ID = OWNER;
  t.after(() => { if (prior === undefined) delete process.env.BOT_OWNER_ID; else process.env.BOT_OWNER_ID = prior; });
  const interaction = client.listeners("interactionCreate")[0];
  for (const button of [true, false]) {
    let edited;
    const i = {
      customId: button ? `help:go:${OWNER}:1` : `help:menu:${OWNER}`,
      isButton: () => button, isStringSelectMenu: () => !button,
      values: ["1"], message: { createdTimestamp: Date.now(), content: "Owner commands: `,help owner`." },
      guild: { id: gid }, user: { id: OWNER },
      deferUpdate: async () => {}, editReply: async (payload) => { edited = payload; },
    };
    await interaction(i);
    assert.equal(edited.content, null);
    assert.equal(edited.files[0].name, "help-1.png");
    assert.equal(edited.components.length, 2);
  }
});

test("Anti-minor catches clear claims and does not treat common conversation as an age claim", () => {
  for (const text of ["I’m 16 years old", "I'm underage", "I am a minor", "I was born in " + (new Date().getFullYear() - 16),
    "15 years old", "16 m", "71 reversed", "I'm 15 and I said I was 22 before"]) assert.ok(minorCheck(text), text);
  for (const text of ["I'm 31 years old", "still in school", "underage policy", "i am a minor character", "reversed the list", "🔄 retry",
    "my brother is turning 16", "my daughter was born in 2014", "17.50", "I'm 16 points ahead", "17:30",
    "I'm 15 jk I'm 25", "> I'm 15\nThat was a quote", "```txt\nI'm 15\n```"]) assert.equal(minorCheck(text), null, text);
});

test("watched channels silently remove messages without an age and preserve age detections", async () => {
  const testGuild = "100000000000000121", testChannel = "100000000000000122";
  const alerts = [], replies = [];
  const guild = { id: testGuild, name: "Test Guild", channels: { cache: new Collection([[logId, { send: async (payload) => alerts.push(payload) }]]) } };
  G(testGuild).antiminor = { enabled: true, channels: [testChannel], mediaChannels: [], logChannel: logId };
  const dispatch = client.listeners("messageCreate")[0];
  let messageId = 0;
  const message = (content, extra = {}) => {
    let deleted = 0;
    return { msg: { id: String(++messageId), content, guild, channel: { id: testChannel, name: "intro" },
      author: { id: USER, username: "Tester", bot: false }, member: { permissions: { has: () => false } },
      attachments: new Collection(), stickers: new Collection(), reply: async (p) => replies.push(p),
      delete: async () => { deleted++; }, ...extra }, count: () => deleted };
  };
  for (const content of ["Dom daddy here looking for an obedient btm", "I'm underage", "25 kg", "17:30", "I'm 25 points ahead", "I'm 25% done", "room 25", "> I'm 25\nhello",
    "F18 fighter jet", "18 mV output", "25 US dollars", "25 BBC channels", "> F18 dms open\nhello"]) {
    const m = message(content);
    await dispatch(m.msg);
    assert.equal(m.count(), 1, content);
    assert.equal(alerts.length, 0, content);
    assert.equal(replies.length, 0, content);
  }
  for (const content of ["25", "25 m looking", "I'm 25 years old", "I'm 100", "25yo", "M25", "25b", "bottom25", "18+", "I'm twenty five and looking", "ho 25 anni", "dom daddy here looking for a btm 25", "dom daddy 25 looking for a btm", `I was born in ${new Date().getFullYear() - 25}`,
    "F18 dms openn", "F18 dms open helping everyonee", "18mv verse/top lf bottoms wya", "25 bbc looking for bottoms", "25 US bottom, looking to chat"]) {
    const m = message(content);
    await dispatch(m.msg);
    assert.equal(m.count(), 0, content);
    assert.equal(alerts.length, 0, content);
  }
  const minors = ["16 m looking", "F17 dms open", "17mv verse/top", "17 bbc looking for chat", "17 US bottom, looking to chat",
    "F18 dms open, but I'm 17 years old"];
  for (const [i, content] of minors.entries()) {
    const m = message(content);
    await dispatch(m.msg);
    assert.equal(m.count(), 1, content);
    assert.equal(alerts.length, i + 1, content);
  }
});

test("the age requirement applies to attachments, moderators, and edits in watched threads", async () => {
  const testGuild = "100000000000000131", testParent = "100000000000000132", threadId = "100000000000000133";
  const alerts = [];
  const guild = { id: testGuild, name: "Test Guild", channels: { cache: new Collection([[logId, { send: async (payload) => alerts.push(payload) }]]) } };
  G(testGuild).antiminor = { enabled: true, channels: [], mediaChannels: [testParent], logChannel: logId };
  const channel = { id: threadId, name: "thread", isThread: () => true, parentId: testParent };
  let deleted = 0, replied = 0;
  const after = { id: "100000000000000134", content: "hello https://example.com", guild, channel,
    author: { id: USER, username: "Tester", bot: false }, member: { permissions: { has: () => true } },
    attachments: new Collection([["image", {}]]), stickers: new Collection(),
    reply: async () => { replied++; }, delete: async () => { deleted++; } };
  await client.listeners("messageCreate")[0]({ ...after });
  await client.listeners("messageUpdate")[1]({ ...after, content: "25 m", editedTimestamp: 1 }, { ...after, editedTimestamp: 2 });
  assert.equal(deleted, 2);
  assert.equal(replied, 0);
  assert.equal(alerts.length, 0);
  await client.listeners("messageCreate")[0]({ ...after, content: "25 m" });
  await client.listeners("messageUpdate")[1]({ ...after, editedTimestamp: 2 },
    { ...after, content: "F18 dms open", editedTimestamp: 3 });
  assert.equal(deleted, 2);
});

test("an edited message in a watched thread is checked and a failed deletion is visible to moderators", async () => {
  const alerts = [];
  const logger = { send: async (payload) => { alerts.push(payload); return payload; } };
  const guild = { id: gid, name: "Test Guild", channels: { cache: new Collection([[logId, logger]]) } };
  G(gid).antiminor = { enabled: true, channels: [parent], mediaChannels: [], logChannel: logId };
  const channel = { id, name: "thread", isThread: () => true, parentId: parent };
  let deletions = 0;
  const previous = { content: "hello", guild, channel };
  const after = { ...previous, id, author: { id: USER, username: "Tester" }, content: ",help i'm 15",
    delete: async () => { deletions++; throw Object.assign(new Error("cannot delete"), { code: 50013 }); } };
  await client.listeners("messageUpdate")[1](previous, after);
  assert.equal(deletions, 1);
  assert.equal(alerts.length, 1);
  assert.match(alerts[0].content, /Couldn't remove/);
  assert.deepEqual(alerts[0].allowedMentions.parse, []);
  assert.ok(alerts[0].files[0].attachment.length);
});

test("Safety buttons reject foreign messages and duplicate handling", async () => {
  client.user = { id: BOT };
  let edits = 0, denied = 0;
  const interaction = client.listeners("interactionCreate")[0];
  const i = { customId: `am:ignore:${USER}`, isButton: () => true, guild: { id: gid },
    message: { id, author: { id: USER }, embeds: [] }, user: { id: OWNER },
    memberPermissions: { has: (permission) => permission === P.BanMembers },
    deferUpdate: async () => {}, editReply: async () => { edits++; }, reply: async () => { denied++; },
  };
  await interaction(i);
  assert.equal(edits, 0);
  i.message.author.id = BOT;
  await interaction(i);
  await interaction(i);
  assert.equal(edits, 1);
  assert.equal(denied, 1);
});

test("moderation never changes the current channel when given a mistyped target", async () => {
  let changed = 0, replies = 0;
  const m = { guild: { id: gid, roles: { everyone: {} }, channels: { cache: new Collection() } },
    channel: { permissionOverwrites: { edit: async () => { changed++; } } },
    author: { id: USER, username: "Tester" }, reply: async () => { replies++; } };
  for (const cmd of ["lock", "unlock", "hide", "unhide", "stickymessage"]) {
    m.content = "," + cmd + " #missing";
    await cmds.get(cmd).fn(m, ["#missing"], ",");
  }
  assert.equal(changed, 0);
  assert.equal(replies, 5);
});

test("owner help confirms access and lists hidden commands only in DM", async (t) => {
  const prior = process.env.BOT_OWNER_ID;
  process.env.BOT_OWNER_ID = OWNER;
  t.after(() => { if (prior === undefined) delete process.env.BOT_OWNER_ID; else process.env.BOT_OWNER_ID = prior; });
  const dispatch = client.listeners("messageCreate")[0];
  const replies = [], dms = [];
  const send = async (p) => dms.push(p.content);
  const base = { content: ",help owner", guild: { id: gid }, channel: { id },
    reply: async (p) => replies.push(p.content) };
  await dispatch({ ...base, author: { id: USER, send } });
  assert.match(replies.at(-1), /^Owner access is not active/);
  assert.equal(dms.length, 0);

  await dispatch({ ...base, author: { id: OWNER, send } });
  assert.equal(replies.at(-1), "Owner commands sent by DM.");
  assert.match(dms[0], /^Owner access is active/);
  for (const command of ["booster", "antiminor", "study", "db export", "db read"]) {
    assert.ok(dms[0].includes("`," + command + "`"), command);
  }

  await dispatch({ ...base, guild: null, content: ",HELP owner", author: { id: OWNER } });
  assert.equal(replies.at(-1), dms[0]);
  await dispatch({ ...base, author: { id: OWNER, send: async () => { throw new Error("DMs closed"); } } });
  assert.match(replies.at(-1), /Open a DM with the bot/);
});
