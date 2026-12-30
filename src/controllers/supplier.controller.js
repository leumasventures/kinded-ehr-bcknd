import { wrap } from "../utils/errors.js";
import { audit } from "../services/audit.service.js";
import { createSupplier, deleteSupplier, listReceipts, listSuppliers, receiveStock, updateSupplier } from "../services/supplier.service.js";

const log = (req, action, summary) => audit(req, { action, module: "Pharmacy", summary });

export const suppliers = wrap(async (_req, res) => res.json({ suppliers: await listSuppliers() }));

export const addSupplier = wrap(async (req, res) => {
  const supplier = await createSupplier(req.body);
  await log(req, "Create", `Added supplier ${supplier.name}`);
  res.status(201).json({ supplier });
});

export const editSupplier = wrap(async (req, res) => {
  const supplier = await updateSupplier(req.params.id, req.body);
  await log(req, "Update", `Updated supplier ${supplier.name}`);
  res.json({ supplier });
});

export const removeSupplier = wrap(async (req, res) => {
  const supplier = await deleteSupplier(req.params.id);
  await log(req, "Delete", `Deleted supplier ${supplier.name}`);
  res.json({ ok: true });
});

export const receipts = wrap(async (_req, res) => res.json({ receipts: await listReceipts() }));

export const receive = wrap(async (req, res) => {
  const { receipt, repeated } = await receiveStock(req.body, req.user);
  if (!repeated) await log(req, "Update", `Received ${receipt.qty} of ${receipt.drug}${receipt.supplier ? ` from ${receipt.supplier}` : ""}`);
  res.status(repeated ? 200 : 201).json({ receipt, repeated });
});
