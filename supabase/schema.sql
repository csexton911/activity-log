-- =====================================================================
-- Activity Log - database schema
-- Run this once in Supabase: Dashboard > SQL Editor > New query > paste > Run
-- Safe to re-run (it skips things that already exist).
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Raw brain dumps (kept forever, exactly as typed)
-- ---------------------------------------------------------------------
create table if not exists public.dumps (
  id          bigint generated always as identity primary key,
  created_at  timestamptz not null default now(),
  created_by  uuid default auth.uid(),
  author      text,
  raw_text    text not null
);

-- ---------------------------------------------------------------------
-- 2. Items: every distinct piece of work (issue / ticket, maintenance,
--    project, install, parts order, note). Open items act as tickets.
-- ---------------------------------------------------------------------
create table if not exists public.items (
  id            bigint generated always as identity primary key,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  created_by    uuid default auth.uid(),
  author        text,
  dump_id       bigint references public.dumps(id) on delete set null,
  event_date    date not null default current_date,  -- when the work started / happened
  closed_date   date,                                -- when it was resolved
  kind          text not null default 'note'
                check (kind in ('issue','maintenance','project','install','order','note')),
  status        text not null default 'info'
                check (status in ('open','waiting','resolved','info')),
  title         text not null,
  reported_by   text,          -- who reported it (person / agency / department)
  location      text,          -- site, building, vehicle, position
  category      text,          -- e.g. 911/Phones, Radio, Servers, Access Control, Vehicles, Software
  assets        text[] not null default '{}',  -- equipment / systems touched (CAD01, F-24, Netclock-PSTower ...)
  problem       text,          -- what was wrong
  actions       text,          -- what was done / tried
  resolution    text,          -- what fixed it (or current outcome)
  next_step     text,          -- what still needs doing (for open / waiting)
  vendor        text,          -- outside company involved (AT&T, Southern Software ...)
  tags          text[] not null default '{}',
  updates_text  text,          -- copy of all updates, kept for search (filled by trigger)
  search        tsvector
);

create index if not exists items_event_date_idx on public.items (event_date desc);
create index if not exists items_status_idx     on public.items (status);
create index if not exists items_assets_idx     on public.items using gin (assets);
create index if not exists items_search_idx     on public.items using gin (search);

-- ---------------------------------------------------------------------
-- 3. Updates: dated follow-up notes on an item (its ticket timeline)
-- ---------------------------------------------------------------------
create table if not exists public.item_updates (
  id          bigint generated always as identity primary key,
  item_id     bigint not null references public.items(id) on delete cascade,
  created_at  timestamptz not null default now(),
  created_by  uuid default auth.uid(),
  author      text,
  dump_id     bigint references public.dumps(id) on delete set null,
  event_date  date not null default current_date,
  note        text not null,
  new_status  text check (new_status in ('open','waiting','resolved','info'))
);
create index if not exists item_updates_item_idx on public.item_updates (item_id, event_date);

-- ---------------------------------------------------------------------
-- 4. Triggers: keep the search index and timestamps current
-- ---------------------------------------------------------------------
create or replace function public.items_before_write() returns trigger
language plpgsql as $$
begin
  new.updated_at := now();
  if new.status = 'resolved' and new.closed_date is null then
    new.closed_date := current_date;
  elsif new.status in ('open','waiting') then
    new.closed_date := null;
  end if;
  new.search :=
      setweight(to_tsvector('english', coalesce(new.title,'')), 'A')
   || setweight(to_tsvector('simple',  coalesce(array_to_string(new.assets,' '),'')), 'A')
   || setweight(to_tsvector('english', coalesce(new.location,'') || ' ' || coalesce(new.reported_by,'') || ' ' ||
                                       coalesce(new.vendor,'') || ' ' || coalesce(new.category,'') || ' ' ||
                                       coalesce(array_to_string(new.tags,' '),'')), 'B')
   || setweight(to_tsvector('english', coalesce(new.problem,'') || ' ' || coalesce(new.resolution,'')), 'B')
   || setweight(to_tsvector('english', coalesce(new.actions,'') || ' ' || coalesce(new.next_step,'') || ' ' ||
                                       coalesce(new.updates_text,'')), 'C');
  return new;
end $$;

drop trigger if exists items_before_write on public.items;
create trigger items_before_write before insert or update on public.items
  for each row execute function public.items_before_write();

