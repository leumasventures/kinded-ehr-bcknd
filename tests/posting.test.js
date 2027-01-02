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

let patient, cash, bank, accountant;
const line = [{ description: "Consultation", qty: 1, unitPrice: 5000 }];
const invoice = async (payment) => {
  const r = await api("POST", "/billing/invoices", { token: admin, body: { patientId: patient, dueDate: today, items: line, ...(payment ? { payment } : {}) } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.invoice;
};
const status = async () => (await api("GET", "/accounts/billing-posting", { token: accountant })).body;
const txns = async () => (await api("GET", "/accounts/transactions", { token: accountant })).body.txns;
const balance = async (id) => (await api("GET", "/accounts/money-accounts", { token: accountant })).body.accounts.find((a) => a.id === id).balance;

test("set up a patient, accounts and an accountant", async () => {
  const p = await api("POST", "/patients", { token: admin, body: { name: "Ada Obi", dob: "1990-01-01", gender: "Female" } });
  assert.equal(p.status, 201, JSON.stringify(p.body));
  patient = p.body.patient.id;
  accountant = (await newStaff("Acc Person", "acc@test.local", "r-accountant")).token;
  for (const [name, kind] of [["Till", "Cash"], ["Main bank", "Bank"]]) {
    const r = await api("POST", "/accounts/money-accounts", { token: accountant, body: { name, kind, opening: 1000, openingDate: "2020-01-01" } });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    if (name === "Till") cash = r.body.account.id;
    else bank = r.body.account.id;
  }
});

test("with no account chosen, the payment is saved and waits", async () => {
  const inv = await invoice({ amount: 2000, method: "Cash" });
  assert.equal(inv.paid ?? 2000, 2000);
  const s = await status();
  assert.equal(s.waiting.length, 1);
  assert.equal(s.waiting[0].problem, "No account chosen for Cash");
  assert.equal((await txns()).length, 0);
});

test("once accounts are chosen, new payments post themselves and the old one can be added once", async () => {
  const chosen = await api("PUT", "/accounts/billing-posting", { token: accountant, body: { map: { Cash: cash, POS: bank } } });
  assert.equal(chosen.status, 200, JSON.stringify(chosen.body));
  const inv = await invoice({ amount: 1500, method: "Cash" });
  const later = await api("POST", `/billing/invoices/${inv.id}/payments`, { token: admin, body: { amount: 500, method: "POS", date: today } });
  assert.ok(later.status < 300, JSON.stringify(later.body));
  assert.equal(await balance(cash), 2500);
  assert.equal(await balance(bank), 1500);
  const s = await status();
  assert.equal(s.waiting.length, 1);
  const ids = [s.waiting[0].paymentId];
  const [a, b] = await Promise.all([1, 2].map(() => api("POST", "/accounts/billing-posting/post", { token: accountant, body: { paymentIds: ids } })));
  assert.equal(a.body.posted + b.body.posted, 1);
  assert.equal(await balance(cash), 4500);
  assert.equal((await status()).waiting.length, 0);
  assert.ok((await txns()).every((t) => t.source === "billing" && t.category === "Patient payments"));
});

test("a voided entry puts the payment back on the list, and it can be marked as entered by hand", async () => {
  const t = (await txns()).find((x) => x.amount === 500);
  const v = await api("POST", `/accounts/transactions/${t.id}/void`, { token: admin, body: { reason: "Wrong account chosen" } });
  assert.equal(v.status, 200, JSON.stringify(v.body));
  const s = await status();
  assert.equal(s.waiting.length, 1);
  const m = await api("POST", "/accounts/billing-posting/mark", { token: accountant, body: { paymentIds: [s.waiting[0].paymentId] } });
  assert.equal(m.body.marked, 1);
  assert.equal((await status()).waiting.length, 0);
  assert.equal(await balance(bank), 1000);
});

test("a switched-off account never blocks the cashier", async () => {
  await api("PUT", `/accounts/money-accounts/${cash}`, { token: accountant, body: { active: false } });
  await invoice({ amount: 100, method: "Cash" });
  assert.match((await status()).waiting[0].problem, /switched off/);
});

test("people without Accounts access are refused", async () => {
  const nurse = (await newStaff("Nurse N", "n@test.local", "r-nurse")).token;
  assert.equal((await api("GET", "/accounts/billing-posting", { token: nurse })).status, 403);
});

test("updating a hospital that already has payments leaves them off the list", async () => {
  const { pool: db } = await import("../src/config/database.js");
  await db.query("DELETE FROM counters WHERE name = 'billing_posting_from'"); // as before this feature existed
  const mysqlLib = (await import("mysql2/promise")).default;
  const conn = await mysqlLib.createConnection({ host: process.env.DB_HOST, port: Number(process.env.DB_PORT), user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME, multipleStatements: true });
  await applySchema(conn);
  await applySchema(conn);
  await conn.end();
  assert.equal((await status()).waiting.length, 0);
  await invoice({ amount: 100, method: "Cheque" });
  assert.equal((await status()).waiting.length, 1);
});
