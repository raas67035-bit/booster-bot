const { test } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { Collection, ChannelType } = require("discord.js");
const { createDashboard } = require("../../src/features/tickets/dashboard");

test("OAuth dashboard limits configuration and publication to authorized server managers", async (t) => {
  const gid = "100000000000000001", category = "100000000000000002", role = "100000000000000003", panel = "100000000000000004";
  const guild = { id: gid, name: '<Example>', channels: { cache: new Collection([
    [category, { id: category, name: 'Support', type: ChannelType.GuildCategory }],
    [panel, { id: panel, name: 'tickets', type: ChannelType.GuildText }],
  ]) }, roles: { cache: new Collection([[role, { id: role, name: 'Staff' }]]) } };
  const cfg = { title: "Support", description: "Welcome", categoryId: null, staffRoleId: null };
  let writes = 0, publishes = 0, access = true, boundBase;
  const mockApi = async (url) => url.endsWith("/oauth2/token")
    ? { ok: true, json: async () => ({ access_token: "synthetic", expires_in: 3600 }) }
    : { ok: true, json: async () => access ? [{ id: gid, name: "<Example>", permissions: "32" }] : [] };
  const tickets = { config: () => cfg, persist: async () => { writes++; }, publish: async () => { publishes++; } };
  let dashboard;
  const server = http.createServer((req, res) => dashboard.handle(req, res));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  boundBase = "http://127.0.0.1:" + server.address().port;
  dashboard = createDashboard({ client: { guilds: { cache: new Collection([[gid, guild]]) } }, tickets,
    clientId: "fake-id", clientSecret: "synthetic-secret", baseUrl: boundBase, request: mockApi });
  const go = (path, options = {}) => fetch(boundBase + path, { redirect: "manual", ...options });
  const login = await go("/tickets/login"), location = new URL(login.headers.get("location"));
  const state = location.searchParams.get("state"), oauthCookie = login.headers.getSetCookie()[0].split(";")[0];
  const bad = await go("/tickets/callback?code=abc&state=" + state);
  assert.equal(bad.status, 403);
  const callback = await go("/tickets/callback?code=abc&state=" + state, { headers: { cookie: oauthCookie } });
  assert.equal(callback.status, 303);
  const session = callback.headers.getSetCookie().find((c) => c.startsWith("ticket_session=")).split(";")[0];
  const list = await go("/tickets", { headers: { cookie: session } });
  assert.match(await list.text(), /&lt;Example&gt;/);
  const form = await go("/tickets/server/" + gid, { headers: { cookie: session } });
  const html = await form.text();
  const csrf = /name="csrf" value="([^"]+)"/.exec(html)[1];
  const body = new URLSearchParams({ csrf, category, staff: role, panel, title: "Help", description: "Ask here", action: "publish" });
  const send = (origin, data = body) => go("/tickets/server/" + gid, { method: "POST", headers: {
    cookie: session, origin, "content-type": "application/x-www-form-urlencoded" }, body: data });
  assert.equal((await send("https://evil.example")).status, 403);
  assert.equal(writes, 0);
  const invalid = new URLSearchParams(body); invalid.set("staff", gid);
  assert.equal((await send(boundBase, invalid)).status, 400);
  assert.equal(publishes, 0);
  assert.equal((await send(boundBase)).status, 200);
  assert.equal(writes, 1); assert.equal(publishes, 1);
  assert.equal(cfg.staffRoleId, role);
  access = false;
  assert.equal((await send(boundBase)).status, 403);
  assert.equal(writes, 1);
  const logout = await go("/tickets/logout", { method: "POST", headers: { cookie: session, origin: boundBase,
    "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ csrf }) });
  assert.equal(logout.status, 303);
  const signedOut = await go("/tickets", { headers: { cookie: session } });
  assert.match(await signedOut.text(), /Continue with Discord/);
});

test("dashboard requires credentials and a secure public origin", () => {
  assert.equal(createDashboard({}), null);
  assert.throws(() => createDashboard({ clientId: "id", clientSecret: "secret", baseUrl: "http://example.org" }), /Invalid/);
});
