import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import gateway from '../scripts/consumer.cjs';

export const { operations, parameters } = gateway;

export const fixture = JSON.parse(
	readFileSync(new URL('./fixtures/contract-v1.json', import.meta.url)),
);
export const callbacks = fixture.cases.flatMap((item) => item.callbacks ?? []);
export const sdk = resolve(process.env.AVATCADO_TEST_PACKAGE || '.');
const require = createRequire(import.meta.url);
export const { Avatcado } = require(resolve(sdk, 'dist/nodes/Avatcado/Avatcado.node.js'));
export const { AvatcadoApi } = require(resolve(sdk, 'dist/credentials/AvatcadoApi.credentials.js'));
export const { AvatcadoWebhookApi } = require(
	resolve(sdk, 'dist/credentials/AvatcadoWebhookApi.credentials.js'),
);

export function context(settings, request, overrides = {}) {
	const options = Array.isArray(settings) ? settings : [settings];
	const node = {
		id: 'test',
		name: 'Avatcado',
		type: '@avatcado/n8n-nodes-avatcado.avatcado',
		typeVersion: 1,
		parameters: {},
		position: [0, 0],
	};
	return {
		getNode: () => node,
		getInputData: () => options.map(() => ({ json: {} })),
		getNodeParameter: (name, i, defaultValue) => {
			if (Object.hasOwn(options[i], name)) return options[i][name];
			if (defaultValue !== undefined) return defaultValue;
			throw new Error('Missing parameter');
		},
		continueOnFail: () => false,
		getExecutionCancelSignal: () => undefined,
		helpers: { httpRequestWithAuthentication: request },
		...overrides,
	};
}

export async function execute(ctx) {
	return (await new Avatcado().execute.call(ctx))[0];
}

export function verification(body, headers, secret = fixture.webhook_secret) {
	return context({ resource: 'event', operation: 'verify', binaryPropertyName: 'data' }, null, {
		getInputData: () => [{ json: { headers, body: { event: 'unsigned' } } }],
		getCredentials: async (name) =>
			name === 'avatcadoWebhookApi' ? { signingSecret: secret } : {},
		helpers: {
			getBinaryDataBuffer: async (index, field) => {
				if (index !== 0 || field !== 'data') throw new Error('Unexpected raw body field');
				return Buffer.from(body);
			},
		},
	});
}
