# Changelog

All notable changes to CAT (Coral Annotation Tool), by deployment branch.

## cat_db_v19 — 2026-12-05

Fixes for tester-reported issues in the annotation workspace, plus related bugs found while fixing them. Also team-lead review tools: attribute QC checks, an export report builder and a side-by-side colony comparison, and a pixel-art cat buddy with a shared Cat Café.
No new `.env` settings. Two additive schema changes, both applied automatically on startup: a nullable `cat_site_visits.sitevisitid` column and a new `cat_app_settings` table (migration 0020). Upgrading from `cat_db_v18` needs only a code update and a rebuild of the app image.

### Fixed

- **Line length not updated after editing a line.** `line_length_m` was only calculated when a line was first drawn. Reshaping a line saved the new geometry with the old length.
  - The browser now recalculates it after **Save Geometry** and after the map toolbar Edit (`computeLineLengthM` in `cat-ui-utils.js`).
  - The server also recalculates it on every create, update and batch-sync that includes line geometry (`_refresh_line_length` in `cat/api/db_projects.py`). A client value within 0.5% (or 5 cm) is kept, to allow for Leaflet's slightly different earth radius.
  - A geometry-only update also refreshes the stored length.
  - Rows edited before this release keep their old length until they are saved again.
- **Table collapse also hid the table.** The annotation table was nested inside the form's collapsible section in `annotation.html`, so collapsing the Form hid the Table as well, including in Bulk Draw mode. They are now separate sections.
- **Confirm dialog swallowed keys.** The `catConfirm` Enter/Escape listener was added with `capture: true` but removed without it, so it never detached. After any confirm dialog, every later Enter or Escape press on the page was swallowed, and leftover handlers could resolve or close a newer dialog.
- **Segment resize labels were backwards on screen.** The Width and Height inputs were tied to the transect direction. On a left-to-right transect, changing "Height" made the box wider.
  - The labels now follow the screen: **Width** is the box's horizontal side and **Height** its vertical side, whichever way the transect runs.
  - The live size readout uses the same labels.
- **"Border only" checkbox** in Map Layers now shows the layer's real state. Before, it rendered unchecked even when the fill was off.
- **Column chooser (⚙ Columns) cut off.** The column list was a dropdown under the button with a fixed 400px height. With the table at the bottom of the screen it opened past the window edge and the panel clipped it, so most of the ~35 columns couldn't be reached. It is now a centred popup that always fits the window. It includes:
  - all columns laid out in a multi-column grid, so they fit without scrolling
  - a search box to filter columns
  - **Show all / Hide all / Core / Minimal** presets
  - a "shown of total" count
  - Done, Esc or a click outside to close

  It works the same in the pop-out window, and changes still apply right away and are remembered per browser.
- **Floating panel resize stopped early.** Dragging the top edge of the bottom form/table panel only changed its *maximum* height. The panel stayed as tall as its contents, so with few or no annotations the drag stopped short. The handle also capped at 85% of the window.
  - Dragging now sets the panel's real height, anywhere from 120px to the full window below the navbar.
  - The table grows to fill the space, and the form scrolls if it runs out of room.
  - The height is remembered per browser.
  - Double-clicking the handle, or choosing a table size preset (S/M/L/XL/MAX), returns to automatic sizing.
  - The docked-right and pop-out layouts are not affected. The old drag wrote an inline max-height that could leak into the docked layout.
- **Pop-out table never refreshed.** When another window saved, the pop-out tried to reload its table but failed silently: it tried to draw map labels on its hidden map, which threw and stopped the refresh. The pop-out now skips labels, so its table updates.
- **Timer ignored editing work.** Only drawing a shape started the timer. People who drew everything first and came back later to reshape lines or fill in the table, sometimes working only in the table, were never timed, and the break cat never woke for them.
  - The timer now starts or resumes on any real work: starting or committing a table cell edit, the edit dialog, Save Geometry, the map toolbar Edit, Bulk Update, column batch fill, and segment/transect resize, move or reshape.
  - Work in the pop-out window counts too.
