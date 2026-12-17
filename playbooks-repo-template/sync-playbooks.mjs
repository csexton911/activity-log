// Sync every Markdown file under kb/ into the Activity Log knowledge base.
// Run by the GitHub Action in .github/workflows/sync-playbooks.yml (Node 20+, no packages needed).
//
// Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY  (repository secrets; keep this repo PRIVATE)
//
// Optional front matter at the top of a file:
//   ---
//   title: Zetron console time sync
//   category: Radio
//   tags: zetron, netclock, time
//   ---
// Without it: title = first "# Heading" (or the file name), category = first folder under kb/.
import { readdir, readFile } from "node:fs/promises";
import { join, relative, basename, sep } from "node:path";

const URL = (process.env.SUPABASE_URL || "").replace(/\/$/, "");
const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
const ROOT = process.argv[2] || "kb";
if (!URL || !KEY) { console.error("Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY."); process.exit(1); }

const headers = { apikey: KEY, Authorization: `Bearer ${KEY}`, "Content-Type": "application/json" };

async function walk(dir) {
  const out = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...await walk(p));
    else if (/\.(md|markdown)$/i.test(e.name) && !/^readme\.md$/i.test(e.name)) out.push(p);
  }
  return out;
}

export function parseDoc(text, path) {
  let body = text.replace(/^\uFEFF/, "");
  const meta = {};
  const fm = body.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (fm) {
    for (const line of fm[1].split(/\r?\n/)) {
      const m = line.match(/^(\w+)\s*:\s*(.*)$/);
      if (m) meta[m[1].toLowerCase()] = m[2].trim().replace(/^["']|["']$/g, "");
    }
    body = body.slice(fm[0].length);
  }
  const rel = relative(ROOT, path).split(sep);
  const title = meta.title || (body.match(/^#\s+(.+)$/m) || [])[1]?.trim()
    || basename(path).replace(/\.(md|markdown)$/i, "").replace(/[_-]+/g, " ");
  const category = meta.category || (rel.length > 1 ? rel[0].replace(/[_-]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()) : null);
  const tags = (meta.tags || "").replace(/^\[|\]$/g, "").split(",").map((t) => t.trim()).filter(Boolean);
  return { title, category, tags, body, source: "github", path: relative(".", path).split(sep).join("/"), author: "repo sync" };
}

async function main() {
  const files = await walk(ROOT);
  const docs = await Promise.all(files.map(async (f) => parseDoc(await readFile(f, "utf8"), f)));

  if (docs.length) {
    const r = await fetch(`${URL}/rest/v1/kb_docs?on_conflict=path`, {
      method: "POST", headers: { ...headers, Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify(docs),
    });
    if (!r.ok) throw new Error(`Upsert failed ${r.status}: ${await r.text()}`);
  }

  // Remove playbooks whose files were deleted from the repo
  const r2 = await fetch(`${URL}/rest/v1/kb_docs?select=id,path&source=eq.github`, { headers });
  if (!r2.ok) throw new Error(`List failed ${r2.status}: ${await r2.text()}`);
  const keep = new Set(docs.map((d) => d.path));
  const gone = (await r2.json()).filter((d) => !keep.has(d.path));
  if (gone.length) {
    const r3 = await fetch(`${URL}/rest/v1/kb_docs?id=in.(${gone.map((d) => d.id).join(",")})`, { method: "DELETE", headers });
    if (!r3.ok) throw new Error(`Delete failed ${r3.status}: ${await r3.text()}`);
  }
  console.log(`Synced ${docs.length} playbook(s); removed ${gone.length}.`);
  for (const d of docs) console.log(` - ${d.path} -> "${d.title}" [${d.category ?? "no category"}]`);
}

main().catch((e) => { console.error(e.message); process.exit(1); });
