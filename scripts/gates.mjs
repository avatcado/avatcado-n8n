import assert from 'node:assert/strict';

export const packageName = '@avatcado/n8n-nodes-avatcado';
export const workflows = [
	'customs.json',
	'review-batch.json',
	'review-deliveries.json',
	'validate-vat.json',
	'verify-webhook.json',
];
const files = [
	'LICENSE',
	'README.md',
	'dist/credentials/AvatcadoApi.credentials.js',
	'dist/credentials/AvatcadoWebhookApi.credentials.js',
	'dist/icons/avatcado.svg',
	'dist/nodes/Avatcado/Avatcado.node.js',
	'dist/nodes/Avatcado/description.js',
	'dist/nodes/Avatcado/request.js',
	'dist/nodes/Avatcado/response.js',
	'dist/nodes/Avatcado/webhook.js',
	'package.json',
];

export function assertArchive(summary, manifest) {
	assert.equal(manifest.name, packageName);
	assert.deepEqual(manifest.dependencies ?? {}, {});
	assert.deepEqual(manifest.optionalDependencies ?? {}, {});
	assert.deepEqual(manifest.peerDependencies, { 'n8n-workflow': '*' });
	assert.equal(manifest.n8n.strict, true);
	assert.equal(manifest.publishConfig.provenance, true);
	assert.equal(manifest.license, 'MIT');
	assert.equal(summary.name, manifest.name);
	assert.equal(summary.version, manifest.version);
	assert.match(summary.version, /^\d+\.\d+\.\d+$/);
	assert.equal(summary.filename, 'avatcado-n8n-nodes-avatcado-' + summary.version + '.tgz');
	assert.deepEqual(summary.files.map(({ path }) => path).sort(), files, 'Unexpected npm files');
	assert.ok(summary.files.every(({ size }) => size > 0));
}

export function assertScan(scan, manifest) {
	assert.equal(scan.package, manifest.name);
	assert.equal(scan.version, manifest.version);
	assert.equal(scan.status, 'passed');
	assert.deepEqual(scan.warnings, []);
	assert.deepEqual(scan.findings, []);
	for (const check of scan.skippedChecks) assert.ok(['source', 'provenance'].includes(check));
}

export function assertRun(report, required) {
	const passed = [...report.matchAll(/^ok \d+ - (.+)$/gm)].map(([, name]) => name);
	assert.equal(new Set(passed).size, passed.length);
	assert.doesNotMatch(report, /^not ok /m);
	assert.ok(passed.length >= required.length);
	for (const name of required) assert.ok(passed.includes(name), 'Missing test ' + name);
	for (const key of ['tests', 'pass', 'fail', 'cancelled', 'skipped', 'todo']) {
		const expected = ['tests', 'pass'].includes(key) ? passed.length : 0;
		assert.ok(
			report.split(/\r?\n/).includes('# ' + key + ' ' + expected),
			'Invalid ' + key + ' count',
		);
	}
}

export function assertWorkflow(workflow) {
	assert.equal(workflow.active, false);
	assert.equal(workflow.pinData, undefined);
	assert.equal(workflow.staticData, undefined);
	assert.equal(workflow.settings.saveManualExecutions, false);
	assert.equal(workflow.settings.saveDataErrorExecution, 'none');
	assert.equal(workflow.settings.saveDataSuccessExecution, 'none');
	assert.ok(workflow.nodes.some((node) => node.type === packageName + '.avatcado'));
	for (const node of workflow.nodes) {
		assert.equal(node.credentials, undefined);
		assert.equal(Boolean(node.retryOnFail), false);
		if (node.type === 'n8n-nodes-base.webhook') {
			assert.equal(node.parameters.options.rawBody, true);
			assert.equal(node.parameters.httpMethod, 'POST');
			assert.equal(node.parameters.responseMode, 'responseNode');
		}
	}
	assert.doesNotMatch(
		JSON.stringify(workflow),
		/avat_(test|live)_|whsec_|signingSecret|apiKey|Authorization/i,
	);
}
