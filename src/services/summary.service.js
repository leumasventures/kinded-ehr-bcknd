// What a patient's overview shows about the rest of the hospital. Each section is included only when the person may view
// that module, so opening a chart never reveals more than the module's own page would.
import { listAppointments } from "./appointment.service.js";
import { listAdmissions } from "./admission.service.js";
import { listInvoices } from "./billing.service.js";
import { listOrders } from "./laboratory.service.js";
import { listPrescriptions } from "./pharmacy.service.js";

export async function patientSummary(patientId, permissions) {
  const may = (module) => !!permissions[module]?.view;
  const summary = {};
  const sections = [
    // Newest first. Only the fields the overview shows are sent.
    ["Appointments", "appointments", async () => (await listAppointments({ patientId, limit: 500 })).reverse().map((a) => ({ id: a.id, date: a.date, doctor: a.doctor, status: a.status }))],
    ["Admissions", "admissions", async () => (await listAdmissions({ patientId, limit: 100 })).map((a) => ({ id: a.id, ward: a.ward, bed: a.bed, status: a.status, admittedAt: String(a.admittedOn) }))],
    ["Laboratory", "labOrders", async () => (await listOrders({ patientId, limit: 200 })).sort((a, b) => String(b.orderedAt).localeCompare(String(a.orderedAt))).map((o) => ({ id: o.id, status: o.status, tests: o.tests.map((t) => ({ name: t.name })) }))],
    ["Billing", "invoices", async () => (await listInvoices({ patientId, limit: 500 })).map((i) => ({ id: i.id, number: i.id, status: i.status, balance: i.balance }))],
    ["Pharmacy", "prescriptions", async () => (await listPrescriptions({ patientId, limit: 200 })).map((r) => ({ id: r.id, drug: r.drug, status: r.status }))],
  ];
  await Promise.all(sections.filter(([module]) => may(module)).map(async ([, key, load]) => (summary[key] = await load())));
  return summary;
}
