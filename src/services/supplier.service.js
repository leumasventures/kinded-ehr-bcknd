// Suppliers and deliveries. Receiving stock changes the stock, writes the stock history and keeps the receipt in ONE
// transaction. Receipts are never edited or deleted. These functions don't write the audit log; the controller does.
import { randomUUID } from "node:crypto";
import { query, tx } from "../config/database.js";
import { bad, conflict, notFound } from "../utils/errors.js";
import { todayISO } from "./ids.js";

const supplierOut = (r) => ({ id: r.id, name: r.name, contact: r.contact, phone: r.phone, email: r.email, address: r.address, deliveries: Number(r.deliveries ?? 0) });
const SUPPLIERS = "SELECT s.*, (SELECT COUNT(*) FROM stock_receipts r WHERE r.supplier_id = s.id) AS deliveries FROM suppliers s";

export const listSuppliers = async () => (await query(`${SUPPLIERS} ORDER BY s.name`)).map(supplierOut);

export async function getSupplier(id) {
  const [row] = await query(`${SUPPLIERS} WHERE s.id = ?`, [id]);
  if (!row) throw notFound("Supplier not found.");
  return supplierOut(row);
}

const duplicate = (e) => (e?.errno === 1062 ? conflict("A supplier with this name already exists.") : e);

export async function createSupplier(d) {
  const id = randomUUID();
  try {
    await query("INSERT INTO suppliers (id, name, contact, phone, email, address) VALUES (?,?,?,?,?,?)", [id, d.name, d.contact, d.phone, d.email, d.address]);
  } catch (e) {
    throw duplicate(e);
  }
  return getSupplier(id);
}

export async function updateSupplier(id, d) {
  await getSupplier(id);
  try {
    await query("UPDATE suppliers SET name = ?, contact = ?, phone = ?, email = ?, address = ? WHERE id = ?", [d.name, d.contact, d.phone, d.email, d.address, id]);
  } catch (e) {
    throw duplicate(e);
  }
  return getSupplier(id);
}

export async function deleteSupplier(id) {
  const supplier = await getSupplier(id);
  if (supplier.deliveries > 0) throw conflict(`${supplier.name} has recorded deliveries, so it can't be deleted. Delivery records are kept.`);
  await query("DELETE FROM suppliers WHERE id = ?", [id]);
  return supplier;
}

const receiptOut = (r) => ({
  id: r.id,
  date: r.received_on,
  sku: r.drug_id,
  drug: r.drug_name,
  qty: Number(r.qty),
  batch: r.batch || undefined,
  expiry: r.expiry,
  supplierId: r.supplier_id ?? undefined,
  supplier: r.supplier_name || undefined,
  unitCost: r.unit_cost === null ? undefined : Number(r.unit_cost),
  reference: r.reference || undefined,
  receivedBy: r.received_by_name,
  createdAt: Math.round(Number(r.created_ms)),
});
const RECEIPTS = "SELECT r.*, UNIX_TIMESTAMP(r.created_at) * 1000 AS created_ms FROM stock_receipts r";

export const listReceipts = async () => (await query(`${RECEIPTS} ORDER BY r.created_at DESC, r.id LIMIT 2000`)).map(receiptOut);

const one = async (conn, sql, args) => (await conn.query(sql, args))[0][0];

/** Returns { receipt, repeated }. `repeated` means this delivery had already been saved and nothing changed. */
export async function receiveStock(d, by) {
  if (d.expiry <= todayISO()) throw bad("The new batch's expiry date must be in the future.");
  let repeated = false;
  await tx(async (conn) => {
    // Locking the drug first makes a double submission wait here, then find the receipt.
    const drug = await one(conn, "SELECT * FROM drugs WHERE id = ? FOR UPDATE", [d.drugId]);
    if (!drug) throw notFound("Drug not found.");
    if (await one(conn, "SELECT id FROM stock_receipts WHERE id = ? FOR UPDATE", [d.id])) {
      repeated = true;
      return;
    }

    let supplier = null;
    if (d.newSupplier) {
      await conn.query("INSERT IGNORE INTO suppliers (id, name) VALUES (?, ?)", [randomUUID(), d.newSupplier]);
      supplier = await one(conn, "SELECT id, name FROM suppliers WHERE name = ?", [d.newSupplier]);
    } else if (d.supplierId) {
      supplier = await one(conn, "SELECT id, name FROM suppliers WHERE id = ? FOR UPDATE", [d.supplierId]);
      if (!supplier) throw bad("That supplier no longer exists. Choose another.");
    }

    const name = [drug.name, drug.strength, drug.form].filter(Boolean).join(" ");
    const balance = Number(drug.stock_qty) + d.qty;
    // The drug shows the earliest expiry on the shelf. An empty shelf takes the new batch's date; older stock with no
    // date recorded stays "not recorded" until someone counts it, rather than borrowing the new batch's date.
    const expiry = Number(drug.stock_qty) <= 0 ? d.expiry : drug.expiry ? [drug.expiry, d.expiry].sort()[0] : null;
    await conn.query("UPDATE drugs SET stock_qty = ?, expiry = ? WHERE id = ?", [balance, expiry, drug.id]);
    const reason = `Delivery${supplier ? ` from ${supplier.name}` : ""}${d.batch ? `, batch ${d.batch}` : ""}, exp ${d.expiry}`;
    await conn.query("INSERT INTO stock_movements (id, drug_id, delta, balance, reason, ref, by_id, at) VALUES (?,?,?,?,?,?,?, NOW())", [randomUUID(), drug.id, d.qty, balance, reason.slice(0, 255), d.reference.slice(0, 40) || null, by.id]);
    await conn.query(
      "INSERT INTO stock_receipts (id, drug_id, drug_name, received_on, qty, batch, expiry, supplier_id, supplier_name, unit_cost, reference, received_by, received_by_name, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,NOW(3))",
      [d.id, drug.id, name, todayISO(), d.qty, d.batch, d.expiry, supplier?.id ?? null, supplier?.name ?? "", d.unitCost ?? null, d.reference, by.id, by.name]
    );
  });
  const [row] = await query(`${RECEIPTS} WHERE r.id = ?`, [d.id]);
  return { receipt: receiptOut(row), repeated };
}
