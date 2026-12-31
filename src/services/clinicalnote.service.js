// Clinical notes. These functions don't write the audit log; the controller does, once the work has succeeded.
// A note's text is never written to the audit log.
import { randomUUID } from "node:crypto";
import { query, tx } from "../config/database.js";
import { bad, conflict, forbidden, notFound } from "../utils/errors.js";

const WINDOW_HOURS = 24;
const q = async (conn, sql, params = []) => (await conn.query(sql, params))[0];
const direct = { query: (s, p) => query(s, p).then((r) => [r]) };
const expandIn = (ids) => (ids.length ? { sql: `(${ids.map(() => "?").join(",")})`, params: ids } : { sql: "(NULL)", params: [] });
const isAdmin = (u) => !!u?.isAdmin;
const isClinician = (u) => isAdmin(u) || /doctor|physician|consultant/i.test(u?.roleName ?? "");

// Times travel as milliseconds so the browser never has to guess a time zone.
const SELECT = `SELECT n.*, UNIX_TIMESTAMP(n.event_at) * 1000 AS event_ms, UNIX_TIMESTAMP(n.recorded_at) * 1000 AS recorded_ms,
  (n.addendum_to IS NOT NULL OR COALESCE(n.locked, n.recorded_at < (NOW() - INTERVAL ${WINDOW_HOURS} HOUR))) AS is_locked
  FROM clinical_notes n`;

function noteOut(r, events) {
  const mine = events.filter((e) => e.note_id === r.id);
  return {
    id: r.id,
    patientId: r.patient_id,
    at: Number(r.event_ms),
    recordedAt: Number(r.recorded_ms),
    category: r.category,
    text: r.text,
    author: r.author_name,
    authorRole: r.author_role || "",
    ...(r.addendum_to ? { addendumTo: r.addendum_to } : {}),
    ...(r.appointment_id ? { appointmentId: r.appointment_id } : {}),
    ...(r.lab_order_id ? { labOrderId: r.lab_order_id } : {}),
    locked: !!Number(r.is_locked),
    lockLog: mine.filter((e) => e.kind !== "revision").map((e) => ({ at: Number(e.at_ms), by: e.by_name, action: e.kind, ...(e.reason ? { reason: e.reason } : {}) })),
    revisions: mine.filter((e) => e.kind === "revision").map((e) => ({ at: Number(e.at_ms), by: e.by_name, text: e.prev_text ?? "", category: e.prev_category ?? r.category })),
  };
}

async function load(conn, where, params, suffix = "") {
  const rows = await q(conn, `${SELECT} ${where} ${suffix}`, params);
  if (!rows.length) return [];
  const ids = expandIn(rows.map((r) => r.id));
  const events = await q(conn, `SELECT note_id, kind, UNIX_TIMESTAMP(at) * 1000 AS at_ms, by_name, reason, prev_text, prev_category FROM clinical_note_events WHERE note_id IN ${ids.sql} ORDER BY id`, ids.params);
  return rows.map((r) => noteOut(r, events));
}

export const getNote = async (id, conn = direct) => (await load(conn, "WHERE n.id = ?", [id]))[0];

/** Every note and addendum for a patient, or for one appointment. Newest first. */
export async function listNotes({ patientId, appointmentId, limit = 500 } = {}) {
  if (!patientId && !appointmentId) throw bad("Say which patient or appointment.");
  const where = [];
  const args = [];
  if (patientId) (where.push("n.patient_id = ?"), args.push(patientId));
  if (appointmentId) (where.push("n.appointment_id = ?"), args.push(appointmentId));
  const n = Math.min(Math.max(Number(limit) || 500, 1), 1000);
  return load(direct, `WHERE ${where.join(" AND ")}`, args, `ORDER BY n.event_at DESC, n.recorded_at DESC LIMIT ${n}`);
}

/** Appointments that already have a note written from them (for the "Noted" marker on the appointments list). */
export async function notedAppointments() {
  const rows = await query("SELECT DISTINCT appointment_id FROM clinical_notes WHERE appointment_id IS NOT NULL AND addendum_to IS NULL");
  return rows.map((r) => r.appointment_id);
}

const addEvent = (conn, id, kind, by, extra = {}) =>
  conn.query("INSERT INTO clinical_note_events (note_id, kind, at, by_name, reason, prev_text, prev_category) VALUES (?,?,NOW(),?,?,?,?)", [id, kind, by.name, extra.reason ?? null, extra.prevText ?? null, extra.prevCategory ?? null]);

async function lockRow(conn, id) {
  const [n] = await q(conn, `${SELECT} WHERE n.id = ? FOR UPDATE`, [id]);
  if (!n) throw notFound("Note not found.");
  return n;
}

