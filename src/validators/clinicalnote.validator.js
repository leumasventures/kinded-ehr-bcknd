import { z } from "zod";

export const CATEGORIES = ["Progress note", "Consultation", "Procedure", "Nursing note", "Handover", "Lab result", "Other"];

const patientId = z.string().trim().min(1, "Choose a patient.").max(20);
const text = z.string().trim().min(1, "Write the note first.").max(20000, "That note is too long. Split it into two.");
const category = z.enum(CATEGORIES, { errorMap: () => ({ message: "Choose a note type." }) });

export const createNoteSchema = z.object({
  patientId,
  category: category.default("Progress note"),
  text,
  at: z.number().finite().optional(), // when it happened, in milliseconds
  appointmentId: z.string().trim().max(40).optional(),
  addendumTo: z.string().trim().max(36).optional(),
  locked: z.boolean().optional(),
  authorRole: z.string().trim().max(80).optional(),
});
export const editNoteSchema = z.object({ text, category });
export const unlockSchema = z.object({ reason: z.string().trim().min(3, "Say why the note is being unlocked.").max(255) });
