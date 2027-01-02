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
const today = new Date().toISOString().slice(0, 10);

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

const alerts = async (token) => (await api("GET", "/notifications", { token })).body.alerts.map((a) => a.key).sort();
const save = (patch) => api("PUT", "/settings", { token: admin, body: patch });

test("the password length saved in Settings is the one enforced", async () => {
  assert.equal((await api("GET", "/auth/policy", { token: admin })).body.minPasswordLength, 10);
  assert.equal((await save({ minPasswordLength: 16 })).status, 200);
  const made = await api("POST", "/users", { token: admin, body: { name: "Long Word", email: "long@test.local", roleId: "r-nurse" } });
  const first = (await api("POST", "/auth/login", { body: { email: "long@test.local", password: made.body.temporaryPassword } })).body;
  assert.equal((await api("GET", "/auth/policy", { token: first.accessToken })).body.minPasswordLength, 16);
  const change = (newPassword) => api("POST", "/auth/change-password", { token: first.accessToken, body: { currentPassword: made.body.temporaryPassword, newPassword } });
  const short = await change("Zeta-Orbit-4821");
  assert.equal(short.status, 400);
  assert.match(short.body.error, /16/);
  assert.equal((await change("Zeta-Orbit-4821-xq")).status, 200);
  await save({ minPasswordLength: 10 });
});

test("a session left longer than the Settings time can't be continued", async () => {
  const { pool: db } = await import("../src/config/database.js");
  const signIn = async () => (await api("POST", "/auth/login", { body: ADMIN })).body.refreshToken;
  const age = (minutes) => db.query("UPDATE refresh_tokens SET expires_at = expires_at - INTERVAL ? MINUTE WHERE revoked_at IS NULL", [minutes]);
  const renew = (refreshToken) => api("POST", "/auth/refresh", { body: { refreshToken } });
  await save({ sessionTimeoutMins: 10 });
  let token = await signIn();
  await age(35); // under 10 minutes idle plus the 30 an access token lasts
  assert.equal((await renew(token)).status, 200);
  token = await signIn();
  await age(45);
  const refused = await renew(token);
  assert.equal(refused.status, 401);
  assert.equal((await renew(token)).status, 401);
});

test("the bell follows the switches and each person's access", async () => {
  await save({ notify: { appointments: true, lowStock: true, labResults: false, overdueInvoices: true } });
  assert.deepEqual(await alerts(admin), []);
  const p = (await api("POST", "/patients", { token: admin, body: { name: "Ada Obi", dob: "1990-01-01", gender: "Female" } })).body.patient.id;
  const inv = await api("POST", "/billing/invoices", { token: admin, body: { patientId: p, date: "2026-01-01", dueDate: "2026-01-02", items: [{ description: "Visit", qty: 1, unitPrice: 5000 }] } });
  assert.equal(inv.status, 201, JSON.stringify(inv.body));
  const { pool: db } = await import("../src/config/database.js");
  await db.query("INSERT INTO drugs (id, name, stock_qty, reorder_level) VALUES ('d-1','Paracetamol',2,10), ('d-2','Zinc',500,10)");
  await db.query("INSERT INTO appointments (id, patient_id, doctor, appt_date, appt_time, visit_type) VALUES ('A-1',?,'Dr A',CURDATE(),'09:00','Follow-up')", [p]);
  await db.query("INSERT INTO lab_orders (id, patient_id, ordered_by, status, ordered_at) VALUES ('L-1',?,'u-admin','Resulted',NOW()), ('L-2',?,'u-admin','Resulted',NOW())", [p, p]);
  await db.query("INSERT INTO lab_order_tests (order_id, code, name, flag) VALUES ('L-1','K','Potassium','Critical'), ('L-2','FBC','Blood count','Normal')");
  assert.deepEqual(await alerts(admin), ["appointments", "critical", "overdue", "stock"]);
  const nurse = (await newStaff("Nurse N", "n@test.local", "r-nurse")).token;
  assert.deepEqual(await alerts(nurse), []);
  await save({ notify: { appointments: false, lowStock: false, labResults: true, overdueInvoices: false } });
  assert.deepEqual(await alerts(admin), ["critical", "lab"]);
  assert.equal((await api("GET", "/notifications")).status, 401);
});
