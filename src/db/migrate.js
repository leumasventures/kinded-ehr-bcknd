import { readFileSync } from "node:fs";
import { importSimpleLedger } from "./importSimpleLedger.js";

const read = (name) => readFileSync(new URL(`../sql/${name}`, import.meta.url), "utf8");

// MySQL error numbers that mean "this database user is not allowed to create triggers".
const TRIGGER_DENIED = new Set([1419, 1227, 1142, 1044]);

// schema.sql must come first: it creates the counters, patients and users tables the others rely on.
// Every file is "CREATE TABLE IF NOT EXISTS", so running them again is harmless.
const SCHEMA_FILES = [
  "schema.sql",
  "billing_posting.sql",
  "pricelist.sql",
  "dutyroster.sql",
  "laboratory.sql",
  "nursing.sql",
  "pharmacy.sql",
  "admissions.sql", // needs stored generated columns (MySQL 8+, or MariaDB 10.2.5+)
  "settings.sql",
  "doctor_profiles.sql",
  "accounts.sql",
  "clinical_notes.sql",
  "triage.sql",
  "documents.sql",
  "nursing_care.sql",
  "nursing_procedures.sql",
];

/**
 * Creates or upgrades every table and applies the append-only triggers. Safe to run again.
 * `conn` must be a mysql2 promise connection opened with multipleStatements: true.
 * Returns { version, warnings } so the caller can tell the person anything that needs their attention.
 */
export async function applySchema(conn) {
  const warnings = [];
  const [[{ version }]] = await conn.query("SELECT VERSION() AS version");
  const mariadb = /mariadb/i.test(version);
  const major = parseInt(version, 10);
  if (!mariadb && major < 8) warnings.push(`This is MySQL ${version}. Patient search and the admissions bed guard need MySQL 8 or newer (or MariaDB 10.2.5+). Ask your host to upgrade the database.`);

  // Older databases have a clinical_notes table (text in a "body" column) that the app can't write to.
  // Keep it under another name, let clinical_notes.sql create the right one, then copy any notes across.
  const [oldNotes] = await conn.query("SELECT 1 FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'clinical_notes' AND column_name = 'body'");
  if (oldNotes.length) await conn.query("RENAME TABLE clinical_notes TO clinical_notes_old");

  for (const file of SCHEMA_FILES) {
    try {
      await conn.query(read(file));
    } catch (e) {
      // Say which file failed, so a database error doesn't have to be traced back to one of seven.
      e.message = `${file}: ${e.message}`;
      throw e;
    }
  }
  // Columns added after the drugs table first shipped. CREATE TABLE IF NOT EXISTS doesn't add them.
  for (const [column, definition] of [["category", "VARCHAR(40) NOT NULL DEFAULT ''"], ["unit", "VARCHAR(30) NOT NULL DEFAULT ''"], ["expiry", "DATE NULL"]]) {
    const [found] = await conn.query("SELECT 1 FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'drugs' AND column_name = ?", [column]);
    if (!found.length) await conn.query(`ALTER TABLE drugs ADD COLUMN ${column} ${definition}`);
  }

  // Which visit an order came from, and the doctor who asked for it.
  for (const [column, definition] of [["appointment_id", "VARCHAR(20) NULL"], ["requested_by", "VARCHAR(120) NULL"]]) {
    const [found] = await conn.query("SELECT 1 FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'lab_orders' AND column_name = ?", [column]);
    if (!found.length) await conn.query(`ALTER TABLE lab_orders ADD COLUMN ${column} ${definition}`);
  }

  // Safe to repeat: notes already copied are skipped.
  const [kept] = await conn.query("SELECT 1 FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = 'clinical_notes_old'");
  if (kept.length) {
    await conn.query(`INSERT IGNORE INTO clinical_notes (id, patient_id, category, text, event_at, recorded_at, author_id, author_name, author_role, addendum_to, appointment_id, locked)
      SELECT id, patient_id, category, body, event_at, recorded_at, author_id, author_name, author_role, addendum_to, appointment_id, IF(locked = 1, 1, NULL) FROM clinical_notes_old`);
  }

  await conn.query("INSERT IGNORE INTO counters (name, value) VALUES ('patient', 1000), ('appointment', 200), ('invoice', 1000), ('claim', 1000), ('lab', 500), ('rx', 1000)");

  // Patient payments are carried into Accounts from this point on. Earlier ones may already have been typed in by
  // hand, so they are left alone. INSERT IGNORE keeps the first starting point on every later run.
  await conn.query("INSERT IGNORE INTO counters (name, value) SELECT 'billing_posting_from', COALESCE(MAX(id), 0) FROM payments");

  const statements = read("triggers.sql")
    .split("\n")
    .filter((l) => !l.trim().startsWith("--"))
    .join("\n")
    .split(/;\s*\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  try {
    for (const sql of statements) await conn.query(sql);
  } catch (e) {
    if (!TRIGGER_DENIED.has(e.errno)) throw e;
    warnings.push("The database refused to create triggers, so the audit log is not locked against edits at database level. It is still hash-chained and 'verify' will catch any change. Ask your host to allow triggers for this user.");
  }
  warnings.push(...(await importSimpleLedger(conn)));
  return { version, warnings };
}