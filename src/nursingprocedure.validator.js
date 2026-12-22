import { z } from "zod";

export const procedureSchema = z.object({
  patientId: z.string().trim().min(1, "Choose the patient.").max(20),
  itemId: z.string().trim().min(1, "Choose the procedure.").max(40),
  qty: z.number().int("Quantity must be a whole number.").min(1, "Quantity must be at least 1.").max(50, "Quantity is too large.").default(1),
  at: z.number().finite().optional(), // when it was done, in milliseconds; defaults to now
  note: z.string().trim().max(255).optional(),
});

export const voidSchema = z.object({ reason: z.string().trim().min(1, "Say why this is being voided.").max(255) });
