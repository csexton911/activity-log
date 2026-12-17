// =====================================================================
// Activity Log - web app (runs on GitHub Pages, data in Supabase)
// =====================================================================
import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm";

const CFG = window.APP_CONFIG || {};
const view = document.getElementById("view");
document.getElementById("appName").textContent = CFG.APP_NAME || "Activity Log";

if (!CFG.SUPABASE_URL || CFG.SUPABASE_URL.includes("YOUR-PROJECT")) {
  view.replaceChildren(h("div", { class: "card" },
    h("h2", {}, "Almost there"),
    h("p", {}, "Open config.js in your GitHub repo and fill in SUPABASE_URL and SUPABASE_ANON_KEY (see README, step 4).")));
  throw new Error("config.js not filled in");
}

const sb = createClient(CFG.SUPABASE_URL, CFG.SUPABASE_ANON_KEY, {
  auth: { persistSession: true, autoRefreshToken: true },
});

let session = null;
const KINDS = ["issue", "maintenance", "project", "install", "order", "note"];
const STATUSES = ["open", "waiting", "resolved", "info"];
const STATUS_LABEL = { open: "Open", waiting: "Waiting", resolved: "Resolved", info: "Done / info" };
const CATEGORIES = ["911/Phones", "Radio", "Consoles", "Vehicles", "Access Control/Intercom", "Servers/IT",
  "Network", "Software", "Facilities", "Other"];

const TABS = [
  { r: "dash", label: "Home", ico: "⌂" },
  { r: "log", label: "Log", ico: "+", cls: "log" },
  { r: "items", label: "Items", ico: "☰" },
  { r: "ask", label: "Ask", ico: "?" },
  { r: "summary", label: "Summary", ico: "≡" },
  { r: "kb", label: "Playbooks", ico: "📖" },
  { r: "assets", label: "Assets", ico: "⚙" },
];
const ASSET_TYPES = ["Server", "Workstation", "Vehicle", "Radio", "Console", "Phone", "Intercom", "Door/Access",
  "Network", "Tower/Site", "Software", "Other"];

// Asset registry cache: UPPER(short name or full name) -> full name
let registry = null;
async function loadRegistry(force = false) {
  if (registry && !force) return registry;
  const rows = await q(sb.from("assets").select("*").order("name").limit(5000));
  const map = new Map();
  for (const a of rows) { map.set(a.name.toUpperCase(), a.name); for (const al of a.aliases || []) map.set(al.toUpperCase(), a.name); }
  registry = { rows, map };
  return registry;
}
function canonAssets(list) {
  const out = [];
  for (const raw of list || []) {
    const v = String(raw).trim(); if (!v) continue;
    const full = registry?.map.get(v.toUpperCase()) ?? v.toUpperCase();
    if (!out.some((x) => x.toUpperCase() === full.toUpperCase())) out.push(full);
  }
  return out;
}

// ---------------------------------------------------------------------
// tiny DOM helpers (all user/AI text goes in via textContent)
// ---------------------------------------------------------------------
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v);
    else if (k === "class") el.className = v;
    else if (k === "value") el.value = v;
    else if (v === true) el.setAttribute(k, "");
    else el.setAttribute(k, v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}
const $ = (sel, root = document) => root.querySelector(sel);

function toast(msg, ms = 2600) {
  const t = document.getElementById("toast");
  t.textContent = msg; t.hidden = false;
  clearTimeout(toast._t); toast._t = setTimeout(() => (t.hidden = true), ms);
}
function localDate(d = new Date()) {
  const z = new Date(d.getTime() - d.getTimezoneOffset() * 60000);
  return z.toISOString().slice(0, 10);
}
function addDays(iso, n) { const d = new Date(iso + "T12:00:00"); d.setDate(d.getDate() + n); return localDate(d); }
function fmtDate(iso) {
  if (!iso) return "";
  const d = new Date(iso.slice(0, 10) + "T12:00:00");
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}
function fmtDay(iso) {
  const d = new Date(iso + "T12:00:00");
  return d.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric", year: "numeric" });
}
function authorName() {
  const u = session?.user;
  return u?.user_metadata?.name || (u?.email || "").split("@")[0] || "unknown";
}
const pill = (s) => h("span", { class: `pill ${s}` }, STATUS_LABEL[s] || s);
const assetChip = (a) => h("a", { class: "chip", href: `#/asset/${encodeURIComponent(a)}` }, a);
const listToText = (arr) => (arr || []).join(", ");
const textToList = (s, upper = false) => (s || "").split(/[,\n]/).map((x) => x.trim()).filter(Boolean)
  .map((x) => (upper ? x.toUpperCase() : x.toLowerCase()));

function storeGet(k) { try { return localStorage.getItem(k); } catch { return null; } }
function storeSet(k, v) { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch { /* ignore */ } }

