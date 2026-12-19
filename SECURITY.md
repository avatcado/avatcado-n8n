# Security

Report vulnerabilities privately through [GitHub security advisories](https://github.com/avatcado/avatcado-n8n/security/advisories/new). Include affected versions, impact and a minimal synthetic example. Please keep vulnerabilities out of public issues. Security fixes target the latest supported release line. Until the first release, identify the affected candidate revision.

## Protect your installation

A community node runs with the host's privileges. Install only reviewed packages. Protect n8n's encryption key, database and backups. Restrict editor access, credential sharing and execution retention. Keep credentials in the n8n credential store. Rotate any credentials that may have been exposed.

The API credential can access account operations available to its key. Separate workflows and n8n projects by trust level. Restrict who can change the only account receiver or trigger delivery replays. Use a fixed, trusted receiver URL. Avoid passing an inbound user's value to Webhook Set.

The node uses the n8n HTTP helper with redirects disabled. Workflow outputs can contain registration numbers, company details and job IDs. Execution history, reverse proxies, the editor and trigger nodes may retain input headers, raw binary data and receiver URLs. Avoid saving, logging, pinning or exporting these values. Redact logs, screenshots and workflow exports before sharing.

## Receive events safely

Use HTTPS and retain the original bytes and headers. Verify the timestamp and signature before taking action. Choose the signing credential through the trusted workflow configuration, independent of incoming headers or body fields. Accept only the verified payload and use its signed job key for durable deduplication within an account. A fresh event may still be a duplicate.

Keep the receiving host's clock synchronized. Configure request limits at the ingress and in n8n. The Verify action rejects binary payloads over 16 MiB after the host reads them. Use a stable queue or database transaction before acknowledging work. Reconcile uncertain submissions and delivery replays before retrying.
