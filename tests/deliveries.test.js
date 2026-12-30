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

const future = `${new Date().getFullYear() + 2}-01-31`;

test("deliveries: stock, receipt and supplier saved together; no double counting; records kept", async () => {
  const pharm = await newStaff("Pharm Stock", "pharm.stock@test.local", "r-pharmacist");
  const nurse = await newStaff("Nurse Stock", "nurse.stock@test.local", "r-nurse");
  const drugId = (await api("POST", "/pharmacy/drugs", { token: admin, body: { name: "Amoxicillin", strength: "250mg", form: "Capsule", unitPrice: 30, stockQty: 10, reorderLevel: 5 } })).body.drug.id;
  const stock = async () => (await api("GET", "/pharmacy/drugs", { token: admin })).body.drugs.find((d) => d.id === drugId).stockQty;

  const supplier = await api("POST", "/pharmacy/suppliers", { token: admin, body: { name: "Emzor", phone: "0800" } });
  assert.equal(supplier.status, 201, JSON.stringify(supplier.body));
  const supplierId = supplier.body.supplier.id;
  assert.equal((await api("POST", "/pharmacy/suppliers", { token: admin, body: { name: "emzor" } })).status, 409);
  assert.equal((await api("POST", "/pharmacy/suppliers", { token: nurse.token, body: { name: "Other" } })).status, 403);

  const body = { id: crypto.randomUUID(), drugId, qty: 50, expiry: future, batch: "B1", supplierId, unitCost: 12.5, reference: "INV-9" };
  const post = (b, token = pharm.token) => api("POST", "/pharmacy/receipts", { token, body: b });
  assert.equal((await post(body, nurse.token)).status, 403);
  assert.equal((await post({ ...body, expiry: "2020-01-01" })).status, 400);
  assert.equal((await post({ ...body, qty: 0 })).status, 400);
  assert.equal(await stock(), 10, "refused deliveries change nothing");

  const first = await post(body);
  assert.equal(first.status, 201, JSON.stringify(first.body));
  assert.equal(first.body.receipt.supplier, "Emzor");
  assert.equal((await post(body)).status, 200, "sent twice");
  assert.equal(await stock(), 60);

  const fresh = await post({ id: crypto.randomUUID(), drugId, qty: 5, expiry: future, newSupplier: "Fidson" });
  assert.equal(fresh.status, 201, JSON.stringify(fresh.body));
  const list = (await api("GET", "/pharmacy/suppliers", { token: pharm.token })).body.suppliers;
  assert.deepEqual(list.map((x) => [x.name, x.deliveries]), [["Emzor", 1], ["Fidson", 1]]);
  assert.equal((await api("GET", "/pharmacy/receipts", { token: pharm.token })).body.receipts.length, 2);

  assert.equal((await api("DELETE", `/pharmacy/suppliers/${supplierId}`, { token: admin })).status, 409);
  const spare = (await api("POST", "/pharmacy/suppliers", { token: admin, body: { name: "Unused" } })).body.supplier.id;
  assert.equal((await api("DELETE", `/pharmacy/suppliers/${spare}`, { token: admin })).status, 200);
});

test("drugs keep category, unit and expiry; deliveries keep the earliest date; expired stock is not dispensed", async () => {
  const add = await api("POST", "/pharmacy/drugs", { token: admin, body: { name: "Coartem", unitPrice: 100, stockQty: 5, reorderLevel: 2, category: "Antimalarials", unit: "pack", expiry: "2020-01-01" } });
  assert.equal(add.status, 201, JSON.stringify(add.body));
  const id = add.body.drug.id;
  assert.deepEqual([add.body.drug.category, add.body.drug.unit, add.body.drug.expiry], ["Antimalarials", "pack", "2020-01-01"]);
  const get = async () => (await api("GET", "/pharmacy/drugs", { token: admin })).body.drugs.find((d) => d.id === id);
  const receive = async (expiry) => api("POST", "/pharmacy/receipts", { token: admin, body: { id: crypto.randomUUID(), drugId: id, qty: 1, expiry } });

  await receive(future);
  assert.equal((await get()).expiry, "2020-01-01", "the old stock is still the first to expire");

  const patientId = (await api("POST", "/patients", { token: admin, body: { name: "Expiry Patient", dob: "1990-01-01", gender: "Male", phone: "0800 000 0009" } })).body.patient.id;
  const sell = () => api("POST", "/pharmacy/dispense", { token: admin, body: { patientId, items: [{ drugId: id, quantity: 1 }] } });
  assert.equal((await sell()).status, 409);
  assert.equal((await get()).stockQty, 6, "nothing left the shelf");

  assert.equal((await api("PUT", `/pharmacy/drugs/${id}`, { token: admin, body: { expiry: future } })).status, 200);
  assert.equal((await sell()).status, 201);
});
