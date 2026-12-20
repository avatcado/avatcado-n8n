import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import {
	Avatcado,
	AvatcadoApi,
	AvatcadoWebhookApi,
	fixture,
	callbacks,
	operations,
	parameters,
	context,
	execute,
	verification,
} from './context.mjs';

const sample = (id) => fixture.cases.find((item) => item.id === id);
function reply(id) {
	const { status, headers, body } = structuredClone(sample(id).response);
	return { statusCode: status, headers, body };
}

test('all actions have visible menu entries and exactly one credential', () => {
	const { description } = new Avatcado();
	for (const [resource, operation] of [...Object.values(operations), ['event', 'verify']]) {
		const credential = description.credentials.filter((c) =>
			c.displayOptions.show.resource.includes(resource),
		);
		assert.equal(credential.length, 1);
		assert.equal(credential[0].name, resource === 'event' ? 'avatcadoWebhookApi' : 'avatcadoApi');
		const menu = description.properties.find(
			(p) => p.name === 'operation' && p.displayOptions.show.resource.includes(resource),
		);
		assert.ok(menu.options.some((option) => option.value === operation));
	}
	assert.equal(Boolean(description.usableAsTool), false);
	assert.ok(
		description.properties.every(
			(field) => !['apiKey', 'signingSecret', 'baseURL'].includes(field.name),
		),
	);
});

test('API authentication uses a masked credential and a read-only test', () => {
	const api = new AvatcadoApi();
	assert.equal(api.properties[0].typeOptions.password, true);
	assert.equal(
		api.authenticate.properties.headers.Authorization,
		'=Bearer {{$credentials.apiKey}}',
	);
	assert.equal(api.test.request.method, 'GET');
	assert.equal(
		new URL(api.test.request.url, api.test.request.baseURL).href,
		'https://api.avatcado.com/v1/rates',
	);
	assert.equal(api.test.request.disableFollowRedirect, true);
	assert.equal(api.restrictToSupportedNodes, true);
});

test('signing credentials are checked locally without sending the secret', async () => {
	const secret = new AvatcadoWebhookApi();
	assert.equal(secret.properties[0].typeOptions.password, true);
	assert.equal(secret.authenticate, undefined);
	assert.equal(secret.restrictToSupportedNodes, true);
	assert.equal(
		(await secret.test({ data: { signingSecret: 'whsec_' + '0'.repeat(32) } })).status,
		'OK',
	);
	for (const value of [undefined, '', 'avat_live_example', 'whsec_foo']) {
		const result = await secret.test({ data: { signingSecret: value } });
		assert.equal(result.status, 'Error');
		assert.doesNotMatch(result.message, /whsec_|avat_live/);
	}
});

test('invalid inputs never reach the HTTP helper', async () => {
	let calls = 0;
	const vat = parameters(sample('valid'));
	const config = parameters(sample('hooks-default'));
	const cases = [
		{ ...vat, vatNumber: '' },
		{ ...vat, options: { cache: 'false' } },
		{ ...vat, options: { requestId: 'private\n' } },
		{ ...vat, options: { timeout: -1 } },
		{ ...vat, options: { timeout: 301000 } },
		{ ...vat, operation: 'submitBatch', vatNumbers: ['DE1', ''] },
		{ ...vat, operation: 'validateBatch', vatNumbers: Array(51).fill('DE1') },
		{ ...vat, operation: 'submitBatch', vatNumbers: Array(1001).fill('DE1') },
		{ ...parameters(sample('rate')), countryCode: '../' },
		{ ...parameters(sample('delivery')), deliveryId: '../' },
		{ ...parameters(sample('deliveries')), options: { limit: 0 } },
		{ ...parameters(sample('deliveries')), options: { status: 'all' } },
		{ ...parameters(sample('deliveries')), options: { cursor: 'invalid' } },
		...[
			'http://127.0.0.1',
			'https://user:pass@example.com',
			'https://example.com/#fragment',
			'invalid',
		].map((url) => ({ ...config, url })),
	];
	for (const opts of cases) {
		await assert.rejects(
			execute(
				context(opts, async () => {
					calls++;
					return reply('valid');
				}),
			),
			/./,
		);
	}
	assert.equal(calls, 0);
});

test('optional flags preserve explicit false and absence and JSON arrays stay ordered', async () => {
	const requests = [];
	const input = {
		resource: 'vat',
		operation: 'validateBatch',
		vatNumbers: [...sample('batch-mixed').request.body.vat_numbers],
	};
	await execute(
		context([input, { ...input, options: { cache: false, fallback: true } }], async (_, req) => {
			requests.push(req);
			return reply('batch-mixed');
		}),
	);
	assert.deepEqual(requests[0].body, { vat_numbers: input.vatNumbers });
	assert.deepEqual(requests[1].body, {
		vat_numbers: input.vatNumbers,
		cache: false,
		fallback: true,
	});
});