- **Per-annotation time counted breaks.** `annotation_time_seconds` was wall-clock time since the previous save, so pauses, idle time and breaks went into the next shape (the first shape after lunch got the whole lunch). It is now **active** timer time only.
- **Line measurement hard to read while drawing.** The length readout was pale pink on a see-through tooltip and vanished over reef imagery. It is now **bold yellow on a solid dark box**, for both drawing and measuring.
- **Pop-out while docked right.** Popping the panel out no longer leaves a blank white strip where the docked panel was. The map takes the full width, and the panel docks again when the pop-out closes.
- **Segment / transect edits nudged corners on Save and Cancel.** Edit snapshots and saves went through Leaflet's `toGeoJSON()`, which rounds to 6 decimals (about 0.11 m). That was enough to skew a 1 m segment box by a few centimetres on every save or cancel. They now keep full precision.
- **Segment resize saved straight to the database.** The 📏 Resize box wrote immediately, so Cancel could not undo it. It now joins the edit session like a move or rotate: nothing is stored until **Save**, and **Cancel** reverts it.
- **Vertex editing switched itself off after every corner.** After double-clicking a segment or transect to edit its vertices, each corner drag ended the editing, so every corner needed a fresh double-click. Editing now stays on until Escape, Save or Cancel.
- **Clear then reselect could lose overlay edits.** After the selection bar's ✖ Clear, picking the same feature again added it to the edit session a second time and re-took its "before" snapshot from the already-edited shape. Cancel then "restored" the edited position, and deselecting it could drop the edit without saving.
- **Segment checklist showed transect IDs.** The Map Layers feature list labelled segments by their transect (`T1H`, `T2H`…) instead of their own ID (`S1`, `S2`…).
- **"Select all" in a layer was slow.** Features were unlocked one request at a time; the requests now run in parallel.

### Added

- **Edit layers mode for transects and segments.** Overlay layers are a reference while annotating, so map clicks still belong to annotation. A new **✏️ Edit layers** toggle (Map Layers → Shapefile Overlays, or **File → Edit Segments & Transects**) switches into editing. While it's on, annotation clicks and drawing tools pause and a floating bar appears at the bottom of the map.
  - **Selecting.** Click anywhere on or inside a shape, not just its outline. By default a click picks the **whole transect**: its line pieces, ticks and segment boxes. **Single piece** on the bar picks one shape, and the choice is remembered per browser. A transect and its segment layer are matched by their shared creation stamp or by geometry, since every transect reuses `T1H…`. Shift/Cmd-click adds or removes, **Shift-drag** draws a selection box and **Lasso** draws one freehand. Dragging on empty map still pans.
  - **Moving and rotating.** Drag the selection to move it, or drag the round knob above its frame to rotate it. Arrow keys nudge it 0.1 m (1 m with Shift); `[` and `]` rotate it 1° (5° with Shift); the bar's ↻ field sets an exact bearing.
  - **Resizing a segment.** Drag its edge handles; Shift keeps the opposite edge still. The bar also takes exact W/H values in metres. `Width_m`, `Length_m` and `Area_m2` follow the new size.
  - **Reshaping a line.** A single selected transect line shows its vertices to drag; double-click the line to add one.
  - **Undo and saving.** Ctrl/Cmd+Z and Shift+Ctrl/Cmd+Z (or Ctrl+Y) step through every change. In this mode they never touch the annotation undo history. **Save** and **Cancel** work as before, with the same locking.
  - **Leaving.** **Esc** clears the selection, then leaves the mode; with unsaved changes it asks Save / Discard / Keep editing. Starting any drawing, measuring or transect-creation tool leaves the mode, and unsaved layer edits stay in the usual Save/Cancel bar.
  - Off by default and view-only users can't turn it on. Creating segments & transects, layer visibility, colour, width, opacity and the Manage modal are unchanged.
  - New files: `cat/web/js/annotation-layer-edit-mode.js`, `cat/web/css/annotation-layer-edit.css`.