export const createNote = ({ patientId, category, text, at, appointmentId, addendumTo, locked, authorRole }, by) =>
  tx(async (conn) => {
    if (!(await q(conn, "SELECT id FROM patients WHERE id = ?", [patientId])).length) throw bad("That patient isn't registered. Register the patient first.");
    let cat = category;
    let eventMs = at ?? Date.now();
    let lockIt = !!locked;
    if (addendumTo) {
      const [parent] = await q(conn, "SELECT id, patient_id, category, addendum_to FROM clinical_notes WHERE id = ? FOR UPDATE", [addendumTo]);
      if (!parent) throw notFound("The note you are adding to was not found.");
      if (parent.patient_id !== patientId) throw bad("That note belongs to a different patient.");
      if (parent.addendum_to) throw bad("An addendum can't have its own addendum. Add it to the original note.");
      cat = parent.category;
      eventMs = Date.now();
      lockIt = false; // addenda are final as soon as they are saved
    }
    if (eventMs > Date.now() + 60_000) throw bad("The date and time can't be in the future.");
    const id = randomUUID();
    await conn.query(
      "INSERT INTO clinical_notes (id, patient_id, category, text, event_at, recorded_at, author_id, author_name, author_role, addendum_to, appointment_id, locked) VALUES (?,?,?,?, FROM_UNIXTIME(?), NOW(), ?,?,?,?,?,?)",
      [id, patientId, cat, text, Math.floor(eventMs / 1000), by.id, by.name, String(by.roleName ?? authorRole ?? "").slice(0, 80), addendumTo || null, appointmentId || null, lockIt ? 1 : null]
    );
    if (lockIt) await addEvent(conn, id, "locked", by);
    return getNote(id, conn);
  });

/** An open note can be edited by its author (or an administrator). The earlier text is kept. */
export const editNote = (id, { text, category }, by) =>
  tx(async (conn) => {
    const n = await lockRow(conn, id);
    if (Number(n.is_locked)) throw conflict("This note is locked. Add an addendum instead.");
    if (n.author_id !== by.id && !isAdmin(by)) throw forbidden(`Only ${n.author_name} can edit this note while it is open.`);
    if (text === n.text && category === n.category) return getNote(id, conn);
    await addEvent(conn, id, "revision", by, { prevText: n.text, prevCategory: n.category });
    await conn.query("UPDATE clinical_notes SET text = ?, category = ? WHERE id = ?", [text, category, id]);
    return getNote(id, conn);
  });

export const lockNote = (id, by) =>
  tx(async (conn) => {
    const n = await lockRow(conn, id);
    if (Number(n.is_locked)) throw conflict("This note is already locked.");
    if (n.author_id !== by.id && !isClinician(by)) throw forbidden("Only the author or a doctor can lock this note.");
    await conn.query("UPDATE clinical_notes SET locked = 1 WHERE id = ?", [id]);
    await addEvent(conn, id, "locked", by);
    return getNote(id, conn);
  });

/** Administrators only (the route enforces that). The note stays open until someone locks it again. */
export const unlockNote = (id, reason, by) =>
  tx(async (conn) => {
    const n = await lockRow(conn, id);
    if (n.addendum_to) throw conflict("Addenda are final and can't be unlocked.");
    if (!Number(n.is_locked)) throw conflict("This note is not locked.");
    await conn.query("UPDATE clinical_notes SET locked = 0 WHERE id = ?", [id]);
    await addEvent(conn, id, "unlocked", by, { reason });
    return getNote(id, conn);
  });

/** Called by the laboratory when results are entered: the results appear in the patient's chart automatically. */
export async function postLabResultNote(conn, order, by) {
  const lines = order.tests.map((t) => `${t.name}: ${String(t.result ?? "").trim() || "no result entered"}${t.unit ? ` ${t.unit}` : ""}${t.flag && t.flag !== "Normal" ? ` [${t.flag}]` : ""}`);
  const when = new Date(order.orderedAt);
  const date = Number.isNaN(when.getTime()) ? new Date().toISOString().slice(0, 10) : when.toISOString().slice(0, 10);
  const text = `Lab order ${order.id} (requested by ${order.requestedBy ?? order.orderedBy ?? "unknown"}, ${date}):\n${lines.join("\n")}`;
  await conn.query(
    "INSERT INTO clinical_notes (id, patient_id, category, text, event_at, recorded_at, author_id, author_name, author_role, lab_order_id) VALUES (?,?,?,?, NOW(), NOW(), ?,?,?,?)",
    [randomUUID(), order.patientId, "Lab result", text, by.id, by.name, String(by.roleName ?? "").slice(0, 80), order.id]
  );
}
