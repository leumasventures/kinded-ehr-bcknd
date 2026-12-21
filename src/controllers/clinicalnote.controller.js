import { wrap } from "../utils/errors.js";
import { audit } from "../services/audit.service.js";
import { createNote, editNote, listNotes, lockNote, notedAppointments, unlockNote } from "../services/clinicalnote.service.js";

// The audit log records who touched whose chart and when, never what the note says.
const who = (n) => `${n.category.toLowerCase()} of patient ${n.patientId}`;

export const list = wrap(async (req, res) => {
  const { patientId, appointmentId } = req.query;
  res.json({ notes: await listNotes({ patientId: patientId ? String(patientId).slice(0, 20) : undefined, appointmentId: appointmentId ? String(appointmentId).slice(0, 40) : undefined, limit: req.query.limit }) });
});

export const noted = wrap(async (_req, res) => res.json({ appointmentIds: await notedAppointments() }));

export const create = wrap(async (req, res) => {
  const note = await createNote(req.body, req.user);
  await audit(req, { action: "Create", module: "Clinical notes", summary: `${note.addendumTo ? "Added an addendum to a note for" : `Added ${note.category.toLowerCase()} for`} patient ${note.patientId}${note.appointmentId ? ` from appointment ${note.appointmentId}` : ""}${note.locked && !note.addendumTo ? "; locked when saved" : ""}` });
  res.status(201).json({ note });
});

export const edit = wrap(async (req, res) => {
  const note = await editNote(req.params.id, req.body, req.user);
  await audit(req, { action: "Update", module: "Clinical notes", summary: `Edited an open ${who(note)}`, detail: "Earlier version kept in the note's history" });
  res.json({ note });
});

export const lock = wrap(async (req, res) => {
  const note = await lockNote(req.params.id, req.user);
  await audit(req, { action: "Lock", module: "Clinical notes", summary: `Locked a ${who(note)}` });
  res.json({ note });
});

export const unlock = wrap(async (req, res) => {
  const note = await unlockNote(req.params.id, req.body.reason, req.user);
  await audit(req, { action: "Unlock", module: "Clinical notes", summary: `Unlocked a ${who(note)}`, detail: req.body.reason });
  res.json({ note });
});
