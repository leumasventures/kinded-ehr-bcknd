import { test, before, after } from "node:test";
import assert from "node:assert/strict";

if (!process.env.TEST_DB_HOST) throw new Error("Set TEST_DB_HOST (and the other TEST_DB_* settings) to a scratch test database.");
process.env.DB_HOST = process.env.TEST_DB_HOST;
process.env.DB_PORT = process.env.TEST_DB_PORT ?? "3306";
process.env.DB_USER = process.env.TEST_DB_USER ?? "root";
process.env.DB_PASSWORD = process.env.TEST_DB_PASSWORD ?? "";
process.env.DB_NAME = process.env.TEST_DB_NAME ?? "hms_test";
process.env.JWT_SECRET = "test-secret-test-secret-test-secret-test-secret";
process.env.MIN_PASSWORD_LENGTH = "10";
process.env.LOGIN_RATE_LIMIT = "100000";
if (!/test/i.test(process.env.DB_NAME)) throw new Error("Refusing to run: the test database name must contain 'test'.");

const mysql = (await import("mysql2/promise")).default;
const { createApp } = await import("../src/app.js");
const { pool } = await import("../src/config/database.js");
const { hashPassword } = await import("../src/services/password.service.js");
const { seedRoles } = await import("../src/config/permissions.js");
const { applySchema } = await import("../scripts/applySchema.js");

