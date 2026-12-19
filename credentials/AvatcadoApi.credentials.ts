import type {
	IAuthenticateGeneric,
	ICredentialTestRequest,
	ICredentialType,
	Icon,
	INodeProperties,
} from 'n8n-workflow';

export class AvatcadoApi implements ICredentialType {
	name = 'avatcadoApi';
	displayName = 'Avatcado API';
	icon: Icon = { light: 'file:../icons/avatcado.svg', dark: 'file:../icons/avatcado.svg' };
	documentationUrl = 'https://docs.avatcado.com/authentication';
	supportedNodes = ['@avatcado/n8n-nodes-avatcado.avatcado'];
	restrictToSupportedNodes = true as const;
	properties: INodeProperties[] = [
		{
			displayName: 'API Key',
			name: 'apiKey',
			type: 'string',
			required: true,
			default: '',
			typeOptions: { password: true },
			description: 'Use a test key for synthetic results or a live key for registry lookups',
		},
	];
	authenticate: IAuthenticateGeneric = {
		type: 'generic',
		properties: { headers: { Authorization: '=Bearer {{$credentials.apiKey}}' } },
	};
	test: ICredentialTestRequest = {
		request: {
			baseURL: 'https://api.avatcado.com',
			url: '/v1/rates',
			method: 'GET',
			disableFollowRedirect: true,
			timeout: 10000,
		},
	};
}
