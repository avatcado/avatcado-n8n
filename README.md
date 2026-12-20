# Avatcado for n8n

<img src="https://www.avatcado.com/logo-512.png" width="64" height="64" alt="" />

[![CI](https://github.com/avatcado/avatcado-n8n/actions/workflows/ci.yml/badge.svg)](https://github.com/avatcado/avatcado-n8n/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-MIT-3a754d)](LICENSE)
[![Host](https://img.shields.io/badge/tested%20host-n8n%202.50.16-e46255)](scripts/runtime/package.json)

Use [Avatcado](https://www.avatcado.com) to check a VAT, GST or EORI number, look up VAT rates, queue a batch or verify signed events in n8n. Route a registration failure, a malformed number and an unavailable registry to different steps in your workflow.

## Install from source on self-hosted n8n

Build `@avatcado/n8n-nodes-avatcado` from a reviewed checkout. This procedure uses a local archive and requires no npm release of the connector. It does not imply a verified n8n Cloud listing.

Use Node.js 24 and npm in a clean checkout. The host supplies `n8n-workflow`. There are no additional runtime dependencies.

```sh
npm ci --ignore-scripts --no-audit --no-fund &&
npm run typecheck && npm run lint && npm run build && npm test &&
npm run verify:package -- --out ./verified-package
```

The last command creates a new directory and prints the SHA-256 digest of the installed and tested archive. Stop if any check fails. Confirm the directory contains only that archive and its digest matches the printed value. On a disposable self-hosted instance, run the following as the n8n user from the directory containing `verified-package`.

```sh
mkdir -p "$HOME/.n8n/nodes"
npm install --prefix "$HOME/.n8n/nodes" --offline --ignore-scripts \
  --legacy-peer-deps --no-audit --no-fund "$PWD"/verified-package/*.tgz
```

Restart n8n and search for **Avatcado**. For a different user folder, install in that profile's `.n8n/nodes` directory. For queue deployments install the same archive on each worker. See [n8n's manual installation guide](https://docs.n8n.io/integrations/community-nodes/installation-and-management/manual-installation/). A community node runs with the host's privileges. Review code and verify the digest before installing.

## Try a VAT check

1. Get a test key from [API Keys](https://www.avatcado.com/dashboard/keys). In n8n, create an **Avatcado API** credential and paste the key into **API Key**. The credential test makes a read-only request to `GET /v1/rates`.
2. Import [validate-vat.json](workflows/validate-vat.json) using **Import from File**, then select that credential in **Validate registration**.
3. Execute the workflow. With a test key, `DE111111111` follows **Continue checkout**. Try `DE000000000` for a negative result and `DE999999999` for a simulated outage. Both follow **Review outcome** for different reasons. Check `$json.outcome` to decide how to handle each one.
4. To check a field from an earlier step, change **VAT or GST Number** to the expression `{{ $json.vatNumber }}`. Keep API keys in the credential store.

Test credentials return [synthetic results](https://docs.avatcado.com/test-mode). The sample's **Continue checkout** branch demonstrates routing and performs no checkout action. A live key can use quota, change your account or contact a configured receiver. Choose each credential deliberately. The local test suite requires no account.

## Operations

| Resource | Operations | What you get |
| --- | --- | --- |
| VAT or GST Number | Validate | A registration decision, company details when available and source metadata |
| VAT or GST Number | Validate Batch | Up to 50 entries in input order, including duplicates and individual errors |
| VAT or GST Number | Submit, Submit Batch | A queued request or up to 1,000 entries with accepted and rejected counts |
| EORI Number | Validate | A separate customs registration decision |
| VAT Rate | Get, Get Many | Standard and other rates for a two-letter country code or all supported countries |
| Webhook | Get, Set, Delete, Test | Manage the single account receiver or send a real test event |
| Webhook Delivery | Get, Get Many, Replay | Review delivery attempts or resend one to the current receiver |
| Webhook Event | Verify | Verify original bytes locally using a separate signing credential |

The node processes input items in order. It emits one linked item per input. Use **Split Out** on `data.results` for a validation batch, `data` for a country list or `data.deliveries` for a delivery page. For the next page, set **Cursor** to `data.nextCursor` while `data.has_more` is true. Keep the same status filter and page size.

**Webhook → Delete** removes the account's receiver and secret even with a test key. On confirmation, the item has `deleted: true` and `data.deleted: true`, including when no receiver was configured. Delivery history remains available.

### Branch on the result

Use **Switch** with `{{ $json.outcome }}`. A typical lookup includes `statusCode`, `data`, `meta` and `rateLimit`. Use optional fields only after checking the outcome.

Single lookups and successful validation batch entries expose `simulated`. Test answers have `simulated: true` even when the outcome is `valid`. Keep tests separate from customer decisions. For a step requiring a fresh positive answer, use an **If** node with `{{ $json.simulated === false && $json.outcome === 'valid' && $json.meta.source_status === 'live' }}`. Route everything else for review or correction. Apply the same check to each split batch entry.

| Outcome | Meaning and suggested route |
| --- | --- |
| `valid`, `invalid` | A positive or negative answer, including simulated answers. Company details can be missing. Check `simulated` and the source before acting. |
| `malformed` | Request corrected input for a VAT or EORI format error. |
| `review` | A stale, fallback, degraded or unfamiliar source, or inconsistent cache evidence, requires review. Inspect `meta.source_status` and `meta.stale`. |
| `unavailable` | A lookup failed upstream. Keep the registration undecided and defer the lookup. |
| `rate_limited` | Check `code` and `rateLimit.retryAfter` in seconds, when supplied. Separate burst pressure from an exhausted allowance. |
| `completed`, `partial` | Inspect each batch entry. A completed check can still return an invalid registration. |
| `accepted`, `partial`, `rejected` | For queued work, persist the request or batch ID and inspect `data.rejected` on batches. Await the signed completion event for accepted work. |
| `success` | A read or account change completed. |
| `delivered`, `delivery_failed` | Test and Replay can return HTTP 200 even if the receiver failed. Inspect `data.success`. |
| `error` | With **On Error** set to **Continue**, inspect the safe error summary and optional code. The default stops the workflow on these failures. |

Options include a 10,000 ms default request timeout, a private correlation ID, cache control and, for VAT, fallback and a requester VAT number. Omit optional flags for server defaults. A requester normally asks for a fresh consultation. Use a short opaque request ID without personal data. It has no idempotency guarantee.

The node sends requests to `https://api.avatcado.com` with redirects disabled. It has no automatic retry loop. Leave **Retry On Fail** off. The node refuses that setting for POST, PUT and DELETE to prevent duplicate work. After a timeout, cancellation or uncertain write, check the account and delivery history before rerunning a workflow. Earlier items may have completed.

The node checks returned identifiers against the request, allowing the API's normalized spelling. A mismatched registration, reordered validation batch or missing result stops that item. Check the original submission before retrying. Keep the affected items undecided.

## Receive signed callbacks

Avatcado has one webhook configuration per account. The connector uses the built-in n8n **Webhook** trigger and a separate **Verify** action. Importing or deactivating a workflow leaves the account configuration alone. Coordinate with anyone using the current receiver before changing it.

1. Import [verify-webhook.json](workflows/verify-webhook.json). Choose a unique path and leave **Raw Body** on. Keep the original headers and `data` binary field together. Re-encoding JSON changes the signed bytes.
2. In [Webhooks](https://www.avatcado.com/dashboard/webhooks), manage the account's HTTPS receiver. Use the workflow's production URL for ongoing deliveries. Keep delivery disabled during setup when appropriate. **Set** and **Delete** affect the entire account and require one input item. Omitting **Enabled** on **Set** enables deliveries.
3. Store the signing secret in an **Avatcado Webhook API** credential. Select it on **Verify signature**. Saving this credential checks the format locally. A signed test delivery confirms the match.
4. Before taking action on an event, add durable deduplication to the verified branch. Save the account and `eventKey` as a unique pair in the same transaction that queues the work. Acknowledge successful or already recorded deliveries. For a storage failure, return a failure response so the delivery can be retried.
5. Once ready, activate your receiver and test it from Avatcado. The sample acknowledges a verified event with 200 and rejects an invalid signature with 400. It performs no business action and has no persistent deduplication store.

Verification uses HMAC-SHA256 over the timestamp, a dot and the exact binary body. Keep the host clock synchronized. Both current and legacy signature headers are supported. Conflicting values, changed bytes, unsupported events and timestamps more than five minutes away fail verification. A fresh signature alone cannot prevent duplicates within that window.

Use only fields emitted by **Verify**. The signed request ID identifies `validation.completed` and `validation.failed` events. The signed batch ID identifies `batch.completed`. A `test` event has a null `eventKey` and should never trigger business work. The original delivery ID header is outside the signed body. See the [webhook protocol](https://docs.avatcado.com/webhooks).

## Example workflows

All [workflow files](workflows) start inactive without credentials or pinned data. Each example disables saving successful, failed and manual executions. Review your host's retention and logging settings before handling customer data.

| Import | Try this |
| --- | --- |
| [VAT checkout](workflows/validate-vat.json) | Route a positive answer separately from all other outcomes |
| [Customs](workflows/customs.json) | Use the country from a successful EORI lookup to fetch rates |
| [Batch review](workflows/review-batch.json) | Split a mixed batch into linked items and review failures and negative results |
| [Delivery history](workflows/review-deliveries.json) | Read the most recent successful delivery if the account has one |
| [Signed receiver](workflows/verify-webhook.json) | Verify a raw request and return a minimal response |

The node omits signing secrets, full receiver URLs, delivery headers, raw request and response bodies and upstream error messages from its results. Validation data and identifiers may still be sensitive. The Webhook trigger can expose the original request in the editor. Restrict editor access and avoid exporting real executions.

## Development

[Contributing](CONTRIBUTING.md) explains the installed package tests, local n8n workflow run and publication checks. The host tests exercise all 53 contract cases, four manual workflows and the signed receiver against a loopback server with synthetic credentials. Build tools, test fixtures and the loopback adapter are excluded from the package.

Maintained by [Remco de Jongh](https://www.avatcado.com) under the [MIT license](LICENSE). See [security reporting](SECURITY.md) and the [changelog](CHANGELOG.md).
