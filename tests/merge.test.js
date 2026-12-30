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

test("merge: every table with a patient is covered, only admins, clinical records move, two admissions block it", async () => {
  const { PATIENT_LINKS } = await import("../src/services/merge.service.js");
  const [tables] = await pool.query("SELECT table_name AS t FROM information_schema.columns WHERE table_schema = DATABASE() AND column_name = 'patient_id'");
  const missing = tables.map((x) => x.t).filter((x) => x !== "clinical_notes_old" && !PATIENT_LINKS.some((l) => l.table === x));
  assert.deepEqual(missing, [], "add new tables to PATIENT_LINKS");

  const reg = async (name, phone) => (await api("POST", "/patients", { token: admin, body: { name, dob: "1990-01-01", gender: "Female", phone } })).body.patient.id;
  const keep = await reg("Merge Keep", "0800 000 0101");
  const dupe = await reg("Merge Dupe", "0800 000 0102");
  const nurse = await newStaff("Nurse Merge", "nurse.merge@test.local", "r-nurse");
  assert.equal((await api("POST", "/doctors", { token: admin, body: { name: "Dr Merge", days: [1, 2, 3, 4, 5], start: "08:00", end: "16:00" } })).status, 201);
  const admit = (patientId, bed) => api("POST", "/admissions", { token: admin, body: { patientId, doctor: "Dr Merge", ward: "General Ward", bed, diagnosis: "Malaria", admittedOn: today } });
  const first = await admit(keep, "G-02");
  assert.equal(first.status, 201, JSON.stringify(first.body));
  assert.equal((await admit(dupe, "G-03")).status, 201);
  const drugId = (await api("POST", "/pharmacy/drugs", { token: admin, body: { name: "Zinc", unitPrice: 10, stockQty: 50, reorderLevel: 1 } })).body.drug.id;
  const rx = await api("POST", "/pharmacy/prescriptions", { token: admin, body: { patientId: dupe, items: [{ drugId, dose: "1", frequency: "daily", quantity: 3 }] } });
  assert.equal(rx.status, 201, JSON.stringify(rx.body));

  assert.equal((await api("DELETE", `/patients/${dupe}`, { token: admin })).status, 409);
  const merge = (token) => api("POST", `/patients/${keep}/merge`, { token, body: { duplicateId: dupe } });
  assert.equal((await merge(nurse.token)).status, 403);
  const blocked = await merge(admin);
  assert.equal(blocked.status, 409, JSON.stringify(blocked.body));

  assert.equal((await api("POST", `/admissions/${first.body.admission.id}/discharge`, { token: admin, body: { outcome: "Recovered / improved", notes: "", dischargedOn: today } })).status, 200);
  const counts = (await api("GET", `/patients/${dupe}/record-counts`, { token: admin })).body.counts;
  assert.equal(counts.Admissions, 1);
  assert.equal(counts.Prescriptions, 1);
  const done = await merge(admin);
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.deepEqual(done.body.moved, { Admissions: 1, Prescriptions: 1 });
  const [left] = await pool.query("SELECT id FROM patients WHERE id = ?", [dupe]);
  assert.equal(left.length, 0);
});
