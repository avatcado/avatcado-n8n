import type { IDataObject, IHttpRequestOptions } from 'n8n-workflow';
import { isId } from './request';

export class ResponseError extends Error {}

function requireShape(ok: unknown): asserts ok {
	if (!ok) throw new ResponseError('Unexpected response shape.');
}

export function asObject(value: unknown): IDataObject {
	requireShape(typeof value === 'object' && value !== null && !Array.isArray(value));
	return value as IDataObject;
}

function list(value: unknown): unknown[] {
	requireShape(Array.isArray(value));
	return value;
}
function text(value: unknown): string {
	requireShape(typeof value === 'string' && value.trim().length > 0);
	return value;
}
function flag(value: unknown): boolean {
	requireShape(typeof value === 'boolean');
	return value;
}
function count(value: unknown): number {
	requireShape(typeof value === 'number' && Number.isSafeInteger(value) && value >= 0);
	return value;
}
function timestamp(value: unknown): string {
	const string = text(value);
	requireShape(/^\d{4}-\d{2}-\d{2}T/.test(string) && Number.isFinite(Date.parse(string)));
	return string;
}
function id(value: unknown): string {
	requireShape(isId(value));
	return value;
}
function amount(value: unknown): number {
	requireShape(typeof value === 'number' && Number.isFinite(value));
	return value;
}

const safeCodes = new Set([
	'invalid_vat_format',
	'invalid_eori_format',
	'invalid_requester_vat_format',
	'invalid_request',
	'invalid_input',
	'unauthorized',
	'forbidden',
	'not_found',
	'tier_insufficient',
	'webhook_not_configured',
	'upstream_unavailable',
	'upstream_member_state_unavailable',
	'burst_limit_exceeded',
	'rate_limit_exceeded',
]);

function code(value: unknown) {
	return typeof value === 'string' && safeCodes.has(value) ? value : 'api_error';
}

function limits(raw: unknown) {
	const result: IDataObject = {};
	if (!raw) return result;
	const headers = Object.fromEntries(
		Object.entries(asObject(raw)).map(([key, value]) => [key.toLowerCase(), value]),
	);
	for (const [key, field] of Object.entries({
		'x-ratelimit-limit': 'limit',
		'x-ratelimit-remaining': 'remaining',
		'x-burst-limit': 'burstLimit',
		'x-burst-remaining': 'burstRemaining',
		'retry-after': 'retryAfter',
	})) {
		const value = headers[key];
		if (typeof value === 'string' && /^\d+$/.test(value) && Number.isSafeInteger(Number(value)))
			result[field] = Number(value);
	}
	const reset = headers['x-ratelimit-reset'];
	if (typeof reset === 'string' && Number.isFinite(Date.parse(reset))) result.reset = reset;
	return result;
}

function select(
	raw: IDataObject,
	schema: Record<string, (value: unknown) => unknown>,
): IDataObject {
	const fields: IDataObject = {};
	for (const [key, parse] of Object.entries(schema)) {
		if (Object.hasOwn(raw, key))
			fields[key] = raw[key] === null ? null : (parse(raw[key]) as IDataObject[string]);
	}
	return fields;
}
function metadata(raw: unknown, full = false, item = false): IDataObject {
	const v = asObject(raw);
	if (!item) text(v.request_id);
	if (full) {
		text(v.source);
		text(v.source_status);
		flag(v.cached);
		flag(v.stale);
	}
	return select(v, {
		request_id: text,
		mode: text,
		request_duration_ms: count,
		source: text,
		source_status: text,
		cached: flag,
		stale: flag,
		cached_at: timestamp,
		count,
		vat_number: text,
	});
}
// Mirror the API's canonical identifiers when matching a reply to its item.
function normalize(input: unknown, eori = false) {
	const compact = text(input)
		.toUpperCase()
		.replace(/[\s.-]/g, '');
	if (eori) return compact.replace(/^EL(?=\d)/, 'GR');
	return compact
		.replace(/(?:MWST|TVA|IVA|MVA)$/, '')
		.replace(/^(?:CHE|LI)(?=\d)/, 'CH')
		.replace(/^ABN(?=\d)/, 'AU');
}

function validation(value: unknown, eori = false): IDataObject {
	const v = asObject(value);
	const number = eori ? 'eori_number' : 'vat_number';
	const identifier = text(v[number]);
	requireShape(/^[A-Z]{2}[A-Z0-9]+$/.test(identifier));
	const prefix = identifier.slice(0, 2);
	// The Swiss register may identify a CH number as belonging to Liechtenstein.
	requireShape(v.country_code === prefix || (!eori && prefix === 'CH' && v.country_code === 'LI'));
	const data: IDataObject = {
		valid: flag(v.valid),
		[number]: identifier,
		country_code: text(v.country_code),
		requested_at: timestamp(v.requested_at),
		company: null,
	};
	if (v.company !== null) {
		const company = asObject(v.company);
		data.company = { name: text(company.name), ...select(company, { address: text }) };
	}
	if (!eori) Object.assign(data, select(v, { consultation_number: text }));
	return data;
}

