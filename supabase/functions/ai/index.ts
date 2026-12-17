// =====================================================================
// Activity Log - AI edge function (Supabase Edge Function, Deno)
//
// One function, three actions, called by the web app:
//   { action: "parse",     text, today }           -> sorted items + ticket updates (not saved yet)
//   { action: "ask",       question, today }       -> answer drawn from your history
//   { action: "summarize", from, to, mine, style } -> written summary of a date range
//
// Secrets (Dashboard > Edge Functions > Secrets):
//   GEMINI_API_KEY  (required)  from https://aistudio.google.com/apikey
//   GEMINI_MODEL    (optional)  defaults to "gemini-flash-latest"
// =====================================================================
import { createClient } from "jsr:@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const GEMINI_KEY = Deno.env.get("GEMINI_API_KEY") ?? "";
const GEMINI_MODEL = Deno.env.get("GEMINI_MODEL") || "gemini-flash-latest";

const DOMAIN = `The user is a public-safety communications / IT technician (911 center, dispatch consoles, radio systems,
vehicle equipment, jail intercoms and doors, servers, vendor software). Entries are written quickly, often by voice,
and may contain typos. Keep technical names exactly (hostnames, models, unit numbers, vendor names).`;

// ---------------------------------------------------------------------
// Gemini helper
// ---------------------------------------------------------------------
async function gemini(system, user, { asJson = false, temperature = 0.2 } = {}) {
  if (!GEMINI_KEY) throw new Error("GEMINI_API_KEY secret is not set in Supabase.");
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`;
  const body = {
    systemInstruction: { parts: [{ text: system }] },
    contents: [{ role: "user", parts: [{ text: user }] }],
    generationConfig: { temperature, ...(asJson ? { responseMimeType: "application/json" } : {}) },
  };
  for (let attempt = 0; attempt < 3; attempt++) {
    const r = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": GEMINI_KEY },
      body: JSON.stringify(body),
    });
    if (r.status === 429 || r.status === 503) {
      if (attempt < 2) { await new Promise((res) => setTimeout(res, 2000 * (attempt + 1))); continue; }
      throw new Error("The AI service is busy or the free daily limit was reached. Try again in a minute.");
    }
    if (!r.ok) throw new Error(`Gemini error ${r.status}: ${(await r.text()).slice(0, 300)}`);
    const data = await r.json();
    const text = (data?.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? "").join("").trim();
    if (!text) throw new Error("The AI returned an empty answer.");
    if (!asJson) return text;
    const cleaned = text.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
    return JSON.parse(cleaned);
  }
}

// Compact text form of an item for prompts
function itemLine(i, updates = []) {
  const parts = [
    `[#${i.id}] ${i.event_date}${i.closed_date ? ` -> closed ${i.closed_date}` : ""} | ${i.kind}/${i.status} | ${i.title}`,
    i.reported_by && `reported by: ${i.reported_by}`,
    i.location && `location: ${i.location}`,
    i.assets?.length && `assets: ${i.assets.join(", ")}`,
    i.vendor && `vendor: ${i.vendor}`,
    i.problem && `problem: ${i.problem}`,
    i.actions && `actions: ${i.actions}`,
    i.resolution && `resolution: ${i.resolution}`,
    i.next_step && `next step: ${i.next_step}`,
    i.author && `logged by: ${i.author}`,
  ].filter(Boolean);
  for (const u of updates) parts.push(`update ${u.event_date}${u.new_status ? ` (${u.new_status})` : ""}: ${u.note}`);
  return parts.join("\n  ");
}

async function updatesFor(sb, ids) {
  if (!ids.length) return {};
  const { data, error } = await sb.from("item_updates").select("*").in("item_id", ids).order("event_date");
  if (error) throw error;
  const map = {};
  for (const u of data ?? []) (map[u.item_id] ??= []).push(u);
  return map;
}

// Asset registry: full names, short names, descriptions
async function loadRegistry(sb) {
  const { data: reg } = await sb.from("assets")
    .select("name,aliases,asset_type,location,description").eq("active", true).order("name").limit(1500);
  const { data: seen } = await sb.rpc("asset_overview");
  const unregistered = (seen ?? []).filter((a) => !a.registered).slice(0, 300).map((a) => a.asset);
  const map = new Map(); // UPPER(alias or name) -> full name
  for (const a of reg ?? []) {
    map.set(a.name.toUpperCase(), a.name);
    for (const al of a.aliases ?? []) map.set(al.toUpperCase(), a.name);
  }
  return { reg: reg ?? [], unregistered, map };
}
const regLine = (a) => [a.name, a.aliases?.length && `aka ${a.aliases.join(", ")}`, a.asset_type, a.location, a.description]
  .filter(Boolean).join(" | ");