- **Cat buddy v2: a pixel-art companion.** The break-reminder emoji is now an animated, old-console-style cat that stays on screen while you work.
  - **Your own cat.** Its breed, coat, pattern, eye color and name all come from your username, so everyone's cat is different and the same on any computer. Without a login, a random id saved in the browser is used instead.
  - **Adoption.** The first time, a mystery box appears. Click it to unbox your cat and see its details.
  - **Where it lives.** At the bottom of the docked Map Layers sidebar, where it sleeps, idles and wanders. When the sidebar is floating or collapsed, a small cat sits next to the timer instead.
  - **Reacts to your work.**
    - It pounces on every saved annotation and celebrates streaks (5 saves in 3 minutes) and every 50th annotation.
    - It naps while the timer is paused.
    - As you go longer without a break it gets sleepy, then grumpy (same break interval setting as before).
  - **Progression rewards quality, not speed.**
    - XP:
      - +1 per *finished* annotation (species set); a bare shape earns nothing
      - +2 for finishing an incomplete annotation later
      - +15 for a break taken when the cat asks (+8 for an early one)
      - +2 per pet (up to 10 pets a day)
    - Streaks earn a party animation but no XP.
    - Levels unlock a wardrobe: bow, bandana, fish toy, cushion, shades, wizard hat and crown.
  - **Seasonal hats** anyone can wear during their dates: witch hat (Oct 24–31), Santa hat (Dec 1–30), party hat (Dec 31–Jan 2), heart headband (Feb 7–14) and shamrock hat (Mar 14–17). The cat puts one on once per season if it isn't already wearing a hat.
  - **Rename** your cat from the card (✏️). Leave the name blank to go back to the generated one.
  - **Stats card.** Click the cat, or **View → 🐾 Open cat card**, to see its level and XP, and today's annotations, breaks, longest focus, pets and annotations finished later. It also has the wardrobe and the Feed, Pet and Snooze buttons.
  - Respects `prefers-reduced-motion` and does no work while the tab is hidden.
- **Cat café** (`/cafe`): a shared page where everyone's adopted cats hang out, showing name, level, breed and owner. It is sorted by adoption date, not level, and shows no stats. Linked from the cat card and the View menu while open.
- **Admin switches** under **User Management → 🐱 Cat buddy**:
  - turn the cat off for the whole deployment (on by default). This hides the cat and its View-menu controls, and keeps each person's own choice for when it's turned back on.
  - open or close the café (closed by default). The two switches are independent.
- **API:**
  - `GET` / `PUT /api/auth/cat-buddy`: the cat's progress, stored under `preferences.cat_buddy` in `cat_users.preferences_json`. Only that key is written, so other preferences are never overwritten. Without a login, progress is kept in the browser.
  - `GET /api/auth/app-settings` and `PUT /api/auth/admin/app-settings` (admin only).
  - `GET /api/auth/cat-cafe`: 403 while the café is closed.
- **Schema:** one additive table, `cat_app_settings` (migration 0020), created automatically on startup; `scripts/db-init/002_CAT_TABLES.sql` regenerated.
- **↻ Refresh map & table** without reloading the browser.
  - Where: a ↻ button in the navbar between Redo and Save, the **Alt+R** shortcut, **View → Refresh map & table**, the "N new / updated" banner, and a **↻ Refresh** button in the pop-out window.
  - It reloads annotations and the table, the segment and transect layers, the legend and the imagery tiles, and fixes a grey or cut-off map after a layout change.
  - It keeps the map position and zoom, the table filter, selected rows and table scroll.
  - Unsaved edits are saved first. Edits are only discarded if saving fails and the user confirms.
  - If a segment or transect shape is being edited, it asks the user to save or cancel that edit first instead of throwing it away.
  - Alt+R is ignored while typing in a field. F5 and Ctrl+R still do a normal full reload.
  - The pop-out button refreshes its own table and asks the main window to refresh its map.
  - Changing which imagery files a project has still needs a full page reload.
- **Edit time per annotation (`edit_time_seconds`).** Active timer time spent editing an annotation after it was created (attributes or shape) is added to a new `edit_time_seconds` property. `annotation_time_seconds` stays the time to create it.
  - Only real changes count: committing a cell without changing it adds nothing, and those seconds roll into the next real edit.
  - A Bulk Update or batch fill splits the time evenly across the rows it changed.
  - Two optional table columns, **Draw Time** and **Edit Time**, are hidden by default; turn them on in ⚙ Columns. They show m:ss and sort by seconds.
  - The browser CSV exports both columns in seconds. The server CSV has them in its `properties_json` column.
  - No schema change: the value is stored in the annotation's properties.
- **Measure tool on the map toolbar.** A 📏 button on the right-hand map toolbar (or **Alt+M**) opens **Measure distance / Measure area / Clear measurements**.
  - Finished measurements now **stay on the map** with a label (distance, or area and perimeter) until cleared, so several can be compared.
  - Measurements are never saved, synced or exported.
  - The View menu entries still work.

