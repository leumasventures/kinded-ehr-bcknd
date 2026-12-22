// Nursing procedures: chosen from the price list, saved, and put on the patient's bill in ONE transaction
// (addCharges, source "nurse:<id>"). Voiding takes the charge back (removeCharges) in the same transaction.
// These functions don't write the audit log; the controller does, once the work has succeeded.
import { randomUUID } from "node:crypto";
import { query, tx } from "../config/database.js";
import { bad, conflict, notFound } from "../utils/errors.js";
import { addCharges, removeCharges } from "./billing.service.js";

const q = async (conn, sql, params = []) => (await conn.query(sql, params))[0];

// Laboratory tests and drugs are billed by the lab and the pharmacy, so they are not offered here.
const NOT_NURSING = /lab|pharm|drug|medic/i;

const procOut = (r) => ({
  id: r.id,
  patientId: r.patient_id,
  patient: r.patient_name ?? null,
  admissionId: r.admission_id,
  itemId: r.price_item_id,
  code: r.code,
  name: r.name,
  qty: Number(r.qty),
  unitPrice: Number(r.unit_price),
  total: Math.round(Number(r.qty) * Number(r.unit_price) * 100) / 100,
  performedAt: Number(r.performed_ms),
  recordedAt: Number(r.recorded_ms),
  by: r.by_name,
  note: r.note,
  invoiceId: r.invoice_id,
  charged: Number(r.charged) > 0,
  voided: !!r.voided,
  voidReason: r.void_reason,
  voidedBy: r.voided_by_name,
});

const SELECT = `SELECT n.*, UNIX_TIMESTAMP(n.performed_at)*1000 AS performed_ms, UNIX_TIMESTAMP(n.recorded_at)*1000 AS recorded_ms, p.name AS patient_name
  FROM nursing_procedures n LEFT JOIN patients p ON p.id = n.patient_id`;

/** Everything on the price list a nurse can bill, except lab tests and drugs. */
export async function catalog({ q: text } = {}) {
  const rows = await query("SELECT id, code, name, category, unit, price FROM price_list WHERE active = 1 ORDER BY category, name");
  const needle = String(text ?? "").trim().toLowerCase();
  return rows
    .filter((r) => !NOT_NURSING.test(String(r.category ?? "")))
    .filter((r) => !needle || `${r.code} ${r.name}`.toLowerCase().includes(needle))
    .map((r) => ({ id: r.id, code: r.code, name: r.name, category: r.category, unit: r.unit, price: Number(r.price) }));
}

export async function listProcedures({ patientId, limit } = {}) {
  const n = Math.min(Math.max(Number(limit) || 100, 1), 300);
  const rows = patientId
    ? await query(`${SELECT} WHERE n.patient_id = ? ORDER BY n.performed_at DESC LIMIT ${n}`, [patientId])
    : await query(`${SELECT} WHERE n.performed_at >= (NOW() - INTERVAL 2 DAY) ORDER BY n.performed_at DESC LIMIT ${n}`);
  return rows.map(procOut);
}

export async function recordProcedure({ patientId, itemId, qty = 1, at, note }, by) {
  const when = at === undefined ? Date.now() : at;
  if (when > Date.now() + 60_000) throw bad("The time can't be in the future.");
  return tx(async (conn) => {
    const [pt] = await q(conn, "SELECT id FROM patients WHERE id = ?", [patientId]);
    if (!pt) throw bad("That patient isn't registered.");
    const [item] = await q(conn, "SELECT id, code, name, category, price, active FROM price_list WHERE id = ?", [itemId]);
    if (!item || !item.active) throw bad("That procedure isn't on the price list.");
    if (NOT_NURSING.test(String(item.category ?? ""))) throw bad("Lab tests and drugs are billed by the laboratory and the pharmacy.");
    const [adm] = await q(conn, "SELECT id FROM admissions WHERE patient_id = ? AND status = 'Admitted'", [patientId]);
    const id = randomUUID();
    const unitPrice = Number(item.price);
    await conn.query(
      `INSERT INTO nursing_procedures (id, patient_id, admission_id, price_item_id, code, name, qty, unit_price, performed_at, recorded_at, by_id, by_name, note)
       VALUES (?,?,?,?,?,?,?,?,FROM_UNIXTIME(?),NOW(),?,?,?)`,
      [id, patientId, adm?.id ?? null, item.id, item.code, String(item.name).slice(0, 255), qty, unitPrice, Math.floor(when / 1000), by.id, by.name, note || null]
    );
    const charged = await addCharges({ id: patientId }, `nurse:${id}`, [{ description: String(item.name).trim().slice(0, 240), qty, unitPrice }], { createdBy: by.id, conn });
    if (charged) await conn.query("UPDATE nursing_procedures SET invoice_id = ?, charged = ? WHERE id = ?", [charged.invoiceId, charged.amount, id]);
    const [row] = await q(conn, `${SELECT} WHERE n.id = ?`, [id]);
    return { procedure: procOut(row), unpriced: !charged };
  });
}

export async function voidProcedure(id, reason, by) {
  return tx(async (conn) => {
    const [r] = await q(conn, "SELECT id, patient_id, voided FROM nursing_procedures WHERE id = ? FOR UPDATE", [id]);
    if (!r) throw notFound("Procedure not found.");
    if (r.voided) throw conflict("This procedure is already voided.");
    const back = await removeCharges(r.patient_id, `nurse:${id}`, { conn });
    if (back.blocked > 0) throw conflict("This charge is on an invoice that has already been paid. Adjust that invoice in Billing first, then void the procedure.");
    await conn.query("UPDATE nursing_procedures SET voided = 1, void_reason = ?, voided_by_name = ?, voided_at = NOW() WHERE id = ?", [reason, by.name, id]);
    const [row] = await q(conn, `${SELECT} WHERE n.id = ?`, [id]);
    return procOut(row);
  });
}
