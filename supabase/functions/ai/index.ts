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
//   GEMINI_MODEL    (optional)  model(s) to try in order, comma separated;
//                               default "gemini-flash-lite-latest,gemini-flash-latest"
//   GEMINI_THINKING (optional)  low (default), minimal, medium, high, or off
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
// Models to try, in order (comma separated). Flash-Lite is the default because its free tier allows far
// more requests per day than Flash and it is faster. If one model is out of quota, overloaded or missing,
// the next one is tried; each model has its own free quota.
const MODELS = (Deno.env.get("GEMINI_MODEL") || "gemini-flash-lite-latest,gemini-flash-latest")
  .split(",").map((m) => m.trim()).filter(Boolean);
// How hard the model "thinks" before answering. Lower = faster. "off" sends no setting (model default).
const GEMINI_THINKING = (Deno.env.get("GEMINI_THINKING") || "low").toLowerCase();
const noThinking = new Set(); // models that rejected the thinking setting
// Supabase stops free-plan functions after 150 s, so every request works to a 130 s deadline.
const REQUEST_BUDGET_MS = 130_000;

const DOMAIN = `The user is a public-safety communications / IT technician (911 center, dispatch consoles, radio systems,
vehicle equipment, jail intercoms and doors, servers, vendor software). Entries are written quickly, often by voice,
and may contain typos. Keep technical names exactly (hostnames, models, unit numbers, vendor names).`;

// ---------------------------------------------------------------------
// Gemini helper
// ---------------------------------------------------------------------
class AiError extends Error {
  constructor(kind, message, tryNext = true) { super(message); this.kind = kind; this.tryNext = tryNext; }
}
const sleep = (ms) => new Promise((res) => setTimeout(res, ms));

async function callModel(model, system, user, { asJson, temperature, deadline }) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
  for (let attempt = 0; attempt < 3; attempt++) {
    const left = deadline - Date.now();
    if (left < 8_000) throw new AiError("time", "The AI took too long to answer.", false);
    const useThinking = GEMINI_THINKING !== "off" && !noThinking.has(model);
    let r;
    try {
      r = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": GEMINI_KEY },
        signal: AbortSignal.timeout(Math.min(75_000, left - 4_000)),
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: system }] },
          contents: [{ role: "user", parts: [{ text: user }] }],
          generationConfig: {
            temperature,
            ...(asJson ? { responseMimeType: "application/json" } : {}),
            ...(useThinking ? { thinkingConfig: { thinkingLevel: GEMINI_THINKING.toUpperCase() } } : {}),
          },
        }),
      });
    } catch (e) {
      if (e?.name === "TimeoutError" || e?.name === "AbortError") throw new AiError("timeout", `${model} took too long to answer.`);
      throw new AiError("network", `Couldn't reach the AI service (${e?.message ?? e}).`);
    }
    if (r.ok) {
      const data = await r.json();
      const text = (data?.candidates?.[0]?.content?.parts ?? []).filter((p) => !p.thought).map((p) => p.text ?? "").join("").trim();
      if (!text) throw new AiError("empty", "The AI returned an empty answer.");
      if (!asJson) return text;
      try { return JSON.parse(text.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "")); }
      catch { throw new AiError("badjson", "The AI's answer wasn't readable. Try again."); }
    }
    const bodyText = await r.text();
    let body = null; try { body = JSON.parse(bodyText); } catch { /* not JSON */ }
    const details = body?.error?.details ?? [];
    if (r.status === 400 && useThinking && /thinking/i.test(bodyText)) { noThinking.add(model); continue; }
    if (r.status === 404) throw new AiError("notfound", `Model ${model} isn't available.`);
    if (r.status === 429) {
      const quotaIds = details.flatMap((d) => (d.violations ?? []).map((v) => String(v.quotaId ?? "")));
      if (quotaIds.some((q) => /PerDay/i.test(q))) throw new AiError("daily", `Daily free limit reached for ${model}.`);
      const retry = details.find((d) => String(d["@type"] ?? "").includes("RetryInfo"))?.retryDelay;
      const waitMs = (parseFloat(retry) || 10) * 1000;
      if (attempt === 0 && waitMs <= 20_000 && deadline - Date.now() > waitMs + 30_000) { await sleep(waitMs); continue; }
      throw new AiError("minute", `Too many requests per minute for ${model}.`);
    }
    if (r.status === 503 || r.status === 500) {
      if (attempt === 0 && deadline - Date.now() > 40_000) { await sleep(2_000); continue; }
      throw new AiError("busy", `${model} is overloaded right now.`);
    }
    throw new AiError("other", `AI error ${r.status}: ${bodyText.slice(0, 300)}`, false);
  }
  throw new AiError("busy", `${model} didn't answer.`);
}

