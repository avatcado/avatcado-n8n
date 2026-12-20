import type { ICredentialTestFunction, ICredentialType, Icon, INodeProperties } from 'n8n-workflow';

export class AvatcadoWebhookApi implements ICredentialType {
	name = 'avatcadoWebhookApi';
	displayName = 'Avatcado Webhook API';
	icon: Icon = { light: 'file:../icons/avatcado.svg', dark: 'file:../icons/avatcado.svg' };
	documentationUrl = 'https://docs.avatcado.com/webhooks';
	supportedNodes = ['@avatcado/n8n-nodes-avatcado.avatcado'];
	restrictToSupportedNodes = true as const;
	properties: INodeProperties[] = [
		{
			displayName: 'Signing Secret',
			name: 'signingSecret',
			type: 'string',
			required: true,
			default: '',
			typeOptions: { password: true },
			description:
				'Copy the signing secret from the webhook configuration in your Avatcado dashboard',
		},
	];
	test: ICredentialTestFunction = async (credential) => {
		const value = credential.data?.signingSecret;
		return typeof value === 'string' && /^whsec_[a-f0-9]{32}$/.test(value)
			? {
					status: 'OK',
					message: 'Format accepted. Verify a signed test event to confirm the secret.',
				}
			: {
					status: 'Error',
					message: 'Enter the webhook signing secret from the Avatcado dashboard.',
				};
	};
}
