import { Router } from "express";
import { authenticate, requireAny, requirePerm, validate } from "./guards.js";
import * as c from "../controllers/document.controller.js";
import { documentSchema } from "../validators/document.validator.js";

const r = Router();
r.use(authenticate());

const mayRead = requireAny(["Patients", "view"], ["Doctors", "view"]);

r.get("/", mayRead, c.list); // ?patientId=
r.post("/", requirePerm("Doctors", "create"), validate(documentSchema), c.create); // the same people who may prescribe
r.post("/:id/viewed", mayRead, c.opened);

// There is no edit or delete: a correction is a new document.
export default r;