const lastModel = { name: "" };
async function gemini(system, user, { asJson = false, temperature = 0.2, deadline = Date.now() + REQUEST_BUDGET_MS } = {}) {
  if (!GEMINI_KEY) throw new Error("GEMINI_API_KEY secret is not set in Supabase.");
  const failures = [];
  for (const model of MODELS) {
    try {
      const out = await callModel(model, system, user, { asJson, temperature, deadline });
      lastModel.name = model;
      return out;
    } catch (e) {
      if (!(e instanceof AiError) || !e.tryNext) throw e;
      failures.push(e);
      console.warn(`[ai] ${model}: ${e.kind} - ${e.message}`);
    }
  }
  const kinds = new Set(failures.map((f) => f.kind));
  if (kinds.has("daily") && [...kinds].every((k) => k === "daily" || k === "notfound"))
    throw new Error("Today's free AI requests are used up. They reset at midnight Pacific (3 AM Eastern). Your text is kept as a draft, or you can save it as a plain note.");
  if (kinds.has("minute"))
    throw new Error("Too many AI requests in the last minute. Wait about 30 seconds and try again.");
  if (kinds.has("timeout") || kinds.has("time"))
    throw new Error("The AI took too long to answer. Try again; shorter notes finish faster.");
  if (kinds.has("busy"))
    throw new Error("Google's AI service is overloaded right now. Try again in a minute.");
  throw new Error(failures.map((f) => f.message).join(" "));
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
// Pick the registered assets a piece of text is about, so prompts carry ~60 detailed lines
// instead of the whole registry. Everything else is sent as a compact list of names.
const STOP = new Set("THE AND FOR WITH WAS WERE THAT THIS FROM INTO HAVE HAD HAS NOT BUT ARE OUT OFF ALL ANY CAN OUR ITS THEN THEY THEM WHEN WHAT DID DONE GOT GET WENT SAID ALSO JUST STILL AFTER BEFORE ABOUT WOULD COULD SHOULD WILL TODAY".split(" "));
const words = (t) => new Set(String(t ?? "").toUpperCase()
  .replace(/(\d+)\s*(GHZ|MHZ|KW|FT)\b/g, "$1$2")   // "11 GHz" and "11GHZ" both become "11GHZ"
  .split(/[^A-Z0-9]+/).filter((w) => w.length >= 3 && !/^\d+$/.test(w) && !STOP.has(w)));
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
function relevantAssets(text, reg, cap = 40) {
  const T = " " + String(text).toUpperCase().replace(/\s+/g, " ") + " ";
  const tw = words(text);
  const assetWords = reg.map((a) => words(`${a.name} ${(a.aliases ?? []).join(" ")} ${a.description ?? ""} ${a.location ?? ""}`));
  // how many assets mention each word: rare words ("NETCLOCK") say a lot, common ones ("TOWER") don't
  const df = new Map();
  for (const ws of assetWords) for (const w of ws) df.set(w, (df.get(w) ?? 0) + 1);
  const scored = [];
  reg.forEach((a, i) => {
    let score = 0;
    for (const k of [a.name, ...(a.aliases ?? [])]) {
      if (k.length >= 2 && new RegExp(`(^|[^A-Z0-9])${escapeRe(k.toUpperCase())}([^A-Z0-9]|$)`).test(T)) { score += 100; break; }
    }
    for (const w of assetWords[i]) {
      if (!tw.has(w)) continue;
      const n = df.get(w) ?? 0;
      score += n <= 8 ? 3 : n <= 25 ? 1 : 0;
    }
    if (score >= 3) scored.push([score, a]);
  });
  scored.sort((x, y) => y[0] - x[0]);
  const picked = scored.slice(0, cap).map((x) => x[1]);
  const exact = scored.filter((x) => x[0] >= 100).map((x) => x[1]);
  const pickedSet = new Set(picked);
  return { picked, exact, otherNames: reg.filter((a) => !pickedSet.has(a)).map((a) => a.name) };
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
async function parse(sb, { text, today }, deadline) {
  if (!text?.trim()) throw new Error("Nothing to sort.");
  const t0 = Date.now();
  const [{ data: open }, R] = await Promise.all([
    sb.from("items").select("id,event_date,kind,status,title,location,assets,next_step")
      .in("status", ["open", "waiting"]).order("event_date", { ascending: false }).limit(80),
    loadRegistry(sb),
  ]);
  const rel = relevantAssets(text, R.reg);
  const tDb = Date.now();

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

REGISTERED ASSETS THAT MAY BE MENTIONED (full name | aka short names | type | location | description):
${rel.picked.map(regLine).join("\n") || "(none matched)"}

OTHER REGISTERED ASSET NAMES (use one exactly if it is clearly what the dump means):
${rel.otherNames.join(", ") || "(none)"}

OTHER NAMES ALREADY IN THE LOG:
${R.unregistered.join(", ") || "(none)"}`;

  const out = await gemini(system, `BRAIN DUMP:\n${text}`, { asJson: true, deadline });
  const tAi = Date.now();
  const openIds = new Set((open ?? []).map((i) => i.id));
  const items = (Array.isArray(out?.items) ? out.items : []).map((it) => ({ ...it, assets: canon(it.assets, R.map) }));
  return {
    items,
    updates: (Array.isArray(out?.updates) ? out.updates : []).filter((u) => openIds.has(Number(u.item_id))),
    openItems: open ?? [],
    timing: { db_ms: tDb - t0, ai_ms: tAi - tDb, assets_sent: rel.picked.length, model: lastModel.name },
  };
}

// ---------------------------------------------------------------------
// ASK: question -> search history -> grounded answer
// ---------------------------------------------------------------------
const Q_STOP = new Set(("a an and are any at be been by can could did do does done ever for from get got had has have how i in " +
  "is it its last me my of on or our please show should tell that the their them there they this to us was we were what " +
  "when where which who why will with would you your about all also been before after since time times date").split(" "));
const MONTHS = ["january","february","march","april","may","june","july","august","september","october","november","december"];

// Plain-English time phrases -> date range (no AI needed)
function dateRange(q, today) {
  const t = String(q).toLowerCase();
  const d = (iso) => new Date(iso + "T12:00:00Z");
  const iso = (x) => x.toISOString().slice(0, 10);
  const add = (s, n) => { const x = d(s); x.setUTCDate(x.getUTCDate() + n); return iso(x); };
  const dow = (d(today).getUTCDay() + 6) % 7; // Monday = 0
  const y = Number(today.slice(0, 4)), m = Number(today.slice(5, 7));
  const monthRange = (yy, mm) => [`${yy}-${String(mm).padStart(2, "0")}-01`, iso(new Date(Date.UTC(yy, mm, 0, 12)))];
  let n;
  if (/\btoday\b/.test(t)) return { date_from: today, date_to: today };
  if (/\byesterday\b/.test(t)) return { date_from: add(today, -1), date_to: add(today, -1) };
  if ((n = t.match(/\b(?:last|past)\s+(\d{1,3})\s+days?\b/))) return { date_from: add(today, -Number(n[1]) + 1), date_to: today };
  if (/\bthis week\b/.test(t)) return { date_from: add(today, -dow), date_to: today };
  if (/\blast week\b/.test(t)) return { date_from: add(today, -dow - 7), date_to: add(today, -dow - 1) };
  if (/\bthis month\b/.test(t)) return { date_from: monthRange(y, m)[0], date_to: today };
  if (/\blast month\b/.test(t)) { const [a, b] = m === 1 ? monthRange(y - 1, 12) : monthRange(y, m - 1); return { date_from: a, date_to: b }; }
  if (/\bthis year\b/.test(t)) return { date_from: `${y}-01-01`, date_to: today };
  if (/\blast year\b/.test(t)) return { date_from: `${y - 1}-01-01`, date_to: `${y - 1}-12-31` };
  const mi = MONTHS.findIndex((mn) => new RegExp(`\\b${mn}\\b`).test(t));
  if (mi >= 0) {
    const yr = (n = t.match(/\b(20\d{2})\b/)) ? Number(n[1]) : (mi + 1 > m ? y - 1 : y);
    const [a, b] = monthRange(yr, mi + 1); return { date_from: a, date_to: b };
  }
  return {};
}

async function ask(sb, { question, today }, deadline) {
  if (!question?.trim()) throw new Error("Ask a question first.");
  const t0 = Date.now();
  const R = await loadRegistry(sb);
  const rel = relevantAssets(question, R.reg, 30);

  // Build the search without an AI call (saves one request per question).
  const plan = { ...dateRange(question, today) };
  const terms = [...new Set([
    ...String(question).toLowerCase().split(/[^a-z0-9-]+/).filter((w) => w.length >= 2 && !Q_STOP.has(w)),
    ...rel.exact.flatMap((a) => [a.name.toLowerCase(), ...(a.aliases ?? []).map((x) => x.toLowerCase())]),
  ])].slice(0, 30);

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
    { temperature: 0.3, deadline },
  );

  const kbDocs = [...new Map(kb.map((c) => [c.doc_id, { id: c.doc_id, title: c.title, heading: c.heading }])).values()];
  return { answer, items: items.map(({ search, ...rest }) => rest), kb: kbDocs, terms,
    timing: { total_ms: Date.now() - t0, model: lastModel.name } };
}

// ---------------------------------------------------------------------
// SUMMARIZE: date range -> written summary
// ---------------------------------------------------------------------
async function summarize(sb, { from, to, mine, userId, style }, deadline) {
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
    { temperature: 0.3, deadline },
  );
  return { summary, items: items.map(({ search, ...rest }) => rest) };
}

// ---------------------------------------------------------------------
// HTTP entry point
// ---------------------------------------------------------------------
Deno.serve(async (req) => {
  const started = Date.now();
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
    const deadline = started + REQUEST_BUDGET_MS;
    switch (body.action) {
      case "parse": return json(await parse(sb, { text: body.text, today }, deadline));
      case "ask": return json(await ask(sb, { question: body.question, today }, deadline));
      case "summarize":
        return json(await summarize(sb, { ...body, userId: userData.user.id }, deadline));
      default: return json({ error: "Unknown action" }, 400);
    }
  } catch (e) {
    console.error(e);
    return json({ error: e?.message ?? String(e) }, 500);
  }
});
