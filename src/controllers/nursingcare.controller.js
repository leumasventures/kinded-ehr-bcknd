import { bad, wrap } from "../utils/errors.js";
import { audit } from "../services/audit.service.js";
import { addTask, deleteTask, listAdministrations, listTasks, medRound, recordAdministration, setTaskDone } from "../services/nursingcare.service.js";

// Drug names, doses and notes are clinical, so the audit log records who dealt with which patient's medication and when,
// and the outcome, never the drug or the words.

const ISO = /^\d{4}-\d{2}-\d{2}$/;

// ?date=YYYY-MM-DD (the nurse's calendar day) and optionally ?ward=
export const round = wrap(async (req, res) => {
  const date = req.query.date ? String(req.query.date) : undefined;
  if (date && !ISO.test(date)) throw bad("Use the date format YYYY-MM-DD.");
  res.json({ doses: await medRound({ date, ward: req.query.ward ? String(req.query.ward).slice(0, 60) : undefined }) });
});

export const administrations = wrap(async (req, res) => {
  const patientId = String(req.query.patientId ?? "").slice(0, 20);
  if (!patientId) throw bad("Say which patient with ?patientId=.");
  res.json({ administrations: await listAdministrations({ patientId, limit: req.query.limit }) });
});

export const give = wrap(async (req, res) => {
  const administration = await recordAdministration(req.body, req.user);
  await audit(req, { action: "Update", module: "Medication round", summary: `Recorded a dose as ${administration.outcome.toLowerCase()} for patient ${administration.patientId}${administration.slot ? ` (${administration.slot} dose)` : ""}` });
  res.status(201).json({ administration });
});

export const tasks = wrap(async (_req, res) => res.json({ tasks: await listTasks() }));

export const createTask = wrap(async (req, res) => {
  const task = await addTask(req.body, req.user);
  await audit(req, { action: "Create", module: "Nursing", summary: `Added a nursing task${task.patientId ? ` for patient ${task.patientId}` : ""}` });
  res.status(201).json({ task });
});

export const taskDone = wrap(async (req, res) => {
  const task = await setTaskDone(req.params.id, req.body.done, req.user);
  await audit(req, { action: "Update", module: "Nursing", summary: `Marked a nursing task ${task.done ? "done" : "not done"}` });
  res.json({ task });
});

export const removeTask = wrap(async (req, res) => {
  const task = await deleteTask(req.params.id);
  await audit(req, { action: "Delete", module: "Nursing", summary: `Deleted a nursing task${task.patientId ? ` for patient ${task.patientId}` : ""}` });
  res.json({ ok: true });
});