create or replace function public.item_updates_after_write() returns trigger
language plpgsql as $$
declare iid bigint;
begin
  iid := coalesce(new.item_id, old.item_id);
  update public.items i
     set updates_text = (select string_agg(u.event_date::text || ' ' || u.note, E'\n' order by u.event_date, u.id)
                           from public.item_updates u where u.item_id = iid)
   where i.id = iid;
  return null;
end $$;

drop trigger if exists item_updates_after_write on public.item_updates;
create trigger item_updates_after_write after insert or update or delete on public.item_updates
  for each row execute function public.item_updates_after_write();

-- ---------------------------------------------------------------------
-- 5. Search helper used by the app and the AI
--    terms: single words, e.g. {'cf','card','netclock'}
-- ---------------------------------------------------------------------
create or replace function public.search_items(terms text[], lim int default 40)
returns setof public.items
language plpgsql stable security invoker as $$
declare tsq tsquery;
begin
  select to_tsquery('english', string_agg(quote_literal(lower(t)) || ':*', ' | '))
    into tsq
    from unnest(terms) t
   where t ~ '^[A-Za-z0-9\-]{2,}$';

  return query
  select i.*
    from public.items i
   where (tsq is not null and i.search @@ tsq)
      or exists (select 1 from unnest(i.assets) a, unnest(terms) t
                  where length(t) >= 2 and a ilike '%' || t || '%')
   order by (case when tsq is null then 0 else ts_rank(i.search, tsq) end) desc,
            i.event_date desc
   limit lim;
end $$;

-- Asset list with counts (for the Assets page)
create or replace function public.asset_summary()
returns table (asset text, item_count bigint, last_date date, first_date date)
language sql stable security invoker as $$
  select upper(a) as asset, count(*), max(i.event_date), min(i.event_date)
    from public.items i, unnest(i.assets) a
   group by upper(a)
   order by max(i.event_date) desc, upper(a);
$$;

-- ---------------------------------------------------------------------
-- 6. Security: only signed-in users can see or change anything.
--    Everyone you add under Authentication > Users shares one log.
-- ---------------------------------------------------------------------
alter table public.dumps        enable row level security;
alter table public.items        enable row level security;
alter table public.item_updates enable row level security;

do $$
declare t text;
begin
  foreach t in array array['dumps','items','item_updates'] loop
    if not exists (select 1 from pg_policies where schemaname='public' and tablename=t and policyname='team_all') then
      execute format('create policy team_all on public.%I for all to authenticated using (true) with check (true)', t);
    end if;
  end loop;
end $$;

revoke all on public.dumps, public.items, public.item_updates from anon;
grant select, insert, update, delete on public.dumps, public.items, public.item_updates to authenticated;
revoke execute on function public.search_items(text[], int) from anon, public;
revoke execute on function public.asset_summary() from anon, public;
grant execute on function public.search_items(text[], int) to authenticated;
grant execute on function public.asset_summary() to authenticated;

