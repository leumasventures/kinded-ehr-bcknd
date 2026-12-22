import { Router } from "express";
import { authenticate, requireAny, requirePerm, validate } from "./guards.js";
import * as c from "../controllers/nursing.controller.js";
import * as care from "../controllers/nursingcare.controller.js";
import { noteSchema, vitalsSchema } from "../validators/nursing.validator.js";
import { administrationSchema, taskDoneSchema, taskSchema } from "../validators/nursingcare.validator.js";

const r = Router();
r.use(authenticate());

r.get("/vitals", requirePerm("Nursing", "view"), c.vitals); // ?patientId=
r.post("/vitals", requirePerm("Nursing", "create"), validate(vitalsSchema), c.record);
r.get("/board", requirePerm("Nursing", "view"), c.board);
r.get("/notes", requirePerm("Nursing", "view"), c.notes); // ?patientId=, or none for everyone on the wards
r.post("/notes", requirePerm("Nursing", "create"), validate(noteSchema), c.createNote);

// Medication round and the record of doses given. A doctor can also record a dose from the patient's chart.
r.get("/medround", requirePerm("Nursing", "view"), care.round); // ?date=&ward=
r.get("/administrations", requireAny(["Nursing", "view"], ["Patients", "view"], ["Doctors", "view"]), care.administrations); // ?patientId=
r.post("/administrations", requireAny(["Nursing", "edit"], ["Nursing", "create"], ["Doctors", "create"]), validate(administrationSchema), care.give);

// Shift tasks.
r.get("/tasks", requirePerm("Nursing", "view"), care.tasks);
r.post("/tasks", requirePerm("Nursing", "create"), validate(taskSchema), care.createTask);
r.post("/tasks/:id/done", requirePerm("Nursing", "edit"), validate(taskDoneSchema), care.taskDone);
r.delete("/tasks/:id", requirePerm("Nursing", "delete"), care.removeTask);

// There is no edit or delete for vitals, notes or doses given: correct a mistake by adding a new entry.
export default r;
