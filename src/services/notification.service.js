// The alerts behind the bell. Worked out from the records each time, so there is nothing to mark as read: an alert goes
// when the thing it is about has been dealt with. Each person only hears about areas they are allowed to see.
import { query } from "../config/database.js";
import { getSettings } from "./settings.service.js";

const count = async (sql, params = []) => Number((await query(sql, params))[0].n);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

const UNREVIEWED = "FROM lab_orders o WHERE o.status = 'Resulted' AND o.reviewed_at IS NULL";
const CRITICAL = "EXISTS (SELECT 1 FROM lab_order_tests t WHERE t.order_id = o.id AND t.flag = 'Critical')";

// The same arithmetic as the invoice screen: lines, less discount, plus VAT, less what has been paid.
const OVERDUE = `SELECT COUNT(*) AS n FROM invoices i
  JOIN (SELECT invoice_id, SUM(ROUND(qty * unit_price, 2)) AS sub FROM invoice_items GROUP BY invoice_id) l ON l.invoice_id = i.id
  LEFT JOIN (SELECT invoice_id, SUM(amount) AS paid FROM payments GROUP BY invoice_id) p ON p.invoice_id = i.id
  WHERE i.due_date < ? AND COALESCE(p.paid, 0) < ROUND(GREATEST(l.sub - i.discount, 0) * (1 + i.vat_rate / 100), 2)`;

export async function alertsFor(user) {
  const { notify, lowStockThreshold } = await getSettings();
  const sees = (module) => !!user.permissions[module]?.view;
  const alerts = [];
  const add = (key, n, text, to, urgent = false) => n > 0 && alerts.push({ key, text, to, urgent });

  if (sees("Laboratory")) {
    // A critical result is a safety matter, so no switch turns this one off.
    const critical = await count(`SELECT COUNT(*) AS n ${UNREVIEWED} AND ${CRITICAL}`);
    add("critical", critical, `${plural(critical, "critical lab result")} not yet reviewed`, "/laboratory", true);
    if (notify.labResults) {
      const ready = await count(`SELECT COUNT(*) AS n ${UNREVIEWED} AND NOT ${CRITICAL}`);
      add("lab", ready, `${plural(ready, "lab result")} ready for review`, "/laboratory");
    }
  }
  if (notify.appointments && sees("Appointments")) {
    const booked = await count("SELECT COUNT(*) AS n FROM appointments WHERE status = 'Scheduled' AND created_at >= NOW() - INTERVAL 1 DAY");
    add("appointments", booked, `${plural(booked, "new appointment booking")} in the last 24 hours`, "/appointments");
  }
  if (notify.lowStock && sees("Pharmacy")) {
    const low = await count("SELECT COUNT(*) AS n FROM drugs WHERE active = 1 AND stock_qty <= IF(reorder_level > 0, reorder_level, ?)", [lowStockThreshold]);
    add("stock", low, `${plural(low, "drug")} low or out of stock`, "/pharmacy");
  }
  if (notify.overdueInvoices && sees("Billing")) {
    const overdue = await count(OVERDUE, [new Date().toISOString().slice(0, 10)]);
    add("overdue", overdue, plural(overdue, "overdue invoice"), "/billing");
  }
  return alerts;
}