const eu = new Set(
	'AT BE BG CY CZ DE DK EE ES FI FR HR HU IE IT LT LU LV MT NL PL PT RO SE SI SK XI'.split(' '),
);
function sourceFor(data: IDataObject) {
	const country = text(data.country_code);
	const eori = Object.hasOwn(data, 'eori_number');
	if (country === 'GB') return 'hmrc';
	if (eu.has(country) || country === (eori ? 'GR' : 'EL')) return eori ? 'ec_eos' : 'vies';
	if (!eori && ['CH', 'LI'].includes(country)) return 'bfs';
	if (!eori && country === 'NO') return 'brreg';
	if (!eori && country === 'AU') return 'abr';
	return null;
}

function decision(data: IDataObject, meta: IDataObject, mode = meta.mode) {
	const simulated = mode === 'test' || meta.source === 'test';
	const live = meta.source_status === 'live' && meta.cached === false && meta.cached_at == null;
	const cached = meta.source_status === 'cached' && meta.cached === true && meta.cached_at != null;
	const source = mode === 'test' ? 'test' : sourceFor(data);
	const reliable =
		source &&
		meta.source === source &&
		(mode === undefined || mode === 'test') &&
		meta.stale === false &&
		(live || cached);
	return { simulated, outcome: !reliable ? 'review' : data.valid ? 'valid' : 'invalid' };
}

function batch(raw: IDataObject, numbers?: unknown[], mode?: IDataObject[string]): IDataObject {
	const entries = list(raw.results);
	requireShape(entries.length && (!numbers || entries.length === numbers.length));
	const results = entries.map((value, index) => {
		const row = asObject(value);
		const success = Object.hasOwn(row, 'data');
		requireShape(success !== Object.hasOwn(row, 'error'));
		const meta = metadata(row.meta, Boolean(numbers) && success, true);
		if (success) {
			const data = validation(row.data);
			if (numbers) requireShape(data.vat_number === normalize(numbers[index]));
			return { data, meta, ...decision(data, meta, mode) };
		}
		const issue = asObject(row.error);
		const number = text(issue.vat_number ?? meta.vat_number);
		if (meta.vat_number !== undefined) requireShape(number === meta.vat_number);
		if (numbers) requireShape(normalize(number) === normalize(numbers[index]));
		return {
			error: {
				code: code(text(issue.code)),
				vat_number: number,
			},
			meta,
			outcome: 'error',
		};
	});
	const summary = asObject(raw.summary);
	const failed = results.filter((item) => item.error).length;
	requireShape(
		summary.total === results.length &&
			summary.failed === failed &&
			summary.succeeded === results.length - failed,
	);
	return {
		results,
		summary: { total: results.length, failed, succeeded: results.length - failed },
		...(!numbers ? { batch_id: id(raw.batch_id) } : {}),
	};
}

function rate(raw: unknown): IDataObject {
	const r = asObject(raw);
	return {
		country_code: text(r.country_code),
		country_name: text(r.country_name),
		currency: text(r.currency),
		standard_rate: amount(r.standard_rate),
		updated_at: timestamp(r.updated_at),
		other_rates: list(r.other_rates).map((item) => {
			const v = asObject(item);
			return { type: text(v.type), rate: amount(v.rate) };
		}),
	};
}
function host(url: unknown) {
	const value = text(url);
	requireShape(URL.canParse(value));
	const receiver = new URL(value);
	requireShape(receiver.protocol === 'https:');
	return receiver.host;
}
function delivery(raw: unknown): IDataObject {
	const row = asObject(raw);
	return {
		id: id(row.id),
		event_type: text(row.event_type),
		receiverHost: host(row.url),
		success: flag(row.success),
		attempt_number: count(row.attempt_number),
		response_status: row.response_status === null ? null : count(row.response_status),
		duration_ms: row.duration_ms === null ? null : count(row.duration_ms),
		created_at: timestamp(row.created_at),
	};
}

