import { createHmac, timingSafeEqual } from 'node:crypto';
import type { IDataObject, IExecuteFunctions } from 'n8n-workflow';
import { asObject, eventData } from './response';

function matches(value: unknown): asserts value {
	if (!value) throw new Error('Rejected webhook.');
}

function signedFields(input: unknown) {
	const groups: Record<string, Record<string, string>> = { avatcado: {}, vatly: {} };
	for (const [name, value] of Object.entries(asObject(input))) {
		const match = /^x-(avatcado|vatly)-(timestamp|signature|event|delivery-id)$/i.exec(name);
		if (!match) continue;
		const group = groups[match[1].toLowerCase()];
		const field = match[2].toLowerCase();
		matches(!Object.hasOwn(group, field));
		const one = Array.isArray(value) && value.length === 1 ? value[0] : value;
		matches(typeof one === 'string' && /^[!-~]+$/.test(one) && !one.includes(','));
		group[field] = one;
	}
	const result: Record<string, string> = {};
	for (const group of Object.values(groups)) {
		matches(Boolean(group.timestamp) === Boolean(group.signature));
		for (const [field, value] of Object.entries(group)) {
			matches(!result[field] || result[field] === value);
			result[field] = value;
		}
	}
	return result;
}

// JSON.parse keeps only one value for repeated keys. Count the object members
// in the signed bytes and ensure the parser did not discard any of them.
function signedJson(text: string): unknown {
	let members = 0;
	let quoted = false;
	for (let i = 0; i < text.length; i++) {
		if (text[i] === '\\') i++;
		else if (text[i] === '"') quoted = !quoted;
		else if (!quoted && text[i] === ':') members++;
	}
	const result: unknown = JSON.parse(text, (_key, value: unknown) => {
		if (value && typeof value === 'object' && !Array.isArray(value))
			members -= Object.keys(value).length;
		return value;
	});
	matches(members === 0);
	return result;
}

export async function verify(
	ctx: IExecuteFunctions,
	index: number,
	input: IDataObject,
): Promise<IDataObject> {
	const fields = signedFields(input.headers);
	matches(
		/^[1-9]\d{0,11}$/.test(fields.timestamp) && /^sha256=[a-f0-9]{64}$/.test(fields.signature),
	);
	matches(Math.abs(Math.floor(Date.now() / 1000) - Number(fields.timestamp)) <= 300);
	const { signingSecret } = await ctx.getCredentials('avatcadoWebhookApi', index);
	matches(typeof signingSecret === 'string' && signingSecret.trim() !== '');
	const name = ctx.getNodeParameter('binaryPropertyName', index, 'data');
	matches(typeof name === 'string' && name !== '');
	const raw = await ctx.helpers.getBinaryDataBuffer(index, name);
	matches(raw.length <= 16 * 1024 * 1024);
	const digest = createHmac('sha256', signingSecret)
		.update(fields.timestamp + '.')
		.update(raw)
		.digest();
	matches(timingSafeEqual(digest, Buffer.from(fields.signature.slice(7), 'hex')));
	const text = raw.toString('utf8');
	matches(Buffer.from(text).equals(raw));
	const payload = eventData(signedJson(text));
	matches(!fields.event || fields.event === payload.event);
	return payload;
}
