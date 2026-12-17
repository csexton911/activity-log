# Activity Log

A phone-friendly work log and lightweight ticket tracker. Brain-dump what you did in plain words (typed or dictated), and AI sorts it into dated, searchable records. Then ask questions like *"When did I replace the CF card at public safety?"* or get a summary of any date range.

**Everything runs on free tiers:** GitHub Pages hosts the app, Supabase holds the database and logins, and Google Gemini provides the AI.

---

## What it does

| Page | What it's for |
|---|---|
| **Home** | Quick brain-dump box, counts, everything open or waiting, recent activity |
| **Log** | Type or dictate → **Sort it** → review the items it found → **Save all** |
| **Items** | Search and filter everything. Tap an item to see its timeline, add updates, mark it resolved, or edit it |
| **Ask** | Ask in plain English. Answers cite the records they came from (tap `#12` to open one) |
| **Summary** | Pick Today / This week / Last 30 days / custom dates → day-by-day list + an AI-written summary you can copy |
| **Playbooks** | Your troubleshooting procedures and reference notes (Markdown). Ask uses them when you ask how to fix something |
| **Assets** | The asset registry: full names, short names, type, location. Tap one for its full history (e.g. every date `vTCPSCAD01` was patched) |

**Asset registry (short names → full names)**
- Register each asset once with its full name and the short names people actually say: `TCPSAD1` (aka `AD1`), `vTCPSCAD01` (aka `CAD01`, `CAD`). Add them one at a time, or paste a whole list from a spreadsheet (**Assets → Import list**).
- When you dump "patched AD1 and the CAD server", it's filed under **TCPSAD1** and **vTCPSCAD01**. The AI also uses each asset's description and location, so "the netclock at public safety" can match too.
- Adding a short name later **re-files past entries automatically**, so history stays in one place.
- Names that show up in the log but aren't registered are listed on the Assets page. Open one to register it, or link it as a short name of an existing asset.
- Searching or asking with a short name works too: "When was AD1 patched?" finds TCPSAD1.

**Playbooks (knowledge base)**
- Write them in the app (**Playbooks → + New**), import `.md` files from your phone or computer, or keep them as files in a **private** GitHub repo that syncs automatically (step 7).
- Each `##` heading becomes a separate section. When you ask how to fix something, the answer gives your **past fixes** first, then the **matching playbook steps** (linked), then anything else marked as general guidance.
- An item's page also lists **related playbooks**.

**How sorting works**
- One dump can hold several things. They're split into separate items with a date, status, who reported it, location, the equipment involved, what was tried, what fixed it, and what's next.
- Status is one of **Open**, **Waiting** (on parts, a vendor, or a person), **Resolved**, or **Done/info** (routine work such as patching or go-lives).
- If a dump continues something already open (*"Medic 3 parts came in, installed antenna"*), it's added as an **update** to that item, which can close it, instead of creating a duplicate.
- You always see what it found before it saves, and can edit or skip anything. If the AI is unavailable, **Save as plain note** keeps your text.
- The original text of every dump is kept and shown under **Original note** on each item.
- Your unsaved text is kept on the device, so switching apps won't lose it.

---

## Setup (about 30–45 minutes, one time)

You'll need: your GitHub account, a free Supabase account, and a Google account for the Gemini key.

### 1. Create the Supabase project
1. Go to <https://supabase.com> → sign in with GitHub → **New project**. Name it `activity-log`, set a database password (save it somewhere), pick a US East region, **Create**.
2. When it finishes, open **SQL Editor** → **New query**, paste the entire contents of `supabase/schema.sql`, and click **Run**. It should say *Success*.

### 2. Create the logins (you and your coworker)
1. **Authentication → Sign In / Providers**: under **Email**, turn **off** "Allow new users to sign up". Only people you add can get in.
2. **Authentication → Users → Add user → Create new user**: enter your email and a password, and tick **Auto Confirm User**. Repeat for your coworker.
3. Each of you can set a display name later by tapping your name at the top right of the app.