test('workflow retries cannot repeat writes or replay deliveries', async () => {
	for (const item of fixture.cases.filter((c) => c.request.method !== 'GET')) {
		let calls = 0;
		const opts = parameters(item);
		const retry = context(
			opts,
			async () => {
				calls++;
			},
			{ getNode: () => ({ retryOnFail: true }) },
		);
		await assert.rejects(execute(retry), /Retry On Fail/);
		assert.equal(calls, 0);
		const broken = context(opts, async () => {
			calls++;
			throw new Error('private');
		});
		await assert.rejects(execute(broken), /No confirmed response/);
		assert.equal(calls, 1);
		const redirect = context(opts, async () => {
			calls++;
			return { statusCode: 307, headers: { location: 'https://other.invalid' }, body: '' };
		});
		await assert.rejects(execute(redirect));
		assert.equal(calls, 2);
	}
});

test('account-wide mutations reject multiple items before changing the receiver', async () => {
	for (const id of ['hooks-default', 'hooks-delete']) {
		let calls = 0;
		const input = parameters(sample(id));
		await assert.rejects(
			execute(
				context([input, input], async () => {
					calls++;
				}),
			),
			/single input/,
		);
		assert.equal(calls, 0);
	}
});

test('a failed or ambiguous webhook deletion never confirms success', async () => {
	const options = parameters(sample('hooks-delete'));
	const response = reply('hooks-delete');
	const { meta } = response.body;
	for (const result of [
		{ ...response, body: { deleted: true, data: {}, meta } },
		{ ...response, body: { data: { deleted: false }, meta } },
		{ ...response, body: { data: { deleted: 'true' }, meta } },
		{ ...response, body: { data: { deleted: true }, meta: {} } },
		{ ...response, body: { ...response.body, error: { code: 'invalid_request' } } },
		{ ...response, statusCode: 202 },
		{ ...response, statusCode: 403 },
	]) {
		const request = async () => result;
		await assert.rejects(execute(context(options, request)));
		const [row] = await execute(context(options, request, { continueOnFail: () => true }));
		assert.equal(row.json.outcome, 'error');
		assert.ok(!Object.hasOwn(row.json, 'deleted'));
		assert.ok(!Object.hasOwn(row.json, 'data'));
	}
});

test('errors contain neither raw transport messages nor customer data', async () => {
	const options = parameters(sample('valid'));
	for (const handler of [
		async () => {
			throw new Error('avat_test_secret DE111111111');
		},
		async () => ({
			statusCode: 401,
			body: { error: { message: 'private', code: 'avat_live_secret' } },
			headers: { authorization: 'Bearer private' },
		}),
		async () => ({
			statusCode: 200,
			body: { data: { valid: false }, meta: { request_id: 'private' } },
		}),
	]) {
		await assert.rejects(execute(context(options, handler)), (error) => {
			assert.doesNotMatch(
				error.message + JSON.stringify(error),
				/private|avat_test|DE111|avat_live/,
			);
			return true;
		});
		const [row] = await execute(context(options, handler, { continueOnFail: () => true }));
		assert.equal(row.json.outcome, 'error');
		assert.doesNotMatch(JSON.stringify(row), /private|avat_test|DE111|avat_live/);
	}
});

test('forward compatible fields are ignored and missing validity never becomes false', async () => {
	const options = parameters(sample('valid'));
	const future = reply('valid');
	future.body.data.signing_secret = 'private';
	future.body.meta.extra = 'private';
	assert.doesNotMatch(
		JSON.stringify(await execute(context(options, async () => future))),
		/private/,
	);
	for (const invalid of [null, undefined, 'true', 0, 'false']) {
		const broken = reply('valid');
		broken.body.data.valid = invalid;
		await assert.rejects(execute(context(options, async () => broken)), /unexpected response/);
	}
});

test('timeouts, cancellation and input pairing follow the host', async () => {
	const controller = new AbortController();
	const settings = { ...parameters(sample('valid')), options: { timeout: 3500 } };
	let calls = 0;
	const handler = async (_, request) => {
		assert.equal(request.timeout, 3500);
		assert.equal(request.abortSignal, controller.signal);
		calls++;
		return reply(calls === 1 ? 'valid' : 'invalid');
	};
	const ctx = context([settings, { ...settings, vatNumber: 'DE000000000' }], handler, {
		getExecutionCancelSignal: () => controller.signal,
	});
	const rows = await execute(ctx);
	assert.deepEqual(
		rows.map((row) => row.pairedItem.item),
		[0, 1],
	);
	assert.deepEqual(
		rows.map((row) => row.json.outcome),
		['valid', 'invalid'],
	);
	controller.abort();
	await assert.rejects(execute(ctx), /cancelled/);
	assert.equal(calls, 2);
});

