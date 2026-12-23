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

test("triage: saved, listed newest first, permissions, validation, and protects the record", async () => {
  const nurse = await newStaff("Nurse Triage", "nurse.triage@test.local", "r-nurse");
  const pharm = await newStaff("Pharm Triage", "pharm.triage@test.local", "r-pharmacist");
  const patientId = (await api("POST", "/patients", { token: admin, body: { name: "Triage Patient", dob: "1990-01-01", gender: "Female", phone: "0800 000 0003" } })).body.patient.id;
  await pool.query("INSERT INTO appointments (id, patient_id, doctor, appt_date, appt_time, visit_type) VALUES ('A-900', ?, 'Dr. Eze', CURDATE(), '09:00', 'Consultation')", [patientId]);

  const post = (token, body) => api("POST", "/triage", { token, body });
  assert.equal((await post(pharm.token, { appointmentId: "A-900", pulse: 80 })).status, 403);
  assert.equal((await post(nurse.token, { appointmentId: "A-900" })).status, 400, "no readings");
  assert.equal((await post(nurse.token, { appointmentId: "A-900", systolic: 120 })).status, 400, "half a blood pressure");
  assert.equal((await post(nurse.token, { appointmentId: "A-999", pulse: 80 })).status, 404);

  const first = await post(nurse.token, { appointmentId: "A-900", temp: 38.4, systolic: 120, diastolic: 80, note: "came by wheelchair" });
  assert.equal(first.status, 201, JSON.stringify(first.body));
  assert.equal(first.body.reading.patientId, patientId);
  assert.equal(first.body.reading.temp, 38.4);
  assert.ok(!("pulse" in first.body.reading), "blank readings stay blank, not zero");
  assert.ok(Math.abs(first.body.reading.at - Date.now()) < 60_000);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal((await post(nurse.token, { appointmentId: "A-900", pulse: 90 })).status, 201);

  const list = (await api("GET", "/triage?appointmentId=A-900", { token: nurse.token })).body.readings;
  assert.deepEqual(list.map((r) => r.pulse ?? r.temp), [90, 38.4]);
  assert.deepEqual((await api("GET", "/triage/appointments", { token: nurse.token })).body.appointmentIds, ["A-900"]);
  assert.equal((await api("DELETE", "/appointments/A-900", { token: admin })).status, 409);
  assert.equal((await api("DELETE", `/patients/${patientId}`, { token: admin })).status, 409);

  // Merging a duplicate registration takes its readings with it.
  const keepId = (await api("POST", "/patients", { token: admin, body: { name: "Triage Patient Kept", dob: "1990-01-01", gender: "Female", phone: "0800 000 0004" } })).body.patient.id;
  const { mergePatients } = await import("../src/services/merge.service.js");
  await mergePatients(keepId, patientId, { id: "u-admin", name: "Test Admin" });
  assert.equal((await api("GET", `/triage?patientId=${keepId}`, { token: admin })).body.readings.length, 2);
});
