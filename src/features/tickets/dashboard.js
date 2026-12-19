const { randomBytes } = require("node:crypto");
const { ChannelType, PermissionFlagsBits: P } = require("discord.js");

const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const nonce = () => randomBytes(32).toString("hex");
const PERMS = P.ManageGuild | P.Administrator;
function createDashboard({ client, tickets, clientId, clientSecret, baseUrl, request = fetch }) {
  if (!clientId || !clientSecret || !baseUrl) return null;
  const origin = new URL(baseUrl);
  if (!["https:", "http:"].includes(origin.protocol) || origin.username || origin.password ||
      (origin.protocol === "http:" && !["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname)) ||
      origin.pathname !== "/" || origin.search || origin.hash) throw new Error("Invalid ticket dashboard base URL");
  const base = origin.origin, secure = origin.protocol === "https:", sessions = new Map(), states = new Map();
  const api = "https://discord.com/api/v10";
  const cookie = (name, value, age) => `${name}=${value}; Path=/tickets; HttpOnly; SameSite=Lax; Max-Age=${age}${secure ? "; Secure" : ""}`;
  const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer", "X-Frame-Options": "DENY",
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'" };
  const end = (res, status, body, extra = {}) => {
    res.writeHead(status, { ...headers, "Content-Type": "text/html; charset=utf-8", ...extra }); res.end(body);
  };
  const redirect = (res, location, extra = {}) => end(res, 303, "", { Location: location, ...extra });
  const page = (title, body) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)} · Tickets</title><style>
  *{box-sizing:border-box}body{margin:0;background:#0d101a;color:#eef0f8;font:15px system-ui,sans-serif}a{color:#aab6ff}header{border-bottom:1px solid #292e40;padding:20px 7%;font-weight:700}main{max-width:1050px;margin:44px auto;padding:0 22px}h1{font-size:30px;margin:0 0 8px}p{color:#b0b8cc;line-height:1.5}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:16px}.card,form{background:#181c2a;border:1px solid #2c3246;border-radius:14px;padding:22px;margin:20px 0}.card{display:block;color:inherit;text-decoration:none}.card:hover{border-color:#8293ff}label{display:block;font-weight:600;margin:20px 0 7px}input,select,textarea{width:100%;border:1px solid #3c445b;border-radius:8px;background:#101420;color:#fff;padding:11px;font:inherit}textarea{min-height:110px;resize:vertical}button,.button{display:inline-block;background:#5865f2;color:white;border:0;border-radius:8px;padding:11px 18px;font:600 14px system-ui;cursor:pointer;text-decoration:none;margin:18px 10px 0 0}.secondary{background:#333a50}small{color:#aeb7cf}</style></head><body><header>✦ &nbsp; TICKETS &nbsp; / &nbsp; DASHBOARD</header><main>${body}</main></body></html>`;
  function cookies(req) {
    const parsed = {};
    for (const part of (req.headers.cookie || "").split(";")) {
      const at = part.indexOf("="); if (at < 0) continue;
      parsed[part.slice(0, at).trim()] = part.slice(at + 1).trim();
    }
    return parsed;
  }
  function prune() {
    const now = Date.now();
    for (const [key, val] of states) if (val.expires <= now) states.delete(key);
    for (const [key, val] of sessions) if (val.expires <= now) sessions.delete(key);
    while (states.size > 1000) states.delete(states.keys().next().value);
    while (sessions.size > 1000) sessions.delete(sessions.keys().next().value);
  }
  async function guilds(session) {
    const rows = [];
    let after = "";
    do {
      const url = new URL(api + "/users/@me/guilds");
      url.searchParams.set("limit", "200");
      if (after) url.searchParams.set("after", after);
      const response = await request(url.toString(), { headers: { Authorization: "Bearer " + session.token } });
      if (!response.ok) throw new Error("Discord authorization expired");
      const page = await response.json();
      if (!Array.isArray(page)) throw new Error("Invalid Discord response");
      rows.push(...page);
      const next = page.length === 200 ? page.at(-1)?.id : "";
      if (next && (!/^\d+$/.test(next) || next === after)) throw new Error("Invalid Discord pagination");
      after = next;
    } while (after && rows.length < 2000);
    return rows.filter((g) => {
      try { return (BigInt(g.permissions) & PERMS) !== 0n && client.guilds.cache.has(g.id); }
      catch { return false; }
    });
  }
  async function readBody(req) {
    let size = 0, chunks = [];
    for await (const chunk of req) {
      size += chunk.length; if (size > 16384) throw new Error("Form is too large");
      chunks.push(chunk);
    }
    return new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
  }
  const options = (items, selected) => '<option value="">Select…</option>' + items.map((item) =>
    `<option value="${esc(item.id)}"${item.id === selected ? " selected" : ""}>${esc(item.name)}</option>`).join("");
  async function handle(req, res) {
    const url = new URL(req.url, base);
    if (url.pathname !== "/tickets" && !url.pathname.startsWith("/tickets/")) return false;
    prune();
    try {
      if (req.method === "GET" && url.pathname === "/tickets/login") {
        const state = nonce(); states.set(state, { expires: Date.now() + 600000 });
        const dest = new URL("https://discord.com/oauth2/authorize");
        for (const [k, v] of Object.entries({ client_id: clientId, redirect_uri: base + "/tickets/callback",
          response_type: "code", scope: "identify guilds", state })) dest.searchParams.set(k, v);
        redirect(res, dest.toString(), { "Set-Cookie": cookie("ticket_oauth", state, 600) }); return true;
      }
      if (req.method === "GET" && url.pathname === "/tickets/callback") {
        const state = url.searchParams.get("state"), code = url.searchParams.get("code");
        if (!state || !code || cookies(req).ticket_oauth !== state || !states.has(state)) {
          end(res, 403, page("Login failed", "<h1>Login expired</h1><p>Try again.</p>")); return true;
        }
        states.delete(state);
        const result = await request(api + "/oauth2/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, grant_type: "authorization_code",
            code, redirect_uri: base + "/tickets/callback" }) });
        if (!result.ok) throw new Error("Discord login failed");
        const token = await result.json();
        if (!token.access_token || !Number.isFinite(Number(token.expires_in)) || Number(token.expires_in) <= 0) throw new Error("Invalid login response");
        const sessionId = nonce();
        sessions.set(sessionId, { token: token.access_token, csrf: nonce(), expires: Date.now() + Math.min(Number(token.expires_in), 28800) * 1000 });
        redirect(res, "/tickets", { "Set-Cookie": [cookie("ticket_oauth", "", 0), cookie("ticket_session", sessionId, 28800)] }); return true;
      }
      const session = sessions.get(cookies(req).ticket_session);
      if (!session) {
        end(res, 200, page("Sign in", '<h1>Ticket dashboard</h1><p>Configure private support tickets for your Discord server.</p><a class="button" href="/tickets/login">Continue with Discord</a>')); return true;
      }
      if (req.method === "POST" && url.pathname === "/tickets/logout") {
        const body = await readBody(req);
        if (req.headers.origin !== base || body.get("csrf") !== session.csrf) { end(res, 403, "Forbidden"); return true; }
        sessions.delete(cookies(req).ticket_session);
        redirect(res, "/tickets", { "Set-Cookie": cookie("ticket_session", "", 0) }); return true;
      }
      const available = await guilds(session);
      if (req.method === "GET" && (url.pathname === "/tickets" || url.pathname === "/tickets/")) {
        const cards = available.map((g) => `<a class="card" href="/tickets/server/${esc(g.id)}"><strong>${esc(g.name)}</strong><p>Configure ticket panel →</p></a>`).join("");
        end(res, 200, page("Servers", `<h1>Your servers</h1><p>Select a server where you can manage settings.</p><div class="grid">${cards || "<p>No eligible servers found. Add the bot and grant yourself Manage Server.</p>"}</div>
          <form method="post" action="/tickets/logout"><input type="hidden" name="csrf" value="${session.csrf}"><button class="secondary">Sign out</button></form>`)); return true;
      }
      const match = /^\/tickets\/server\/(\d{15,20})$/.exec(url.pathname);
      if (!match || !available.some((g) => g.id === match[1])) { end(res, 403, page("Access denied", "<h1>Access denied</h1>")); return true; }
      const guild = client.guilds.cache.get(match[1]), cfg = tickets.config(guild.id);
      const categories = [...guild.channels.cache.values()].filter((c) => c.type === ChannelType.GuildCategory);
      const channels = [...guild.channels.cache.values()].filter((c) => c.type === ChannelType.GuildText);
      const roles = [...guild.roles.cache.values()].filter((r) => r.id !== guild.id);
      let notice = "";
      if (req.method === "POST") {
        if (req.headers.origin !== base) { end(res, 403, "Forbidden"); return true; }
        const body = await readBody(req);
        if (body.get("csrf") !== session.csrf) { end(res, 403, "Forbidden"); return true; }
        const categoryId = body.get("category"), staffRoleId = body.get("staff"), panelId = body.get("panel");
        const title = (body.get("title") || "").trim(), description = (body.get("description") || "").trim();
        if (!categories.some((c) => c.id === categoryId) || !roles.some((r) => r.id === staffRoleId) ||
            !channels.some((c) => c.id === panelId) || !title || title.length > 256 || !description || description.length > 2000 ||
            !["save", "publish"].includes(body.get("action"))) throw new Error("Check your settings and try again.");
        const before = { categoryId: cfg.categoryId, staffRoleId: cfg.staffRoleId, title: cfg.title, description: cfg.description };
        Object.assign(cfg, { categoryId, staffRoleId, title, description });
        try { await tickets.persist(); } catch (e) { Object.assign(cfg, before); throw e; }
        if (body.get("action") === "publish") {
          try { await tickets.publish(guild, guild.channels.cache.get(panelId)); notice = "Settings saved and panel published."; }
          catch { notice = "Settings saved, but the panel could not be published. Check the bot's channel permissions."; }
        } else notice = "Settings saved. Publish the panel to update its appearance.";
      } else if (req.method !== "GET") { end(res, 405, "Method not allowed"); return true; }
      end(res, 200, page("Configuration", `<a href="/tickets">← Servers</a><h1>${esc(guild.name)} · Tickets</h1>
        <p>Choose where tickets are created and who can help. Server administrators can access private channels.</p>
        ${notice ? `<p role="status">${esc(notice)}</p>` : ""}
        <form method="post"><input type="hidden" name="csrf" value="${session.csrf}">
        <label for="category">Ticket category</label><select id="category" name="category" required>${options(categories, cfg.categoryId)}</select>
        <label for="staff">Staff role</label><select id="staff" name="staff" required>${options(roles, cfg.staffRoleId)}</select>
        <label for="panel">Panel channel</label><select id="panel" name="panel" required>${options(channels, cfg.panelChannelId)}</select>
        <label for="title">Panel title</label><input id="title" name="title" maxlength="256" required value="${esc(cfg.title)}">
        <label for="description">Panel description</label><textarea id="description" name="description" maxlength="2000" required>${esc(cfg.description)}</textarea>
        <button name="action" value="save" class="secondary">Save settings</button><button name="action" value="publish">Save and publish panel</button></form>
        <small>Publishing a new panel deactivates the previous one. Members can open one ticket at a time.</small>`)); return true;
    } catch (error) {
      console.error("[ticket dashboard]", error.code || error.name);
      end(res, 400, page("Request failed", "<h1>Could not complete the request</h1><p>Check your settings and Discord permissions, then try again.</p><a href=\"/tickets\">Return to servers</a>")); return true;
    }
  }
  return { handle };
}
module.exports = { createDashboard };
