// Triage readings. Append-only. These functions don't write the audit log; the controller does.
import { randomUUID } from "node:crypto";
import { query } from "../config/database.js";
import { bad, conflict, notFound } from "../utils/errors.js";

// Times travel as milliseconds so the browser never has to guess a time zone.
const SELECT = "SELECT t.*, UNIX_TIMESTAMP(t.recorded_at) * 1000 AS recorded_ms FROM triage t";
const FIELDS = { temp: "temp_c", systolic: "bp_sys", diastolic: "bp_dia", pulse: "pulse", resp: "resp_rate", spo2: "spo2", weight: "weight_kg", height: "height_cm" };

function triageOut(r) {
  const out = { id: r.id, appointmentId: r.appointment_id, patientId: r.patient_id, at: Math.round(Number(r.recorded_ms)), by: r.recorded_by_name, role: r.recorded_by_role };
  for (const [key, column] of Object.entries(FIELDS)) if (r[column] !== null) out[key] = Number(r[column]);
  if (r.notes) out.note = r.notes;
  return out;
}

/** Readings for one appointment or one patient, newest first. */
export async function listTriage({ appointmentId, patientId }) {
  if (!appointmentId && !patientId) throw bad("Say which appointment or patient.");
  const where = [];
  const args = [];
  if (appointmentId) (where.push("t.appointment_id = ?"), args.push(appointmentId));
  if (patientId) (where.push("t.patient_id = ?"), args.push(patientId));
  const rows = await query(`${SELECT} WHERE ${where.join(" AND ")} ORDER BY t.recorded_at DESC, t.id DESC LIMIT 200`, args);
  return rows.map(triageOut);
}

/** Appointments that already have a reading (for the marker on the appointments list). */
export async function triagedAppointments() {
  const rows = await query("SELECT DISTINCT appointment_id FROM triage");
  return rows.map((r) => r.appointment_id);
}

export async function recordTriage(d, by) {
  // The patient comes from the appointment, so a reading can't be filed against the wrong person.
  const [appt] = await query("SELECT patient_id, status FROM appointments WHERE id = ?", [d.appointmentId]);
  if (!appt) throw notFound("That appointment no longer exists.");
  if (appt.status === "Cancelled" || appt.status === "No-show") throw conflict(`This appointment is marked ${appt.status}, so vitals can't be added to it.`);
  const id = randomUUID();
  const columns = Object.values(FIELDS);
  await query(
    `INSERT INTO triage (id, patient_id, appointment_id, recorded_at, recorded_by, recorded_by_name, recorded_by_role, ${columns.join(", ")}, notes) VALUES (?,?,?,NOW(3),?,?,?,${columns.map(() => "?").join(",")},?)`,
    [id, appt.patient_id, d.appointmentId, by.id, by.name, String(by.roleName ?? "").slice(0, 80), ...Object.keys(FIELDS).map((k) => d[k] ?? null), d.note || null]
  );
  const [row] = await query(`${SELECT} WHERE t.id = ?`, [id]);
  return triageOut(row);
}

export const countTriage = async (patientId) => Number((await query("SELECT COUNT(*) AS n FROM triage WHERE patient_id = ?", [patientId]))[0].n);
export const countTriageFor = async (appointmentId) => Number((await query("SELECT COUNT(*) AS n FROM triage WHERE appointment_id = ?", [appointmentId]))[0].n);
