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

test("patient summary: shows each module's records, and only to people who may view that module", async () => {
  const patientId = (await api("POST", "/patients", { token: admin, body: { name: "Summary Patient", dob: "1990-01-01", gender: "Female", phone: "0800 000 0201" } })).body.patient.id;
  const url = `/patients/${patientId}/summary`;
  const empty = await api("GET", url, { token: admin });
  assert.equal(empty.status, 200, JSON.stringify(empty.body));
  assert.deepEqual(empty.body.summary, { appointments: [], admissions: [], labOrders: [], invoices: [], prescriptions: [] });

  assert.equal((await api("POST", "/doctors", { token: admin, body: { name: "Dr Sum", days: [0, 1, 2, 3, 4, 5, 6], start: "08:00", end: "16:00" } })).status, 201);
  const adm = await api("POST", "/admissions", { token: admin, body: { patientId, doctor: "Dr Sum", ward: "General Ward", bed: "G-04", diagnosis: "Malaria", admittedOn: today } });
  assert.equal(adm.status, 201, JSON.stringify(adm.body));
  const drugId = (await api("POST", "/pharmacy/drugs", { token: admin, body: { name: "Iron", unitPrice: 10, stockQty: 50, reorderLevel: 1 } })).body.drug.id;
  assert.equal((await api("POST", "/pharmacy/dispense", { token: admin, body: { patientId, items: [{ drugId, quantity: 2 }] } })).status, 201);
  assert.equal((await api("POST", "/appointments", { token: admin, body: { patientId, doctor: "Dr Sum", date: "2030-05-06", time: "09:00", type: "Follow-up" } })).status, 201);

  const full = (await api("GET", url, { token: admin })).body.summary;
  assert.equal(full.appointments[0].doctor, "Dr Sum");
  assert.equal(full.admissions[0].admittedAt, today);
  assert.equal(full.prescriptions[0].status, "Dispensed");
  assert.equal(full.invoices[0].balance, 20);

  const nurse = await newStaff("Nurse Sum", "nurse.sum@test.local", "r-nurse");
  const seen = (await api("GET", url, { token: nurse.token })).body.summary;
  assert.ok(seen.admissions, "nurses may view admissions");
  assert.ok(!("invoices" in seen), "nurses don't see billing");
  assert.equal((await api("GET", "/patients/P-9999/summary", { token: admin })).status, 404);
});
