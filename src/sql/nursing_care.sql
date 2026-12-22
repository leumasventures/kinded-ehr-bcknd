-- Nursing care: shift tasks and the record of every medication dose given, held or refused.
-- Administrations are append-only: a wrong entry is corrected by a note, never edited or deleted.
CREATE TABLE IF NOT EXISTS nursing_tasks (
  id CHAR(36) PRIMARY KEY,
  text VARCHAR(255) NOT NULL,
  patient_id VARCHAR(20) NULL,
  admission_id VARCHAR(20) NULL,
  created_by VARCHAR(40) NOT NULL,
  created_by_name VARCHAR(120) NOT NULL,
  created_at DATETIME NOT NULL,
  done TINYINT NOT NULL DEFAULT 0,
  done_by_name VARCHAR(120) NULL,
  done_at DATETIME NULL,
  INDEX idx_nt_open (done, created_at),
  INDEX idx_nt_patient (patient_id)
);

CREATE TABLE IF NOT EXISTS medication_administrations (
  id CHAR(36) PRIMARY KEY,
  prescription_id VARCHAR(20) NOT NULL,
  patient_id VARCHAR(20) NOT NULL,
  admission_id VARCHAR(20) NULL,
  slot VARCHAR(8) NULL,
  slot_date DATE NULL,
  outcome VARCHAR(10) NOT NULL,
  given_at DATETIME NOT NULL,
  recorded_at DATETIME NOT NULL,
  by_id VARCHAR(40) NOT NULL,
  by_name VARCHAR(120) NOT NULL,
  by_role VARCHAR(80) NOT NULL DEFAULT '',
  drug VARCHAR(200) NOT NULL,
  dose VARCHAR(80) NOT NULL,
  route VARCHAR(20) NOT NULL DEFAULT 'Oral',
  prescribed_by VARCHAR(120) NOT NULL DEFAULT '',
  note VARCHAR(255) NULL,
  UNIQUE KEY uq_adm_slot (prescription_id, slot, slot_date),
  INDEX idx_adm_patient (patient_id, given_at),
  INDEX idx_adm_rx (prescription_id, given_at)
);
