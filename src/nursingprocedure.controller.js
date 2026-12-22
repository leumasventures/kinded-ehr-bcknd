import { wrap } from "../utils/errors.js";
import { audit } from "../services/audit.service.js";
import { catalog, listProcedures, recordProcedure, voidProcedure } from "../services/nursingprocedure.service.js";

export const items = wrap(async (req, res) => res.json({ items: await catalog({ q: req.query.q }) }));

export const list = wrap(async (req, res) =>
  res.json({ procedures: await listProcedures({ patientId: req.query.patientId ? String(req.query.patientId).slice(0, 20) : undefined, limit: req.query.limit }) })
);

export const create = wrap(async (req, res) => {
  const result = await recordProcedure(req.body, req.user);
  const p = result.procedure;
  await audit(req, { action: "Create", module: "Nursing", summary: `Recorded ${p.name} x${p.qty} for patient ${p.patientId}`, detail: result.unpriced ? "No price set: nothing was billed" : `Billed ${p.total}` });
  res.status(201).json(result);
});

export const voidIt = wrap(async (req, res) => {
  const procedure = await voidProcedure(req.params.id, req.body.reason, req.user);
  await audit(req, { action: "Void", module: "Nursing", summary: `Voided ${procedure.name} for patient ${procedure.patientId}` });
  res.json({ procedure });
});
