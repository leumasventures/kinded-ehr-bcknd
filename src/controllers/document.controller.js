import { wrap } from "../utils/errors.js";
import { audit } from "../services/audit.service.js";
import { getDocument, issueDocument, listDocuments } from "../services/document.service.js";

// The audit log names the document and patient, never what the document says.
const record = (req, action, verb, d) => audit(req, { action, module: "Documents", summary: `${verb} ${d.type.toLowerCase()} ${d.number} for patient ${d.patientId}` });

export const list = wrap(async (req, res) => res.json({ documents: await listDocuments(String(req.query.patientId ?? "").slice(0, 20)) }));

export const create = wrap(async (req, res) => {
  const document = await issueDocument(req.body, req.user);
  await record(req, "Create", "Issued", document);
  res.status(201).json({ document });
});

export const opened = wrap(async (req, res) => {
  await record(req, "View", "Opened", await getDocument(String(req.params.id).slice(0, 36)));
  res.json({ ok: true });
});
