-- Triage: vitals a nurse takes at check-in, before the doctor sees the patient.
-- Readings are never edited or deleted. A wrong one is corrected by recording another; the newest is used.
CREATE TABLE IF NOT EXISTS triage (
  id CHAR(36) PRIMARY KEY,
  patient_id VARCHAR(20) NOT NULL,
  appointment_id VARCHAR(40) NOT NULL,
  recorded_at DATETIME(3) NOT NULL,
  recorded_by VARCHAR(40) NOT NULL,
  recorded_by_name VARCHAR(120) NOT NULL,
  recorded_by_role VARCHAR(80) NOT NULL DEFAULT '',
  temp_c DECIMAL(4,1) NULL,
  bp_sys SMALLINT NULL,
  bp_dia SMALLINT NULL,
  pulse SMALLINT NULL,
  resp_rate SMALLINT NULL,
  spo2 SMALLINT NULL,
  weight_kg DECIMAL(5,1) NULL,
  height_cm DECIMAL(5,1) NULL,
  notes VARCHAR(255) NULL,
  INDEX idx_triage_appt (appointment_id, recorded_at),
  INDEX idx_triage_patient (patient_id, recorded_at)
);
