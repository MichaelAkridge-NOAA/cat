# Updating CAT on a Cloud Workstation

How to move an existing CAT deployment (installed with `install_cat.sh`) to a newer release branch.
For what changed in each release, see [CHANGELOG.md](CHANGELOG.md).

- **Current branch:** `cat_db_v19`
- **Install directory on the workstation:** `~/cat_deployment`

---

## 1. Publish the new branch (from your development machine)

Each release is its own branch (`cat_db_v18`, `cat_db_v19`, …).

```bash
git checkout cat_db_v18 && git pull     # start from the previous release
git checkout -b cat_db_v19
# copy the updated source over the clone, then check what will be committed:
git status                              # .env and oracle-data/ must NOT be listed
git add -A
git commit -m "cat_db_v19: tester fixes (see CHANGELOG.md)"
git push -u origin cat_db_v19
```

`.env` (database passwords) and `oracle-data/` are in `.gitignore`. Still check `git status` before every commit.

## 2. Update the workstation

SSH or open a terminal on the workstation, then:

```bash
cd ~/cat_deployment
./update_cat.sh --branch=cat_db_v19
```

The **first update to a new branch must name it with `--branch`**. The copy of `update_cat.sh` already on the workstation still has the previous branch as its default. After that first run, the updated script defaults to `cat_db_v19`, so plain `./update_cat.sh` works for later updates on the same branch.

What `update_cat.sh` does:

1. **Backs up the database** with a Data Pump export to `~/cat_deployment/backups/pre-update/<timestamp>/`. If no dump is produced, it stops and changes nothing.
2. Stops **only** the app container. Oracle keeps running, which avoids its multi-minute cold start.
3. Fetches the branch and checks it out. It keeps `.env`, `oracle-data`, `exports`, `backups` and `data`.
4. Rebuilds the app image.
5. Starts the app and waits until `/health` responds.
6. Prints the branch, the app and schema versions, and container status.

Options:

| Flag | Effect |
|---|---|
| `--branch=NAME` | Update to a different branch |
| `--force-rebuild` | Rebuild the Docker image without layer cache (use if a build looks stale) |
| `--no-backup` | Skip the pre-update database dump. **Not recommended**; only if you have another backup |

## 3. Check it

```bash
~/cat_deployment/cat-status.sh     # containers + health
~/cat_deployment/cat-logs.sh       # app logs if something looks wrong
```

Then open CAT in the browser. The pages carry a version tag (`?v=v19`), so browsers load the new files without a manual cache clear. If a page still looks old, do a hard refresh (Ctrl+Shift+R).

## 4. Rolling back

`cat_db_v19`'s schema changes are additive only: a new nullable column and a new table, `cat_app_settings`. `cat_db_v18` code ignores both, so you can roll back the code on its own:

```bash
cd ~/cat_deployment
./update_cat.sh --branch=cat_db_v18
```

If data itself needs restoring, use the Data Pump dump the updater made in `~/cat_deployment/backups/pre-update/`. See `scripts/README.md` → Database Backup.

---

## Release notes for the cat_db_v18 → cat_db_v19 update

- **No new `.env` settings, and nothing to run by hand.** Steps 1–3 above are all that's needed. On first start the app applies two additive schema changes by itself: a nullable `cat_site_visits.sitevisitid` column, and a new `cat_app_settings` table (migration 0020). The updater's version line should then show `schema=0020`. The updater's pre-update dump runs before either change.
- **New cat buddy.** The break-reminder cat is now a pixel-art companion with levels, a wardrobe and a Cat Café page.
  - Defaults: the cat is on for everyone and the café is closed. An admin can change either under **User Management → 🐱 Cat buddy**.
  - Carried over: each person's own on/off and break-interval choices.
  - Everyone's cat starts as a mystery box on the annotation page; clicking it adopts the cat.
  - Progress is saved per user on the server, under `preferences.cat_buddy`.
  - Worth a heads-up to annotators so the box isn't a surprise.
- **Line lengths edited before v19.** Lines whose geometry was edited before v19 keep the old, stale `line_length_m` until they are saved again. A one-off backfill can recalculate them; it is not run automatically.
- **Overlay preferences reset to the new defaults.** Segment and transect display preferences saved before v19 are ignored. The new defaults are border only, with 7 px lines. Users who want something else can set it again in **Preferences → Overlay layers**.
- **New Edit layers mode for transects and segments.** Moving, rotating and resizing segment/transect overlays now happens in a separate **✏️ Edit layers** mode (Map Layers panel, or **File → Edit Segments & Transects**). There you click inside a shape to select it, and a whole transect moves with its segments. Outside the mode the layers behave as before. Resize no longer saves on its own: it waits for **Save** like every other layer edit. Worth a heads-up to whoever adjusts transects.
- **New Bulk Update behaviour.** Bulk Update now opens with no field chosen and always asks for confirmation. Column batch fill (⬇) now defaults to selected rows or empty cells instead of all rows. Let annotators know, since these change familiar workflows.
