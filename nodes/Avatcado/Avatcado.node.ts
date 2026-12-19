import {
	NodeConnectionTypes,
	NodeOperationError,
	NodeApiError,
	type IExecuteFunctions,
	type INodeExecutionData,
	type INodeType,
	type INodeTypeDescription,
	type IDataObject,
} from 'n8n-workflow';
import { parameters } from './description';
import { buildRequest, InputError } from './request';
import { decode, ResponseError } from './response';
import { verify } from './webhook';

function message(status: unknown): string {
	switch (status) {
		case 400:
			return 'Check the request settings and account webhook configuration.';
		case 401:
			return 'Check the Avatcado API key.';
		case 403:
			return 'Check the account plan and key permissions.';
		case 404:
			return 'The requested Avatcado resource was not found.';
		case 422:
			return 'Avatcado could not accept this request.';
		default:
			return 'The operation did not complete as expected. Check its status before trying again.';
	}
}

export class Avatcado implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Avatcado',
		name: 'avatcado',
		icon: { light: 'file:../../icons/avatcado.svg', dark: 'file:../../icons/avatcado.svg' },
		group: ['transform'],
		version: 1,
		subtitle: '={{$parameter["operation"] + " " + $parameter["resource"]}}',
		description:
			'Validate VAT, GST and EORI registrations, look up VAT rates and manage signed webhooks',
		defaults: { name: 'Avatcado' },
		// Do not expose account-wide webhook changes as AI tools.
		usableAsTool: undefined,
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		credentials: [
			{
				name: 'avatcadoApi',
				required: true,
				displayOptions: { show: { resource: ['vat', 'eori', 'rate', 'webhook', 'delivery'] } },
			},
			{
				name: 'avatcadoWebhookApi',
				required: true,
				displayOptions: { show: { resource: ['event'] } },
			},
		],
		properties: [
			{
				displayName: 'Resource',
				name: 'resource',
				type: 'options',
				noDataExpression: true,
				default: 'vat',
				options: [
					{ name: 'EORI Number', value: 'eori' },
					{ name: 'VAT or GST Number', value: 'vat' },
					{ name: 'VAT Rate', value: 'rate' },
					{ name: 'Webhook', value: 'webhook' },
					{ name: 'Webhook Delivery', value: 'delivery' },
					{ name: 'Webhook Event', value: 'event' },
				],
			},
			...parameters,
		],
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const result: INodeExecutionData[] = [];
		const checkCancellation = (i: number) => {
			if (this.getExecutionCancelSignal()?.aborted) {
				throw new NodeOperationError(this.getNode(), 'Avatcado execution was cancelled.', {
					itemIndex: i,
				});
			}
		};
		for (let i = 0; i < items.length; i++) {
			checkCancellation(i);
			const resource = this.getNodeParameter('resource', i);
			const operation = this.getNodeParameter('operation', i);
			const action = String(resource) + '.' + String(operation);
			let output: IDataObject;
			try {
				if (action === 'event.verify') {
					output = await verify(this, i, items[i].json);
				} else {
					const request = buildRequest(this, i, action, items.length);
					const reply = await this.helpers.httpRequestWithAuthentication.call(
						this,
						'avatcadoApi',
						request,
					);
					output = decode(action, reply, request);
				}
			} catch (error) {
				checkCancellation(i);
				const problem =
					action === 'event.verify'
						? 'Webhook verification failed. Check the original bytes, headers, clock and signing secret.'
						: error instanceof InputError
							? error.message
							: error instanceof ResponseError
								? 'Avatcado returned an unexpected response. Check the operation before retrying.'
								: 'No confirmed response from Avatcado. Check the operation before retrying.';
				if (!this.continueOnFail()) {
					throw new NodeOperationError(this.getNode(), problem, { itemIndex: i });
				}
				output = { outcome: 'error', error: problem };
			}

			checkCancellation(i);
			if (output.outcome === 'error' && output.statusCode) {
				const problem = message(output.statusCode);
				if (!this.continueOnFail()) {
					throw new NodeApiError(
						this.getNode(),
						{ message: problem },
						{ message: problem, httpCode: String(output.statusCode), itemIndex: i },
					);
				}
				output.error = problem;
			}
			result.push({ json: output, pairedItem: { item: i } });
		}
		return [result];
	}
}
