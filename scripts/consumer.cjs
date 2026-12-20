// Standalone package consumer for an isolated loopback gateway.
// Its working directory contains the npm-installed tarball and contract.json.
'use strict';
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { registerHooks } = require('node:module');
const { resolve } = require('node:path');
const authorization = 'Bearer avat_test_sdk_fixture';

function gatewayUrl(value) {
	assert.match(value, /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/);
	assert.ok(Number(value.split(':').at(-1)) <= 65535);
	return value;
}

const operations = {
	validateVatNumber: ['vat', 'validate'],
	validateEoriNumber: ['eori', 'validate'],
	listVatRates: ['rate', 'getAll'],
	getVatRateByCountry: ['rate', 'get'],
	batchValidateVatNumbers: ['vat', 'validateBatch'],
	asyncValidateVatNumber: ['vat', 'submit'],
	asyncBatchValidateVatNumbers: ['vat', 'submitBatch'],
	getWebhookConfig: ['webhook', 'get'],
	putWebhookConfig: ['webhook', 'set'],
	deleteWebhookConfig: ['webhook', 'delete'],
	testWebhook: ['webhook', 'test'],
	listWebhookDeliveries: ['delivery', 'getAll'],
	getWebhookDelivery: ['delivery', 'get'],
	replayWebhookDelivery: ['delivery', 'replay'],
};

function parameters(item) {
	const [resource, operation] = operations[item.operation];
	const { path, headers, body = {} } = item.request;
	const uri = new URL(path, 'https://api.avatcado.com');
	const fields = { ...body, ...Object.fromEntries(uri.searchParams) };
	const options = { requestId: headers['x-request-id'] };
	const result = { resource, operation, options };
	if ('vat_number' in fields) result.vatNumber = fields.vat_number;
	if ('eori_number' in fields) result.eoriNumber = fields.eori_number;
	if ('vat_numbers' in fields) result.vatNumbers = fields.vat_numbers.join('\n');
	if ('requester_vat_number' in fields) options.requesterVatNumber = fields.requester_vat_number;
	if ('url' in fields) result.url = fields.url;
	if ('enabled' in fields) options.enabled = fields.enabled;
	for (const key of ['cache', 'fallback']) {
		if (key in fields) options[key] = String(fields[key]) === 'true';
	}
	if ('limit' in fields) options.limit = Number(fields.limit);
	if ('cursor' in fields) options.cursor = fields.cursor;
	if ('status' in fields) options.status = fields.status;
	const parts = uri.pathname.split('/');
	if (resource === 'rate' && operation === 'get') result.countryCode = parts[3];
	if (resource === 'delivery' && operation !== 'getAll') result.deliveryId = parts[4];
	return result;
}

module.exports = { parameters, operations, gatewayUrl };

// Only these host types are needed for direct execution. The separate host
// test installs the same archive with the actual n8n workflow engine.
function loadNode() {
	const hook = registerHooks({
		resolve(specifier, context, next) {
			if (specifier === 'n8n-workflow')
				return { shortCircuit: true, url: 'fixture:workflow', format: 'commonjs' };
			return next(specifier, context);
		},
		load(url, context, next) {
			if (url === 'fixture:workflow')
				return {
					shortCircuit: true,
					format: 'commonjs',
					source:
						'exports.NodeConnectionTypes = { Main: "main" }; exports.NodeOperationError = class extends Error {}; exports.NodeApiError = class extends Error {};',
				};
			return next(url, context);
		},
	});
	try {
		const path = resolve('node_modules/@avatcado/n8n-nodes-avatcado/dist');
		const { AvatcadoApi } = require(resolve(path, 'credentials/AvatcadoApi.credentials.js'));
		assert.equal(
			new AvatcadoApi().authenticate.properties.headers.Authorization,
			'=Bearer {{$credentials.apiKey}}',
		);
		const { Avatcado } = require(resolve(path, 'nodes/Avatcado/Avatcado.node.js'));
		return new Avatcado();
	} finally {
		hook.deregister();
	}
}

async function execute(node, fields, context) {
	const [rows] = await node.execute.call({
		getNode: () => ({
			name: 'Avatcado',
			type: '@avatcado/n8n-nodes-avatcado.avatcado',
			typeVersion: 1,
		}),
		getExecutionCancelSignal: () => undefined,
		getInputData: () => [{ json: {} }],
		getNodeParameter: (name, _, fallback) => fields[name] ?? fallback,
		continueOnFail: () => true,
		...context,
	});
	assert.equal(rows.length, 1);
	assert.deepEqual(rows[0].pairedItem, { item: 0 });
	assert.doesNotMatch(
		JSON.stringify(rows[0]),
		/signing_secret|request_headers|request_payload|response_body|sha256=|synthetic-webhook-key|avat_test_sdk_fixture/,
	);
	return rows[0].json;
}

