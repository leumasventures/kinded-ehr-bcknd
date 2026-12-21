import { Router } from "express";
import { authenticate, requireAdmin, requirePerm, requireAny, validate } from "./guards.js";
import * as c from "../controllers/clinicalnote.controller.js";
import { createNoteSchema, editNoteSchema, unlockSchema } from "../validators/clinicalnote.validator.js";

const r = Router();
r.use(authenticate());

// Doctors write consultation notes from an appointment, so "Doctors: create" counts as well as "Patients: create".
const mayWrite = requireAny(["Patients", "create"], ["Doctors", "create"]);

r.get("/", requirePerm("Patients", "view"), c.list);
r.get("/appointments", requireAny(["Patients", "view"], ["Appointments", "view"]), c.noted); // before /:id
r.post("/", mayWrite, validate(createNoteSchema), c.create);
r.put("/:id", mayWrite, validate(editNoteSchema), c.edit);
r.post("/:id/lock", mayWrite, c.lock);
r.post("/:id/unlock", requireAdmin, validate(unlockSchema), c.unlock);

export default r;
