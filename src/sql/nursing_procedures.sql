-- Nursing procedures (injection, dressing, cannulation...) taken from the price list and billed to the patient.
-- A wrong entry is voided (with a reason), never deleted, so the bill and the record always agree.
CREATE TABLE IF NOT EXISTS nursing_procedures (
  id CHAR(36) PRIMARY KEY,
  patient_id VARCHAR(20) NOT NULL,
  admission_id VARCHAR(20) NULL,
  price_item_id VARCHAR(40) NOT NULL,
  code VARCHAR(40) NULL,
  name VARCHAR(255) NOT NULL,
  qty INT NOT NULL DEFAULT 1,
  unit_price DECIMAL(12,2) NOT NULL DEFAULT 0,
  performed_at DATETIME NOT NULL,
  recorded_at DATETIME NOT NULL,
  by_id VARCHAR(40) NOT NULL,
  by_name VARCHAR(120) NOT NULL,
  note VARCHAR(255) NULL,
  invoice_id VARCHAR(40) NULL,
  charged DECIMAL(12,2) NOT NULL DEFAULT 0,
  voided TINYINT NOT NULL DEFAULT 0,
  void_reason VARCHAR(255) NULL,
  voided_by_name VARCHAR(120) NULL,
  voided_at DATETIME NULL,
  INDEX idx_np_patient (patient_id, performed_at),
  INDEX idx_np_recent (performed_at)
);
