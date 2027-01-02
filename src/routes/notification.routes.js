import { Router } from "express";
import { authenticate } from "./guards.js";
import { alertsFor } from "../services/notification.service.js";
import { wrap } from "../utils/errors.js";

const router = Router();
router.use(authenticate());
router.get("/", wrap(async (req, res) => res.json({ alerts: await alertsFor(req.user) })));

export default router;
