import { z } from "zod";

export const SHIFTS = ["Morning", "Afternoon", "Night", "On call", "Leave"];

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use the date format YYYY-MM-DD.");
const blankToNull = (v) => (typeof v === "string" && v.trim() === "" ? null : v);
const optNull = (max) => z.preprocess(blankToNull, z.string().trim().max(max).nullish());
const staffId = z.string().trim().min(1, "Choose a staff member.").max(40);
const shift = z.enum(SHIFTS, { message: "Choose a valid shift." });

export const createSchema = z.object({ staffId, date: day, shift, department: optNull(60), notes: optNull(255) });

// null clears department or notes; leaving a key out leaves it as it is.
export const updateSchema = z
  .object({ date: day.optional(), shift: shift.optional(), department: optNull(60), notes: optNull(255) })
  .refine((d) => Object.keys(d).length > 0, { message: "Nothing to update." });

// One call for the usual weekly job: a list of shifts for one or more people.
export const assignSchema = z.object({
  entries: z.array(createSchema).min(1, "Add at least one shift.").max(500, "That is too many shifts at once. Split it up."),
});
