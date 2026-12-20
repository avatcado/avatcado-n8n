import test from 'node:test';
import assert from 'node:assert/strict';
import {
	fixture,
	callbacks,
	operations,
	parameters,
	context,
	execute,
	verification,
} from './context.mjs';

test('approved contract covers every API operation and callback kind', () => {
	assert.equal(fixture.version, 1);
	assert.equal(fixture.cases.length, 53);
	assert.equal(new Set(fixture.cases.map((item) => item.id)).size, 53);
	assert.deepEqual(
		new Set(fixture.cases.map((item) => item.operation)),
		new Set(Object.keys(operations)),
	);
	assert.equal(callbacks.length, 5);
	assert.equal(new Set(callbacks.map((item) => JSON.parse(item.body).event)).size, 4);
});

for (const item of fixture.cases) {
	test('contract ' + item.id, async () => {
		const calls = [];
		const ctx = context(
			parameters(item),
			async (name, request) => {
				calls.push({ name, request });
				return {
					statusCode: item.response.status,
					headers: item.response.headers,
					body: structuredClone(item.response.body),
				};
			},
			{ continueOnFail: () => true },
		);
		const rows = await execute(ctx);
		assert.equal(calls.length, 1);
		const { name, request } = calls[0];
		assert.equal(name, 'avatcadoApi');
		const url = new URL(request.url, request.baseURL);
		for (const [k, v] of Object.entries(request.qs ?? {})) url.searchParams.append(k, String(v));
		assert.equal(url.href, 'https://api.avatcado.com' + item.request.path);
		assert.equal(request.method, item.request.method);
		assert.deepEqual(request.body, item.request.body);
		const headers = Object.fromEntries(
			Object.entries(request.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]),
		);
		for (const [key, value] of Object.entries(item.request.headers))
			assert.equal(headers[key], value);
		assert.equal(headers.accept, 'application/json');
		assert.equal(headers.authorization, undefined);
		assert.equal(request.disableFollowRedirect, true);
		assert.equal(request.returnFullResponse, true);
		assert.equal(request.ignoreHttpStatusErrors, true);
		assert.equal(rows.length, 1);
		assert.deepEqual(rows[0].pairedItem, { item: 0 });
		const output = rows[0].json;
		assert.equal(output.statusCode, item.response.status);
		const { data, meta, error } = item.response.body;
		if (item.operation === 'deleteWebhookConfig' && item.response.status === 200) {
			assert.equal(output.outcome, 'success');
			assert.equal(output.deleted, true);
			assert.equal(output.data.deleted, true);
		} else {
			assert.ok(!Object.hasOwn(output, 'deleted'));
		}
		if (error) {
			assert.equal(output.code, error.code);
			if (item.response.status === 503) assert.equal(output.outcome, 'unavailable');
			if (item.response.status === 429) assert.equal(output.outcome, 'rate_limited');
			if (item.response.status === 422) assert.equal(output.outcome, 'malformed');
			assert.equal(JSON.stringify(output).includes(error.message), false);
			assert.equal(JSON.stringify(output).includes(meta.request_id), false);
		} else {
			assert.deepEqual(output.meta, meta);
			if (['validateVatNumber', 'validateEoriNumber'].includes(item.operation)) {
				assert.deepEqual(output.data, data);
				assert.equal(
					output.outcome,
					meta.stale || meta.source_status === 'fallback'
						? 'review'
						: data.valid
							? 'valid'
							: 'invalid',
				);
			} else if (item.operation === 'batchValidateVatNumbers') {
				assert.deepEqual(output.data.summary, data.summary);
				assert.equal(output.data.results.length, data.results.length);
				for (let i = 0; i < data.results.length; i++) {
					const actual = output.data.results[i],
						expected = data.results[i];
					assert.deepEqual(actual.data, expected.data);
					assert.deepEqual(actual.meta, expected.meta);
					assert.equal(actual.error?.code, expected.error?.code);
					assert.equal(actual.error?.message, undefined);
				}
			} else if (item.operation === 'asyncBatchValidateVatNumbers') {
				assert.equal(output.data.batch_id, data.batch_id);
				assert.equal(output.data.accepted, data.accepted);
				assert.deepEqual(
					output.data.rejected.map((r) => r.error.code),
					data.rejected.map((r) => r.error.code),
				);
				assert.equal(
					output.outcome,
					data.accepted === 0 ? 'rejected' : data.rejected.length ? 'partial' : 'accepted',
				);
			} else if (['getWebhookConfig', 'putWebhookConfig'].includes(item.operation)) {
				assert.equal(output.data.enabled, data.enabled);
				assert.equal(output.data.receiverHost, 'webhooks.example.test');
			} else if (item.operation === 'getWebhookDelivery') {
				assert.equal(output.data.id, data.id);
				assert.equal(output.data.success, data.success);
			} else if (item.operation === 'listWebhookDeliveries') {
				assert.deepEqual(
					output.data.deliveries.map((row) => row.id),
					data.deliveries.map((row) => row.id),
				);
				assert.equal(output.data.has_more, data.has_more);
			} else assert.deepEqual(output.data, data);
		}
		const headersOut = item.response.headers;
		if (headersOut['retry-after'])
			assert.equal(output.rateLimit.retryAfter, Number(headersOut['retry-after']));
		if (headersOut['x-ratelimit-remaining'])
			assert.equal(output.rateLimit.remaining, Number(headersOut['x-ratelimit-remaining']));
		assert.doesNotMatch(
			JSON.stringify(output),
			/signing_secret|request_headers|request_payload|response_body|sha256=|synthetic-webhook-key/,
		);
	});
}

for (const callback of callbacks) {
	test('callback ' + callback.headers['x-avatcado-delivery-id'], async (t) => {
		const now = Number(callback.headers['x-avatcado-timestamp']) * 1000;
		t.mock.timers.enable({ apis: ['Date'], now });
		const ctx = verification(callback.body, callback.headers);
		const [row] = await execute(ctx);
		const event = JSON.parse(callback.body);
		assert.equal(row.json.event, event.event);
		assert.equal(row.json.created_at, event.created_at);
		assert.equal(
			row.json.eventKey,
			event.event === 'test'
				? null
				: event.event === 'batch.completed'
					? 'batch:' + event.data.batch_id
					: 'validation:' + event.meta.request_id,
		);
		assert.deepEqual(row.pairedItem, { item: 0 });
		assert.doesNotMatch(JSON.stringify(row), /sha256=|synthetic-webhook-key|x-avatcado|unsigned/);
		await assert.rejects(execute(verification(callback.body + ' ', callback.headers)));
		for (const delta of [-301, 301]) {
			t.mock.timers.setTime(now + delta * 1000);
			await assert.rejects(execute(ctx));
		}
	});
}