// Render AI text safely: escape, then **bold**, "- " bullets, [#12] links.
function renderRich(text) {
  const box = h("div", { class: "answer" });
  let ul = null;
  for (const raw of String(text || "").split("\n")) {
    const line = raw.trimEnd();
    const bullet = /^\s*[-*•]\s+/.test(line);
    if (!line.trim()) { ul = null; continue; }
    const content = inline(bullet ? line.replace(/^\s*[-*•]\s+/, "") : line.replace(/^#+\s*/, ""));
    if (bullet) { if (!ul) { ul = h("ul"); box.append(ul); } ul.append(h("li", {}, content)); }
    else { ul = null; box.append(h("p", {}, content)); }
  }
  return box;
  function inline(s) {
    const out = [];
    const re = /\*\*(.+?)\*\*|\[#(\d+)(?:\s*,\s*#?\d+)*\]|\[KB-(\d+)\]/g;
    let last = 0, m;
    while ((m = re.exec(s))) {
      out.push(s.slice(last, m.index));
      if (m[1] != null) out.push(h("strong", {}, m[1]));
      else if (m[3] != null) out.push("[", h("a", { href: `#/kb/${m[3]}` }, `Playbook ${m[3]}`), "]");
      else {
        const ids = m[0].match(/\d+/g);
        out.push("[", ...ids.flatMap((id, i) => [i ? ", " : "", h("a", { href: `#/item/${id}` }, `#${id}`)]), "]");
      }
      last = re.lastIndex;
    }
    out.push(s.slice(last));
    return out;
  }
}

async function callAI(payload) {
  const { data, error } = await sb.functions.invoke("ai", { body: { today: localDate(), ...payload } });
  if (error) {
    let msg = error.message;
    const res = error.context; // the HTTP response, when there was one
    const status = res?.status;
    let bodyText = "";
    try { bodyText = await res?.text?.(); } catch { /* no body */ }
    let body = null; try { body = JSON.parse(bodyText); } catch { /* not JSON */ }
    if (body?.error) msg = body.error;
    else if (status === 546 || /wall ?clock/i.test(bodyText))
      msg = "The AI took longer than Supabase's free 150-second limit, so it was stopped. Try again; shorter notes finish faster.";
    else if (status === 401) msg = "Not signed in, or the AI function is rejecting the sign-in. Sign out and back in; see README Troubleshooting if it continues.";
    else if (status === 404) msg = "The AI function wasn't found. Check it's deployed in Supabase with the name \"ai\".";
    else if (status) msg = `The AI function failed (HTTP ${status}${bodyText ? ": " + bodyText.slice(0, 160) : ""}). Supabase > Edge Functions > ai > Logs has details.`;
    else if (/fetch|network/i.test(msg)) msg = "Couldn't reach the server. Check your connection and try again.";
    throw new Error(msg);
  }
  if (data?.error) throw new Error(data.error);
  return data;
}

function busy(btn, on, label) {
  if (on) { btn._label = btn.textContent; btn.disabled = true; btn.replaceChildren(h("span", { class: "spinner" }), " ", label || "Working…"); }
  else { btn.disabled = false; btn.textContent = btn._label || label || "OK"; }
}

// Voice dictation (Chrome/Edge/Safari). Phone keyboards' own mic also works.
function micButton(textarea) {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) return null;
  let rec = null;
  const btn = h("button", { type: "button", class: "ghost mic", title: "Dictate" }, "🎤 Dictate");
  btn.addEventListener("click", () => {
    if (rec) { rec.stop(); return; }
    rec = new SR(); rec.continuous = true; rec.interimResults = false; rec.lang = "en-US";
    rec.onresult = (e) => {
      for (let i = e.resultIndex; i < e.results.length; i++) {
        if (e.results[i].isFinal) {
          const sep = textarea.value && !/\s$/.test(textarea.value) ? " " : "";
          textarea.value += sep + e.results[i][0].transcript.trim();
          textarea.dispatchEvent(new Event("input"));
        }
      }
    };
    rec.onend = () => { rec = null; btn.classList.remove("on"); btn.textContent = "🎤 Dictate"; };
    rec.onerror = (e) => toast("Dictation: " + e.error);
    rec.start(); btn.classList.add("on"); btn.textContent = "■ Stop";
  });
  return btn;
}

// ---------------------------------------------------------------------
// data access
// ---------------------------------------------------------------------
async function q(promise) {
  const { data, error } = await promise;
  if (error) throw new Error(error.message);
  return data;
}
const ITEM_COLS = "id,created_at,updated_at,author,dump_id,event_date,closed_date,kind,status,title,reported_by,location,category,assets,problem,actions,resolution,next_step,vendor,tags";

function cleanItem(it) {
  const s = (v) => (v == null ? null : String(v).trim() || null);
  const date = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(v || "") ? v : null);
  const status = STATUSES.includes(it.status) ? it.status : "info";
  return {
    event_date: date(it.event_date) || localDate(),
    closed_date: status === "resolved" ? date(it.closed_date) : null,
    kind: KINDS.includes(it.kind) ? it.kind : "note",
    status,
    title: s(it.title) || "Untitled entry",
    reported_by: s(it.reported_by), location: s(it.location), category: s(it.category),
    assets: canonAssets(it.assets),
    problem: s(it.problem), actions: s(it.actions), resolution: s(it.resolution),
    next_step: s(it.next_step),
    vendor: s(it.vendor),
    tags: [...new Set((it.tags || []).map((t) => String(t).trim().toLowerCase()).filter(Boolean))],
  };
}

// ---------------------------------------------------------------------
// shared pieces
// ---------------------------------------------------------------------
function itemRow(i) {
  return h("li", {}, h("a", { class: "item", href: `#/item/${i.id}` },
    h("div", { class: "t" }, i.title),
    h("div", { class: "meta" },
      pill(i.status), h("span", {}, fmtDate(i.event_date)),
      i.location && h("span", {}, "· " + i.location),
      i.reported_by && h("span", {}, "· " + i.reported_by),
      (i.assets || []).slice(0, 4).map((a) => h("span", { class: "chip" }, a)),
      (i.assets || []).length > 4 && h("span", {}, `+${i.assets.length - 4} more`),
      i.author && h("span", {}, "· by " + i.author))));
}
const itemList = (items, emptyMsg = "Nothing here yet.") =>
  items.length ? h("ul", { class: "list" }, items.map(itemRow)) : h("div", { class: "empty" }, emptyMsg);

function field(label, input, full = false) { return h("div", { class: full ? "full" : "" }, h("label", {}, label), input); }
function select(opts, value, labels = {}) {
  return h("select", {}, opts.map((o) => h("option", { value: o, selected: o === value }, labels[o] || o)));
}

// Small line under an assets input: which names aren't in the registry yet
function assetHint(input) {
  const line = h("div", { class: "small muted", style: "margin-top:.25rem" });
  const draw = () => {
    if (!registry) { line.textContent = ""; return; }
    const names = input.value.split(/[,\n]/).map((x) => x.trim()).filter(Boolean);
    const unknown = names.filter((n) => !registry.map.has(n.toUpperCase()));
    const mapped = names.filter((n) => registry.map.has(n.toUpperCase()) && registry.map.get(n.toUpperCase()) !== n);
    line.replaceChildren(
      mapped.length ? h("span", {}, "Will save as: " + mapped.map((n) => `${n} → ${registry.map.get(n.toUpperCase())}`).join(", ") + ". ") : "",
      unknown.length ? h("span", {}, "Not in registry: " + unknown.join(", ") + " (you can register or link them on the Assets page).") : "");
  };
  input.addEventListener("input", draw); setTimeout(draw);
  return line;
}

// Editable form for one item. Returns { el, read() }
function itemForm(it, { compact = false } = {}) {
  const f = {
    title: h("input", { value: it.title || "" }),
    event_date: h("input", { type: "date", value: it.event_date || localDate() }),
    closed_date: h("input", { type: "date", value: it.closed_date || "" }),
    kind: select(KINDS, it.kind || "note"),
    status: select(STATUSES, it.status || "info", STATUS_LABEL),
    category: h("input", { value: it.category || "", list: "catlist" }),
    reported_by: h("input", { value: it.reported_by || "" }),
    location: h("input", { value: it.location || "" }),
    assets: h("input", { value: listToText(it.assets), placeholder: "CAD01, MEDIC 3, …" }),
    vendor: h("input", { value: it.vendor || "" }),
    problem: h("textarea", { rows: 2 }, it.problem || ""),
    actions: h("textarea", { rows: 4 }, it.actions || ""),
    resolution: h("textarea", { rows: 2 }, it.resolution || ""),
    next_step: h("textarea", { rows: 2 }, it.next_step || ""),
    tags: h("input", { value: listToText(it.tags) }),
  };
  const el = h("div", { class: "fields" },
    h("datalist", { id: "catlist" }, CATEGORIES.map((c) => h("option", { value: c }))),
    field("Title", f.title, true),
    field("Date", f.event_date), field("Status", f.status),
    field("Type", f.kind), field("Closed on (if resolved)", f.closed_date),
    field("Reported by", f.reported_by), field("Location", f.location),
    field("Category", f.category), field("Vendor", f.vendor),
    field("Assets / equipment (comma separated)", h("div", {}, f.assets, assetHint(f.assets)), true),
    field("Problem", f.problem, true), field("What was done", f.actions, true),
    field("Resolution / outcome", f.resolution, true), field("Next step", f.next_step, true),
    field("Tags", f.tags, true));
  if (compact) {
    const core = new Set([f.title, f.event_date, f.status, f.assets, f.actions, f.resolution]);
    const hidden = [];
    for (const wrap of el.children) {
      const input = wrap.querySelector("input,select,textarea");
      if (!input || core.has(input)) continue;
      const empty = input.tagName === "SELECT" ? false : !input.value.trim();
      const secondary = input === f.kind || input === f.closed_date || input === f.tags || input === f.category;
      if (empty || secondary) { wrap.hidden = true; hidden.push(wrap); }
    }
    if (hidden.length) {
      const more = h("button", { type: "button", class: "ghost small full" }, `Show all fields (${hidden.length} more)`);
      more.addEventListener("click", () => { hidden.forEach((w) => (w.hidden = false)); more.remove(); });
      el.append(h("div", { class: "full" }, more));
    }
  }
  return {
    el,
    read: () => cleanItem({
      title: f.title.value, event_date: f.event_date.value, closed_date: f.closed_date.value,
      kind: f.kind.value, status: f.status.value, category: f.category.value, reported_by: f.reported_by.value,
      location: f.location.value, assets: f.assets.value.split(/[,\n]/), vendor: f.vendor.value,
      problem: f.problem.value, actions: f.actions.value, resolution: f.resolution.value,
      next_step: f.next_step.value, tags: textToList(f.tags.value),
    }),
  };
}

// ---------------------------------------------------------------------
// VIEWS
// ---------------------------------------------------------------------
function dumpBox({ autofocus = false, compact = false } = {}) {
  const ta = h("textarea", {
    class: compact ? "" : "big", rows: compact ? 4 : 8, autofocus,
    placeholder: "Brain-dump what you worked on. Who reported it, what was wrong, what you tried, what fixed it, what's still pending…",
  });
  ta.value = storeGet("draft") || "";
  ta.addEventListener("input", () => storeSet("draft", ta.value || null));
  const go = h("button", { class: "accent", type: "button" }, "Sort it ➜");
  go.addEventListener("click", () => {
    if (!ta.value.trim()) { ta.focus(); return; }
    storeSet("draft", ta.value);
    location.hash = "#/log/review";
  });
  return h("div", { class: "stack" }, ta, h("div", { class: "row" }, micButton(ta), h("span", { class: "grow" }), go));
}

async function viewDash() {
  const today = localDate();
  const weekAgo = addDays(today, -6);
  const monthStart = today.slice(0, 8) + "01";
  view.replaceChildren(
    h("div", { class: "card" }, h("h2", {}, "What did you work on?"), dumpBox({ compact: true })),
    h("div", { class: "stats", id: "stats" }),
    h("div", { class: "grid2" },
      h("section", { class: "card" }, h("div", { class: "row spread" }, h("h2", {}, "Open & waiting"),
        h("a", { href: "#/items?status=open,waiting", class: "small" }, "All")), h("div", { id: "openList" }, "Loading…")),
      h("section", { class: "card" }, h("div", { class: "row spread" }, h("h2", {}, "Recent activity"),
        h("a", { href: "#/items", class: "small" }, "All")), h("div", { id: "recentList" }, "Loading…"))),
  );
  const [open, recent, wk, resolvedMonth] = await Promise.all([
    q(sb.from("items").select(ITEM_COLS).in("status", ["open", "waiting"]).order("event_date")),
    q(sb.from("items").select(ITEM_COLS).order("updated_at", { ascending: false }).limit(12)),
    q(sb.from("items").select("id", { count: "exact", head: false }).gte("event_date", weekAgo)),
    q(sb.from("items").select("id").eq("status", "resolved").gte("closed_date", monthStart)),
  ]);
  const stat = (n, l, href) => h("a", { class: "stat", href }, h("div", { class: "n" }, n), h("div", { class: "l" }, l));
  $("#stats").replaceChildren(
    stat(open.filter((i) => i.status === "open").length, "Open", "#/items?status=open"),
    stat(open.filter((i) => i.status === "waiting").length, "Waiting", "#/items?status=waiting"),
    stat(wk.length, "Logged last 7 days", "#/summary?range=7d"),
    stat(resolvedMonth.length, "Resolved this month", "#/items?status=resolved"));
  $("#openList").replaceChildren(itemList(open, "Nothing open. Nice."));
  $("#recentList").replaceChildren(itemList(recent, "No entries yet. Log your first one above."));
}

async function viewLog(sub) {
  if (sub !== "review") {
    view.replaceChildren(h("div", { class: "card" },
      h("h1", {}, "Log work"),
      h("p", { class: "muted small" }, "Type or dictate freely. Include dates if it wasn't today (\"On 12/11…\"). You can put several things in one dump; they'll be split up."),
      dumpBox({ autofocus: true })));
    return;
  }
  const text = storeGet("draft") || "";
  if (!text.trim()) { location.hash = "#/log"; return; }

  const status = h("div", { class: "card" }, h("span", { class: "spinner" }), " Sorting your notes…");
  view.replaceChildren(h("h1", {}, "Review & save"), status);

  let parsed;
  try {
    loadRegistry(true).catch(() => {});
    const started = performance.now();
    const tick = setInterval(() => {
      const sec = Math.round((performance.now() - started) / 1000);
      status.replaceChildren(h("span", { class: "spinner" }), ` Sorting your notes… ${sec}s`);
    }, 1000);
    try { parsed = await callAI({ action: "parse", text }); }
    finally { clearInterval(tick); }
    parsed.elapsed = (performance.now() - started) / 1000;
  } catch (e) {
    status.replaceChildren(
      h("p", { class: "error" }, "Couldn't sort it automatically: " + e.message),
      h("p", { class: "muted small" }, "Your text is kept as a draft. You can try again, or save it as one plain note now."),
      h("div", { class: "row" },
        h("button", { onclick: () => viewLog("review") }, "Try again"),
        h("button", { class: "ghost", onclick: () => savePlain(text) }, "Save as plain note"),
        h("button", { class: "ghost", onclick: () => (location.hash = "#/log") }, "Edit text")));
    return;
  }

  const forms = parsed.items.map((it) => ({ form: itemForm(cleanItem(it), { compact: true }), keep: true }));
  const openById = Object.fromEntries((parsed.openItems || []).map((i) => [i.id, i]));
  const upd = parsed.updates.map((u) => ({
    u, keep: true,
    note: h("textarea", { rows: 3 }, u.note || ""),
    date: h("input", { type: "date", value: u.event_date || localDate() }),
    status: select(["", "open", "waiting", "resolved"], u.new_status || "", { "": "(no change)", ...STATUS_LABEL }),
    resolution: h("textarea", { rows: 2 }, u.resolution || ""),
  }));

  const skipBtn = (x, card) => h("button", { class: "ghost small", type: "button", onclick: (e) => {
    x.keep = !x.keep; card.style.opacity = x.keep ? 1 : .4; e.target.textContent = x.keep ? "Skip" : "Include";
  } }, "Skip");
  const newItemCard = (x, label) => {
    const card = h("div", { class: "card review-card" });
    card.append(h("div", { class: "row spread" }, h("h3", {}, label), skipBtn(x, card)), x.form.el);
    return card;
  };

  const cards = [];
  upd.forEach((x) => {
    const target = openById[x.u.item_id];
    const card = h("div", { class: "card review-card update" });
    // Turn a suggested update into its own new item (for a new problem the AI matched to an old one)
    const makeNew = h("button", { class: "small", type: "button" }, "Make it a new item instead");
    makeNew.addEventListener("click", () => {
      x.keep = false;
      const it = x.u.as_new && typeof x.u.as_new === "object" ? { ...x.u.as_new } : {
        title: x.note.value.trim().split(/[.\n]/)[0].slice(0, 80), kind: "issue",
        status: x.status.value || "open", event_date: x.date.value, problem: x.note.value.trim(),
        assets: target?.assets || [], location: target?.location,
      };
      if (!it.event_date) it.event_date = x.date.value;
      const nx = { form: itemForm(cleanItem(it), { compact: true }), keep: true };
      forms.push(nx);
      card.replaceWith(newItemCard(nx, "New item (instead of an update)"));
      toast("Changed to a new item. Check the details, then save.");
    });
    card.append(
      h("div", { class: "row spread" },
        h("h3", {}, "Update to existing item: ", h("a", { href: `#/item/${x.u.item_id}`, target: "_blank" }, `#${x.u.item_id} ${target?.title || ""}`)),
        skipBtn(x, card)),
      h("p", { class: "small muted", style: "margin:.2rem 0 .6rem" }, "Is this actually a separate, new problem? ", makeNew),
      h("div", { class: "fields" }, field("Date", x.date), field("New status", x.status),
        field("Note", x.note, true), field("Resolution (if resolved)", x.resolution, true)));
    cards.push(card);
  });
  forms.forEach((x, n) => cards.push(newItemCard(x, `New item ${n + 1} of ${forms.length}`)));

  const saveBtn = h("button", { class: "accent", type: "button" }, "Save all");
  saveBtn.addEventListener("click", async () => {
    busy(saveBtn, true, "Saving…");
    try {
      const dump = await q(sb.from("dumps").insert({ raw_text: text, author: authorName() }).select("id").single());
      const rows = forms.filter((x) => x.keep).map((x) => ({ ...x.form.read(), dump_id: dump.id, author: authorName() }));
      if (rows.length) await q(sb.from("items").insert(rows));
      for (const x of upd.filter((y) => y.keep)) {
        const st = x.status.value || null;
        await q(sb.from("item_updates").insert({
          item_id: x.u.item_id, event_date: x.date.value || localDate(), note: x.note.value.trim() || "(update)",
          new_status: st, dump_id: dump.id, author: authorName(),
        }));
        if (st) {
          const patch = { status: st };
          if (st === "resolved") {
            patch.closed_date = x.date.value || localDate();
            if (x.resolution.value.trim()) patch.resolution = x.resolution.value.trim();
            patch.next_step = null;
          }
          await q(sb.from("items").update(patch).eq("id", x.u.item_id));
        }
      }
      storeSet("draft", null);
      toast(`Saved ${rows.length} item(s)` + (upd.some((y) => y.keep) ? " and updates" : ""));
      location.hash = "#/dash";
    } catch (e) { busy(saveBtn, false, "Save all"); toast("Save failed: " + e.message, 5000); }
  });

  status.replaceChildren(
    h("p", { class: "small muted" }, `Found ${forms.length} new item(s)` + (upd.length ? ` and ${upd.length} update(s) to open items` : "") + ". Check and edit anything, then save."),
    h("p", { class: "small muted" }, `Sorted in ${parsed.elapsed.toFixed(1)}s` + (parsed.timing
      ? ` (AI ${(parsed.timing.ai_ms / 1000).toFixed(1)}s, ${parsed.timing.assets_sent} assets sent, ${parsed.timing.model})` : "")),
    h("details", {}, h("summary", {}, "Your original text"), h("pre", { class: "raw" }, text)));
  view.append(...cards,
    ...(cards.length ? [] : [h("div", { class: "card" }, "The AI didn't find anything to log. You can save it as a plain note.")]),
    h("div", { class: "row", style: "margin-top:1rem" }, saveBtn,
      h("button", { class: "ghost", type: "button", onclick: () => (location.hash = "#/log") }, "Back to text"),
      h("button", { class: "ghost", type: "button", onclick: () => savePlain(text) }, "Save as plain note instead")));
}

async function savePlain(text) {
  try {
    const dump = await q(sb.from("dumps").insert({ raw_text: text, author: authorName() }).select("id").single());
    await q(sb.from("items").insert({
      dump_id: dump.id, author: authorName(), kind: "note", status: "info", event_date: localDate(),
      title: text.trim().split("\n")[0].slice(0, 80), actions: text.trim(),
    }));
    storeSet("draft", null); toast("Saved as a note"); location.hash = "#/dash";
  } catch (e) { toast("Save failed: " + e.message, 5000); }
}

async function viewItems(params) {
  const search = h("input", { type: "search", placeholder: "Search titles, assets, people, steps…", value: params.get("q") || "" });
  const statusSel = select(["", "open,waiting", ...STATUSES], params.get("status") || "",
    { "": "Any status", "open,waiting": "Open + waiting", ...STATUS_LABEL });
  const kindSel = select(["", ...KINDS], params.get("kind") || "", { "": "Any type" });
  const out = h("div", {}, "Loading…");
  view.replaceChildren(h("h1", {}, "Items"),
    h("div", { class: "card" }, h("div", { class: "row" }, h("div", { class: "grow" }, search), statusSel, kindSel)),
    h("div", { class: "card" }, out));

  let timer;
  const run = async () => {
    const term = search.value.trim();
    let rows;
    if (term) {
      const terms = term.toLowerCase().split(/[^a-z0-9-]+/).filter((t) => t.length >= 2);
      rows = terms.length ? await q(sb.rpc("search_items", { terms, lim: 200 })) : [];
    } else {
      rows = await q(sb.from("items").select(ITEM_COLS).order("event_date", { ascending: false }).order("id", { ascending: false }).limit(300));
    }
    if (statusSel.value) { const ok = statusSel.value.split(","); rows = rows.filter((r) => ok.includes(r.status)); }
    if (kindSel.value) rows = rows.filter((r) => r.kind === kindSel.value);
    out.replaceChildren(h("div", { class: "small muted" }, `${rows.length} item(s)`), itemList(rows, "No matching items."));
  };
  const rerun = () => { clearTimeout(timer); timer = setTimeout(() => run().catch((e) => out.replaceChildren(h("p", { class: "error" }, e.message))), 250); };
  search.addEventListener("input", rerun); statusSel.addEventListener("change", rerun); kindSel.addEventListener("change", rerun);
  await run();
}

async function viewItem(id) {
  const [item] = await q(sb.from("items").select(ITEM_COLS).eq("id", id));
  if (!item) { view.replaceChildren(h("div", { class: "card" }, "Item not found.")); return; }
  const updates = await q(sb.from("item_updates").select("*").eq("item_id", id).order("event_date").order("id"));
  loadRegistry().catch(() => {});
  const dump = item.dump_id ? (await q(sb.from("dumps").select("raw_text,created_at,author").eq("id", item.dump_id)))[0] : null;

  const kv = (k, v) => v ? [h("dt", {}, k), h("dd", {}, v)] : [];
  const details = h("div", { class: "card" },
    h("div", { class: "row spread" }, h("div", {}, pill(item.status), " ", h("span", { class: "muted small" }, `#${item.id} · ${item.kind}`)),
      h("div", { class: "row" },
        h("button", { class: "ghost small", onclick: () => edit() }, "Edit"),
        item.status === "open" || item.status === "waiting"
          ? h("button", { class: "small", onclick: () => addUpdate("resolved") }, "Mark resolved") : null)),
    h("h1", { style: "margin-top:.5rem" }, item.title),
    h("dl", { class: "kv" },
      kv("Date", fmtDate(item.event_date)), kv("Closed", item.closed_date && fmtDate(item.closed_date)),
      kv("Reported by", item.reported_by), kv("Location", item.location), kv("Category", item.category),
      item.assets?.length ? [h("dt", {}, "Assets"), h("dd", {}, h("div", { class: "row" }, item.assets.map(assetChip)))] : [],
      kv("Vendor", item.vendor), kv("Problem", item.problem), kv("What was done", item.actions),
      kv("Resolution", item.resolution), kv("Next step", item.next_step),
      kv("Tags", listToText(item.tags)), kv("Logged by", item.author)),
    dump && h("details", { style: "margin-top:.8rem" }, h("summary", {}, "Original note"), h("pre", { class: "raw" }, dump.raw_text)));

  const tl = h("ul", { class: "timeline" },
    h("li", {}, h("strong", {}, fmtDate(item.event_date)), " — logged", item.author ? ` by ${item.author}` : ""),
    updates.map((u) => h("li", {}, h("strong", {}, fmtDate(u.event_date)), u.new_status ? [" ", pill(u.new_status)] : "",
      " — ", u.note, u.author ? h("span", { class: "muted small" }, ` (${u.author})`) : "")));

  const note = h("textarea", { rows: 3, placeholder: "e.g. Parts arrived, installed new antenna and NMO mount." });
  const udate = h("input", { type: "date", value: localDate() });
  const ustatus = select(["", "open", "waiting", "resolved"], "", { "": "(no change)", ...STATUS_LABEL });
  const addBtn = h("button", { type: "button" }, "Add update");
  addBtn.addEventListener("click", () => addUpdate(ustatus.value || null));

  const related = h("div");
  const relTerms = [...new Set(`${item.title} ${(item.assets || []).join(" ")} ${item.category || ""}`.toLowerCase()
    .split(/[^a-z0-9-]+/).filter((t) => t.length >= 3 && !STOP.has(t)))].slice(0, 14);
  if (relTerms.length) sb.rpc("search_kb", { terms: relTerms, lim: 4 }).then(({ data }) => {
    if (data?.length) related.replaceChildren(h("section", { class: "card" }, h("h2", {}, "Related playbooks"),
      h("ul", { class: "list" }, data.map((c) => h("li", {}, h("a", { class: "item", href: `#/kb/${c.doc_id}` },
        h("div", { class: "t" }, c.title), c.heading ? h("div", { class: "meta" }, c.heading) : null))))));
  });

  view.replaceChildren(details, related,
    h("section", { class: "card" }, h("h2", {}, "Timeline"), tl,
      h("div", { class: "fields", style: "margin-top:.5rem" }, field("Update note", note, true),
        field("Date", udate), field("Status change", ustatus)),
      h("div", { class: "row", style: "margin-top:.6rem" }, micButton(note), addBtn)),
    h("div", { class: "row", style: "margin-top:1rem" },
      h("button", { class: "danger small", onclick: async () => {
        if (!confirm("Delete this item and its updates? This can't be undone.")) return;
        await q(sb.from("items").delete().eq("id", id)); toast("Deleted"); location.hash = "#/items";
      } }, "Delete item")));

  async function addUpdate(st) {
    const text = note.value.trim() || (st === "resolved" ? "Marked resolved." : "");
    if (!text) { note.focus(); return; }
    try {
      await q(sb.from("item_updates").insert({ item_id: id, event_date: udate.value || localDate(), note: text, new_status: st, author: authorName() }));
      if (st) await q(sb.from("items").update({ status: st, ...(st === "resolved" ? { closed_date: udate.value || localDate() } : {}) }).eq("id", id));
      toast("Update added"); viewItem(id);
    } catch (e) { toast(e.message, 5000); }
  }
  function edit() {
    const f = itemForm(item);
    const save = h("button", { class: "accent" }, "Save changes");
    save.addEventListener("click", async () => {
      busy(save, true, "Saving…");
      try { await q(sb.from("items").update(f.read()).eq("id", id)); toast("Saved"); viewItem(id); }
      catch (e) { busy(save, false, "Save changes"); toast(e.message, 5000); }
    });
    details.replaceChildren(h("h2", {}, "Edit item"), f.el,
      h("div", { class: "row", style: "margin-top:.8rem" }, save, h("button", { class: "ghost", onclick: () => viewItem(id) }, "Cancel")));
  }
}

const STOP = new Set("the and for with was were not from that this into onto has have had are but out off all any can our its".split(" "));
const askHistory = [];
function viewAsk() {
  const ta = h("textarea", { rows: 3, placeholder: "e.g. When did I replace the CF card at public safety?" });
  const btn = h("button", { class: "accent" }, "Ask");
  const out = h("div");
  const examples = ["When did I replace the CF card at public safety?", "When was CAD01 updated?",
    "A 911 phone is auto-answering calls. What have we tried before?", "What's still waiting on parts?",
    "What did I do for the jail this month?", "Consoles show the wrong time. What does the playbook say?"];
  const ask = async () => {
    const question = ta.value.trim(); if (!question) return;
    busy(btn, true, "Thinking…");
    try {
      const r = await callAI({ action: "ask", question });
      askHistory.unshift({ question, ...r }); ta.value = ""; draw();
    } catch (e) { out.prepend(h("div", { class: "card error" }, e.message)); }
    busy(btn, false, "Ask");
  };
  btn.addEventListener("click", ask);
  ta.addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) ask(); });
  function draw() {
    out.replaceChildren(...askHistory.map((a) => h("div", { class: "card" },
      h("div", { class: "muted small" }, "Q: " + a.question),
      renderRich(a.answer),
      a.kb?.length ? h("details", {}, h("summary", {}, `Playbook sections used (${a.kb.length})`),
        h("ul", { class: "list" }, a.kb.map((k) => h("li", {}, h("a", { class: "item", href: `#/kb/${k.id}` },
          h("div", { class: "t" }, k.title), k.heading ? h("div", { class: "meta" }, k.heading) : null))))) : null,
      a.items?.length ? h("details", {}, h("summary", {}, `Records searched (${a.items.length})`), itemList(a.items)) : null)));
  }
  view.replaceChildren(h("h1", {}, "Ask your log"),
    h("div", { class: "card stack" }, ta, h("div", { class: "row" }, micButton(ta), h("span", { class: "grow" }), btn),
      h("div", { class: "row" }, examples.map((x) => h("button", { class: "ghost small", type: "button", onclick: () => { ta.value = x; ta.focus(); } }, x)))),
    out);
  draw();
}

