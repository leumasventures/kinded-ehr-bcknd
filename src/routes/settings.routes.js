import { Router } from "express";
import { authenticate, requirePerm, validate } from "./guards.js";
import * as c from "../controllers/settings.controller.js";
import { settingsBody } from "../validators/settings.validator.js";

const r = Router();

// The hospital's name and contact details head the sign-in screen and every printout, so they need no permission.
r.get("/public", c.publicProfile);

r.use(authenticate());

// The values the app works with (bill defaults, footer): every signed-in person reads them; only Settings can change them.
r.get("/current", c.get);

r.get("/", requirePerm("Settings", "view"), c.get);
r.put("/", requirePerm("Settings", "edit"), validate(settingsBody, "Check the settings."), c.update);
r.patch("/", requirePerm("Settings", "edit"), validate(settingsBody, "Check the settings."), c.update);

export default r;
