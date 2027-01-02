// Carries money taken in Billing into the Accounts ledger.
//
// A payment is posted inside the same transaction that records it, so the two can't drift apart. Posting never stops a
// cashier: if no account has been chosen for the payment method (or the chosen one can't take the entry), the payment is
// saved and waits in the "not yet in Accounts" list.
import { query, tx } from "../config/database.js";
import { bad } from "../utils/errors.js";
import { lockName, round2, todayISO } from "./ids.js";
import { insertTxn } from "./account.service.js";

const rows = async (conn, sql, params = []) => (await conn.query(sql, params))[0];
const direct = { query: async (sql, params) => [await query(sql, params)] };

const SELECT_PAYMENTS = `SELECT pm.id, pm.invoice_id, pm.pay_date, pm.amount, pm.method, pm.reference, pm.claim_id, pm.created_by, p.name AS patient
  FROM payments pm JOIN invoices i ON i.id = pm.invoice_id JOIN patients p ON p.id = i.patient_id`;

// Waiting = taken since posting began, and neither marked as entered by hand nor covered by a ledger entry that still stands.
const WAITING = `LEFT JOIN payment_postings pp ON pp.payment_id = pm.id
  LEFT JOIN transactions t ON t.id = pp.txn_id
  WHERE pm.id > COALESCE((SELECT value FROM counters WHERE name = 'billing_posting_from'), 0)
    AND (pp.payment_id IS NULL OR t.void_at IS NOT NULL)`;

async function chosenAccounts(conn) {
  const list = await rows(conn, "SELECT b.method, b.account_id, a.name, a.active, a.opening_date FROM billing_accounts b JOIN money_accounts a ON a.id = b.account_id");
  return new Map(list.map((r) => [r.method, r]));
}

/** Why a payment can't go into the ledger right now, or null when it can. */
function problemWith(payment, account) {
  if (!account) return `No account chosen for ${payment.method}`;
  if (!account.active) return `${account.name} is switched off`;
  if (payment.pay_date < account.opening_date) return `Dated before ${account.name} was opened`;
  if (payment.pay_date > todayISO()) return "Dated in the future";
  return null;
}

async function write(conn, payment, account, byName) {
  const claim = payment.claim_id || payment.method === "HMO / Insurance";
  const txnId = await insertTxn(conn, {
    type: "Income",
    category: claim ? "HMO / NHIA claims" : "Patient payments",
    description: `${payment.invoice_id} paid by ${payment.method}`,
    party: payment.patient,
    reference: payment.reference ?? payment.invoice_id,
    amount: Number(payment.amount),
    accountId: account.account_id,
    date: payment.pay_date,
    source: "billing",
  }, byName);
  await conn.query("INSERT INTO payment_postings (payment_id, txn_id) VALUES (?,?) ON DUPLICATE KEY UPDATE txn_id = VALUES(txn_id), marked_by = NULL", [payment.id, txnId]);
  return txnId;
}

/** Called by recordPayment, on its own connection. */
export async function postPayment(conn, paymentId) {
  await lockName(conn, "ledger");
  const [payment] = await rows(conn, `${SELECT_PAYMENTS} WHERE pm.id = ?`, [paymentId]);
  const account = (await chosenAccounts(conn)).get(payment.method);
  if (problemWith(payment, account)) return null;
  const [user] = await rows(conn, "SELECT name FROM users WHERE id = ?", [payment.created_by]);
  return write(conn, payment, account, user?.name ?? "Billing");
}

export async function postingStatus() {
  const accounts = await chosenAccounts(direct);
  const waiting = await query(`${SELECT_PAYMENTS} ${WAITING} ORDER BY pm.pay_date, pm.id LIMIT 500`);
  return {
    map: Object.fromEntries([...accounts].map(([method, a]) => [method, a.account_id])),
    waiting: waiting.map((p) => ({ paymentId: Number(p.id), invoice: p.invoice_id, patient: p.patient, date: p.pay_date, amount: Number(p.amount), method: p.method, reference: p.reference ?? "", problem: problemWith(p, accounts.get(p.method)) })),
  };
}

/** `map` is { method: accountId | "" }. An empty value means "don't post this method". */
export async function chooseAccounts(map) {
  await tx(async (conn) => {
    await lockName(conn, "ledger");
    for (const [method, accountId] of Object.entries(map)) {
      if (!accountId) {
        await conn.query("DELETE FROM billing_accounts WHERE method = ?", [method]);
        continue;
      }
      const [account] = await rows(conn, "SELECT name, active FROM money_accounts WHERE id = ?", [accountId]);
      if (!account) throw bad("That account doesn't exist.");
      if (!account.active) throw bad(`${account.name} is switched off. Choose another account.`);
      await conn.query("INSERT INTO billing_accounts (method, account_id) VALUES (?,?) ON DUPLICATE KEY UPDATE account_id = VALUES(account_id)", [method, accountId]);
    }
  });
  return postingStatus();
}

const stillWaiting = async (conn, ids) =>
  ids.length ? rows(conn, `${SELECT_PAYMENTS} ${WAITING} AND pm.id IN (${ids.map(() => "?").join(",")}) ORDER BY pm.id`, ids) : [];

/** Adds the listed waiting payments to the ledger. Ones already dealt with, or with a problem, are left alone. */
export async function postWaiting(paymentIds, by) {
  return tx(async (conn) => {
    await lockName(conn, "ledger");
    const accounts = await chosenAccounts(conn);
    let posted = 0;
    let total = 0;
    for (const p of await stillWaiting(conn, paymentIds)) {
      const account = accounts.get(p.method);
      if (problemWith(p, account)) continue;
      await write(conn, p, account, by.name);
      posted += 1;
      total = round2(total + Number(p.amount));
    }
    return { posted, total };
  });
}

/** For money someone had already typed into Accounts: take it off the list without adding it again. */
export async function markRecorded(paymentIds, by) {
  return tx(async (conn) => {
    await lockName(conn, "ledger");
    const list = await stillWaiting(conn, paymentIds);
    for (const p of list) await conn.query("INSERT INTO payment_postings (payment_id, txn_id, marked_by) VALUES (?, NULL, ?) ON DUPLICATE KEY UPDATE txn_id = NULL, marked_by = VALUES(marked_by)", [p.id, by.name]);
    return { marked: list.length, total: round2(list.reduce((s, p) => s + Number(p.amount), 0)) };
  });
}