function viewSummary(params) {
  const today = localDate();
  const d = new Date(today + "T12:00:00");
  const weekStart = addDays(today, -((d.getDay() + 6) % 7));
  const presets = {
    today: ["Today", today, today], yesterday: ["Yesterday", addDays(today, -1), addDays(today, -1)],
    week: ["This week", weekStart, today], "7d": ["Last 7 days", addDays(today, -6), today],
    lastweek: ["Last week", addDays(weekStart, -7), addDays(weekStart, -1)],
    month: ["This month", today.slice(0, 8) + "01", today], "30d": ["Last 30 days", addDays(today, -29), today],
    year: ["This year", today.slice(0, 5) + "01-01", today],
  };
  const from = h("input", { type: "date" }), to = h("input", { type: "date" });
  const mine = h("input", { type: "checkbox" });
  const detailed = h("input", { type: "checkbox" });
  const seg = h("div", { class: "seg" });
  const setRange = (key) => {
    const [, a, b] = presets[key]; from.value = a; to.value = b;
    [...seg.children].forEach((c) => c.classList.toggle("on", c.dataset.k === key));
    loadList();
  };
  for (const [k, [label]] of Object.entries(presets))
    seg.append(h("button", { type: "button", "data-k": k, onclick: () => setRange(k) }, label));
  from.addEventListener("change", () => { [...seg.children].forEach((c) => c.classList.remove("on")); loadList(); });
  to.addEventListener("change", () => { [...seg.children].forEach((c) => c.classList.remove("on")); loadList(); });
  mine.addEventListener("change", () => loadList());

  const aiOut = h("div");
  const list = h("div");
  const btn = h("button", { class: "accent" }, "Write AI summary");
  btn.addEventListener("click", async () => {
    busy(btn, true, "Writing…");
    try {
      const r = await callAI({ action: "summarize", from: from.value, to: to.value, mine: mine.checked, style: detailed.checked ? "detailed" : "brief" });
      const copy = h("button", { class: "ghost small", onclick: () => navigator.clipboard?.writeText(r.summary).then(() => toast("Copied")) }, "Copy text");
      aiOut.replaceChildren(h("div", { class: "card" }, h("div", { class: "row spread" },
        h("h2", {}, `Summary: ${fmtDate(from.value)} – ${fmtDate(to.value)}`), copy), renderRich(r.summary)));
    } catch (e) { aiOut.replaceChildren(h("div", { class: "card error" }, e.message)); }
    busy(btn, false, "Write AI summary");
  });

  async function loadList() {
    if (!from.value || !to.value) return;
    list.replaceChildren("Loading…");
    let iq = sb.from("items").select(ITEM_COLS).gte("event_date", from.value).lte("event_date", to.value).order("event_date").order("id");
    let uq = sb.from("item_updates").select("*, items(id,title,status)").gte("event_date", from.value).lte("event_date", to.value).order("event_date");
    if (mine.checked) { iq = iq.eq("created_by", session.user.id); uq = uq.eq("created_by", session.user.id); }
    const [items, ups] = await Promise.all([q(iq), q(uq)]);
    const byDay = {};
    for (const i of items) (byDay[i.event_date] ??= { items: [], ups: [] }).items.push(i);
    for (const u of ups) (byDay[u.event_date] ??= { items: [], ups: [] }).ups.push(u);
    const days = Object.keys(byDay).sort().reverse();
    list.replaceChildren(h("div", { class: "card" }, h("h2", {}, `Day by day (${items.length} item(s), ${ups.length} update(s))`),
      days.length ? days.map((day) => h("div", { class: "day" }, h("h3", {}, fmtDay(day)),
        itemList(byDay[day].items, ""),
        byDay[day].ups.length ? h("ul", { class: "list" }, byDay[day].ups.map((u) => h("li", {}, h("a", { class: "item", href: `#/item/${u.item_id}` },
          h("div", { class: "t" }, "Update: ", u.items?.title || `#${u.item_id}`),
          h("div", { class: "meta" }, u.new_status ? pill(u.new_status) : null, u.note))))) : null))
        : h("div", { class: "empty" }, "Nothing logged in this range.")));
  }

  view.replaceChildren(h("h1", {}, "Summary"),
    h("div", { class: "card stack" }, seg,
      h("div", { class: "fields" }, field("From", from), field("To", to)),
      h("div", { class: "row" }, h("label", { class: "check" }, mine, "Only my entries"),
        h("label", { class: "check" }, detailed, "Detailed (include how things were fixed)"), h("span", { class: "grow" }), btn)),
    aiOut, list);
  setRange(presets[params.get("range")] ? params.get("range") : "week");
}

