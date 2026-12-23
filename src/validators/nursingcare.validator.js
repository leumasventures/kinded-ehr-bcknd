import { z } from "zod";

const isoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use the format YYYY-MM-DD");

export const taskSchema = z.object({
  text: z.string().trim().min(1, "Write the task.").max(255, "That task is too long."),
  patientId: z.string().trim().max(20).optional(),
});
export const taskDoneSchema = z.object({ done: z.boolean() });

export const OUTCOMES = ["Given", "Held", "Refused"];
export const administrationSchema = z
  .object({
    prescriptionId: z.string().trim().min(1, "Choose the prescription.").max(20),
    outcome: z.enum(OUTCOMES, { errorMap: () => ({ message: "Choose Given, Held or Refused." }) }),
    slot: z.string().trim().max(8).optional(), // "08:00", or "STAT" for a once-only dose; left out for an as-needed dose
    date: isoDay.optional(), // the day of the round the slot belongs to
    at: z.number().finite().optional(), // when it was actually given, in milliseconds
    note: z.string().trim().max(255).optional(),
  })
  .refine((v) => v.outcome === "Given" || !!v.note, { message: "Say why the dose was held or refused.", path: ["note"] });

export { isoDay };