function inspect(value, expected) {
	if (Array.isArray(expected)) {
		assert.equal(value.length, expected.length);
		expected.forEach((v, i) => inspect(value[i], v));
	} else if (expected && typeof expected === 'object') {
		for (const [key, expectedField] of Object.entries(expected)) {
			if (
				['signing_secret', 'request_headers', 'request_payload', 'response_body'].includes(key) ||
				(key === 'message' && expected.code)
			) {
				assert.equal(value[key], undefined);
			} else if (key === 'error' && expected.event === 'validation.failed') {
				assert.deepEqual(value.error, { code: expectedField.code });
				assert.equal(value.data.vat_number, expectedField.vat_number);
			} else if (key === 'url') {
				assert.equal(value.url, undefined);
				assert.equal(value.receiverHost, new URL(expectedField).host);
			} else inspect(value[key], expectedField);
		}
	} else assert.equal(value, expected);
}

async function checkApi(node, origin, item) {
	let calls = 0;
	const fields = parameters(item);
	fields.options.timeout = 300000;
	const result = await execute(node, fields, {
		helpers: {
			async httpRequestWithAuthentication(name, request) {
				assert.equal(++calls, 1);
				assert.equal(name, 'avatcadoApi');
				assert.equal(request.disableFollowRedirect, true);
				assert.equal(request.maxRedirects, 0);
				const url = new URL(request.url);
				assert.equal(url.origin, 'https://api.avatcado.com');
				for (const [key, value] of Object.entries(request.qs ?? {}))
					url.searchParams.append(key, String(value));
				assert.equal(url.pathname + url.search, item.request.path);
				assert.equal(request.method, item.request.method);
				assert.deepEqual(request.body, item.request.body);
				const response = await fetch(origin + url.pathname + url.search, {
					method: request.method,
					headers: { ...request.headers, authorization },
					body: JSON.stringify(request.body),
					redirect: 'error',
					signal: AbortSignal.timeout(request.timeout),
				});
				return {
					statusCode: response.status,
					headers: Object.fromEntries(response.headers),
					body: await response.json(),
				};
			},
		},
	});
	assert.equal(calls, 1);
	const { status, body, headers } = item.response;
	assert.equal(result.statusCode, status);
	if (body.error) {
		assert.equal(result.code, body.error.code);
		assert.equal(result.data, undefined);
		if (status === 429) assert.equal(result.outcome, 'rate_limited');
		if (status === 422) assert.equal(result.outcome, 'malformed');
		if (status === 503) assert.equal(result.outcome, 'unavailable');
	} else {
		inspect(result, body);
		if (typeof body.data.valid === 'boolean') {
			const review = body.meta.stale || body.meta.source_status === 'fallback';
			assert.equal(result.outcome, review ? 'review' : body.data.valid ? 'valid' : 'invalid');
		}
	}
	for (const [key, header] of Object.entries({
		limit: 'x-ratelimit-limit',
		remaining: 'x-ratelimit-remaining',
		retryAfter: 'retry-after',
	})) {
		assert.equal(result.rateLimit[key], header in headers ? Number(headers[header]) : undefined);
	}
}

async function checkSignature(node, { body, headers }, secret) {
	const stamp = Number(headers['x-avatcado-timestamp']);
	const original = Date.now;
	async function verify(text, clock) {
		Date.now = () => clock * 1000;
		try {
			return await execute(
				node,
				{ resource: 'event', operation: 'verify', binaryPropertyName: 'data' },
				{
					getInputData: () => [{ json: { headers } }],
					getCredentials: async (name) =>
						name === 'avatcadoWebhookApi' ? { signingSecret: secret } : {},
					helpers: { getBinaryDataBuffer: async () => Buffer.from(text) },
				},
			);
		} finally {
			Date.now = original;
		}
	}
	inspect(await verify(body, stamp), JSON.parse(body));
	assert.equal((await verify(body + ' ', stamp)).outcome, 'error');
	assert.equal((await verify(body, stamp + 301)).outcome, 'error');
}

async function run() {
	const origin = gatewayUrl(process.env.AVATCADO_BASE_URL);
	const fixture = JSON.parse(readFileSync('contract.json', 'utf8'));
	assert.equal(fixture.version, 1);
	assert.equal(fixture.cases.length, 53);
	const node = loadNode();
	await Promise.all(fixture.cases.map((item) => checkApi(node, origin, item)));
	const response = await fetch(origin + '/__sdk/callbacks', {
		headers: { authorization },
		redirect: 'error',
		signal: AbortSignal.timeout(30000),
	});
	assert.equal(response.status, 200);
	const events = await response.json();
	assert.equal(events.length, 5);
	assert.deepEqual(
		events,
		fixture.cases.flatMap((item) => item.callbacks ?? []),
	);
	for (const event of events) await checkSignature(node, event, fixture.webhook_secret);
}

if (require.main === module)
	run().catch(() => {
		console.error('Installed Avatcado node failed the gateway checks.');
		process.exitCode = 1;
	});