// ---------------------------------------------------------------------
// ASSETS: registry + history
// ---------------------------------------------------------------------
async function viewAssets(params) {
  const filter = h("input", { type: "search", placeholder: "Filter (TCPSAD1, AD1, MEDIC, netclock…)", value: params?.get("q") || "" });
  const out = h("div", {}, "Loading…");
  view.replaceChildren(
    h("div", { class: "row spread" }, h("h1", {}, "Assets"),
      h("div", { class: "row" },
        h("a", { class: "btn", href: "#/asset/?new=1" }, "+ Add asset"),
        h("button", { class: "ghost", type: "button", onclick: () => importAssets() }, "Import list"))),
    h("p", { class: "muted small" }, "Register each asset with its full name and the short names people use. Entries that say \"AD1\" are filed under the full name, and past entries are updated automatically."),
    h("div", { class: "card stack" }, filter, out));
  const rows = await q(sb.rpc("asset_overview"));
  const draw = () => {
    const f = filter.value.trim().toUpperCase();
    const match = (r) => !f || r.asset.toUpperCase().includes(f) || (r.aliases || []).some((a) => a.includes(f))
      || (r.description || "").toUpperCase().includes(f) || (r.location || "").toUpperCase().includes(f);
    const reg = rows.filter((r) => r.registered && match(r));
    const unreg = rows.filter((r) => !r.registered && match(r));
    const row = (r) => h("li", {}, h("a", { class: "item", href: `#/asset/${encodeURIComponent(r.asset)}` },
      h("div", { class: "t" }, r.asset, r.aliases?.length ? h("span", { class: "muted small" }, `  aka ${r.aliases.join(", ")}`) : ""),
      h("div", { class: "meta" }, [r.asset_type, r.location, r.description].filter(Boolean).join(" · "),
        h("span", {}, `${r.registered && (r.asset_type || r.location || r.description) ? "· " : ""}${r.item_count} entr${r.item_count == 1 ? "y" : "ies"}${r.last_date ? " · last " + fmtDate(r.last_date) : ""}`))));
    out.replaceChildren(
      h("h2", {}, `Registered (${reg.length})`),
      reg.length ? h("ul", { class: "list" }, reg.map(row)) : h("div", { class: "empty" }, "No registered assets yet. Use Add asset or Import list."),
      ...(unreg.length ? [h("h2", { style: "margin-top:1rem" }, `Seen in the log but not registered (${unreg.length})`),
        h("p", { class: "muted small" }, "Open one to register it, or to mark it as a short name for a registered asset."),
        h("ul", { class: "list" }, unreg.map(row))] : []));
  };
  filter.addEventListener("input", draw); draw();
}