function success(action: string, value: unknown, meta: IDataObject, request: IHttpRequestOptions) {
	if (action === 'rate.getAll') {
		const data = list(value).map(rate);
		requireShape(meta.count === data.length);
		return { outcome: 'success', data };
	}
	const v = asObject(value);
	const fields = asObject(request.qs ?? request.body ?? {});
	switch (action) {
		case 'vat.validate':
		case 'eori.validate': {
			const eori = action === 'eori.validate';
			const key = eori ? 'eori_number' : 'vat_number';
			const data = validation(v, eori);
			requireShape(data[key] === normalize(fields[key], eori));
			return { ...decision(data, meta), data };
		}
		case 'vat.validateBatch': {
			const data = batch(v, list(fields.vat_numbers), meta.mode);
			return {
				outcome: asObject(data.summary).failed ? 'partial' : 'completed',
				simulated: meta.mode === 'test',
				data,
			};
		}
		case 'vat.submit': {
			requireShape(v.status === 'pending' && v.vat_number === normalize(fields.vat_number));
			return {
				outcome: 'accepted',
				data: { request_id: id(v.request_id), vat_number: text(v.vat_number), status: 'pending' },
			};
		}
		case 'vat.submitBatch': {
			const accepted = count(v.accepted);
			const inputs = list(fields.vat_numbers).map(text);
			requireShape(v.total === inputs.length);
			const rejected = list(v.rejected).map((row) => {
				const item = asObject(row);
				const index = inputs.indexOf(text(item.vat_number));
				requireShape(index >= 0);
				inputs.splice(index, 1);
				return {
					vat_number: text(item.vat_number),
					error: { code: code(text(asObject(item.error).code)) },
				};
			});
			requireShape(v.total === accepted + rejected.length && v.total > 0);
			requireShape(
				accepted
					? v.status === 'pending' && isId(v.batch_id)
					: v.status === 'completed' && v.batch_id === null,
			);
			return {
				outcome: !accepted ? 'rejected' : rejected.length ? 'partial' : 'accepted',
				data: { batch_id: v.batch_id, status: v.status, total: v.total, accepted, rejected },
			};
		}
		case 'rate.get':
			requireShape(v.country_code === request.url.split('/').at(-1));
			return { outcome: 'success', data: rate(v) };
		case 'webhook.get':
		case 'webhook.set':
			return {
				outcome: 'success',
				data: {
					receiverHost: host(v.url),
					enabled: flag(v.enabled),
					created_at: timestamp(v.created_at),
				},
			};
		case 'webhook.delete':
			requireShape(v.deleted === true);
			return { outcome: 'success', deleted: true, data: { deleted: true } };
		case 'delivery.get':
			requireShape(id(v.id).toLowerCase() === request.url.split('/').at(-1)?.toLowerCase());
			return { outcome: 'success', data: delivery(v) };
		case 'delivery.getAll': {
			const deliveries = list(v.deliveries).map(delivery);
			const more = flag(v.has_more);
			requireShape(!more || deliveries.length);
			return {
				outcome: 'success',
				data: { deliveries, has_more: more, nextCursor: more ? deliveries.at(-1)?.id : null },
			};
		}
		case 'webhook.test':
		case 'delivery.replay':
			return {
				outcome: flag(v.success) ? 'delivered' : 'delivery_failed',
				data: {
					success: v.success,
					status_code: v.status_code === null ? null : count(v.status_code),
					duration_ms: count(v.duration_ms),
				},
			};
		default:
			throw new ResponseError('Unsupported response.');
	}
}

export function decode(action: string, reply: unknown, request: IHttpRequestOptions): IDataObject {
	const raw = asObject(reply);
	const statusCode = count(raw.statusCode);
	requireShape(statusCode >= 100 && statusCode <= 599);
	const rateLimit = limits(raw.headers);
	if (statusCode < 200 || statusCode >= 300) {
		const error =
			typeof raw.body === 'object' && raw.body !== null ? asObject(raw.body).error : null;
		const safe = code(error && typeof error === 'object' ? asObject(error).code : null);
		let outcome = 'error';
		if (
			statusCode === 422 &&
			((action === 'vat.validate' && safe === 'invalid_vat_format') ||
				(action === 'eori.validate' && safe === 'invalid_eori_format'))
		)
			outcome = 'malformed';
		else if (statusCode === 429) outcome = 'rate_limited';
		else if (
			[502, 503, 504].includes(statusCode) &&
			['vat.validate', 'eori.validate', 'rate.get', 'rate.getAll'].includes(action)
		)
			outcome = 'unavailable';
		return { outcome, code: safe, statusCode, rateLimit };
	}
	requireShape(statusCode === (action.startsWith('vat.submit') ? 202 : 200));
	const body = asObject(raw.body);
	requireShape(!Object.hasOwn(body, 'error'));
	const meta = metadata(body.meta, ['vat.validate', 'eori.validate'].includes(action));
	return { ...success(action, body.data, meta, request), meta, statusCode, rateLimit };
}

export function eventData(value: unknown): IDataObject {
	const body = asObject(value);
	const created_at = timestamp(body.created_at);
	const data = asObject(body.data);
	const event = text(body.event);
	switch (event) {
		case 'test':
			return { event, created_at, eventKey: null, data: { message: text(data.message) } };
		case 'batch.completed':
			return { event, created_at, eventKey: 'batch:' + id(data.batch_id), data: batch(data) };
		case 'validation.completed':
		case 'validation.failed': {
			const meta = metadata(body.meta);
			const fields = { event, created_at, eventKey: 'validation:' + id(meta.request_id), meta };
			if (event === 'validation.failed') {
				requireShape(asObject(body.error).vat_number === data.vat_number);
				return {
					...fields,
					data: { vat_number: text(data.vat_number) },
					error: { code: code(text(asObject(body.error).code)) },
				};
			}
			return { ...fields, data: validation(data) };
		}
		default:
			throw new ResponseError('Unsupported event.');
	}
}
