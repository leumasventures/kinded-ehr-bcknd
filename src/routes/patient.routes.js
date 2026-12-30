import { Router } from "express";
import * as c from "../controllers/patient.controller.js";
import { authenticate } from "../middleware/auth.middleware.js";
import { requireAdmin, requirePerm } from "../middleware/permission.middleware.js";
import { validate } from "../middleware/validate.middleware.js";
import { patientBody } from "../validators/patient.validator.js";

const router = Router();
router.use(authenticate());

router.get("/", requirePerm("Patients", "view"), c.list);
router.get("/:id", requirePerm("Patients", "view"), c.get);
router.get("/:id/summary", requirePerm("Patients", "view"), c.summary);
router.post("/", requirePerm("Patients", "create"), validate(patientBody, "Check the patient's details."), c.create);
router.put("/:id", requirePerm("Patients", "edit"), validate(patientBody, "Check the patient's details."), c.update);
// Merging can't be undone, so only administrators may do it.
router.get("/:id/record-counts", requireAdmin, c.counts);
router.post("/:id/merge", requireAdmin, c.merge);
router.delete("/:id", requirePerm("Patients", "delete"), c.remove);

export default router;
