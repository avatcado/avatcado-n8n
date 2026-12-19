import type { IDataObject, IExecuteFunctions, IHttpRequestOptions } from 'n8n-workflow';

export class InputError extends Error {}

export function isId(value: unknown): value is string {
	return typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
}

function text(value: unknown, field: string): string {
	if (typeof value !== 'string' || !value.trim()) throw new InputError('Enter a ' + field + '.');
	return value.trim();
}

function entries(value: unknown, max: number): string[] {
	const values = Array.isArray(value) ? value : text(value, 'list of numbers').split(/[,\n]/);
	if (
		!values.length ||
		values.length > max ||
		values.some((v) => typeof v !== 'string' || !v.trim())
	) {
		throw new InputError('Enter between 1 and ' + max + ' non-empty numbers.');
	}
	return values.map((v) => v.trim());
}

function flag(fields: IDataObject, options: IDataObject, name: string) {
	const value = options[name];
	if (value === undefined || value === null) return;
	if (typeof value !== 'boolean') throw new InputError('Choose a boolean value for ' + name + '.');
	fields[name] = value;
}

export function buildRequest(
	ctx: IExecuteFunctions,
	index: number,
	action: string,
	count: number,
): IHttpRequestOptions {
	const param = (name: string) => ctx.getNodeParameter(name, index, '');
	const options = ctx.getNodeParameter('options', index, {}) as IDataObject;
	const headers: IDataObject = { Accept: 'application/json' };
	const fields: IDataObject = {};
	let path: string;
	let method: IHttpRequestOptions['method'] = 'GET';
	const timeout = options.timeout ?? 10000;
	if (typeof timeout !== 'number' || !Number.isInteger(timeout) || timeout < 1 || timeout > 300000)
		throw new InputError('Set a timeout between 1 and 300000 milliseconds.');
	const requestId = options.requestId;
	if (requestId !== undefined && requestId !== '') {
		if (typeof requestId !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(requestId))
			throw new InputError('Use a short request ID without spaces or control characters.');
		headers['X-Request-Id'] = requestId;
	}

	switch (action) {
		case 'vat.validate':
		case 'vat.validateBatch':
		case 'vat.submit':
		case 'vat.submitBatch': {
			const queued = action.startsWith('vat.submit');
			const batch = action.endsWith('Batch');
			method = queued || batch ? 'POST' : 'GET';
			path = '/v1/validate' + (queued ? '/async' : '') + (batch ? '/batch' : '');
			if (batch) fields.vat_numbers = entries(param('vatNumbers'), queued ? 1000 : 50);
			else fields.vat_number = text(param('vatNumber'), 'VAT or GST number');
			if (options.requesterVatNumber !== undefined && options.requesterVatNumber !== '')
				fields.requester_vat_number = text(options.requesterVatNumber, 'requester VAT number');
			flag(fields, options, 'cache');
			flag(fields, options, 'fallback');
			break;
		}
		case 'eori.validate':
			path = '/v1/eori/validate';
			fields.eori_number = text(param('eoriNumber'), 'customs registration number');
			flag(fields, options, 'cache');
			break;
		case 'rate.getAll':
			path = '/v1/rates';
			break;
		case 'rate.get': {
			const code = text(param('countryCode'), 'country code');
			if (!/^[a-zA-Z]{2}$/.test(code)) throw new InputError('Use a two-letter country code.');
			path = '/v1/rates/' + code.toUpperCase();
			break;
		}
		case 'webhook.get':
			path = '/v1/webhooks/config';
			break;
		case 'webhook.test':
			method = 'POST';
			path = '/v1/webhooks/test';
			break;
		case 'webhook.delete':
		case 'webhook.set': {
			if (count !== 1) throw new InputError('Change the account webhook with a single input item.');
			path = '/v1/webhooks/config';
			if (action === 'webhook.delete') {
				method = 'DELETE';
				break;
			}
			method = 'PUT';
			const receiver = text(param('url'), 'receiver URL');
			if (
				!/^https:\/\/[^/\\]/i.test(receiver) ||
				/[\s\\]/.test(receiver) ||
				!URL.canParse(receiver)
			)
				throw new InputError('Enter a valid HTTPS receiver URL.');
			const url = new URL(receiver);
			if (url.protocol !== 'https:' || url.username || url.password || url.hash) {
				throw new InputError('Use an HTTPS receiver URL without credentials or a fragment.');
			}
			fields.url = receiver;
			flag(fields, options, 'enabled');
			break;
		}
		case 'delivery.getAll': {
			path = '/v1/webhooks/deliveries';
			const limit = options.limit;
			if (limit !== undefined) {
				if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 50)
					throw new InputError('Select between 1 and 50 deliveries per page.');
				fields.limit = limit;
			}
			if (options.cursor !== undefined && options.cursor !== '') {
				if (!isId(options.cursor)) throw new InputError('Use a cursor from the previous page.');
				fields.cursor = options.cursor;
			}
			if (options.status !== undefined) {
				if (options.status !== 'failed' && options.status !== 'success')
					throw new InputError('Choose a delivery status.');
				fields.status = options.status;
			}
			break;
		}
		case 'delivery.get':
		case 'delivery.replay': {
			const id = param('deliveryId');
			if (!isId(id)) throw new InputError('Use a delivery ID from Avatcado.');
			const replay = action === 'delivery.replay';
			method = replay ? 'POST' : 'GET';
			path = '/v1/webhooks/deliveries/' + id + (replay ? '/replay' : '');
			break;
		}
		default:
			throw new InputError('Select a supported resource and operation.');
	}
	if (method !== 'GET' && ctx.getNode().retryOnFail)
		throw new InputError(
			'Turn off Retry On Fail before running this operation to avoid duplicate work.',
		);
	const request: IHttpRequestOptions = {
		method,
		url: 'https://api.avatcado.com' + path,
		headers,
		timeout,
		disableFollowRedirect: true,
		maxRedirects: 0,
		json: true,
		returnFullResponse: true,
		ignoreHttpStatusErrors: true,
		abortSignal: ctx.getExecutionCancelSignal(),
		maxResponseBodyBytes: 16 * 1024 * 1024,
	};
	if (Object.keys(fields).length) {
		if (method === 'GET') request.qs = fields;
		else {
			headers['Content-Type'] = 'application/json';
			request.body = fields;
		}
	}
	return request;
}
