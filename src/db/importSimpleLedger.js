// The Accounts screen first saved to a simple ledger (account_books, account_txns). The full ledger (money_accounts,
// transactions) replaced it, because payroll pays out of it. This copies anything entered in the simple one, once.
// The old tables are left as they were.
import { nextCounter } from "../services/ids.js";

const KINDS = ["Cash", "Bank", "POS / Mobile money"];

export async function importSimpleLedger(conn) {
  const warnings = [];
  await conn.query("CREATE TABLE IF NOT EXISTS ledger_import (old_id CHAR(36) PRIMARY KEY, new_id VARCHAR(20) NOT NULL)");
  const [books] = await conn.query("SELECT * FROM account_books WHERE id NOT IN (SELECT old_id FROM ledger_import)");
  const [txns] = await conn.query("SELECT t.*, u.name AS by_name FROM account_txns t LEFT JOIN users u ON u.id = t.created_by WHERE t.id NOT IN (SELECT old_id FROM ledger_import) ORDER BY t.created_at, t.id");
  if (!books.length && !txns.length) return warnings;

  const day = (v) => (v instanceof Date ? v.toISOString() : String(v)).slice(0, 10);
  await conn.query("START TRANSACTION");
  try {
    for (const b of books) {
      const [same] = await conn.query("SELECT id FROM money_accounts WHERE name = ?", [b.name]);
      const name = same.length ? `${b.name.slice(0, 100)} (imported ${b.id.slice(0, 4)})` : b.name;
      // The account must open no later than its first entry, or that entry would be left out of the balance.
      const [[first]] = await conn.query("SELECT MIN(txn_date) AS d FROM account_txns WHERE book_id = ?", [b.id]);
      const opened = [day(b.created_at), ...(first.d ? [day(first.d)] : [])].sort()[0];
      const id = `ACC-${String(await nextCounter(conn, "money_account", 0)).padStart(2, "0")}`;
      await conn.query("INSERT INTO money_accounts (id, name, kind, opening, opening_date, active) VALUES (?,?,?,?,?,?)", [id, name, KINDS.includes(b.kind) ? b.kind : "Cash", b.opening, opened, b.active ? 1 : 0]);
      await conn.query("INSERT INTO ledger_import (old_id, new_id) VALUES (?,?)", [b.id, id]);
    }
    let transfers = 0;
    for (const t of txns) {
      const [[account]] = await conn.query("SELECT new_id FROM ledger_import WHERE old_id = ?", [t.book_id]);
      const type = t.type === "Payroll" ? "Expense" : t.type;
      // The simple ledger never stored where a transfer went, so it can't be carried over as money moved.
      const lostDestination = type === "Transfer";
      if (lostDestination && t.status !== "Void") transfers++;
      const isVoid = t.status === "Void" || lostDestination;
      const id = `TXN-${await nextCounter(conn, "transaction", 1000)}`;
      await conn.query(
        "INSERT INTO transactions (id, txn_date, type, category, description, reference, amount, account_id, source, recorded_by, recorded_at, void_at, void_by, void_reason) VALUES (?,?,?,?,?,?,?,?, 'manual', ?,?,?,?,?)",
        [id, t.txn_date, type, t.category, t.memo ?? "", t.reference ?? "", t.amount, account.new_id, t.by_name ?? "Unknown", t.created_at, isVoid ? t.created_at : null, isVoid ? "System upgrade" : null,
          isVoid ? (t.status === "Void" ? "Voided before the ledger upgrade" : "Receiving account was never saved. Record this transfer again") : null]
      );
      await conn.query("INSERT INTO ledger_import (old_id, new_id) VALUES (?,?)", [t.id, id]);
    }
    await conn.query("COMMIT");
    if (transfers) warnings.push(`${transfers} transfer(s) had no receiving account saved. They are shown as void in Accounts: record them again.`);
  } catch (e) {
    await conn.query("ROLLBACK");
    throw e;
  }
  return warnings;
}