-- ---------------------------------------------------------------------
-- 7. Keep-alive ping (used by the GitHub Action so the free project
--    isn't paused after a quiet week). Returns 1, reads no data.
-- ---------------------------------------------------------------------
create or replace function public.ping() returns int language sql stable as $$ select 1 $$;
grant execute on function public.ping() to anon, authenticated;

-- =====================================================================
-- 8. ASSET REGISTRY
--    One row per real asset, with its full name and any short names /
--    nicknames people use. e.g. name TCPSAD1, aliases {AD1}.
--    Logged items are rewritten to the full name automatically.
-- =====================================================================
create table if not exists public.assets (
  id          bigint generated always as identity primary key,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  name        text not null unique,          -- full / official name, kept as typed (vTCPSCAD01)
  aliases     text[] not null default '{}',  -- short names, nicknames (UPPERCASE)
  asset_type  text,                          -- Server, Vehicle, Radio, Console, Phone, Intercom, Network, ...
  location    text,
  description text,                          -- what it is / what it does
  notes       text,
  active      boolean not null default true
);

create or replace function public.assets_before_write() returns trigger
language plpgsql as $$
declare clash text;
begin
  new.updated_at := now();
  new.name := btrim(new.name);
  new.aliases := coalesce(array(
      select distinct upper(btrim(a)) from unnest(new.aliases) a
       where btrim(a) <> '' and upper(btrim(a)) <> upper(new.name) order by 1), '{}');
  -- a short name may point to only one asset
  select o.name into clash
    from public.assets o
   where o.id is distinct from new.id
     and (upper(o.name) = any(new.aliases) or upper(new.name) = any(o.aliases) or o.aliases && new.aliases)
   limit 1;
  if clash is not null then
    raise exception 'Name or alias already used by asset %', clash;
  end if;
  return new;
end $$;

create unique index if not exists assets_name_upper_idx on public.assets (upper(name));

drop trigger if exists assets_before_write on public.assets;
create trigger assets_before_write before insert or update on public.assets
  for each row execute function public.assets_before_write();

-- Rewrite short names in logged items to the registered full name.
create or replace function public.apply_asset_aliases() returns int
language plpgsql security invoker as $$
declare n int;
begin
  with m as (
    select al as alias, a.name from public.assets a, unnest(a.aliases) al
    union all
    select upper(a.name), a.name from public.assets a
  ), fixed as (
    select i.id,
           array(select distinct coalesce(m.name, x)
                   from unnest(i.assets) x left join m on m.alias = upper(btrim(x))) as new_assets
      from public.items i
     where exists (select 1 from unnest(i.assets) x join m on m.alias = upper(btrim(x)) and x <> m.name)
  )
  update public.items i set assets = f.new_assets from fixed f where i.id = f.id;
  get diagnostics n = row_count;
  return n;
end $$;

create or replace function public.assets_after_write() returns trigger
language plpgsql as $$
begin
  perform public.apply_asset_aliases();
  return null;
end $$;

drop trigger if exists assets_after_write on public.assets;
create trigger assets_after_write after insert or update on public.assets
  for each statement execute function public.assets_after_write();

-- Registered assets + any unregistered names seen in the log, with counts
create or replace function public.asset_overview()
returns table (asset text, registered boolean, asset_id bigint, asset_type text, location text,
               description text, aliases text[], item_count bigint, last_date date)
language sql stable security invoker as $$
  with used as (
    select upper(a) as asset, count(*) as n, max(i.event_date) as last_date
      from public.items i, unnest(i.assets) a group by upper(a)
  )
  select coalesce(r.name, u.asset), r.id is not null, r.id, r.asset_type, r.location, r.description,
         coalesce(r.aliases, '{}'), coalesce(u.n, 0), u.last_date
    from public.assets r full join used u on u.asset = upper(r.name)
   order by 2 desc, coalesce(u.last_date, '1900-01-01') desc, 1;
$$;

-- search_items also understands short names: "ad1" finds items logged as TCPSAD1
create or replace function public.search_items(terms text[], lim int default 40)
returns setof public.items
language plpgsql stable security invoker as $$
declare tsq tsquery; expanded text[];
begin
  expanded := terms || coalesce(array(
      select distinct lower(a.name) from public.assets a, unnest(terms) t
       where upper(t) = any(a.aliases)), '{}');

  select to_tsquery('english', string_agg(quote_literal(lower(t)) || ':*', ' | '))
    into tsq
    from unnest(expanded) t
   where t ~ '^[A-Za-z0-9\-]{2,}$';

  return query
  select i.*
    from public.items i
   where (tsq is not null and i.search @@ tsq)
      or exists (select 1 from unnest(i.assets) a, unnest(expanded) t
                  where length(t) >= 2 and a ilike '%' || t || '%')
   order by (case when tsq is null then 0 else ts_rank(i.search, tsq) end) desc,
            i.event_date desc
   limit lim;
end $$;

-- =====================================================================
-- 9. KNOWLEDGE BASE (playbooks, procedures, reference notes)
--    Each document is Markdown. It is split automatically into sections
--    at its headings so the AI can pull just the relevant steps.
-- =====================================================================
create table if not exists public.kb_docs (
  id          bigint generated always as identity primary key,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  created_by  uuid default auth.uid(),
  author      text,
  title       text not null,
  category    text,                          -- Radio, Servers, 911/Phones, Network, ...
  tags        text[] not null default '{}',
  body        text not null default '',      -- Markdown
  source      text not null default 'app',   -- 'app' or 'github'
  path        text unique                    -- file path when synced from a repo
);

create table if not exists public.kb_chunks (
  id       bigint generated always as identity primary key,
  doc_id   bigint not null references public.kb_docs(id) on delete cascade,
  seq      int not null,
  heading  text,
  content  text not null,
  search   tsvector
);
create index if not exists kb_chunks_search_idx on public.kb_chunks using gin (search);
create index if not exists kb_chunks_doc_idx on public.kb_chunks (doc_id, seq);

create or replace function public.kb_add_chunk(d public.kb_docs, s int, hd text, body text)
returns void language sql as $$
  insert into public.kb_chunks (doc_id, seq, heading, content, search)
  select d.id, s, hd, btrim(body, E'\n '),
         setweight(to_tsvector('english', coalesce(d.title,'') || ' ' || coalesce(hd,'')), 'A')
      || setweight(to_tsvector('simple',  coalesce(d.category,'') || ' ' || array_to_string(d.tags,' ')), 'B')
      || setweight(to_tsvector('english', body), 'C')
  where btrim(coalesce(body,''), E'\n ') <> '';
$$;

create or replace function public.kb_rechunk() returns trigger
language plpgsql as $$
declare
  line text; t text; lvl int; seq int := 0; in_code boolean := false;
  h1 text; h2 text; h3 text; heading text; buf text := '';
begin
  delete from public.kb_chunks where doc_id = new.id;
  for line in select l from regexp_split_to_table(coalesce(new.body,''), E'\r?\n') l loop
    if line ~ '^\s*(```|~~~)' then in_code := not in_code; end if;
    if not in_code and line ~ '^#{1,4}\s+\S' then
      if btrim(buf, E'\n ') <> '' then seq := seq + 1; perform public.kb_add_chunk(new, seq, heading, buf); end if;
      buf := '';
      lvl := length(substring(line from '^(#+)'));
      t := btrim(regexp_replace(line, '^#+\s+', ''));
      if lvl = 1 then h1 := t; h2 := null; h3 := null;
      elsif lvl = 2 then h2 := t; h3 := null;
      else h3 := t; end if;
      heading := concat_ws(' > ', h1, h2, h3);
    else
      -- keep sections a manageable size: split long ones at a blank line
      if not in_code and length(buf) > 3000 and btrim(line) = '' then
        seq := seq + 1; perform public.kb_add_chunk(new, seq, heading, buf); buf := '';
      end if;
      buf := buf || line || E'\n';
    end if;
  end loop;
  if btrim(buf, E'\n ') <> '' then seq := seq + 1; perform public.kb_add_chunk(new, seq, heading, buf); end if;
  return null;
end $$;

create or replace function public.kb_docs_before_write() returns trigger
language plpgsql as $$
begin
  new.updated_at := now();
  new.tags := coalesce(array(select distinct lower(btrim(x)) from unnest(new.tags) x where btrim(x) <> ''), '{}');
  return new;
end $$;

drop trigger if exists kb_docs_before_write on public.kb_docs;
create trigger kb_docs_before_write before insert or update on public.kb_docs
  for each row execute function public.kb_docs_before_write();
drop trigger if exists kb_docs_after_write on public.kb_docs;
create trigger kb_docs_after_write after insert or update of title, body, category, tags on public.kb_docs
  for each row execute function public.kb_rechunk();

create or replace function public.search_kb(terms text[], lim int default 8)
returns table (chunk_id bigint, doc_id bigint, title text, category text, heading text, content text, rank real)
language plpgsql stable security invoker as $$
declare tsq tsquery;
begin
  select to_tsquery('english', string_agg(quote_literal(lower(t)) || ':*', ' | '))
    into tsq from unnest(terms) t where t ~ '^[A-Za-z0-9\-]{2,}$';
  if tsq is null then return; end if;
  return query
  select c.id, d.id, d.title, d.category, c.heading, c.content, ts_rank(c.search, tsq)
    from public.kb_chunks c join public.kb_docs d on d.id = c.doc_id
   where c.search @@ tsq
   order by ts_rank(c.search, tsq) desc
   limit lim;
end $$;

-- Security for the new tables (same rule: signed-in team members only)
alter table public.assets    enable row level security;
alter table public.kb_docs   enable row level security;
alter table public.kb_chunks enable row level security;
do $$
declare t text;
begin
  foreach t in array array['assets','kb_docs','kb_chunks'] loop
    if not exists (select 1 from pg_policies where schemaname='public' and tablename=t and policyname='team_all') then
      execute format('create policy team_all on public.%I for all to authenticated using (true) with check (true)', t);
    end if;
  end loop;
end $$;
revoke all on public.assets, public.kb_docs, public.kb_chunks from anon;
grant select, insert, update, delete on public.assets, public.kb_docs, public.kb_chunks to authenticated;
revoke execute on function public.apply_asset_aliases() from anon, public;
revoke execute on function public.asset_overview() from anon, public;
revoke execute on function public.search_kb(text[], int) from anon, public;
revoke execute on function public.search_items(text[], int) from anon, public;
grant execute on function public.apply_asset_aliases() to authenticated;
grant execute on function public.asset_overview() to authenticated;
grant execute on function public.search_kb(text[], int) to authenticated;
grant execute on function public.search_items(text[], int) to authenticated;