- **QC page: attribute checks.** A new **Attribute checks** section runs cross-field rules on every annotation in the selected projects and lists each one that fails, with the checks it failed.
  - The rules follow the team's Oracle QC checks. **NA means blank** (empty, or a placeholder such as `-` or `NA`), and any comparison with a blank is false, as in Oracle: `old_dead != 0` does not fire when old dead is empty.
  - Checks are grouped into tabs, each showing how many annotations it flags:
    - **General:** Analyst, Year, Segment, Seglength, Transect or Mission ID is blank (one check per field, so the flag says which value is missing).
    - **Species & morph codes:** species not in the species list; morphology not in the enabled morphology list.
    - **Juvenile / remnant / colony:**
      - juvenile with old dead
      - remnant with old dead
      - both remnant and juvenile
      - juvenile with seglength ≠ 1
      - adult with seglength ≠ 2.5
      - a no-colony row that still has species, morphology, remnant and juvenile
      - a line shorter than 5 cm with juvenile and remnant blank
      - "juvenile not blank with old dead" (see below)
    - **Recent & old dead:**
      - RD cause without RD %, or RD % without a cause (slots 1–3)
      - RD 1 + RD 2 + RD 3 + old dead ≥ 100
    - **Condition:**
      - condition without extent
      - BLE with severity 0
      - a non-BLE condition with severity ≠ 0 (slots 1–3)
  - **All checks** shows one summary card per group. Inside a group's tab, click a check to switch it on or off; the choice is remembered per browser.
  - **"Juvenile != NA & old_dead != 0" starts switched off.** CAT stores juvenile as 0/-1 and never leaves it blank, so read literally this check matches every adult colony with any old dead. It stays available for imported data that does have blanks.
  - The list has a text filter and a **Download flagged CSV** button. Each row has an **Open** link that opens the annotation in the editor, selected and zoomed to (new `annotation_id` URL parameter on `/annotation.html`).
  - The project table gets a new "failing attribute checks" flag.
  - Derived rows (SAM3 diameter lines) are skipped, as in the existing QC counts.
  - New endpoint `GET /api/db/projects/qc/annotations`. Rules live in `cat/api/qc_rules.py`.
- **Export page: report builder.**
  - **Columns:** pick exactly which columns to export, or click **Standard** for the team's standard export in its standard order.
    - The 36 standard columns are: `SITEVISITID`, `COLONY_ID`, `ANALYST`, `OBS_YEAR`, `MISSION_ID`, `SITE`, `TRANSECT`, `SEGMENT`, `SEGLENGTH`, `SEGWIDTH`, `SEGAREA`, `NO_COLONY`, `SPCODE`, `GENUS_CODE`, `JUVENILE`, `JUV_SUBSTRATE`, `REMNANT`, `MORPH_CODE`, `EX_BOUND`, `OLD_DEAD`, `RD1`–`RD3`, `RDEXTENT1`–`RDEXTENT3`, `CONDITION_1`–`3`, `EXTENT_1`–`3`, `SEVERITY_1`–`3` and `COLONYLENGTH`.
    - Extra columns are available too: project name/id, region, year, annotation id, taxon name, fragment, geometry type, created at/by.
    - **All** and **Clear** buttons sit next to **Standard**, and the choice is remembered per browser.
  - **How the standard columns are filled:**
    - `RD`*n* is the recent-dead cause (`rdcause`*n*) and `RDEXTENT`*n* the recent-dead % (`rd_`*n*).
    - `COLONY_ID` is the CAT annotation id.
    - `SEGAREA` = `SEGLENGTH` × `SEGWIDTH`.
    - `GENUS_CODE` comes from the species list (`GENCODE`).
    - `COLONYLENGTH` is the line length in metres.
    - `SITEVISITID` comes from the site-visit table, matched on site + mission ID. It stays blank until that table carries one (see Upgrading).
    - Placeholder values such as `-` or `NA` export as blank.
  - **Rows:** filter by site, analyst, transect and colony type (adults, juveniles, remnants, no-colony rows). The pick lists show the values found in the selected projects.
  - Works for **CSV, GeoJSON, ArcGIS geodatabase and GeoPackage**.
  - **Full export** (every stored field, original names) is still one click away and produces exactly the same files as before.
  - The export buttons and error message now sit below the report builder.
  - New endpoints `GET /api/db/projects/export/columns` and `GET /api/db/projects/export/row-options`. The four export endpoints accept optional `columns`, `sites`, `analysts`, `transects` and `colony_type` parameters. Column logic lives in `cat/api/export_columns.py`.
