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

test("claims: the calls the screen makes, from claimable invoice to paid, plus draft deletion", async () => {
  const nurse = await newStaff("Nurse Claims", "nurse.claims@test.local", "r-nurse");
  const p = await api("POST", "/patients", { token: admin, body: { name: "Insured Patient", dob: "1990-01-01", gender: "Female", phone: "0800 000 0005", payer: "HMO", payerName: "AXA Mansard", memberId: "AXA-1" } });
  assert.equal(p.status, 201, JSON.stringify(p.body));
  const inv = await api("POST", "/billing/invoices", { token: admin, body: { patientId: p.body.patient.id, items: [{ description: "Visit", qty: 1, unitPrice: 4000 }] } });
  assert.equal(inv.status, 201, JSON.stringify(inv.body));
  const invoiceId = inv.body.invoice.id;
  const claimable = async () => (await api("GET", "/claims/claimable", { token: admin })).body.groups;

  const groups = await claimable();
  assert.equal(groups[0].payer, "AXA Mansard");
  assert.equal(groups[0].payerType, "HMO");
  assert.equal(groups[0].rows[0].memberId, "AXA-1");
  assert.equal(groups[0].rows[0].invoice.patient, "Insured Patient");

  const body = { payer: "AXA Mansard", payerType: "HMO", invoiceIds: [invoiceId] };
  assert.equal((await api("POST", "/claims", { token: nurse.token, body })).status, 403);
  const draft = await api("POST", "/claims", { token: admin, body });
  assert.equal(draft.status, 201, JSON.stringify(draft.body));
  assert.equal(draft.body.claim.createdBy, "Test Admin");
  assert.ok(Math.abs(draft.body.claim.createdAt - Date.now()) < 60_000);
  assert.ok(Math.abs(draft.body.claim.history[0].at - Date.now()) < 60_000);
  assert.deepEqual(await claimable(), []);

  assert.equal((await api("DELETE", `/claims/${draft.body.claim.id}`, { token: nurse.token })).status, 403);
  assert.equal((await api("DELETE", `/claims/${draft.body.claim.id}`, { token: admin })).status, 200);
  assert.equal((await claimable()).length, 1, "the invoice is claimable again");

  const id = (await api("POST", "/claims", { token: admin, body })).body.claim.id;
  const step = async (path, b, status = 200) => {
    const r = await api("POST", `/claims/${id}/${path}`, { token: admin, body: b });
    assert.equal(r.status, status, `${path}: ${JSON.stringify(r.body)}`);
    return r.body.claim;
  };
  assert.equal((await step("submit", { submittedOn: today, reference: "REF-1" })).status, "Submitted");
  assert.equal((await api("DELETE", `/claims/${id}`, { token: admin })).status, 409, "only drafts");
  assert.equal((await step("approve", { approvedAmount: 3500 })).approvedAmount, 3500);
  const paid = await step("payments", { amount: 3500, date: today, reference: "TRF-9" }, 201);
  assert.equal(paid.status, "Paid");
  assert.equal(paid.receivedAmount, 3500);
  const after = (await api("GET", `/billing/invoices/${invoiceId}`, { token: admin })).body.invoice;
  assert.equal(after.balance, 500);
  const listed = (await api("GET", "/claims", { token: admin })).body.claims;
  assert.deepEqual(listed.map((c) => [c.id, c.status]), [[id, "Paid"]]);
});
