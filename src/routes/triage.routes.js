import { Router } from "express";
import { authenticate, requireAny, validate } from "./guards.js";
import * as c from "../controllers/triage.controller.js";
import { triageSchema } from "../validators/triage.validator.js";

const r = Router();
r.use(authenticate());

const mayRead = requireAny(["Nursing", "view"], ["Appointments", "view"], ["Patients", "view"], ["Doctors", "view"]);

r.get("/", mayRead, c.list); // ?appointmentId= or ?patientId=
r.get("/appointments", mayRead, c.triaged);
r.post("/", requireAny(["Nursing", "create"], ["Appointments", "edit"]), validate(triageSchema), c.create);

// There is no edit or delete: correct a mistake by recording another reading.
export default r;
