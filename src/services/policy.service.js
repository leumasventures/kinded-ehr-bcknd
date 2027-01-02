// The sign-in rules saved on the Settings page. Until someone saves them, the server's own configuration applies.
import { config } from "../config/environment.js";
import { query } from "../config/database.js";
import { DEFAULTS } from "./settings.service.js";

export async function securityPolicy() {
  const [row] = await query("SELECT setting_value FROM hospital_settings WHERE setting_key = 'app'");
  const saved = row ? (typeof row.setting_value === "string" ? JSON.parse(row.setting_value) : row.setting_value) : {};
  return {
    sessionTimeoutMins: Number(saved.sessionTimeoutMins) || DEFAULTS.sessionTimeoutMins,
    minPasswordLength: Number(saved.minPasswordLength) || config.minPasswordLength,
  };
}