test('matching legacy headers and exact binary bodies work without parsed JSON', async (t) => {
	const { headers, body } = callbacks[0];
	t.mock.timers.enable({ apis: ['Date'], now: Number(headers['x-avatcado-timestamp']) * 1000 });
	const legacy = Object.fromEntries(
		Object.entries(headers).filter(([key]) => key.startsWith('x-vatly-')),
	);
	const [row] = await execute(verification(body, legacy));
	assert.equal(row.json.event, 'test');
	for (const bad of [
		{ ...headers, 'x-vatly-event': 'invalid' },
		{ ...headers, 'X-Avatcado-Signature': headers['x-avatcado-signature'] },
		{ ...headers, 'x-vatly-timestamp': undefined },
		{ ...headers, 'x-avatcado-event': ['test', 'test'] },
		{ ...headers, 'x-avatcado-delivery-id': 'changed' },
		{ ...headers, 'x-avatcado-timestamp': '0001' },
	]) {
		await assert.rejects(execute(verification(body, bad)), /verification failed/);
	}
	await assert.rejects(execute(verification(body, headers, 'wrong')), /verification failed/);
	await assert.rejects(execute(verification(body, headers, '')), /verification failed/);
});

test('a valid signature alone cannot create a malformed job', async () => {
	const secret = fixture.webhook_secret;
	const stamp = String(Math.floor(Date.now() / 1000));
	for (const body of [
		'{}',
		'[]',
		'{"event":"test"}',
		'{"event":"validation.completed","meta":{}}',
		'{"event":"unrecognized","created_at":"2026-01-15T12:00:00Z","data":{}}',
	]) {
		const sig = createHmac('sha256', secret)
			.update(stamp + '.' + body)
			.digest('hex');
		await assert.rejects(
			execute(
				verification(body, {
					'x-avatcado-timestamp': stamp,
					'x-avatcado-signature': 'sha256=' + sig,
				}),
			),
			/verification failed/,
		);
	}
});

test('unknown or unavailable sources go to review, including fresh-looking data', async () => {
	const settings = parameters(sample('valid'));
	for (const status of ['degraded', 'unavailable', 'fallback', 'new_status']) {
		const response = reply('valid');
		response.body.meta.source_status = status;
		const [row] = await execute(context(settings, async () => response));
		assert.equal(row.json.outcome, 'review');
	}
});

test('reject invalid filter types and disguised receiver URLs before the request', async () => {
	let calls = 0;
	for (const input of [
		{ ...parameters(sample('deliveries')), options: { status: ['success'] } },
		{ ...parameters(sample('hooks-default')), url: 'https:example.org' },
		{ ...parameters(sample('hooks-default')), url: 'https://example.org/a\tb' },
	]) {
		await assert.rejects(
			execute(
				context(input, async () => {
					calls++;
					return reply('hooks-default');
				}),
			),
		);
	}
	assert.equal(calls, 0);
});

test('cancellation wins if a helper resolves as the host cancels a workflow', async () => {
	const controller = new AbortController();
	const settings = parameters(sample('valid'));
	const ctx = context(
		settings,
		async () => {
			controller.abort();
			return reply('valid');
		},
		{ getExecutionCancelSignal: () => controller.signal, continueOnFail: () => true },
	);
	await assert.rejects(execute(ctx), /cancelled/);
});

test('a response for another registration or resource cannot be linked to this item', async () => {
	for (const [id, unexpected] of [
		['valid', { vat_number: 'DE000000000' }],
		['eori-eu', { eori_number: 'NL000000000' }],
		['valid', { country_code: 'NL' }],
		['async', { vat_number: 'DE222222222' }],
		['rate', { country_code: 'GB' }],
		['delivery', { id: '00000000-0000-4000-8000-000000000002' }],
	]) {
		const response = reply(id);
		Object.assign(response.body.data, unexpected);
		const [row] = await execute(
			context(parameters(sample(id)), async () => response, { continueOnFail: () => true }),
		);
		assert.equal(row.json.outcome, 'error', id);
		assert.equal(row.json.data, undefined);
		assert.doesNotMatch(JSON.stringify(row), /DE000|NL000|DE222|00000000-/);
	}
});