function assetForm(a = {}) {
  const f = {
    name: h("input", { value: a.name || "", placeholder: "Full name, e.g. TCPSAD1" }),
    aliases: h("input", { value: (a.aliases || []).join(", "), placeholder: "Short names, e.g. AD1, DC1" }),
    asset_type: h("input", { value: a.asset_type || "", list: "typelist" }),
    location: h("input", { value: a.location || "" }),
    description: h("input", { value: a.description || "", placeholder: "What it is / does" }),
    notes: h("textarea", { rows: 3 }, a.notes || ""),
    active: h("input", { type: "checkbox", checked: a.active !== false }),
  };
  return {
    el: h("div", { class: "fields" },
      h("datalist", { id: "typelist" }, ASSET_TYPES.map((t) => h("option", { value: t }))),
      field("Full name", f.name), field("Short names / aliases (comma separated)", f.aliases),
      field("Type", f.asset_type), field("Location", f.location),
      field("Description", f.description, true), field("Notes (IP, model, serial, contacts…)", f.notes, true),
      h("label", { class: "check full" }, f.active, "Active")),
    read: () => ({
      name: f.name.value.trim(), aliases: f.aliases.value.split(/[,;\n]/).map((x) => x.trim()).filter(Boolean),
      asset_type: f.asset_type.value.trim() || null, location: f.location.value.trim() || null,
      description: f.description.value.trim() || null, notes: f.notes.value.trim() || null, active: f.active.checked,
    }),
  };
}

