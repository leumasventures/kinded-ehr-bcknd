-- Which money account receives each way of paying a bill.
CREATE TABLE IF NOT EXISTS billing_accounts (
  method      VARCHAR(20)  NOT NULL PRIMARY KEY,
  account_id  VARCHAR(20)  NOT NULL,
  CONSTRAINT fk_billacc_account FOREIGN KEY (account_id) REFERENCES money_accounts(id)
) ENGINE=InnoDB;

-- One row per patient payment that has been dealt with. The primary key stops a payment being counted twice.
-- txn_id is NULL when someone marked the payment as already entered in Accounts by hand.
CREATE TABLE IF NOT EXISTS payment_postings (
  payment_id  BIGINT       NOT NULL PRIMARY KEY,
  txn_id      VARCHAR(20)  NULL,
  marked_by   VARCHAR(120) NULL,
  created_at  DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_posting_txn (txn_id),
  CONSTRAINT fk_posting_payment FOREIGN KEY (payment_id) REFERENCES payments(id)
) ENGINE=InnoDB;
