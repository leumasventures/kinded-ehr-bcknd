-- Clinical notes: consultation notes, progress notes and lab results posted to the chart.
-- A note is never deleted. Corrections to a locked note are addenda (rows whose addendum_to points at the original).
-- locked: NULL = locks itself 24 hours after it was written, 1 = locked by a person, 0 = unlocked by an administrator.
CREATE TABLE IF NOT EXISTS clinical_notes (
  id CHAR(36) PRIMARY KEY,
  patient_id VARCHAR(20) NOT NULL,
  category VARCHAR(30) NOT NULL,
  text MEDIUMTEXT NOT NULL,
  event_at DATETIME NOT NULL,
  recorded_at DATETIME NOT NULL,
  author_id VARCHAR(40) NOT NULL,
  author_name VARCHAR(120) NOT NULL,
  author_role VARCHAR(80) NOT NULL DEFAULT '',
  addendum_to CHAR(36) NULL,
  appointment_id VARCHAR(40) NULL,
  lab_order_id VARCHAR(20) NULL,
  locked TINYINT NULL,
  INDEX idx_cn_patient (patient_id, event_at),
  INDEX idx_cn_appt (appointment_id),
  INDEX idx_cn_parent (addendum_to),
  INDEX idx_cn_lab (lab_order_id)
);

-- Lock and unlock history, and the earlier text of a note each time an open note is edited.
CREATE TABLE IF NOT EXISTS clinical_note_events (
  id INT AUTO_INCREMENT PRIMARY KEY,
  note_id CHAR(36) NOT NULL,
  kind VARCHAR(10) NOT NULL,
  at DATETIME NOT NULL,
  by_name VARCHAR(120) NOT NULL,
  reason VARCHAR(255) NULL,
  prev_text MEDIUMTEXT NULL,
  prev_category VARCHAR(30) NULL,
  INDEX idx_cne_note (note_id, id)
);