- **Compare page: Attributes tab.** A new **Map | Attributes** tab bar.
  - **Side by side:** pick two projects at the site (A and B, with a swap button). The same colony in each is paired and their values are shown next to each other.
    - **How pairing works:**
      - Pairing uses location only, never colony ID or drawing order, so analysts can annotate in any order.
      - Outlines pair by overlap (intersection ÷ union), 30% by default, adjustable from 10% to 70%.
      - A **diameter line counts as the circle it spans** (shown as ⌀). Two analysts measuring the same colony at different angles therefore still pair, and a line can pair with a polygon of the same colony.
      - Each colony pairs at most once, best overlap first.
    - Differing values are highlighted, and each field heading shows how many pairs disagree on it.
    - Colonies only one analyst annotated are listed as **only in A** or **only in B**.
    - A **?** marks a **close call**: another colony overlapped almost as well, so the pair is worth checking on the map.
    - **Show** filters to rows with differences, identical rows, only in A, only in B, or close calls.
    - Clicking a row zooms the map to both colonies.
    - **Download CSV** exports the pairs.
    - Fields blank in both projects are hidden automatically.
  - **All colonies:**
    - a per-project summary: colonies, juveniles, remnants, no-colony rows, share with species, species count, mean old dead %, mean recent dead %, top species and condition counts
    - a sortable, filterable table of every colony that follows the sidebar's project, annotator and species ticks; click a row to show it on the map
    - a CSV download
  - **Fields** picker shared by both views. It uses the annotation form's own labels and order (Species, Morphology, No Colony, Juvenile, JUV_SUBSTRATE, … Condition 1, Extent 1 %, Severity 1, plus Line Length (m)). It has Default / All / None buttons and is remembered per browser.
  - New endpoint `GET /api/db/compare/match`. Pairing lives in `cat/api/colony_match.py`.

### Changed

- **Idle auto-pause is on by default (5 min).** The timer pauses after 5 minutes with no mouse, keyboard, scroll or typing activity in the main window or the pop-out, and resumes on the next activity. The paused time is not counted.
  - Timer settings saved before v19 all carried the old "off" default, so they are ignored for this one setting.
  - Users can change the delay or turn it off in **Settings → Timer**, and that choice is kept from then on.
- **Cat buddy wakes after 30 minutes** by default (was 1 hour). Anyone who already picked an interval keeps it.
- **Bulk Update is safer (major).**
  - It opens with **no field selected**; it used to pre-select Species with an empty value, so one Apply blanked every selected row's species.
  - Apply stays disabled until a field and a value are chosen.
  - Blanking a field needs an explicit **Clear** tick.
  - Every bulk update asks for confirmation, with a summary of the changes.
- **Column batch fill (⬇)** now defaults to **Selected rows**, or **Empty cells only** when nothing is selected, instead of All rows. It asks for confirmation and can be undone with Ctrl+Z.
- **Consistent date format.** Every date shown in the app reads `YYYY-MM-DD HH:mm` in the viewer's local time, using the new shared helper `cat/web/js/cat-date-utils.js`. This covers:
  - the annotation table, history, activity, project list and drawer, compare, sites and debug stats
  - the browser CSV export and the report CSV
  - the server CSV export, which is now in the viewer's time zone, like the Activity export
  - site survey dates, which were raw `M/D/YYYY` and now read `YYYY-MM-DD`

  Sorting the table by date uses the stored timestamp, not the displayed text. Stored values and the GeoJSON/GIS exports stay ISO-8601 UTC, and file-mode timestamps are now stored in UTC.
- **Form and Table section headers** are solid blue bars with white text and a clear collapse button. Before they were a near-white bar with a tiny arrow. They are kept slim.
- **Pop-out window layout.**
  - The form and table now fill the window, with a **drag bar** between them.
  - A **Form: Hide / S / M / L** control resizes or hides the form so the table can use the whole window. The choice is remembered per browser.
  - The form comes back automatically when a new shape arrives.
  - The "Draw a shape on the main map" notice is now one compact line.
- **Segment resize** always shows both **Width** and **Height**; Height used to be hidden for most segments. Newly generated segments store `Length_m`, and a resize always records it. Enter applies and Esc cancels.
- **Segment and transect overlay defaults.**
  - Segment boxes are **border only** by default.
  - Segment and transect lines are **7 px** thick by default; this is screen line thickness only, not a measurement.
  - Segment and transect preferences saved before this version are ignored, because they all carried the old defaults. Users can set them again in Preferences.
  - A line width chosen with the Map Layers width slider still overrides the default from now on.
