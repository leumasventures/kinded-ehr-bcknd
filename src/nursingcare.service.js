// Nursing care: the medication round, doses given / held / refused, and shift tasks.
// These functions don't write the audit log; the controller does, once the work has succeeded.
import { randomUUID } from "node:crypto";
import { query, tx } from "../config/database.js";
import { bad, conflict, notFound } from "../utils/errors.js";

const q = async (conn, sql, params = []) => (await conn.query(sql, params))[0];
const expandIn = (ids) => (ids.length ? { sql: `(${ids.map(() => "?").join(",")})`, params: ids } : { sql: "(NULL)", params: [] });
const todayISO = () => new Date().toISOString().slice(0, 10);
const dayMs = 86_400_000;

// ───────────────────────── medication round ─────────────────────────

/** Times of day for each frequency the prescribing form offers. As-needed drugs have no fixed time, so they are not on the round. */
const SLOTS = {
  "Once daily": ["08:00"],
  "Twice daily": ["08:00", "20:00"],
  "Three times daily": ["08:00", "14:00", "20:00"],
  "Four times daily": ["06:00", "12:00", "18:00", "22:00"],
  "Every 8 hours": ["06:00", "14:00", "22:00"],
  "Every 12 hours": ["08:00", "20:00"],
  "At night": ["21:00"],
  "Stat (once only)": ["STAT"],
};
const slotsFor = (freq) => {
  const f = String(freq ?? "").trim();
  if (SLOTS[f]) return SLOTS[f];
  const key = Object.keys(SLOTS).find((k) => k.toLowerCase() === f.toLowerCase());
  return key ? SLOTS[key] : /stat|once only/i.test(f) ? ["STAT"] : [];
};

const labelOf = (r) => [r.name, r.strength, r.form].filter(Boolean).join(" ");
// The route is saved at the start of the instructions ("Route: IV. ..."); Oral when it isn't.
const routeOf = (instructions) => String(instructions ?? "").match(/^Route: ([^.]+)\./)?.[1] ?? "Oral";

/** The last day a course runs, counted from the day it was written, or null when it has no end ("Until reviewed"). */
function lastDay(createdMs, duration) {
  const m = String(duration ?? "").match(/(\d+)\s*(day|week)/i);
  if (!m) return null;
  const days = Number(m[1]) * (/week/i.test(m[2]) ? 7 : 1);
  return new Date(createdMs + (days - 1) * dayMs).toISOString().slice(0, 10);
}

/**
 * Today's doses for every admitted patient, built from the doctors' prescriptions (Pending or Dispensed, not stopped).
 * `date` is the day of the round (the nurse's calendar day). Each dose says whether it is still Due or was Given / Held / Refused.
 */
