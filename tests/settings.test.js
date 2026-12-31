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

test("settings: everyone reads the hospital details, only Settings changes them", async () => {
  const nurse = await newStaff("Nurse Set", "nurse.set@test.local", "r-nurse");
  const hospital = { name: "Kinded Care Hospital", address: "1 Aba Road", phone: "0803 000 0000", email: "info@example.com" };
  assert.equal((await api("PUT", "/settings", { token: nurse.token, body: { hospital } })).status, 403);
  assert.equal((await api("PUT", "/settings", { token: admin, body: { hospital, invoiceDueDays: 30, invoiceFooter: "Pay at the cash office" } })).status, 200);
  const open = await api("GET", "/settings/public");
  assert.equal(open.status, 200);
  assert.deepEqual(open.body, { hospital }, "signed out: the hospital details and nothing else");
  assert.equal((await api("GET", "/settings/current")).status, 401);
  assert.equal((await api("GET", "/settings/current", { token: nurse.token })).body.settings.invoiceFooter, "Pay at the cash office");
  await api("PUT", "/settings", { token: admin, body: { hospital: { phone: "0900 111 2222" } } });
  assert.equal((await api("GET", "/settings/public")).body.hospital.phone, "0900 111 2222");
  assert.equal((await api("GET", "/settings/public")).body.hospital.name, "Kinded Care Hospital");
});

test("billing: a payment made with a new invoice is saved with it, or nothing is", async () => {
  const p = (await api("POST", "/patients", { token: admin, body: { name: "Pay Now", dob: "1990-01-01", gender: "Male" } })).body.patient.id;
  const make = (amount) => api("POST", "/billing/invoices", { token: admin, body: { patientId: p, date: "2026-01-05", dueDate: "2026-02-05", items: [{ description: "Visit", qty: 1, unitPrice: 5000 }], payment: { amount, method: "Cash", reference: "R1" } } });
  const count = async () => (await api("GET", `/billing?patientId=${p}`, { token: admin })).body.invoices.length;
  assert.equal((await make(9000)).status, 409, "more than the total");
  assert.equal(await count(), 0, "so no invoice either");
  const made = await make(2000);
  assert.equal(made.status, 201, JSON.stringify(made.body));
  assert.deepEqual([made.body.invoice.date, made.body.invoice.paid, made.body.invoice.balance], ["2026-01-05", 2000, 3000]);
  assert.equal(made.body.invoice.payments[0].date, "2026-01-05");
});
