import { Router } from "express";
import { authenticate, requirePerm, requireAny, validate } from "./guards.js";
import * as c from "../controllers/pharmacy.controller.js";
import * as s from "../controllers/supplier.controller.js";
import { receiptSchema, supplierSchema } from "../validators/supplier.validator.js";
import { cancelSchema, drugSchema, drugUpdateSchema, prescribeSchema, stockSchema } from "../validators/pharmacy.validator.js";

const r = Router();
r.use(authenticate());

// Drugs and stock: the Pharmacy module. Doctors also need to look drugs up when prescribing.
r.get("/drugs", requireAny(["Pharmacy", "view"], ["Doctors", "view"]), c.drugs);
r.post("/drugs", requirePerm("Pharmacy", "create"), validate(drugSchema), c.addDrug);
r.put("/drugs/:id", requirePerm("Pharmacy", "edit"), validate(drugUpdateSchema), c.editDrug);
r.patch("/drugs/:id", requirePerm("Pharmacy", "edit"), validate(drugUpdateSchema), c.editDrug);
r.post("/drugs/:id/stock", requirePerm("Pharmacy", "edit"), validate(stockSchema), c.stock);
r.get("/drugs/:id/movements", requirePerm("Pharmacy", "view"), c.movements);

// Prescriptions: doctors write them (the Doctors module), the pharmacy fills them (the Pharmacy module).
r.get("/prescriptions", requireAny(["Pharmacy", "view"], ["Doctors", "view"]), c.list);
r.get("/prescriptions/:id", requireAny(["Pharmacy", "view"], ["Doctors", "view"]), c.get);
r.post("/prescriptions", requirePerm("Doctors", "create"), validate(prescribeSchema), c.create);
r.post("/prescriptions/:id/dispense", requirePerm("Pharmacy", "edit"), c.dispenseOne);
// Dispensing at the counter (walk-in, or confirming a doctor's pending prescriptions with the quantity handed over), and the log.
r.post("/dispense", requirePerm("Pharmacy", "edit"), c.counterDispense);
r.get("/dispensed", requirePerm("Pharmacy", "view"), c.dispensed);
r.post("/prescriptions/:id/cancel", requireAny(["Pharmacy", "edit"], ["Doctors", "edit"]), validate(cancelSchema), c.cancel);


// Suppliers and deliveries. Delivery records have no edit or delete.
r.get("/suppliers", requirePerm("Pharmacy", "view"), s.suppliers);
r.post("/suppliers", requirePerm("Pharmacy", "create"), validate(supplierSchema), s.addSupplier);
r.put("/suppliers/:id", requirePerm("Pharmacy", "edit"), validate(supplierSchema), s.editSupplier);
r.delete("/suppliers/:id", requirePerm("Pharmacy", "delete"), s.removeSupplier);
r.get("/receipts", requirePerm("Pharmacy", "view"), s.receipts);
r.post("/receipts", requirePerm("Pharmacy", "edit"), validate(receiptSchema), s.receive);

export default r;