async function viewAsset(name, params) {
  if (!name && params?.get("new")) return assetEditor(null, params.get("name") || "");
  const reg = await loadRegistry(true);
  const full = reg.map.get(name.toUpperCase());
  if (full && full !== name) { location.replace(`#/asset/${encodeURIComponent(full)}`); return; }
  const a = reg.rows.find((r) => r.name === name);

  const items = await q(sb.from("items").select(ITEM_COLS).contains("assets", [name]).order("event_date", { ascending: false }));
  const ups = items.length ? await q(sb.from("item_updates").select("*").in("item_id", items.map((i) => i.id)).order("event_date")) : [];
  const upBy = {}; for (const u of ups) (upBy[u.item_id] ??= []).push(u);

  const kv = (k, v) => v ? [h("dt", {}, k), h("dd", {}, v)] : [];
  let top;
  if (a) {
    top = h("div", { class: "card" },
      h("div", { class: "row spread" }, h("h2", {}, "Registry"),
        h("button", { class: "ghost small", onclick: () => assetEditor(a) }, "Edit")),
      h("dl", { class: "kv" }, kv("Full name", a.name), kv("Short names", (a.aliases || []).join(", ")), kv("Type", a.asset_type),
        kv("Location", a.location), kv("Description", a.description), kv("Notes", a.notes), kv("Status", a.active ? "" : "Inactive")));
  } else {
    const target = h("select", {}, h("option", { value: "" }, "Choose the registered asset…"),
      reg.rows.map((r) => h("option", { value: r.id }, r.name + (r.description ? ` — ${r.description}` : ""))));
    const link = h("button", { type: "button" }, "Link");
    link.addEventListener("click", async () => {
      const r = reg.rows.find((x) => String(x.id) === target.value); if (!r) return;
      busy(link, true, "Linking…");
      try {
        await q(sb.from("assets").update({ aliases: [...(r.aliases || []), name] }).eq("id", r.id));
        await loadRegistry(true); toast(`${name} is now a short name for ${r.name}`);
        location.hash = `#/asset/${encodeURIComponent(r.name)}`;
      } catch (e) { busy(link, false, "Link"); toast(e.message, 5000); }
    });
    top = h("div", { class: "card stack" },
      h("p", {}, h("strong", {}, name), " isn't in the registry yet."),
      h("div", { class: "row" }, h("a", { class: "btn", href: `#/asset/?new=1&name=${encodeURIComponent(name)}` }, "Register as a new asset")),
      reg.rows.length ? h("div", {}, h("label", {}, "…or it's a short name for:"), h("div", { class: "row" }, h("div", { class: "grow" }, target), link)) : null);
  }
  view.replaceChildren(
    h("a", { href: "#/assets", class: "small" }, "← All assets"),
    h("h1", {}, name), top,
    h("div", { class: "card" }, h("h2", {}, `History (${items.length})`),
      items.length ? h("ul", { class: "timeline" }, items.map((i) => h("li", {},
        h("strong", {}, fmtDate(i.event_date)), " ", pill(i.status), " ",
        h("a", { href: `#/item/${i.id}` }, i.title),
        i.resolution ? h("div", { class: "small muted" }, i.resolution) : null,
        (upBy[i.id] || []).map((u) => h("div", { class: "small muted" }, `${fmtDate(u.event_date)}: ${u.note}`)))))
        : h("div", { class: "empty" }, "No history for this asset yet.")));
}

function assetEditor(a, prefillName = "") {
  const f = assetForm(a || { name: prefillName });
  const save = h("button", { class: "accent" }, a ? "Save changes" : "Add asset");
  const msg = h("p", { class: "error small" });
  save.addEventListener("click", async () => {
    const row = f.read();
    if (!row.name) { msg.textContent = "Full name is required."; return; }
    busy(save, true, "Saving…"); msg.textContent = "";
    try {
      if (a) await q(sb.from("assets").update(row).eq("id", a.id));
      else await q(sb.from("assets").insert(row));
      await loadRegistry(true); toast("Saved");
      location.hash = `#/asset/${encodeURIComponent(row.name)}`;
      if (a && a.name === row.name) viewAsset(row.name);
    } catch (e) { busy(save, false, a ? "Save changes" : "Add asset"); msg.textContent = e.message; }
  });
  view.replaceChildren(h("a", { href: "#/assets", class: "small" }, "← All assets"),
    h("h1", {}, a ? `Edit ${a.name}` : "Add asset"),
    h("div", { class: "card stack" }, f.el, msg,
      h("div", { class: "row" }, save,
        a ? h("button", { class: "danger small", onclick: async () => {
          if (!confirm(`Remove ${a.name} from the registry? Log entries keep the name; nothing else is deleted.`)) return;
          await q(sb.from("assets").delete().eq("id", a.id)); await loadRegistry(true); toast("Removed"); location.hash = "#/assets";
        } }, "Remove from registry") : null)));
}