export async function medRound({ date = todayISO(), ward } = {}) {
  const adms = await query(
    `SELECT a.id AS admission_id, a.patient_id, a.ward, a.bed, p.name AS patient_name
       FROM admissions a JOIN patients p ON p.id = a.patient_id
      WHERE a.status = 'Admitted' ${ward ? "AND a.ward = ?" : ""} ORDER BY a.ward, a.bed`,
    ward ? [ward] : []
  );
  if (!adms.length) return [];
  const pids = expandIn(adms.map((a) => a.patient_id));
  const rxs = await query(
    `SELECT x.id, x.patient_id, x.dose, x.frequency, x.duration, x.instructions, g.name, g.strength, g.form, UNIX_TIMESTAMP(x.created_at) * 1000 AS created_ms
       FROM prescriptions x JOIN drugs g ON g.id = x.drug_id
      WHERE x.patient_id IN ${pids.sql} AND x.status IN ('Pending','Dispensed')`,
    pids.params
  );
  if (!rxs.length) return [];
  const rids = expandIn(rxs.map((x) => x.id));
  const done = await query(
    `SELECT prescription_id, slot, outcome, UNIX_TIMESTAMP(given_at) * 1000 AS given_ms, by_name
       FROM medication_administrations
      WHERE prescription_id IN ${rids.sql} AND slot IS NOT NULL AND (slot = 'STAT' OR slot_date = ?)`,
    [...rids.params, date]
  );
  const byKey = new Map(done.map((d) => [`${d.prescription_id}|${d.slot}`, d]));
  const adm = new Map(adms.map((a) => [a.patient_id, a]));

  const out = [];
  for (const x of rxs) {
    const a = adm.get(x.patient_id);
    const created = Number(x.created_ms);
    const end = lastDay(created, x.duration);
    const slots = slotsFor(x.frequency);
    for (const slot of slots) {
      if (slot !== "STAT" && end && date > end) continue; // the course has finished
      if (slot !== "STAT" && date < new Date(created).toISOString().slice(0, 10)) continue; // not started yet
      const d = byKey.get(`${x.id}|${slot}`);
      // A once-only dose shows until it is dealt with, or for a day after it was written.
      if (slot === "STAT" && !d && Date.now() - created > dayMs) continue;
      out.push({
        id: `${x.id}@${slot}`,
        rxId: x.id,
        patientId: a.patient_id,
        admissionId: a.admission_id,
        patient: a.patient_name,
        ward: a.ward,
        bed: a.bed,
        drug: labelOf(x),
        dose: x.dose,
        route: routeOf(x.instructions),
        time: slot,
        createdAt: created,
        status: d ? d.outcome : "Due",
        ...(d ? { doneAt: Number(d.given_ms), doneBy: d.by_name } : {}),
      });
    }
  }
  return out.sort((a, b) => String(a.time).localeCompare(String(b.time)) || String(a.patient).localeCompare(String(b.patient)));
}

const admOut = (r) => ({
  id: r.id,
  prescriptionId: r.prescription_id,
  patientId: r.patient_id,
  admissionId: r.admission_id ?? null,
  at: Number(r.given_ms),
  recordedAt: Number(r.recorded_ms),
  outcome: r.outcome,
  drug: r.drug,
  dose: r.dose,
  route: r.route,
  prescribedBy: r.prescribed_by,
  administeredBy: r.by_name,
  administeredRole: r.by_role,
  slot: r.slot ?? undefined,
  note: r.note ?? undefined,
});
const ADM_SELECT = "SELECT m.*, UNIX_TIMESTAMP(m.given_at) * 1000 AS given_ms, UNIX_TIMESTAMP(m.recorded_at) * 1000 AS recorded_ms FROM medication_administrations m";

export async function listAdministrations({ patientId, limit = 200 }) {
  const n = Math.min(Math.max(Number(limit) || 200, 1), 1000);
  return (await query(`${ADM_SELECT} WHERE m.patient_id = ? ORDER BY m.given_at DESC, m.recorded_at DESC LIMIT ${n}`, [patientId])).map(admOut);
}

/** Records one dose as Given, Held or Refused. The same scheduled dose can only be recorded once. */
export const recordAdministration = ({ prescriptionId, outcome, slot, date, at, note }, by) =>
  tx(async (conn) => {
    const [rx] = await q(
      conn,
      `SELECT x.id, x.patient_id, x.status, x.dose, x.instructions, g.name, g.strength, g.form, u.name AS prescriber, UNIX_TIMESTAMP(x.created_at) * 1000 AS created_ms
         FROM prescriptions x JOIN drugs g ON g.id = x.drug_id LEFT JOIN users u ON u.id = x.prescriber_id WHERE x.id = ?`,
      [prescriptionId]
    );
    if (!rx) throw notFound("Prescription not found.");
    if (rx.status === "Cancelled") throw conflict("This prescription was stopped, so no more doses can be recorded.");
    const eventMs = at ?? Date.now();
    if (eventMs > Date.now() + 60_000) throw bad("The time can't be in the future.");
    if (eventMs < Number(rx.created_ms) - 60_000) throw bad("A dose can't be recorded as given before it was prescribed.");

    let slotDate = null;
    if (slot) {
      slotDate = date ?? todayISO();
      if (Math.abs(Date.parse(`${slotDate}T00:00:00Z`) - Date.parse(`${todayISO()}T00:00:00Z`)) > 2 * dayMs) throw bad("That round date is not today.");
      const dup = await q(conn, "SELECT id FROM medication_administrations WHERE prescription_id = ? AND slot = ? AND (slot = 'STAT' OR slot_date = ?)", [prescriptionId, slot, slotDate]);
      if (dup.length) throw conflict("That dose has already been recorded.");
    }
    const [adm] = await q(conn, "SELECT id FROM admissions WHERE patient_id = ? AND status = 'Admitted'", [rx.patient_id]);
    const id = randomUUID();
    await conn.query(
      `INSERT INTO medication_administrations (id, prescription_id, patient_id, admission_id, slot, slot_date, outcome, given_at, recorded_at, by_id, by_name, by_role, drug, dose, route, prescribed_by, note)
       VALUES (?,?,?,?,?,?,?, FROM_UNIXTIME(?), NOW(), ?,?,?,?,?,?,?,?)`,
      [id, prescriptionId, rx.patient_id, adm?.id ?? null, slot || null, slotDate, outcome, Math.floor(eventMs / 1000), by.id, by.name, String(by.roleName ?? "").slice(0, 80), labelOf(rx).slice(0, 200), rx.dose, routeOf(rx.instructions).slice(0, 20), rx.prescriber ?? "", note || null]
    );
    const [row] = await q(conn, `${ADM_SELECT} WHERE m.id = ?`, [id]);
    return admOut(row);
  });

