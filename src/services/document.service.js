// Issued documents. Append-only. These functions don't write the audit log; the controller does.
import { randomUUID } from "node:crypto";
import { query, tx } from "../config/database.js";
import { bad, notFound } from "../utils/errors.js";
import { nextCounter } from "./ids.js";
import { getPrescription } from "./pharmacy.service.js";

const PREFIX = { "Sick note": "SN", "Referral letter": "RF", Prescription: "RX", "Discharge summary": "DS" };

// Times travel as milliseconds so the browser never has to guess a time zone.
const SELECT = "SELECT d.*, UNIX_TIMESTAMP(d.issued_at) * 1000 AS issued_ms FROM issued_documents d";

const documentOut = (r) => ({
  id: r.id,
  number: r.number,
  type: r.type,
  patientId: r.patient_id,
  patientName: r.patient_name,
  issuedAt: Math.round(Number(r.issued_ms)),
  issuedBy: r.issued_by_name,
  issuedRole: r.issued_role,
  data: JSON.parse(r.data),
});

export async function listDocuments(patientId) {
  if (!patientId) throw bad("Say which patient.");
  const rows = await query(`${SELECT} WHERE d.patient_id = ? ORDER BY d.issued_at DESC, d.number DESC LIMIT 500`, [patientId]);
  return rows.map(documentOut);
}

export async function getDocument(id) {
  const [row] = await query(`${SELECT} WHERE d.id = ?`, [id]);
  if (!row) throw notFound("That document wasn't found.");
  return documentOut(row);
}

/** The drugs to print, read from the chart so a document can't list something that wasn't prescribed. */
async function medicines(rxIds, patientId) {
  const meds = [];
  for (const id of [...new Set(rxIds)]) {
    const rx = await getPrescription(id);
    if (!rx || rx.patientId !== patientId) throw bad("One of the chosen drugs is not on this patient's chart. Close the form and try again.");
    if (rx.status === "Cancelled") throw bad(`${rx.drug} has been stopped. Close the form and try again.`);
    const instructions = rx.instructions ?? "";
    const route = instructions.match(/^Route: ([^.]+)\.\s*/);
    meds.push({ drug: rx.drug, dose: rx.dose, route: route ? route[1] : "Oral", frequency: rx.frequency, duration: rx.duration || "Until reviewed", instructions: route ? instructions.slice(route[0].length) : instructions });
  }
  return meds;
}

const keep = (entries) => Object.fromEntries(Object.entries(entries).filter(([, v]) => v !== "" && v !== undefined && v !== null));

export async function issueDocument(input, by) {
  const { type, patientId, rxIds = [], ...fields } = input;
  const [patient] = await query("SELECT id, name, allergies FROM patients WHERE id = ?", [patientId]);
  if (!patient) throw notFound("That patient isn't registered.");

  const data = keep({ ...fields, allergies: String(patient.allergies ?? "").split(",").map((a) => a.trim()).filter(Boolean).join(", ") });
  if (type === "Sick note" && !fields.showDiagnosis) delete data.diagnosis;
  if (type !== "Sick note") data.meds = await medicines(rxIds, patientId);

  if (type === "Discharge summary") {
    const [a] = await query("SELECT patient_id, ward, status, admitted_on, discharged_on, outcome FROM admissions WHERE id = ?", [fields.admissionId]);
    if (!a || a.patient_id !== patientId) throw bad("That admission doesn't belong to this patient.");
    if (a.status !== "Discharged") throw bad("Discharge the patient before issuing a discharge summary.");
    Object.assign(data, keep({ ward: a.ward, admittedOn: a.admitted_on, dischargedOn: a.discharged_on, outcome: a.outcome || "Discharged" }));
  }

  const id = randomUUID();
  await tx(async (conn) => {
    // Each type has its own run of numbers, starting at 1001.
    const n = await nextCounter(conn, `document_${PREFIX[type]}`, 1000);
    await conn.query(
      "INSERT INTO issued_documents (id, number, type, patient_id, patient_name, issued_at, issued_by, issued_by_name, issued_role, data) VALUES (?,?,?,?,?,NOW(3),?,?,?,?)",
      [id, `${PREFIX[type]}-${n}`, type, patient.id, patient.name, by.id, by.name, String(by.roleName ?? "").slice(0, 80), JSON.stringify(data)]
    );
  });
  return getDocument(id);
}

export const countDocuments = async (patientId) => Number((await query("SELECT COUNT(*) AS n FROM issued_documents WHERE patient_id = ?", [patientId]))[0].n);
