/**
 * Season roster placements for Corps + Independent.
 * Members are auto-added when contracted; only admins with manage_rosters can edit.
 */

const CORPS_SECTIONS = [
  { key: "brass", label: "Brass" },
  { key: "drumline", label: "Drumline" },
  { key: "front_ensemble", label: "Front Ensemble" },
  { key: "guard", label: "Guard" },
  { key: "drum_major", label: "Drum Major" },
];

const INDEPENDENT_SECTIONS = [
  { key: "drumline", label: "Drumline" },
  { key: "front_ensemble", label: "Front Ensemble" },
  { key: "visual", label: "Visual" },
];

/** @deprecated Prefer getSectionsForEnsemble — kept for older callers. */
const ROSTER_SECTIONS = CORPS_SECTIONS;

const ALL_SECTION_KEYS = new Set([
  ...CORPS_SECTIONS.map((s) => s.key),
  ...INDEPENDENT_SECTIONS.map((s) => s.key),
]);

const INSTRUMENT_ORDER = [
  "trumpet",
  "mellophone",
  "baritone",
  "tuba",
  "snare",
  "quads",
  "bass",
  "cymbals",
  "vibraphone",
  "marimba",
  "xylo/glock",
  "xylo",
  "glock",
  "rack",
  "synth",
  "guard",
  "drum major",
  "visual",
];

const ROSTER_MANAGER_EMAILS = [
  "chris@chrispricemusic.net",
  "austinmoldenhauer@gmail.com",
];

function getRosterSeasons(year) {
  const y = Number(year);
  const seasonYear = Number.isFinite(y) && y > 0 ? y : new Date().getFullYear();
  return [
    {
      key: `${seasonYear}-corps`,
      year: seasonYear,
      ensemble: "corps",
      label: `${seasonYear} Boise Gems Drum & Bugle Corps`,
      shortLabel: `${seasonYear} Corps`,
      programName: "Boise Gems Drum & Bugle Corps",
    },
    {
      key: `${seasonYear}-independent`,
      year: seasonYear,
      ensemble: "independent",
      label: `${seasonYear} Boise Gems Independent`,
      shortLabel: `${seasonYear} Independent`,
      programName: "Boise Gems Independent",
    },
  ];
}

function getSectionsForEnsemble(ensemble) {
  return String(ensemble || "").toLowerCase() === "independent"
    ? INDEPENDENT_SECTIONS
    : CORPS_SECTIONS;
}

function initSeasonRosters(db) {
  db.prepare(`
    CREATE TABLE IF NOT EXISTS season_rosters (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      season_year INTEGER NOT NULL,
      ensemble TEXT NOT NULL,
      section TEXT NOT NULL,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      instrument TEXT NOT NULL DEFAULT '',
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      UNIQUE(season_year, ensemble, user_id)
    )
  `).run();

  migrateSeasonRostersSchema(db);

  db.prepare(`
    CREATE INDEX IF NOT EXISTS idx_season_rosters_lookup
    ON season_rosters(season_year, ensemble, section, sort_order)
  `).run();
}

