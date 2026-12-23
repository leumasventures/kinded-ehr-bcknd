import { z } from "zod";

const blank = (v) => (v === null || (typeof v === "string" && v.trim() === "") ? undefined : v);
const int = (min, max, what) => z.preprocess(blank, z.coerce.number({ message: `Enter ${what} as a number.` }).int(`${what} must be a whole number.`).min(min, `${what} looks too low.`).max(max, `${what} looks too high.`).optional());
const dec = (min, max, what) => z.preprocess(blank, z.coerce.number({ message: `Enter ${what} as a number.` }).min(min, `${what} looks too low.`).max(max, `${what} looks too high.`).transform((v) => Math.round(v * 10) / 10).optional());

// Same limits as the form. They only reject typing slips; whether a value is worrying is flagged on screen.
export const triageSchema = z
  .object({
    appointmentId: z.string().trim().min(1, "Choose an appointment.").max(40),
    temp: dec(30, 45, "The temperature"),
    systolic: int(40, 300, "The systolic pressure"),
    diastolic: int(20, 200, "The diastolic pressure"),
    pulse: int(20, 250, "The pulse"),
    resp: int(4, 80, "The respiratory rate"),
    spo2: int(50, 100, "The oxygen saturation"),
    weight: dec(0.3, 400, "The weight"),
    height: dec(30, 250, "The height"),
    note: z.preprocess(blank, z.string().trim().max(255).optional()),
  })
  .refine((v) => [v.temp, v.systolic, v.diastolic, v.pulse, v.resp, v.spo2, v.weight, v.height].some((x) => x !== undefined), { message: "Enter at least one reading." })
  .refine((v) => (v.systolic === undefined) === (v.diastolic === undefined), { message: "Enter both blood pressure numbers, or neither.", path: ["diastolic"] })
  .refine((v) => v.systolic === undefined || v.diastolic === undefined || v.systolic > v.diastolic, { message: "Diastolic pressure must be lower than systolic.", path: ["diastolic"] });
