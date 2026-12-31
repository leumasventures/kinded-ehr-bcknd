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

test("lab: an order from a visit is tracked through to results", async () => {
  const mk = async (name) => (await api("POST", "/patients", { token: admin, body: { name, dob: "1990-01-01", gender: "Female" } })).body.patient.id;
  const [p1, p2] = [await mk("Lab One"), await mk("Lab Two")];
  const item = await api("POST", "/price-list", { token: admin, body: { name: "Full blood count", category: "Laboratory", price: 3500 } });
  assert.equal(item.status, 201, JSON.stringify(item.body));
  const testId = (await api("GET", "/laboratory/tests", { token: admin })).body.tests[0].id;
  assert.equal((await api("POST", "/doctors", { token: admin, body: { name: "Dr. Lab", days: [1], start: "08:00", end: "16:00" } })).status, 201);
  const appt = (await api("POST", "/appointments", { token: admin, body: { patientId: p1, doctor: "Dr. Lab", date: "2030-05-06", time: "09:00", type: "General consultation" } })).body.appointment.id;
  const move = (status) => api("POST", `/appointments/${appt}/status`, { token: admin, body: { status } });
  assert.equal((await move("Checked in")).status, 200);
  assert.equal((await move("Completed")).status, 200, "the doctor's note can close a checked-in visit");
  const order = (b) => api("POST", "/laboratory", { token: admin, body: { patientId: p1, testIds: [testId], ...b } });
  assert.equal((await order({ patientId: p2, appointmentId: appt })).status, 400, "someone else's appointment");
  const made = await order({ appointmentId: appt, requestedBy: "Dr. Lab" });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const o = made.body.order;
  assert.deepEqual([o.status, o.appointmentId, o.requestedBy, o.charged], ["Ordered", appt, "Dr. Lab", 3500]);
  const visits = async () => (await api("GET", "/laboratory/visits", { token: admin })).body.visits;
  assert.deepEqual(await visits(), [{ appointmentId: appt, open: 1, ready: 0, critical: 0 }]);
  assert.equal((await api("POST", `/laboratory/${o.id}/collect`, { token: admin })).body.order.status, "Collected");
  const done = await api("POST", `/laboratory/${o.id}/results`, { token: admin, body: { results: [{ testId: o.tests[0].id, value: "4.1", unit: "g/dL", referenceRange: "12-16", flag: "Critical" }] } });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.equal(done.body.critical, true);
  assert.deepEqual(await visits(), [{ appointmentId: appt, open: 0, ready: 1, critical: 1 }]);
  await api("POST", `/laboratory/${o.id}/review`, { token: admin });
  assert.equal((await visits())[0].critical, 0, "a reviewed result stops being flagged");
  assert.equal((await api("GET", `/laboratory/${o.id}`, { token: admin })).body.order.tests[0].referenceRange, "12-16");
});
