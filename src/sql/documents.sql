-- Documents issued to patients (sick notes, referrals, prescriptions, discharge summaries).
-- A document is a record: never edited or deleted. A correction is a new document.
CREATE TABLE IF NOT EXISTS issued_documents (
  id CHAR(36) PRIMARY KEY,
  number VARCHAR(20) NOT NULL UNIQUE,
  type VARCHAR(30) NOT NULL,
  patient_id VARCHAR(20) NOT NULL,
  patient_name VARCHAR(160) NOT NULL,
  issued_at DATETIME(3) NOT NULL,
  issued_by VARCHAR(40) NOT NULL,
  issued_by_name VARCHAR(120) NOT NULL,
  issued_role VARCHAR(80) NOT NULL DEFAULT '',
  data LONGTEXT NOT NULL,
  INDEX idx_documents_patient (patient_id, issued_at)
);