// Paste a list: one asset per line -> full name, short names (; separated), type, location, description
function importAssets() {
  const ta = h("textarea", { class: "big", placeholder:
    "One asset per line, comma or tab separated:\nfull name, short names (separate with ;), type, location, description\n\nTCPSAD1, AD1, Server, Server room, Domain controller 1\nvTCPSCAD01, CAD01; CAD, Server, Server room, CAD application server\nMEDIC 3, M3, Vehicle, EMS, Ambulance" });
  const file = h("input", { type: "file", accept: ".csv,.tsv,.txt,text/csv" });
  file.addEventListener("change", async () => { if (file.files[0]) ta.value = await file.files[0].text(); });
  const btn = h("button", { class: "accent" }, "Import");
  const log = h("div", { class: "small" });
  btn.addEventListener("click", async () => {
    const records = parseCsv(ta.value);
    if (records.length && /^(full ?)?names?$/i.test((records[0][0] || "").trim())) records.shift(); // header row
    const rows = records.map(([name, aliases, asset_type, loc, ...desc]) => ({
      name: (name || "").trim(),
      aliases: (aliases || "").split(/[;|]/).map((x) => x.trim()).filter(Boolean),
      asset_type: (asset_type || "").trim() || null, location: (loc || "").trim() || null,
      description: desc.join(", ").trim() || null,
    })).filter((r) => r.name);
    if (!rows.length) return;
    busy(btn, true, "Importing…"); log.replaceChildren();
    const reg = await loadRegistry(true);
    const byName = new Map(reg.rows.map((r) => [r.name.toUpperCase(), r]));
    let ok = 0, bad = 0;
    const progress = () => btn.replaceChildren(h("span", { class: "spinner" }), ` ${ok + bad} / ${rows.length}`);
    const one = async (row) => {
      try {
        const existing = byName.get(row.name.toUpperCase());
        if (existing) await q(sb.from("assets").update({ ...row, aliases: [...new Set([...(existing.aliases || []), ...row.aliases.map((x) => x.toUpperCase())])] }).eq("id", existing.id));
        else await q(sb.from("assets").insert(row));
        ok++;
      } catch (e) { bad++; log.append(h("div", { class: "error" }, `${row.name}: ${e.message}`)); }
      progress();
    };
    const fresh = rows.filter((r) => !byName.has(r.name.toUpperCase()));
    const updates = rows.filter((r) => byName.has(r.name.toUpperCase()));
    // New assets go in batches of 50; if a batch is refused, retry its rows one by one to find the problem row.
    for (let i = 0; i < fresh.length; i += 50) {
      const batch = fresh.slice(i, i + 50);
      try { await q(sb.from("assets").insert(batch)); ok += batch.length; progress(); }
      catch { for (const row of batch) await one(row); }
    }
    for (const row of updates) await one(row);
    await loadRegistry(true);
    busy(btn, false, "Import");
    log.prepend(h("div", {}, `Imported or updated ${ok} asset(s)` + (bad ? `, ${bad} skipped:` : ". Past log entries were updated to the full names.")));
  });
  view.replaceChildren(h("a", { href: "#/assets", class: "small" }, "← All assets"),
    h("h1", {}, "Import asset list"),
    h("div", { class: "card stack" },
      h("p", { class: "muted small" }, "Choose a .csv file, or paste from a spreadsheet. Columns: full name, short names (separated by ;), type, location, description. A header row is skipped. Existing assets with the same full name are updated and their short names are added to."),
      field("CSV file", file), ta, h("div", { class: "row" }, btn), log));
}
// Spreadsheet text -> rows. Handles tabs, quoted fields, "" escapes and line breaks inside quotes.
function parseCsv(text) {
  const t = String(text || "").replace(/^\uFEFF/, "");
  const firstLine = t.split(/\r?\n/, 1)[0] || "";
  const delim = firstLine.includes("\t") ? "\t" : ",";
  const rows = []; let row = [], cur = "", qd = false;
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (qd) {
      if (ch === '"' && t[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') qd = false;
      else cur += ch;
    } else if (ch === '"' && cur.trim() === "") { qd = true; cur = ""; }
    else if (ch === delim) { row.push(cur.trim()); cur = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && t[i + 1] === "\n") i++;
      row.push(cur.trim()); cur = "";
      if (row.some((c) => c)) rows.push(row);
      row = [];
    } else cur += ch;
  }
  row.push(cur.trim()); if (row.some((c) => c)) rows.push(row);
  return rows;
}