- Browser cache-bust tags bumped from `?v=v18` to `?v=v19`.
- **Site reference data loads on the first boot after an upgrade.** `startup.sh` loads the site list before the server updates the schema. The site loader (`seed_sites_from_csv` in `cat/db/sites.py`) now adds the new `sitevisitid` column itself if it is missing, instead of failing that step until the next restart.
- QC's "missing value" rule (`_norm_code`, placeholder list) moved to `cat/api/qc_rules.py` and is shared by QC, the export report and the attribute checks. Behaviour is unchanged.
- `install_cat.sh` and `update_cat.sh` now target branch `cat_db_v19`, with script version 19.0.0.

### Tests

- New: `tests/test_user_reported_fixes.py`. It covers:
  - line-length recalculation on create, update, geometry-only update and batch-sync
  - the CSV date format and time zones
  - segment resize setting width and height
  - segment layer defaults
  - the Bulk Update and batch-fill confirmation
  - the confirm-dialog listener fix
  - the in-place map & table refresh
  - timer and edit-time hooks, the idle-pause default, the cat buddy default, the measurement tooltip and the measure tool
- New: `tests/test_qc_rules.py`. It covers:
  - every attribute check, with a case that fires it and a case that must not
  - the NA (blank) semantics
  - the off-by-default juvenile rule
  - check groups
  - the `/projects/qc/annotations` endpoint
- New: `tests/test_export_columns.py`. It covers:
  - the standard column names and order
  - `SEGAREA`, `GENUS_CODE`, `SITEVISITID` and the RD/RDEXTENT mapping
  - the row filters
  - the CSV report endpoint
  - geodatabase/GeoPackage layers using the chosen columns
- New: `tests/test_colony_match.py`. It covers, with real-latitude geometry:
  - diameter lines at different angles and in a different drawing order
  - neighbouring juveniles 15 cm apart
  - a missed colony
  - line-to-polygon pairs
  - polygon overlap and the threshold
  - close-call flags
  - the `/compare/match` endpoint
- New: `tests/test_cat_buddy.py`. It covers:
  - the cat-progress route: merge-only writes, validation, name clean-up
  - the Preferences page never rolling the cat's progress back
  - admin switches (defaults, partial updates, unknown keys, missing table)
  - the café listing (adopted, active users only; no stats; adoption order) and its closed state
  - quality-over-speed XP, escaped names, seasonal hats, script order and the save event
- New: `tests/test_layer_edit_mode.py`. It covers:
  - the edit-mode files loading after the overlay script, and the File menu entry
  - drawing tools pausing on entry, and Ctrl+Z never reaching the annotation undo in the mode
  - keys left alone while a dialog is open
  - tight geometric transect/segment pairing
  - segment rows showing `Seg_ID`
  - resize joining the edit session, and vertex editing staying on
  - full-precision snapshots and saves, and copied (not shared) properties in undo steps
  - reselecting a feature reusing its session entry
  - the real Leaflet pane class names in the edit-mode CSS
- `scripts/db-init/002_CAT_TABLES.sql` regenerated for the new column and table.
- Full suite: 284 passed (run in the app image on Linux). `test_thumbnail_cache.py::test_concurrent_renders_of_the_same_source_do_not_collide` fails on Windows only (a file-lock error from the OS) and is unrelated to this release.

### Upgrading from cat_db_v18

Full procedure, options and rollback: [UPDATE.md](UPDATE.md).

1. Push this code as branch `cat_db_v19`.
2. On the workstation, run the updater against the new branch. The v18 copy of `update_cat.sh` still defaults to `cat_db_v18`, so pass the branch explicitly:
   ```bash
   cd ~/cat_deployment
   ./update_cat.sh --branch=cat_db_v19
   ```
   The updater backs up the database first, keeps Oracle running, rebuilds only the app image and restarts it. Later runs default to v19 on their own.
3. Optional: backfill `line_length_m` for lines that were edited before this release. This is not run automatically.
4. Schema: nothing to run. On first start the app adds the nullable `cat_site_visits.sitevisitid` column and creates the `cat_app_settings` table (migration 0020); existing rows are untouched. The updater's version line should then show `schema=0020`.
5. Optional: to fill the export's `SITEVISITID`, add a `SITEVISITID` column (one word, any case) to `cat/data/reference/site_visit_info_2026.csv`. It is loaded on the next restart and matched to annotations by site + mission ID. Until then the column exports blank.
6. Cat buddy: nothing to configure. The cat is on for everyone and the Cat Café is closed; an admin can change either under **User Management → 🐱 Cat buddy**. Each person's existing on/off and break-interval choices carry over, and their cat starts as a mystery box to open.
