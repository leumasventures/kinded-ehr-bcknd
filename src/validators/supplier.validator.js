import { z } from "zod";

const text = (max, what) => z.string().trim().max(max, `${what} is too long.`).default("");
const blank = (v) => (v === null || (typeof v === "string" && v.trim() === "") ? undefined : v);

export const supplierSchema = z.object({
  name: z.string({ message: "Supplier name is required." }).trim().min(1, "Supplier name is required.").max(120),
  contact: text(120, "The contact person"),
  phone: text(40, "The phone number"),
  email: text(160, "The email"),
  address: text(255, "The address"),
});

export const receiptSchema = z.object({
  // Made by the browser, so pressing the button again after a lost reply can't add the stock twice.
  id: z.string().uuid("Close the form and try again."),
  drugId: z.string().trim().min(1, "Choose a drug.").max(36),
  qty: z.coerce.number({ message: "Enter a quantity above 0." }).int("Use a whole number.").min(1, "Enter a quantity above 0.").max(1_000_000),
  expiry: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose the batch's expiry date."),
  batch: text(60, "The batch number"),
  supplierId: text(36, "The supplier"),
  newSupplier: text(120, "The supplier's name"),
  unitCost: z.preprocess(blank, z.coerce.number({ message: "Enter the cost per unit as a number." }).min(0).max(10_000_000).optional()),
  reference: text(80, "The reference"),
});