// ---------------------------------------------------------------------
// KNOWLEDGE BASE / PLAYBOOKS
// ---------------------------------------------------------------------
let mdLib = null;
async function renderMarkdown(md) {
  try {
    mdLib ??= await Promise.all([
      import("https://cdn.jsdelivr.net/npm/marked@15/+esm"),
      import("https://cdn.jsdelivr.net/npm/dompurify@3.5.0/+esm"),
    ]);
    const [{ marked }, { default: DOMPurify }] = mdLib;
    const html = DOMPurify.sanitize(marked.parse(md || ""), {
      FORBID_TAGS: ["style", "form", "input", "button", "textarea", "select", "iframe"], FORBID_ATTR: ["style"],
    });
    const box = h("div", { class: "md" }); box.innerHTML = html;
    box.querySelectorAll("a[href]").forEach((a) => { if (!/^https:\/\//.test(a.getAttribute("href"))) a.removeAttribute("href"); else a.target = "_blank"; });
    return box;
  } catch {
    return h("pre", { class: "raw" }, md || "");
  }
}

async function viewKb(params) {
  const search = h("input", { type: "search", placeholder: "Search playbooks (netclock, Vesta, failover…)", value: params?.get("q") || "" });
  const out = h("div", {}, "Loading…");
  view.replaceChildren(
    h("div", { class: "row spread" }, h("h1", {}, "Playbooks"),
      h("div", { class: "row" }, h("a", { class: "btn", href: "#/kb/new" }, "+ New"),
        h("a", { class: "btn ghost", href: "#/kb/import", style: "background:transparent;color:var(--ink);border-color:var(--line)" }, "Import .md files"))),
    h("p", { class: "muted small" }, "Procedures and reference notes. Ask uses these alongside your history when you ask how to fix something."),
    h("div", { class: "card stack" }, search, out));
  const docs = await q(sb.from("kb_docs").select("id,title,category,tags,updated_at,source,author").order("category").order("title"));
  let timer;
  const draw = async () => {
    const term = search.value.trim();
    if (term) {
      const terms = term.toLowerCase().split(/[^a-z0-9-]+/).filter((t) => t.length >= 2);
      const hits = terms.length ? await q(sb.rpc("search_kb", { terms, lim: 30 })) : [];
      out.replaceChildren(hits.length ? h("ul", { class: "list" }, hits.map((c) => h("li", {}, h("a", { class: "item", href: `#/kb/${c.doc_id}` },
        h("div", { class: "t" }, c.title), h("div", { class: "meta" }, c.heading || ""),
        h("div", { class: "small muted" }, c.content.slice(0, 160).replace(/\s+/g, " ") + (c.content.length > 160 ? "…" : "")))))) : h("div", { class: "empty" }, "No matching sections."));
      return;
    }
    if (!docs.length) { out.replaceChildren(h("div", { class: "empty" }, "No playbooks yet. Add one with + New or Import .md files.")); return; }
    const groups = {};
    for (const d of docs) (groups[d.category || "Uncategorized"] ??= []).push(d);
    out.replaceChildren(...Object.entries(groups).map(([cat, ds]) => h("div", { class: "day" }, h("h3", {}, cat),
      h("ul", { class: "list" }, ds.map((d) => h("li", {}, h("a", { class: "item", href: `#/kb/${d.id}` },
        h("div", { class: "t" }, d.title),
        h("div", { class: "meta" }, `Updated ${fmtDate(d.updated_at)}`, d.source === "github" ? h("span", { class: "chip" }, "from repo") : null,
          (d.tags || []).map((t) => h("span", { class: "chip" }, t))))))))));
  };
  search.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(() => draw().catch((e) => toast(e.message)), 250); });
  await draw();
}

async function viewKbDoc(id) {
  const [d] = await q(sb.from("kb_docs").select("*").eq("id", id));
  if (!d) { view.replaceChildren(h("div", { class: "card" }, "Playbook not found.")); return; }
  const download = () => {
    const a = h("a", { href: URL.createObjectURL(new Blob([d.body], { type: "text/markdown" })),
      download: (d.title || "playbook").replace(/[^\w\- ]+/g, "").trim() + ".md" });
    document.body.append(a); a.click(); a.remove();
  };
  view.replaceChildren(
    h("a", { href: "#/kb", class: "small" }, "← All playbooks"),
    h("div", { class: "card" },
      h("div", { class: "row spread" },
        h("div", { class: "muted small" }, [d.category, `updated ${fmtDate(d.updated_at)}`, d.author && `by ${d.author}`,
          d.source === "github" && `synced from ${d.path}`].filter(Boolean).join(" · ")),
        h("div", { class: "row" },
          h("a", { class: "btn ghost small", style: "background:transparent;color:var(--ink);border-color:var(--line);padding:.3rem .65rem;font-size:.85rem", href: `#/kb/${id}?edit=1` }, "Edit"),
          h("button", { class: "ghost small", onclick: download }, "Download .md"))),
      h("h1", { style: "margin-top:.4rem" }, d.title),
      await renderMarkdown(firstHeading(d.body) === d.title ? d.body.replace(/^\s*#\s+.+\n?/, "") : d.body)),
    h("div", { class: "row", style: "margin-top:1rem" },
      h("button", { class: "danger small", onclick: async () => {
        if (!confirm(`Delete "${d.title}"? This can't be undone.`)) return;
        await q(sb.from("kb_docs").delete().eq("id", id)); toast("Deleted"); location.hash = "#/kb";
      } }, "Delete")));
}

async function viewKbEdit(id) {
  const d = id ? (await q(sb.from("kb_docs").select("*").eq("id", id)))[0] : {};
  const f = {
    title: h("input", { value: d.title || "" }),
    category: h("input", { value: d.category || "", list: "catlist2" }),
    tags: h("input", { value: (d.tags || []).join(", ") }),
    body: h("textarea", { class: "big", style: "min-height:24rem;font-family:ui-monospace,Menlo,monospace;font-size:14px",
      placeholder: "# Playbook title\n\n## Symptom: consoles show wrong time\n1. Check the netclock at…\n2. …" }, d.body || ""),
  };
  const save = h("button", { class: "accent" }, "Save");
  save.addEventListener("click", async () => {
    const row = { title: f.title.value.trim() || firstHeading(f.body.value) || "Untitled playbook", category: f.category.value.trim() || null,
      tags: f.tags.value.split(",").map((t) => t.trim()).filter(Boolean), body: f.body.value };
    busy(save, true, "Saving…");
    try {
      if (id) await q(sb.from("kb_docs").update(row).eq("id", id));
      const saved = id ? { id } : await q(sb.from("kb_docs").insert({ ...row, author: authorName() }).select("id").single());
      toast("Saved"); location.hash = `#/kb/${saved.id}`;
    } catch (e) { busy(save, false, "Save"); toast(e.message, 5000); }
  });
  view.replaceChildren(h("a", { href: id ? `#/kb/${id}` : "#/kb", class: "small" }, "← Back"),
    h("h1", {}, id ? "Edit playbook" : "New playbook"),
    d.source === "github" ? h("div", { class: "card small" }, `This playbook is synced from ${d.path}. Edits made here are replaced the next time the repo syncs, so edit the file in the repo instead.`) : null,
    h("div", { class: "card stack" },
      h("datalist", { id: "catlist2" }, CATEGORIES.map((c) => h("option", { value: c }))),
      h("div", { class: "fields" }, field("Title", f.title, true), field("Category", f.category), field("Tags (comma separated)", f.tags)),
      field("Content (Markdown: # headings split it into sections the AI can find)", f.body, true),
      h("div", { class: "row" }, save)));
}
const firstHeading = (md) => (md.match(/^#\s+(.+)$/m) || [])[1]?.trim();

function viewKbImport() {
  const files = h("input", { type: "file", multiple: true, accept: ".md,.markdown,.txt,text/markdown,text/plain" });
  const category = h("input", { list: "catlist3", placeholder: "e.g. Radio" });
  const btn = h("button", { class: "accent" }, "Import");
  const log = h("div", { class: "small" });
  btn.addEventListener("click", async () => {
    if (!files.files.length) { files.click(); return; }
    busy(btn, true, "Importing…"); log.replaceChildren();
    const existing = await q(sb.from("kb_docs").select("id,title"));
    const byTitle = new Map(existing.map((d) => [d.title.toLowerCase(), d.id]));
    for (const file of files.files) {
      try {
        const body = await file.text();
        const title = firstHeading(body) || file.name.replace(/\.(md|markdown|txt)$/i, "").replace(/[_-]+/g, " ");
        const row = { title, body, category: category.value.trim() || null };
        const id = byTitle.get(title.toLowerCase());
        if (id) await q(sb.from("kb_docs").update(row).eq("id", id));
        else await q(sb.from("kb_docs").insert({ ...row, author: authorName() }));
        log.append(h("div", {}, `${id ? "Updated" : "Added"}: ${title}`));
      } catch (e) { log.append(h("div", { class: "error" }, `${file.name}: ${e.message}`)); }
    }
    busy(btn, false, "Import"); toast("Import finished");
  });
  view.replaceChildren(h("a", { href: "#/kb", class: "small" }, "← All playbooks"),
    h("h1", {}, "Import playbooks"),
    h("div", { class: "card stack" },
      h("p", { class: "muted small" }, "Choose one or more Markdown (.md) or text files. The first \"# Heading\" becomes the title; a playbook with the same title is updated rather than duplicated."),
      h("datalist", { id: "catlist3" }, CATEGORIES.map((c) => h("option", { value: c }))),
      field("Files", files), field("Category for these files (optional)", category),
      h("div", { class: "row" }, btn), log));
}


function viewLogin() {
  const email = h("input", { type: "email", autocomplete: "username", placeholder: "you@example.com" });
  const pass = h("input", { type: "password", autocomplete: "current-password" });
  const btn = h("button", { class: "accent", type: "submit" }, "Sign in");
  const msg = h("p", { class: "error small" });
  const form = h("form", { class: "card stack login" },
    h("h1", {}, "Sign in"), field("Email", email), field("Password", pass), msg, btn,
    h("p", { class: "muted small" }, "Accounts are created by the admin in Supabase (see README)."));
  form.addEventListener("submit", async (e) => {
    e.preventDefault(); busy(btn, true, "Signing in…"); msg.textContent = "";
    const { error } = await sb.auth.signInWithPassword({ email: email.value.trim(), password: pass.value });
    if (error) { msg.textContent = error.message; busy(btn, false, "Sign in"); }
  });
  view.replaceChildren(form);
}

function userMenu() {
  const btn = document.getElementById("userBtn");
  btn.hidden = !session;
  if (!session) return;
  btn.textContent = authorName();
  btn.onclick = async () => {
    const name = prompt(`Signed in as ${session.user.email}.\n\nYour display name on entries (leave as-is to keep, or type SIGN OUT):`, authorName());
    if (name == null) return;
    if (name.trim().toUpperCase() === "SIGN OUT") { await sb.auth.signOut(); return; }
    if (name.trim() && name.trim() !== authorName()) {
      const { data, error } = await sb.auth.updateUser({ data: { name: name.trim() } });
      if (error) toast(error.message); else { session.user = data.user; btn.textContent = authorName(); toast("Name updated"); }
    }
  };
}

// ---------------------------------------------------------------------
// router
// ---------------------------------------------------------------------
function navLinks() {
  const mk = (t) => h("a", { href: `#/${t.r}`, class: t.cls || "", "data-r": t.r }, h("span", { class: "ico" }, t.ico), h("span", {}, t.label));
  document.getElementById("tabbar").replaceChildren(...TABS.map(mk));
  document.getElementById("topnav").replaceChildren(...TABS.map((t) => h("a", { href: `#/${t.r}`, "data-r": t.r }, t.label)));
}

async function route() {
  document.getElementById("tabbar").hidden = !session;
  document.getElementById("topnav").hidden = !session;
  userMenu();
  if (!session) { viewLogin(); return; }
  const [path, qs] = (location.hash.replace(/^#\/?/, "") || "dash").split("?");
  const [page, arg] = path.split("/");
  const params = new URLSearchParams(qs || "");
  const active = page === "item" ? "items" : page === "asset" ? "assets" : page;
  document.querySelectorAll("[data-r]").forEach((a) => a.classList.toggle("active", a.dataset.r === active));
  window.scrollTo(0, 0);
  try {
    switch (page) {
      case "log": await viewLog(arg); break;
      case "items": await viewItems(params); break;
      case "item": await viewItem(Number(arg)); break;
      case "ask": viewAsk(); break;
      case "summary": viewSummary(params); break;
      case "assets": await viewAssets(params); break;
      case "kb": await (arg === "new" ? viewKbEdit(null) : arg === "import" ? viewKbImport()
        : arg ? (params.get("edit") ? viewKbEdit(Number(arg)) : viewKbDoc(Number(arg))) : viewKb(params)); break;
      case "asset": await viewAsset(decodeURIComponent(arg || ""), params); break;
      default: await viewDash();
    }
  } catch (e) {
    console.error(e);
    view.replaceChildren(h("div", { class: "card" }, h("p", { class: "error" }, "Something went wrong: " + e.message),
      h("button", { onclick: () => route() }, "Retry")));
  }
}

navLinks();
window.addEventListener("hashchange", route);
const { data: { session: s0 } } = await sb.auth.getSession();
session = s0;
sb.auth.onAuthStateChange((evt, s) => {
  const was = !!session; session = s;
  if (evt === "SIGNED_IN" && !was) route();
  if (evt === "SIGNED_OUT") route();
});
route();