let server;
let base;
const api = async (method, path, { token, body } = {}) => {
  const res = await fetch(`${base}/api${path}`, { method, headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  let json = null;
  try {
    json = await res.json();
  } catch {
    /* no body */
  }
  return { status: res.status, body: json };
};
const ADMIN = { email: "admin@test.local", password: "Adm1nStrong-Pass" };
let admin;
async function newStaff(name, email, roleId) {
  const c = await api("POST", "/users", { token: admin, body: { name, email, roleId } });
  assert.equal(c.status, 201, JSON.stringify(c.body));
  const first = (await api("POST", "/auth/login", { body: { email, password: c.body.temporaryPassword } })).body;
  const pw = "Zeta-Orbit-4821-xq";
  const ch = await api("POST", "/auth/change-password", { token: first.accessToken, body: { currentPassword: c.body.temporaryPassword, newPassword: pw } });
  assert.equal(ch.status, 200, JSON.stringify(ch.body));
  return { token: ch.body.accessToken, id: c.body.user.id };
}
before(async () => {
  const db = await mysql.createConnection({ host: process.env.DB_HOST, port: Number(process.env.DB_PORT), user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME, multipleStatements: true });
  const [tables] = await db.query("SELECT table_name AS t FROM information_schema.tables WHERE table_schema = DATABASE()");
  await db.query("SET FOREIGN_KEY_CHECKS = 0");
  for (const { t } of tables) await db.query(`DROP TABLE IF EXISTS \`${t}\``);
  await db.query("SET FOREIGN_KEY_CHECKS = 1");
  await applySchema(db);
  for (const r of seedRoles) await db.query("INSERT INTO roles (id, name, description, permissions, is_system) VALUES (?,?,?,?,1)", [r.id, r.name, r.description, JSON.stringify(r.permissions)]);
  await db.query("INSERT INTO users (id, name, email, role_id, active, must_change_password, password_hash) VALUES ('u-admin','Test Admin',?,'r-admin',1,0,?)", [ADMIN.email, await hashPassword(ADMIN.password)]);
  await db.end();
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  admin = (await api("POST", "/auth/login", { body: ADMIN })).body.accessToken;
});
after(async () => {
  server?.close();
  await pool.end();
});

const today = new Date().toISOString().slice(0, 10);

test("documents: numbered by the server, built from the chart, permissions, and protect the record", async () => {
  const doctor = await newStaff("Dr Doc", "dr.doc@test.local", "r-doctor");
  const nurse = await newStaff("Nurse Doc", "nurse.doc@test.local", "r-nurse");
  const newPatient = async (name, phone, allergies = "") => (await api("POST", "/patients", { token: admin, body: { name, dob: "1990-01-01", gender: "Female", phone, allergies } })).body.patient.id;
  const patientId = await newPatient("Doc Patient", "0800 000 0004", "Penicillin, Latex");
  const otherId = await newPatient("Other Patient", "0800 000 0005");

  const drug = await api("POST", "/pharmacy/drugs", { token: admin, body: { name: "Paracetamol", strength: "500mg", form: "Tablet", unitPrice: 50, stockQty: 100, reorderLevel: 10 } });
  assert.equal(drug.status, 201, JSON.stringify(drug.body));
  const drugId = drug.body.drug.id;
  const prescribe = async (pid) => {
    const r = await api("POST", "/pharmacy/prescriptions", { token: doctor.token, body: { patientId: pid, items: [{ drugId, dose: "1 tablet", frequency: "Three times daily", duration: "3 days", quantity: 9, instructions: "Route: Oral. After food" }] } });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return r.body.prescriptions[0].id;
  };
  const rx = await prescribe(patientId);
  const otherRx = await prescribe(otherId);

  const post = (token, body) => api("POST", "/documents", { token, body });
  const sick = { type: "Sick note", patientId, from: today, to: today, showDiagnosis: false, diagnosis: "private" };
  assert.equal((await post(nurse.token, sick)).status, 403);
  assert.equal((await post(doctor.token, { ...sick, to: "2000-01-01" })).status, 400);
  assert.equal((await post(doctor.token, { type: "Prescription", patientId, rxIds: [] })).status, 400);
  assert.equal((await post(doctor.token, { type: "Prescription", patientId, rxIds: [otherRx] })).status, 400, "another patient's drug");

  const first = await post(doctor.token, sick);
  assert.equal(first.status, 201, JSON.stringify(first.body));
  assert.equal(first.body.document.number, "SN-1001");
  assert.equal(first.body.document.issuedBy, "Dr Doc");
  assert.equal(first.body.document.data.allergies, "Penicillin, Latex");
  assert.ok(!("diagnosis" in first.body.document.data), "a hidden diagnosis is not stored on the note");
  assert.equal((await post(doctor.token, sick)).body.document.number, "SN-1002");

  const script = await post(doctor.token, { type: "Prescription", patientId, rxIds: [rx] });
  assert.equal(script.status, 201, JSON.stringify(script.body));
  assert.equal(script.body.document.number, "RX-1001");
  assert.equal(script.body.document.data.meds[0].route, "Oral");
  assert.equal(script.body.document.data.meds[0].instructions, "After food");

  const ref = await post(doctor.token, { type: "Referral letter", patientId, facility: "FMC Umuahia", reason: "Review", summary: "Stable.", rxIds: [] });
  assert.equal(ref.status, 201, JSON.stringify(ref.body));

  assert.equal((await api("POST", "/doctors", { token: admin, body: { name: "Dr Doc", days: [1, 2, 3, 4, 5], start: "08:00", end: "16:00" } })).status, 201);
  const adm = await api("POST", "/admissions", { token: admin, body: { patientId, doctor: "Dr Doc", ward: "General Ward", bed: "G-01", diagnosis: "Malaria", admittedOn: today } });
  assert.equal(adm.status, 201, JSON.stringify(adm.body));
  const admissionId = adm.body.admission.id;
  const summary = { type: "Discharge summary", patientId, admissionId, diagnosis: "Malaria", course: "Treated and improved.", rxIds: [rx] };
  assert.equal((await post(doctor.token, summary)).status, 400, "still admitted");
  const out = await api("POST", `/admissions/${admissionId}/discharge`, { token: admin, body: { outcome: "Recovered / improved", notes: "Well", dischargedOn: today } });
  assert.equal(out.status, 200, JSON.stringify(out.body));
  assert.equal((await post(doctor.token, { ...summary, patientId: otherId, rxIds: [] })).status, 400, "someone else's admission");
  const ds = await post(doctor.token, summary);
  assert.equal(ds.status, 201, JSON.stringify(ds.body));
  assert.equal(ds.body.document.data.ward, "General Ward");
  assert.equal(ds.body.document.data.dischargedOn, today);

  const list = await api("GET", `/documents?patientId=${patientId}`, { token: doctor.token });
  assert.equal(list.body.documents.length, 5);
  assert.equal((await api("GET", `/documents?patientId=${otherId}`, { token: doctor.token })).body.documents.length, 0);
  assert.equal((await api("POST", `/documents/${first.body.document.id}/viewed`, { token: nurse.token })).status, 200);
  const [log] = await pool.query("SELECT summary FROM audit_log WHERE module = 'Documents'");
  assert.equal(log.length, 6);
  assert.ok(!log.some((l) => /Malaria|private|Stable/.test(l.summary)));

  assert.equal((await api("DELETE", `/patients/${patientId}`, { token: admin })).status, 409);
});
