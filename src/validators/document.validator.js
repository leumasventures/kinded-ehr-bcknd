import { z } from "zod";

const patientId = z.string().trim().min(1, "Choose a patient.").max(20);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date.");
const text = (max, what) => z.string().trim().max(max, `${what} is too long.`).default("");
const need = (max, what, message) => z.string({ message }).trim().min(1, message).max(max, `${what} is too long.`);
// Only the prescription numbers are sent. The server prints what is actually on the chart.
const rxIds = z.array(z.string().max(40)).max(40, "That is too many drugs for one document.").default([]);

const dayNumber = (d) => Date.parse(`${d}T00:00:00Z`) / 86400000;

export const documentSchema = z
  .discriminatedUnion(
    "type",
    [
      z.object({ type: z.literal("Sick note"), patientId, from: date, to: date, showDiagnosis: z.boolean().default(false), diagnosis: text(500, "The diagnosis"), remarks: text(2000, "The remarks") }),
      z.object({
        type: z.literal("Referral letter"), patientId, rxIds,
        recipient: text(160, "The recipient"), facility: text(160, "The facility"), specialty: text(120, "The specialty"),
        urgency: z.enum(["Routine", "Urgent", "Emergency"]).default("Routine"),
        reason: need(2000, "The reason", "Give the reason for referral."),
        summary: need(5000, "The clinical summary", "Write a short clinical summary."),
        investigations: text(3000, "The investigations"),
      }),
      z.object({ type: z.literal("Prescription"), patientId, rxIds, diagnosis: text(500, "The diagnosis"), remarks: text(2000, "The advice") }),
      z.object({
        type: z.literal("Discharge summary"), patientId, rxIds,
        admissionId: need(40, "The admission", "Choose the admission."),
        diagnosis: need(500, "The diagnosis", "Enter the diagnosis."),
        course: need(5000, "The hospital course", "Describe the hospital course and treatment."),
        followUp: text(500, "The follow-up"), followUpDate: z.union([date, z.literal("")]).default(""),
      }),
    ],
    { message: "Choose a type of document." }
  )
  .superRefine((v, ctx) => {
    const fail = (path, message) => ctx.addIssue({ code: "custom", path: [path], message });
    if (v.type === "Sick note") {
      if (v.to < v.from) fail("to", "The end date can't be before the start date.");
      else if (dayNumber(v.to) - dayNumber(v.from) + 1 > 90) fail("to", "A sick note can cover at most 90 days. Issue another note after review.");
      if (v.showDiagnosis && !v.diagnosis) fail("diagnosis", "Enter the diagnosis, or leave it off the note.");
    }
    if (v.type === "Referral letter" && !v.recipient && !v.facility) fail("recipient", "Say who or where the patient is being referred to.");
    if (v.type === "Prescription" && v.rxIds.length === 0) fail("rxIds", "Choose at least one active prescription.");
  });