test('registration matching respects VAT, GST and EORI aliases and labels test decisions', async () => {
	for (const [id, input, expected, country] of [
		['valid', 'de 111.111-111', 'DE111111111', 'DE'],
		['valid', 'CHE-123.456.788 MWST', 'CH123456788', 'CH'],
		['valid', 'LI123456788', 'CH123456788', 'LI'],
		['valid', 'NO 999.999.999 MVA', 'NO999999999', 'NO'],
		['gst', 'ABN 51 824 753 556', 'AU51824753556', 'AU'],
		['eori-eu', 'EL 094049864', 'GR094049864', 'GR'],
	]) {
		const eori = id === 'eori-eu';
		const settings = { ...parameters(sample(id)), [eori ? 'eoriNumber' : 'vatNumber']: input };
		const response = reply(id);
		response.body.data[eori ? 'eori_number' : 'vat_number'] = expected;
		response.body.data.country_code = country;
		const [row] = await execute(context(settings, async () => response));
		assert.equal(row.json.outcome, 'valid');
		assert.equal(row.json.simulated, true);
	}
});

test('ambiguous provenance never becomes a positive or negative decision', async () => {
	for (const id of ['valid', 'invalid', 'eori-eu']) {
		for (const changes of [
			{ cached: true },
			{ cached_at: '2026-01-15T12:00:00Z' },
			{ source_status: 'cached' },
			{ source_status: 'cached', cached: true },
			{ source: 'other' },
			{ source: 'hmrc' },
			{ mode: 'unknown' },
		]) {
			const response = reply(id);
			delete response.body.meta.mode;
			Object.assign(response.body.meta, { source: id === 'eori-eu' ? 'ec_eos' : 'vies' }, changes);
			const [row] = await execute(context(parameters(sample(id)), async () => response));
			assert.equal(row.json.outcome, 'review');
		}
		const current = reply(id);
		delete current.body.meta.mode;
		Object.assign(current.body.meta, {
			source: id === 'eori-eu' ? 'ec_eos' : 'vies',
			cached: true,
			source_status: 'cached',
			cached_at: '2026-01-15T12:00:00Z',
		});
		const [row] = await execute(context(parameters(sample(id)), async () => current));
		assert.equal(row.json.outcome, id === 'invalid' ? 'invalid' : 'valid');
		assert.equal(row.json.simulated, false);
	}
});

test('a batch must account for each input number in the correct position', async () => {
	for (const [id, change] of [
		[
			'batch-mixed',
			(data) => {
				data.results.pop();
				data.summary.total--;
				data.summary.succeeded--;
			},
		],
		[
			'batch-mixed',
			(data) => {
				[data.results[0], data.results[1]] = [data.results[1], data.results[0]];
			},
		],
		[
			'batch-mixed',
			(data) => {
				data.results[2].error.vat_number = 'DE111111111';
			},
		],
		[
			'batch-mixed',
			(data) => {
				data.results[0].error = false;
			},
		],
		[
			'async-batch',
			(data) => {
				data.total--;
				data.accepted--;
			},
		],
		[
			'async-batch',
			(data) => {
				data.rejected[0].vat_number = 'DE222';
			},
		],
		[
			'async-batch',
			(data) => {
				data.rejected.push(data.rejected[0]);
				data.accepted--;
			},
		],
	]) {
		const response = reply(id);
		change(response.body.data);
		await assert.rejects(
			execute(context(parameters(sample(id)), async () => response)),
			/unexpected response/,
		);
	}
	const [row] = await execute(
		context(parameters(sample('batch-mixed')), async () => reply('batch-mixed')),
	);
	assert.equal(row.json.simulated, true);
	assert.equal(row.json.data.results[0].simulated, true);
});

test('signed callback field collisions and conflicting failed numbers are rejected', async (t) => {
	const item = callbacks.find(
		(callback) => JSON.parse(callback.body).event === 'validation.failed',
	);
	const timestamp = item.headers['x-avatcado-timestamp'];
	t.mock.timers.enable({ apis: ['Date'], now: Number(timestamp) * 1000 });
	const wrongNumber = JSON.parse(item.body);
	wrongNumber.error.vat_number = 'DE111111111';
	for (const body of [
		item.body.replace('{', '{"ev\\u0065nt":"test",'),
		JSON.stringify(wrongNumber),
	]) {
		const signature = createHmac('sha256', fixture.webhook_secret)
			.update(timestamp + '.' + body)
			.digest('hex');
		await assert.rejects(
			execute(
				verification(body, {
					'x-avatcado-timestamp': timestamp,
					'x-avatcado-signature': 'sha256=' + signature,
				}),
			),
			/verification failed/,
		);
	}
});
