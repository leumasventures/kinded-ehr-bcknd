import { wrap } from "../utils/errors.js";
import { audit } from "../services/audit.service.js";
import { listTriage, recordTriage, triagedAppointments } from "../services/triage.service.js";

const id = (v, max) => (v ? String(v).slice(0, max) : undefined);

export const list = wrap(async (req, res) => res.json({ readings: await listTriage({ appointmentId: id(req.query.appointmentId, 40), patientId: id(req.query.patientId, 20) }) }));

export const triaged = wrap(async (_req, res) => res.json({ appointmentIds: await triagedAppointments() }));

export const create = wrap(async (req, res) => {
  const reading = await recordTriage(req.body, req.user);
  // Who and when, never the values.
  await audit(req, { action: "Create", module: "Triage", summary: `Recorded triage vitals for patient ${reading.patientId}, appointment ${reading.appointmentId}` });
  res.status(201).json({ reading });
});