function canon(list, map) {
  const out = [];
  for (const raw of list ?? []) {
    const v = String(raw).trim(); if (!v) continue;
    const full = map.get(v.toUpperCase()) ?? v.toUpperCase();
    if (!out.some((x) => x.toUpperCase() === full.toUpperCase())) out.push(full);
  }
  return out;
}

// ---------------------------------------------------------------------
// PARSE: brain dump -> structured items + updates to open tickets
// ---------------------------------------------------------------------
async function parse(sb, { text, today }) {
  if (!text?.trim()) throw new Error("Nothing to sort.");
  const { data: open } = await sb.from("items")
    .select("id,event_date,kind,status,title,location,assets,next_step")
    .in("status", ["open", "waiting"]).order("event_date", { ascending: false }).limit(80);
  const R = await loadRegistry(sb);

  const system = `${DOMAIN}
You turn a free-text "brain dump" into structured work-log records. Reply with JSON only, in this shape:
{
  "items": [{
    "event_date": "YYYY-MM-DD",          // date the work/issue started or happened
    "closed_date": "YYYY-MM-DD" | null,  // date it was fixed/finished, if stated
    "kind": "issue" | "maintenance" | "project" | "install" | "order" | "note",
    "status": "open" | "waiting" | "resolved" | "info",
    "title": "short specific title, max 80 chars",
    "reported_by": string | null,        // person/department who reported it (e.g. "Dispatch", "Jail", "AJ Sizemore")
    "location": string | null,           // site/building/vehicle/position
    "category": string | null,           // one of: 911/Phones, Radio, Consoles, Vehicles, Access Control/Intercom, Servers/IT, Network, Software, Facilities, Other
    "assets": [string],                  // each specific device/system/vehicle touched
    "problem": string | null,
    "actions": string | null,            // what was done/tried, in order, as short "- " lines; keep failed steps too
    "resolution": string | null,         // what fixed it or the outcome
    "next_step": string | null,          // what remains (for open/waiting)
    "vendor": string | null,
    "tags": [string]                     // 1-4 short lowercase keywords
  }],
  "updates": [{                          // ONLY for continuing one of the EXISTING OPEN ITEMS listed below
    "item_id": number,
    "event_date": "YYYY-MM-DD",
    "note": "what happened",
    "new_status": "open" | "waiting" | "resolved" | null,
    "resolution": string | null,
    "closed_date": "YYYY-MM-DD" | null
  }]
}
Rules:
- Today is ${today}. Turn relative or partial dates ("today", "yesterday", "12/11", "Monday") into full dates.
  A date without a year is in the current year unless that would put it in the future, then use last year.
  If no date is given, use today.
- One item per distinct piece of work. One troubleshooting story about one problem = one item.
  Two different problems = two items, even if one repair fixed both (repeat the shared repair in each).
- status: "resolved" = an issue that was fixed; "waiting" = waiting on parts, a vendor, or another person;
  "open" = not fixed and still needs work; "info" = routine/completed work that was never a problem
  (patching, go-lives, installs, programming changes done on request).
- Routine maintenance across many systems (e.g. Windows updates on a list of servers) = ONE item,
  with every server name in "assets".
- assets: use the REGISTERED ASSETS list below. When the dump uses a short name, nickname, or description of a
  registered asset (e.g. "AD1", "the CAD server", "netclock at public safety"), output that asset's exact
  registered full name. Only if nothing registered matches: hostnames UPPERCASE as written, vehicles as unit names
  ("MEDIC 3", "F-24"), fixed equipment as "<device> - <place>" (e.g. "911 PHONE - POSITION 1").
  Reuse a name from OTHER NAMES ALREADY IN THE LOG when it is the same thing.
- If the dump continues or finishes an EXISTING OPEN ITEM, add an entry to "updates" instead of a new item.
- Never invent facts, people, or dates. Fix obvious typos (e.g. "dear" -> "deer"). Keep every troubleshooting
  step, including the ones that did not work; they matter later.

EXISTING OPEN ITEMS:
${(open ?? []).map((i) => `#${i.id} ${i.event_date} [${i.status}] ${i.title} | ${i.location ?? ""} | ${(i.assets ?? []).join(", ")} | next: ${i.next_step ?? ""}`).join("\n") || "(none)"}

REGISTERED ASSETS (full name | aka short names | type | location | description):
${R.reg.map(regLine).join("\n") || "(none registered yet)"}

OTHER NAMES ALREADY IN THE LOG:
${R.unregistered.join(", ") || "(none)"}`;

  const out = await gemini(system, `BRAIN DUMP:\n${text}`, { asJson: true });
  const openIds = new Set((open ?? []).map((i) => i.id));
  const items = (Array.isArray(out?.items) ? out.items : []).map((it) => ({ ...it, assets: canon(it.assets, R.map) }));
  return {
    items,
    updates: (Array.isArray(out?.updates) ? out.updates : []).filter((u) => openIds.has(Number(u.item_id))),
    openItems: open ?? [],
  };
}

// ---------------------------------------------------------------------
// ASK: question -> search history -> grounded answer
// ---------------------------------------------------------------------
async function ask(sb, { question, today }) {
  if (!question?.trim()) throw new Error("Ask a question first.");
  const R = await loadRegistry(sb);

  const plan = await gemini(
    `${DOMAIN}
Today is ${today}. Turn the user's question into a database search. Reply with JSON only:
{ "terms": [string], "date_from": "YYYY-MM-DD" | null, "date_to": "YYYY-MM-DD" | null }
- terms: 3-14 single lowercase words: key nouns, device names, symptoms, synonyms, and the full names AND short
  names of any REGISTERED ASSETS the question refers to (e.g. "CAD server" -> "vtcpscad01", "cad01").
  No stop words.
- Set dates only if the question limits the time ("last month", "in November", "this year").
REGISTERED ASSETS: ${R.reg.map(regLine).join("\n") || "(none)"}
OTHER NAMES IN THE LOG: ${R.unregistered.join(", ") || "(none)"}`,
    question,
    { asJson: true },
  );

  const terms = (plan?.terms ?? [])
    .flatMap((t) => String(t).toLowerCase().split(/[^a-z0-9-]+/))
    .filter((t) => t.length >= 2).slice(0, 20);

  const byId = new Map();
  if (terms.length) {
    const { data, error } = await sb.rpc("search_items", { terms, lim: 40 });
    if (error) throw error;
    for (const i of data ?? []) byId.set(i.id, i);
  }
  if (plan?.date_from || plan?.date_to) {
    let q = sb.from("items").select("*").order("event_date", { ascending: false }).limit(60);
    if (plan.date_from) q = q.gte("event_date", plan.date_from);
    if (plan.date_to) q = q.lte("event_date", plan.date_to);
    const { data } = await q;
    for (const i of data ?? []) if (!terms.length || byId.size < 40) byId.set(i.id, i);
  }
  if (byId.size === 0) {
    const { data } = await sb.from("items").select("*").order("event_date", { ascending: false }).limit(25);
    for (const i of data ?? []) byId.set(i.id, i);
  }

  const items = [...byId.values()].slice(0, 50);
  const ups = await updatesFor(sb, items.map((i) => i.id));
  const records = items.map((i) => itemLine(i, ups[i.id] ?? [])).join("\n\n");

  // Playbook / knowledge-base sections
  let kb = [];
  if (terms.length) {
    const { data, error: kbErr } = await sb.rpc("search_kb", { terms, lim: 8 });
    if (!kbErr) kb = data ?? [];
  }
  const kbText = kb.map((c) => `[KB-${c.doc_id}] ${c.title}${c.heading ? " > " + c.heading : ""}\n${c.content.slice(0, 2500)}`).join("\n\n---\n\n");

  // Registry entries the question touches
  const termSet = new Set(terms.map((t) => t.toUpperCase()));
  const regHits = R.reg.filter((a) => termSet.has(a.name.toUpperCase()) || (a.aliases ?? []).some((al) => termSet.has(al))
    || [...termSet].some((t) => t.length >= 4 && a.name.toUpperCase().includes(t))).slice(0, 15);

  const answer = await gemini(
    `${DOMAIN}
Today is ${today}. Answer the question using the user's own WORK LOG RECORDS, their PLAYBOOKS (knowledge base),
and their ASSET REGISTRY below.
- Lead with the direct answer. Always give exact dates. Cite each work-log record you use like [#12] and each
  playbook section like [KB-3]. Refer to assets by their registered full name (short name in parentheses is fine).
- For "when did..." questions, list every matching date, newest first.
- For "how do I fix..." / troubleshooting questions, in this order: (1) what was done before on the same or
  similar problems (what worked, what did not); (2) the relevant steps from the playbooks, adapted to this case;
  (3) suggested next steps. Put advice that comes from neither the records nor the playbooks under a final line
  starting "General guidance:".
- If the records do not contain the answer, say so plainly. Never invent dates or work that is not in the records.
- Plain text. Short paragraphs or "- " bullet lines. Use **bold** sparingly. No tables, no headings.

WORK LOG RECORDS:
${records || "(no records)"}

PLAYBOOKS:
${kbText || "(no matching playbook sections)"}

ASSET REGISTRY:
${regHits.map(regLine).join("\n") || "(no matching assets)"}`,
    question,
    { temperature: 0.3 },
  );

  const kbDocs = [...new Map(kb.map((c) => [c.doc_id, { id: c.doc_id, title: c.title, heading: c.heading }])).values()];
  return { answer, items: items.map(({ search, ...rest }) => rest), kb: kbDocs, terms };
}

// ---------------------------------------------------------------------
// SUMMARIZE: date range -> written summary
// ---------------------------------------------------------------------
async function summarize(sb, { from, to, mine, userId, style }) {
  if (!from || !to) throw new Error("Pick a start and end date.");
  let q = sb.from("items").select("*").gte("event_date", from).lte("event_date", to)
    .order("event_date").limit(300);
  if (mine) q = q.eq("created_by", userId);
  const { data: inRange, error } = await q;
  if (error) throw error;

  let uq = sb.from("item_updates").select("*").gte("event_date", from).lte("event_date", to).limit(300);
  if (mine) uq = uq.eq("created_by", userId);
  const { data: rangeUpdates } = await uq;

  const byId = new Map((inRange ?? []).map((i) => [i.id, i]));
  const extraIds = [...new Set((rangeUpdates ?? []).map((u) => u.item_id))].filter((id) => !byId.has(id));
  if (extraIds.length) {
    const { data } = await sb.from("items").select("*").in("id", extraIds);
    for (const i of data ?? []) byId.set(i.id, i);
  }
  const { data: stillOpen } = await sb.from("items").select("*").in("status", ["open", "waiting"])
    .order("event_date").limit(60);

  const items = [...byId.values()].sort((a, b) => a.event_date.localeCompare(b.event_date));
  if (!items.length && !(stillOpen ?? []).length) {
    return { summary: `No activity was logged between ${from} and ${to}.`, items: [] };
  }
  const ups = await updatesFor(sb, [...new Set([...items, ...(stillOpen ?? [])].map((i) => i.id))]);

  const detailed = style === "detailed";
  const summary = await gemini(
    `${DOMAIN}
Write a work summary for ${from} to ${to}${mine ? " (only the user's own entries)" : ""} from the records below.
Format (plain text; "- " bullets; **bold** only for the section labels; no tables, no "#" headings):
**Overview** - 1-3 sentences: how much was done and the main themes.
**Completed / resolved** - grouped by category, each bullet starts with the date (e.g. "12/16 - ..."),
  ${detailed ? "include what the problem was and what fixed it" : "one line each"}. Cite like [#12].
**Routine maintenance** - patching and similar, with the systems listed compactly.
**Still open / waiting** - every open or waiting item (from any date) with its next step.
Leave out a section if it has nothing. Never invent anything that is not in the records.

RECORDS IN RANGE:
${items.map((i) => itemLine(i, ups[i.id] ?? [])).join("\n\n") || "(none)"}

ALL OPEN / WAITING ITEMS:
${(stillOpen ?? []).map((i) => itemLine(i, ups[i.id] ?? [])).join("\n\n") || "(none)"}`,
    `Summarize ${from} to ${to}.`,
    { temperature: 0.3 },
  );
  return { summary, items: items.map(({ search, ...rest }) => rest) };
}

// ---------------------------------------------------------------------
// HTTP entry point
// ---------------------------------------------------------------------
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  try {
    const auth = req.headers.get("Authorization") ?? "";
    const token = auth.replace(/^Bearer\s+/i, "");
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY") ?? Deno.env.get("SUPABASE_PUBLISHABLE_KEY") ?? "";
    const sb = createClient(Deno.env.get("SUPABASE_URL") ?? "", anonKey, {
      global: { headers: { Authorization: auth } },
      auth: { persistSession: false },
    });
    // Only signed-in team members may use the AI.
    const { data: userData, error: userErr } = await sb.auth.getUser(token);
    if (userErr || !userData?.user) return json({ error: "Not signed in." }, 401);

    const body = await req.json();
    const today = /^\d{4}-\d{2}-\d{2}$/.test(body.today ?? "") ? body.today : new Date().toISOString().slice(0, 10);
    switch (body.action) {
      case "parse": return json(await parse(sb, { text: body.text, today }));
      case "ask": return json(await ask(sb, { question: body.question, today }));
      case "summarize":
        return json(await summarize(sb, { ...body, userId: userData.user.id }));
      default: return json({ error: "Unknown action" }, 400);
    }
  } catch (e) {
    console.error(e);
    return json({ error: e?.message ?? String(e) }, 500);
  }
});