### 3. Add the AI function
1. Get a free Gemini API key at <https://aistudio.google.com/apikey> → **Create API key**. Copy it.
2. In Supabase: **Edge Functions → Secrets** → add `GEMINI_API_KEY` = your key.
   - Optional: add `GEMINI_MODEL` to choose a specific model (the default `gemini-flash-latest` is Google's current Flash model).
3. **Edge Functions → Deploy a new function → Via Editor**. Name it exactly **`ai`**, replace the sample code with the contents of `supabase/functions/ai/index.ts`, and click **Deploy**.
   - *(Or, if you use the Supabase CLI: `supabase functions deploy ai`.)*

### 4. Put the app on GitHub Pages
1. Create a new GitHub repository, e.g. `activity-log`, and upload all of these files to it, keeping the `supabase/` and `.github/` folders.
2. Edit **`config.js`** in the repo. Fill in both values from Supabase → **Project Settings → API** (also shown under **Connect**):
   - `SUPABASE_URL` = Project URL
   - `SUPABASE_ANON_KEY` = the **anon** / **publishable** key (*not* the service_role / secret key)

   The anon key is designed to be public. Your data stays protected because every table requires a login (row-level security in `schema.sql`).
3. Repo **Settings → Pages** → Source: **Deploy from a branch** → Branch `main`, folder `/ (root)` → **Save**. After a minute your app is live at `https://<your-username>.github.io/activity-log/`.
4. In Supabase → **Authentication → URL Configuration**, set **Site URL** to that address.

### 5. Keep the free database awake
Free Supabase projects pause after a quiet week. The included GitHub Action pings the database twice a week to prevent that.
- Repo **Settings → Secrets and variables → Actions → New repository secret**: add `SUPABASE_URL` and `SUPABASE_ANON_KEY` (same values as in config.js).
- **Actions** tab → enable workflows if asked → **Keep Supabase awake → Run workflow** once to test it.

If it ever does pause, open the project in the Supabase dashboard and click **Resume**. Your data is kept.

### 6. Load your asset list (recommended before you start logging)
In the app, go to **Assets → Import list** and choose your inventory `.csv` file (a header row is fine), or paste one line per asset: `full name, short names (separated by ;), type, location, description`. For example:
```
TCPSAD1, AD1, Server, Server room, Domain controller 1
vTCPSCAD01, CAD01; CAD, Server, Server room, CAD application server
MEDIC 3, M3, Vehicle, EMS, Ambulance
NETCLOCK-PSTOWER, netclock public safety, Tower/Site, Public safety tower, GPS time source for Zetron consoles
```
You can paste straight from Excel or Sheets if the columns are in that order. Re-importing the same full name updates it.

> Don't commit the inventory file to the app's repo. It's public, and the inventory holds IP addresses and site details. Import it through the app, which stores it behind your login.

### 7. (Optional) Keep playbooks in a private GitHub repo
Use this if you'd rather write playbooks as files (in VS Code, on GitHub, or exported from wherever you draft them) than in the app.

> **Why a separate repo?** Free GitHub Pages needs the *app* repo to be public, so anything in it is public. Network playbooks shouldn't be. A second, **private** repo is free and holds only the playbooks.

1. Create a new **private** repository, e.g. `playbooks`, and upload the contents of the `playbooks-repo-template/` folder (including its `.github` folder).
2. In that repo: **Settings → Secrets and variables → Actions** → add `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` (Supabase → Project Settings → API keys → the **service_role / secret** key). This key has full access, so put it **only** in this private repo's secrets, never in `config.js`.
3. Add `.md` files under `kb/<category>/`. Every push syncs them (watch it under the **Actions** tab). Deleted files are removed from the app.

### 8. Put it on your phone
Open the app URL on your phone and sign in.
- **iPhone (Safari):** Share → **Add to Home Screen**.
- **Android (Chrome):** ⋮ menu → **Add to Home screen** / **Install app**.

It then opens like an app. For dictation, use the 🎤 **Dictate** button or the mic on your phone's keyboard.

---

## Tips for good dumps
- Short names are fine ("AD1", "the CAD server") once they're in the registry.
- Mention the date if it wasn't today: *"On 12/11…"*, *"Yesterday…"*. Otherwise today's date is used.
- Name who reported it, the location or unit, and the equipment (*"Position 1 911 phone"*, *"F-24"*, *"CAD01"*).
- Include what you tried that **didn't** work. That's what makes *"what have we tried before?"* useful later.
- Say what's still pending (*"waiting on Amazon delivery"*) so it's tracked as **Waiting**.
- For follow-ups, just dump them normally. It will match them to the open item.

## Good questions to ask
- *When did I replace the CF card at public safety?*
- *When was CAD01 updated?* (or open **Assets → CAD01**)
- *Dispatch says a 911 phone is auto-answering and holding calls. What did we do last time?*
- *What's still open or waiting on parts?*
- *What did we do for the jail in December?*
- *Consoles are showing the wrong time. What does the playbook say, and what did we do last time?*
- *What is AD1?* (answers from the registry)

---

## Limits and privacy
- **Gemini free tier:** limited requests per minute and per day. That's plenty for a two-person log, but if you see "busy or free daily limit reached", wait a minute. **Google's free tier may use what you send to improve its products.** Text you dump and ask about is sent to Google, so keep passwords, IPs you consider sensitive, and personal info out of dumps. To stop that, enable billing on the Gemini key (paid tier data isn't used that way; costs for this volume are typically pennies a month).
- **Playbooks and the AI:** when you ask a question, the playbook sections that match it are sent to Gemini along with your log records, so the free-tier privacy note above applies to them too. Leave passwords and other secrets out of playbooks.
- **Supabase free tier:** 500 MB database (years of text entries), 2 free projects, pauses after a week without activity (handled by step 5).
- **Search** in Ask uses keyword matching across titles, equipment, people, steps and updates, plus AI to pick synonyms and asset names. If a question misses, try naming the equipment the way you logged it.

## Files
```
index.html, style.css, app.js     the web app (no build step)
config.js                         your Supabase URL + public key
manifest.webmanifest, icon*.png   "add to home screen" support
supabase/schema.sql               database tables, search, security (run once)
supabase/functions/ai/index.ts    AI: sort dumps, answer questions, write summaries
.github/workflows/keepalive.yml   keeps the free database awake
playbooks-repo-template/          (optional) contents for a PRIVATE playbooks repo that syncs kb/*.md
```

## Changing things later
- **Add a teammate:** Supabase → Authentication → Users → Add user. Everyone signed in shares one log, and each entry shows who logged it.
- **Categories / wording of summaries:** edit the prompts in `supabase/functions/ai/index.ts` and redeploy the function.
- **Back up your data:** Supabase → Table Editor → `items` → Export → CSV (do the same for `item_updates`, `dumps`, `assets` and `kb_docs`). Playbooks can also be downloaded one at a time as `.md` from their page.
- **Updating the app later:** replace the files in the repo. If `schema.sql` changed, run the whole file again in the SQL Editor (it's safe to re-run). If `supabase/functions/ai/index.ts` changed, paste it into the `ai` function and click Deploy.

## Troubleshooting
- **"Couldn't sort it automatically: … 401 / Invalid JWT"**: in Supabase → Edge Functions → `ai` → Details, turn **off** "Verify JWT with legacy secret" (or "Enforce JWT verification"). The function still checks that the caller is signed in on its own.
- **"GEMINI_API_KEY secret is not set"**: add the secret (step 3.2). Secrets apply right away, with no redeploy needed.
- **"Gemini error 404 … model not found"**: set the `GEMINI_MODEL` secret to a current Flash model name from <https://ai.google.dev/gemini-api/docs/models>.
- **App says "Almost there"**: `config.js` still has the placeholder values.
- **"Name or alias already used by asset X"**: a short name can belong to only one asset. Edit X first.
- **Playbook sync fails with 401**: the `SUPABASE_SERVICE_ROLE_KEY` secret is missing or is the anon key.
- **Sign-in fails**: confirm the user exists and was auto-confirmed (step 2).