function migrateSeasonRostersSchema(db) {
  let cols = db.prepare("PRAGMA table_info(season_rosters)").all().map((c) => c.name);
  if (!cols.includes("instrument")) {
    db.prepare(`ALTER TABLE season_rosters ADD COLUMN instrument TEXT NOT NULL DEFAULT ''`).run();
    cols = db.prepare("PRAGMA table_info(season_rosters)").all().map((c) => c.name);
  }
  if (cols.includes("position_label")) {
    db.prepare(`
      UPDATE season_rosters
      SET instrument = COALESCE(NULLIF(TRIM(position_label), ''), instrument)
      WHERE TRIM(COALESCE(instrument, '')) = ''
    `).run();
  }

  // Rebuild when legacy CHECK sections block Brass/Drumline/etc keys.
  const sample = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='season_rosters'").get();
  const createSql = String((sample && sample.sql) || "");
  const needsRebuild =
    /CHECK\s*\(\s*section\s+IN\s*\(\s*'caption'/i.test(createSql) ||
    (cols.includes("position_label") && !/\binstrument\b/i.test(createSql));

  if (!needsRebuild) return;

  const hasPosition = cols.includes("position_label");
  const instrumentExpr = hasPosition
    ? "COALESCE(NULLIF(TRIM(instrument), ''), COALESCE(position_label, ''))"
    : "COALESCE(instrument, '')";

  db.exec(`
    BEGIN;
    CREATE TABLE season_rosters_new (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      season_year INTEGER NOT NULL,
      ensemble TEXT NOT NULL CHECK (ensemble IN ('corps', 'independent')),
      section TEXT NOT NULL,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      instrument TEXT NOT NULL DEFAULT '',
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      UNIQUE(season_year, ensemble, user_id)
    );
    INSERT INTO season_rosters_new
      (id, season_year, ensemble, section, user_id, instrument, sort_order, created_at, updated_at)
    SELECT
      id,
      season_year,
      ensemble,
      CASE section
        WHEN 'percussion' THEN 'drumline'
        WHEN 'caption' THEN 'drum_major'
        WHEN 'front ensemble' THEN 'front_ensemble'
        WHEN 'drum major' THEN 'drum_major'
        ELSE section
      END,
      user_id,
      ${instrumentExpr},
      sort_order,
      created_at,
      updated_at
    FROM season_rosters;
    DROP TABLE season_rosters;
    ALTER TABLE season_rosters_new RENAME TO season_rosters;
    COMMIT;
  `);
}

function getSeasonByKey(key, yearHint) {
  const fromKey = parseInt(String(key || ""), 10);
  const year = Number.isFinite(fromKey) && fromKey > 0
    ? fromKey
    : (Number(yearHint) || new Date().getFullYear());
  const seasons = getRosterSeasons(year);
  return seasons.find((s) => s.key === key) || seasons[0];
}

function normalizeSection(section, ensemble) {
  const raw = String(section || "").trim().toLowerCase().replace(/[_-]+/g, " ");
  let key = null;
  if (raw === "brass") key = "brass";
  else if (raw === "drumline" || raw === "battery") key = "drumline";
  else if (raw === "front ensemble" || raw === "frontensemble" || raw === "pit") key = "front_ensemble";
  else if (raw === "guard" || raw === "color guard" || raw === "colorguard") key = "guard";
  else if (raw === "drum major" || raw === "drummajor" || raw === "dm") key = "drum_major";
  else if (raw === "visual" || raw === "vis") key = "visual";
  else if (raw === "percussion") key = "drumline";
  else if (raw === "caption") key = "drum_major";

  if (!key) return null;
  const allowed = new Set(getSectionsForEnsemble(ensemble).map((s) => s.key));
  return allowed.has(key) ? key : null;
}

function folderSectionToRosterSection(sectionName) {
  const s = String(sectionName || "").trim().toLowerCase();
  if (s === "brass") return "brass";
  if (s === "guard") return "guard";
  if (s === "drumline") return "drumline";
  if (s === "front ensemble") return "front_ensemble";
  if (s === "drum major") return "drum_major";
  if (s === "visual") return "visual";
  return null;
}

function scopeToEnsemble(scope) {
  const s = String(scope || "").toLowerCase();
  if (s === "indoor" || s === "independent") return "independent";
  return "corps";
}

function displayInstrument(value) {
  const raw = String(value || "").trim();
  if (!raw) return "";
  return raw.replace(/\b\w/g, (c) => c.toUpperCase());
}

function instrumentSortKey(instrument) {
  const key = String(instrument || "").trim().toLowerCase();
  const idx = INSTRUMENT_ORDER.indexOf(key);
  if (idx >= 0) return idx;
  // soft match for xylo/glock variants
  if (key.includes("xylo") || key.includes("glock")) {
    const soft = INSTRUMENT_ORDER.indexOf("xylo/glock");
    if (soft >= 0) return soft;
  }
  return INSTRUMENT_ORDER.length + 1;
}

function compareRosterEntries(a, b) {
  // Admin sort_order is authoritative; instrument grouping is applied when inserting.
  if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
  const ia = instrumentSortKey(a.instrument);
  const ib = instrumentSortKey(b.instrument);
  if (ia !== ib) return ia - ib;
  const ln = String(a.lastname || "").localeCompare(String(b.lastname || ""), undefined, { sensitivity: "base" });
  if (ln !== 0) return ln;
  return String(a.firstname || "").localeCompare(String(b.firstname || ""), undefined, { sensitivity: "base" });
}

function mapUserToRosterPlacement(user, ensemble) {
  const ens = String(ensemble || "").toLowerCase() === "independent" ? "independent" : "corps";
  let sectionRaw = user.section;
  let instrumentRaw = user.instrument;

  if (ens === "independent") {
    if (user.indoorSection) {
      sectionRaw = user.indoorSection;
      instrumentRaw = user.indoorInstrument || user.instrument;
    }
    const secLower = String(sectionRaw || "").toLowerCase();
    const insLower = String(instrumentRaw || "").toLowerCase();
    if (secLower === "staff" && (insLower === "visual" || insLower.includes("visual"))) {
      sectionRaw = "visual";
      instrumentRaw = instrumentRaw || "Visual";
    }
    if (insLower === "visual" && !normalizeSection(sectionRaw, ens)) {
      sectionRaw = "visual";
    }
  }

  const section = normalizeSection(sectionRaw, ens);
  if (!section) return null;
  const instrument = String(instrumentRaw || "").trim();
  return { section, instrument };
}

function listRosterForSeason(db, seasonKey) {
  const season = getSeasonByKey(seasonKey);
  const sections = getSectionsForEnsemble(season.ensemble);
  const rows = db.prepare(`
    SELECT r.*, u.firstname, u.lastname, u.img,
           u.contractedCorps, u.contractedIndependent, u.contractedAffiliate,
           u.section AS user_section, u.instrument AS user_instrument,
           u.indoorSection, u.indoorInstrument
    FROM season_rosters r
    JOIN users u ON u.id = r.user_id
    WHERE r.season_year = ? AND r.ensemble = ?
    ORDER BY r.section, r.sort_order, u.lastname, u.firstname
  `).all(season.year, season.ensemble);

  const bySection = {};
  sections.forEach((sec) => {
    bySection[sec.key] = [];
  });

  rows.forEach((row) => {
    const entry = {
      id: row.id,
      userId: row.user_id,
      firstname: row.firstname,
      lastname: row.lastname,
      name: `${row.firstname || ""} ${row.lastname || ""}`.trim(),
      instrument: row.instrument || "",
      instrumentDisplay: displayInstrument(row.instrument),
      section: row.section,
      img: row.img,
      contractedCorps: !!row.contractedCorps,
      contractedIndependent: !!row.contractedIndependent,
      contractedAffiliate: !!row.contractedAffiliate,
      sortOrder: row.sort_order,
    };
    if (!bySection[row.section]) bySection[row.section] = [];
    bySection[row.section].push(entry);
  });

  Object.keys(bySection).forEach((key) => {
    bySection[key].sort(compareRosterEntries);
  });

  return { season, sections, bySection };
}

function listRosterForFolder(db, year, scope, folderSectionName) {
  const rosterSection = folderSectionToRosterSection(folderSectionName);
  if (!rosterSection) return [];
  const ensemble = scopeToEnsemble(scope);
  const rows = db.prepare(`
    SELECT r.id, r.user_id, r.instrument, r.sort_order, u.firstname, u.lastname, u.img,
           u.contractedCorps, u.contractedIndependent, u.contractedAffiliate
    FROM season_rosters r
    JOIN users u ON u.id = r.user_id
    WHERE r.season_year = ? AND r.ensemble = ? AND r.section = ?
    ORDER BY r.sort_order, u.lastname, u.firstname
  `).all(Number(year) || new Date().getFullYear(), ensemble, rosterSection);

  return rows
    .map((r) => ({
      id: r.user_id,
      rosterId: r.id,
      firstname: r.firstname,
      lastname: r.lastname,
      name: `${r.firstname || ""} ${r.lastname || ""}`.trim(),
      instrument: r.instrument || "",
      img: r.img,
      contractedCorps: !!r.contractedCorps,
      contractedIndependent: !!r.contractedIndependent,
      contractedAffiliate: !!r.contractedAffiliate,
      sortOrder: r.sort_order,
    }))
    .sort(compareRosterEntries);
}

function listEligibleMembers(db, seasonKey, excludeUserIds) {
  const season = getSeasonByKey(seasonKey);
  const exclude = new Set((excludeUserIds || []).map(Number));
  const rows = db.prepare(`
    SELECT id, firstname, lastname, img, contractedCorps, contractedIndependent, contractedAffiliate,
           section, instrument, indoorSection, indoorInstrument
    FROM users
    WHERE (parent IS NULL OR parent = 0)
      AND (fan IS NULL OR fan = 0)
      AND (admin IS NULL OR admin = 0)
      AND (staff IS NULL OR staff = 0)
    ORDER BY lastname COLLATE NOCASE, firstname COLLATE NOCASE
  `).all();

  return rows
    .filter((u) => !exclude.has(u.id))
    .filter((u) => {
      if (season.ensemble === "corps") return !!u.contractedCorps;
      return !!u.contractedIndependent;
    })
    .map((u) => {
      const placement = mapUserToRosterPlacement(u, season.ensemble);
      const name = `${u.firstname || ""} ${u.lastname || ""}`.trim();
      const instrument = placement?.instrument || u.instrument || u.indoorInstrument || "";
      const sectionLabel = placement
        ? (getSectionsForEnsemble(season.ensemble).find((s) => s.key === placement.section)?.label || placement.section)
        : (u.section || u.indoorSection || "");
      return {
        id: u.id,
        name,
        label: `${name}${sectionLabel || instrument ? ` — ${[sectionLabel, displayInstrument(instrument)].filter(Boolean).join(" / ")}` : ""}`,
        img: u.img,
        section: placement?.section || null,
        instrument,
      };
    });
}

function nextSortOrder(db, season, section) {
  const maxSort = db.prepare(`
    SELECT MAX(sort_order) AS m FROM season_rosters
    WHERE season_year = ? AND ensemble = ? AND section = ?
  `).get(season.year, season.ensemble, section);
  return (maxSort?.m ?? -1) + 1;
}

/** Place new members after others with the same instrument so like instruments stay together. */
function sortOrderForNewEntry(db, season, section, instrument) {
  const instKey = String(instrument || "").trim().toLowerCase();
  if (!instKey) return nextSortOrder(db, season, section);

  const rows = db.prepare(`
    SELECT id, instrument, sort_order FROM season_rosters
    WHERE season_year = ? AND ensemble = ? AND section = ?
    ORDER BY sort_order ASC, id ASC
  `).all(season.year, season.ensemble, section);

  let lastSame = null;
  for (const row of rows) {
    if (String(row.instrument || "").trim().toLowerCase() === instKey) lastSame = row;
  }
  if (!lastSame) return nextSortOrder(db, season, section);

  const insertAt = Number(lastSame.sort_order) + 1;
  db.prepare(`
    UPDATE season_rosters
    SET sort_order = sort_order + 1, updated_at = ?
    WHERE season_year = ? AND ensemble = ? AND section = ? AND sort_order >= ?
  `).run(Date.now(), season.year, season.ensemble, section, insertAt);
  return insertAt;
}

function addRosterEntry(db, seasonKey, { userId, section, instrument, positionLabel } = {}) {
  const season = getSeasonByKey(seasonKey);
  const uid = Number(userId);
  const sec = normalizeSection(section, season.ensemble);
  const inst = String(instrument != null ? instrument : (positionLabel || "")).trim();
  if (!uid || !sec) throw new Error("User and section are required.");

  const existing = db.prepare(`
    SELECT id FROM season_rosters
    WHERE season_year = ? AND ensemble = ? AND user_id = ?
  `).get(season.year, season.ensemble, uid);
  if (existing) throw new Error("That member is already on this roster.");

  const now = Date.now();
  const order = sortOrderForNewEntry(db, season, sec, inst);
  db.prepare(`
    INSERT INTO season_rosters (season_year, ensemble, section, user_id, instrument, sort_order, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(season.year, season.ensemble, sec, uid, inst, order, now, now);
}

function updateRosterEntry(db, id, { section, instrument, positionLabel, sortOrder } = {}) {
  const row = db.prepare("SELECT * FROM season_rosters WHERE id = ?").get(id);
  if (!row) throw new Error("Roster entry not found.");
  const sec = section != null ? normalizeSection(section, row.ensemble) : row.section;
  if (!sec) throw new Error("Invalid section for this roster.");
  const inst = instrument != null
    ? String(instrument).trim()
    : (positionLabel != null ? String(positionLabel).trim() : row.instrument);
  const order = sortOrder != null && Number.isFinite(Number(sortOrder))
    ? Number(sortOrder)
    : row.sort_order;

  db.prepare(`
    UPDATE season_rosters
    SET section = ?, instrument = ?, sort_order = ?, updated_at = ?
    WHERE id = ?
  `).run(sec, inst, order, Date.now(), id);
}

function deleteRosterEntry(db, id) {
  db.prepare("DELETE FROM season_rosters WHERE id = ?").run(id);
}

function reorderRosterSection(db, seasonKey, section, orderedIds) {
  const season = getSeasonByKey(seasonKey);
  const sec = normalizeSection(section, season.ensemble);
  if (!sec) throw new Error("Invalid section.");
  const ids = (orderedIds || []).map(Number).filter((n) => Number.isFinite(n) && n > 0);
  if (!ids.length) throw new Error("No roster entries to reorder.");

  const update = db.prepare(`
    UPDATE season_rosters
    SET sort_order = ?, updated_at = ?
    WHERE id = ? AND season_year = ? AND ensemble = ? AND section = ?
  `);
  const now = Date.now();
  const tx = db.transaction(() => {
    ids.forEach((id, index) => {
      update.run(index, now, id, season.year, season.ensemble, sec);
    });
  });
  tx();
}

function addUserFromContract(db, userId, ensemble, seasonYear) {
  const ens = String(ensemble || "").toLowerCase();
  if (ens !== "corps" && ens !== "independent") return { added: false, reason: "unsupported_ensemble" };

  const user = db.prepare(`
    SELECT id, firstname, lastname, section, instrument, indoorSection, indoorInstrument,
           contractedCorps, contractedIndependent
    FROM users WHERE id = ?
  `).get(Number(userId));
  if (!user) return { added: false, reason: "user_not_found" };

  const year = Number(seasonYear) || new Date().getFullYear();
  const seasonKey = `${year}-${ens}`;
  const existing = db.prepare(`
    SELECT id FROM season_rosters
    WHERE season_year = ? AND ensemble = ? AND user_id = ?
  `).get(year, ens, user.id);
  if (existing) return { added: false, reason: "already_on_roster", id: existing.id };

  const placement = mapUserToRosterPlacement(user, ens);
  if (!placement) return { added: false, reason: "unmapped_section" };

  try {
    addRosterEntry(db, seasonKey, {
      userId: user.id,
      section: placement.section,
      instrument: placement.instrument,
    });
    return { added: true, section: placement.section, instrument: placement.instrument };
  } catch (e) {
    return { added: false, reason: e.message || "insert_failed" };
  }
}

function addAllContracted(db, seasonKey) {
  const season = getSeasonByKey(seasonKey);
  const onRoster = new Set(
    db.prepare(`
      SELECT user_id FROM season_rosters
      WHERE season_year = ? AND ensemble = ?
    `).all(season.year, season.ensemble).map((r) => r.user_id)
  );

  const flag = season.ensemble === "corps" ? "contractedCorps" : "contractedIndependent";
  const users = db.prepare(`
    SELECT id, firstname, lastname, section, instrument, indoorSection, indoorInstrument
    FROM users
    WHERE ${flag} = 1
      AND (parent IS NULL OR parent = 0)
      AND (fan IS NULL OR fan = 0)
      AND (admin IS NULL OR admin = 0)
      AND (staff IS NULL OR staff = 0)
    ORDER BY lastname COLLATE NOCASE, firstname COLLATE NOCASE
  `).all();

  let added = 0;
  let skippedExisting = 0;
  let skippedUnmapped = 0;

  const toAdd = [];
  for (const user of users) {
    if (onRoster.has(user.id)) {
      skippedExisting += 1;
      continue;
    }
    const placement = mapUserToRosterPlacement(user, season.ensemble);
    if (!placement) {
      skippedUnmapped += 1;
      continue;
    }
    toAdd.push({ user, placement });
  }

  toAdd.sort((a, b) => {
    const secCmp = String(a.placement.section).localeCompare(String(b.placement.section));
    if (secCmp !== 0) return secCmp;
    const ia = instrumentSortKey(a.placement.instrument);
    const ib = instrumentSortKey(b.placement.instrument);
    if (ia !== ib) return ia - ib;
    const ln = String(a.user.lastname || "").localeCompare(String(b.user.lastname || ""), undefined, { sensitivity: "base" });
    if (ln !== 0) return ln;
    return String(a.user.firstname || "").localeCompare(String(b.user.firstname || ""), undefined, { sensitivity: "base" });
  });

  const tx = db.transaction(() => {
    for (const item of toAdd) {
      addRosterEntry(db, season.key, {
        userId: item.user.id,
        section: item.placement.section,
        instrument: item.placement.instrument,
      });
      onRoster.add(item.user.id);
      added += 1;
    }
  });
  tx();

  return { added, skippedExisting, skippedUnmapped, totalContracted: users.length };
}

function ensureRosterManagerRole(db) {
  let role = db.prepare("SELECT id FROM roles WHERE slug = 'roster-manager'").get();
  if (!role) {
    const info = db.prepare(`
      INSERT INTO roles (slug, name, description, is_system, requires_mfa, created_at)
      VALUES ('roster-manager', 'Roster manager', 'Manage season Corps and Independent rosters', 1, 0, ?)
    `).run(Date.now());
    role = { id: info.lastInsertRowid };
  }
  db.prepare(`
    INSERT OR IGNORE INTO role_permissions (role_id, permission_key) VALUES (?, 'manage_rosters')
  `).run(role.id);
  db.prepare(`
    INSERT OR IGNORE INTO role_permissions (role_id, permission_key) VALUES (?, 'staff_portal')
  `).run(role.id);
  return role;
}

/**
 * Ensure known roster managers have manage_rosters via an active role assignment.
 * Looks up by email (and Austin by name as a fallback).
 */
function ensureRosterManagerPermissions(db) {
  const rosterRole = ensureRosterManagerRole(db);
  if (!rosterRole) return { granted: [], missing: ROSTER_MANAGER_EMAILS.slice() };

  const now = Date.now();
  const hasAssignment = db.prepare(`
    SELECT ura.id
    FROM user_role_assignments ura
    JOIN role_permissions rp ON rp.role_id = ura.role_id
    WHERE ura.user_id = ?
      AND ura.active = 1
      AND rp.permission_key = 'manage_rosters'
      AND (ura.ends_at IS NULL OR ura.ends_at > ?)
    LIMIT 1
  `);
  const insert = db.prepare(`
    INSERT INTO user_role_assignments
      (user_id, role_id, program, season_year, department, assignment_label, starts_at, ends_at, active, created_at)
    VALUES (?, ?, NULL, NULL, NULL, 'roster-manager', ?, NULL, 1, ?)
  `);

  const findByEmail = db.prepare("SELECT id, email, firstname, lastname FROM users WHERE LOWER(email) = LOWER(?)");
  const findAustin = db.prepare(`
    SELECT id, email, firstname, lastname FROM users
    WHERE LOWER(firstname) = 'austin' AND LOWER(lastname) LIKE 'moldenhauer%'
    LIMIT 1
  `);

  const targets = [];
  const missing = [];
  for (const email of ROSTER_MANAGER_EMAILS) {
    const u = findByEmail.get(email);
    if (u) targets.push(u);
    else missing.push(email);
  }
  const austin = findAustin.get();
  if (austin && !targets.some((t) => t.id === austin.id)) {
    targets.push(austin);
    const idx = missing.indexOf("austinmoldenhauer@gmail.com");
    if (idx >= 0) missing.splice(idx, 1);
  }

  const granted = [];
  for (const user of targets) {
    if (hasAssignment.get(user.id, now)) continue;
    insert.run(user.id, rosterRole.id, now, now);
    granted.push({ id: user.id, email: user.email, name: `${user.firstname} ${user.lastname}`.trim() });
  }
  return { granted, lookedUp: targets.map((t) => t.email), missing };
}

module.exports = {
  getRosterSeasons,
  ROSTER_SECTIONS,
  CORPS_SECTIONS,
  INDEPENDENT_SECTIONS,
  getSectionsForEnsemble,
  initSeasonRosters,
  getSeasonByKey,
  normalizeSection,
  folderSectionToRosterSection,
  scopeToEnsemble,
  listRosterForSeason,
  listRosterForFolder,
  listEligibleMembers,
  addRosterEntry,
  updateRosterEntry,
  deleteRosterEntry,
  reorderRosterSection,
  addUserFromContract,
  addAllContracted,
  ensureRosterManagerPermissions,
  mapUserToRosterPlacement,
  displayInstrument,
  ROSTER_MANAGER_EMAILS,
};
