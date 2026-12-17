# Playbooks (private)

Markdown playbooks for the Activity Log knowledge base. Every push that changes `kb/` syncs them into the app,
where **Ask** uses them for troubleshooting and the **Playbooks** page shows them.

**Keep this repository private.** It holds network details and the Supabase service key (as a secret).

## Layout
```
kb/
  radio/     -> category "Radio"
  servers/   -> category "Servers"
  ...any folder name becomes the category
```

## Writing playbooks
- One file per system or topic. Start with `# Title`.
- Use one `##` heading per symptom or task. Each heading becomes a searchable section.
- Use the **registered full names** of assets (e.g. vTCPSCAD01) so they line up with the asset registry.
- Optional front matter at the very top sets title, category or tags (see `kb/radio/_TEMPLATE-playbook.md`).
- Deleting a file here removes it from the app on the next sync.
- Playbooks synced from here show a "from repo" tag in the app. Edit them here, not in the app.