// ───────────────────────── tasks ─────────────────────────

const TASK_SELECT = `SELECT t.*, p.name AS patient_name, UNIX_TIMESTAMP(t.created_at) * 1000 AS created_ms, UNIX_TIMESTAMP(t.done_at) * 1000 AS done_ms
  FROM nursing_tasks t LEFT JOIN patients p ON p.id = t.patient_id`;
const taskOut = (r) => ({
  id: r.id,
  text: r.text,
  patientId: r.patient_id ?? null,
  patient: r.patient_name ?? null,
  admissionId: r.admission_id ?? null,
  done: !!Number(r.done),
  doneBy: r.done_by_name ?? null,
  doneAt: r.done_ms ? Number(r.done_ms) : null,
  createdBy: r.created_by_name,
  createdAt: Number(r.created_ms),
});

/** Open tasks, plus tasks finished in the last 24 hours so the shift can see what was done. */
export async function listTasks() {
  return (await query(`${TASK_SELECT} WHERE t.done = 0 OR t.done_at > (NOW() - INTERVAL 24 HOUR) ORDER BY t.done, t.created_at DESC LIMIT 300`)).map(taskOut);
}

export async function addTask({ text, patientId }, by) {
  let admissionId = null;
  if (patientId) {
    const [p] = await query("SELECT id FROM patients WHERE id = ?", [patientId]);
    if (!p) throw bad("That patient isn't registered.");
    const [a] = await query("SELECT id FROM admissions WHERE patient_id = ? AND status = 'Admitted'", [patientId]);
    admissionId = a?.id ?? null;
  }
  const id = randomUUID();
  await query("INSERT INTO nursing_tasks (id, text, patient_id, admission_id, created_by, created_by_name, created_at) VALUES (?,?,?,?,?,?,NOW())", [id, text, patientId || null, admissionId, by.id, by.name]);
  return taskOut((await query(`${TASK_SELECT} WHERE t.id = ?`, [id]))[0]);
}

export async function setTaskDone(id, done, by) {
  const [t] = await query("SELECT id FROM nursing_tasks WHERE id = ?", [id]);
  if (!t) throw notFound("Task not found.");
  if (done) await query("UPDATE nursing_tasks SET done = 1, done_by_name = ?, done_at = NOW() WHERE id = ?", [by.name, id]);
  else await query("UPDATE nursing_tasks SET done = 0, done_by_name = NULL, done_at = NULL WHERE id = ?", [id]);
  return taskOut((await query(`${TASK_SELECT} WHERE t.id = ?`, [id]))[0]);
}

export async function deleteTask(id) {
  const [t] = await query(`${TASK_SELECT} WHERE t.id = ?`, [id]);
  if (!t) throw notFound("Task not found.");
  await query("DELETE FROM nursing_tasks WHERE id = ?", [id]);
  return taskOut(t);
}
