// Run the installed package in a fresh, disposable n8n database. Its only
// upstream is a loopback fixture server and all inbound routes bind locally.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { resolve, dirname } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { fixture, parameters, callbacks } from '../tests/context.mjs';
import { assertWorkflow } from './gates.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({
	options: { runtime: { type: 'string', default: '.build/runtime' }, package: { type: 'string' } },
});
const runtime = resolve(values.runtime);
assert.ok(values.package, 'Supply the installed candidate using --package <archive.tgz>');
const archive = resolve(values.package);
const n8n = resolve(runtime, 'node_modules/n8n/bin/n8n');
const guard = resolve(root, 'scripts/loopback.cjs');
const read = (path) => JSON.parse(readFileSync(path, 'utf8'));
const hostVersion = read(resolve(runtime, 'node_modules/n8n/package.json')).version;
assert.equal(hostVersion, read(resolve(root, 'scripts/runtime/package.json')).dependencies.n8n);
const nodeType = '@avatcado/n8n-nodes-avatcado.avatcado';
const credentials = [
	{
		id: 'AvatcadoExample1',
		name: 'Local example',
		type: 'avatcadoApi',
		data: { apiKey: 'avat_test_sdk_fixture' },
	},
	{
		id: 'AvatcadoExample2',
		name: 'Local receiver',
		type: 'avatcadoWebhookApi',
		data: { signingSecret: fixture.webhook_secret },
	},
];
const actual = new Map();
const unexpected = [];
let callbacksRead = false;
const server = createServer(async (req, res) => {
	try {
		assert.equal(req.headers.authorization, 'Bearer avat_test_sdk_fixture');
		const chunks = [];
		for await (const chunk of req) chunks.push(chunk);
		const raw = Buffer.concat(chunks).toString();
		const body = raw ? JSON.parse(raw) : undefined;
		if (req.url === '/__sdk/callbacks') {
			assert.equal(req.method, 'GET');
			assert.equal(actual.size, fixture.cases.length);
			assert.equal(callbacksRead, false);
			callbacksRead = true;
			res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(callbacks));
			return;
		}
		const requestId = req.headers['x-request-id'];
		const item = fixture.cases.find(({ request }) => {
			if (request.method !== req.method || request.path !== req.url) return false;
			if (requestId && request.headers['x-request-id'] !== requestId) return false;
			try {
				assert.deepEqual(body, request.body);
				return true;
			} catch {
				return false;
			}
		});
		assert.ok(item);
		if (requestId) actual.set(item.id, (actual.get(item.id) ?? 0) + 1);
		res
			.writeHead(item.response.status, item.response.headers)
			.end(JSON.stringify(item.response.body));
	} catch {
		unexpected.push(req.method);
		res.writeHead(400, { 'content-type': 'application/json' }).end('{}');
	}
});
async function listen(instance) {
	instance.listen(0, '127.0.0.1');
	await once(instance, 'listening');
	return instance.address().port;
}
async function sparePort() {
	const temp = createServer();
	const port = await listen(temp);
	await new Promise((resolve) => temp.close(resolve));
	return port;
}

function prepare(workflow, id) {
	assert.equal(workflow.active, false);
	workflow.id = id;
	for (const node of workflow.nodes.filter((node) => node.type === nodeType)) {
		const cred = credentials[node.parameters.resource === 'event' ? 1 : 0];
		node.credentials = { [cred.type]: { id: cred.id, name: cred.name } };
	}
	return workflow;
}
function contract() {
	const nodes = [
		{
			id: 'start',
			name: 'Start',
			type: 'n8n-nodes-base.manualTrigger',
			typeVersion: 1,
			position: [0, 0],
			parameters: {},
		},
	];
	const links = [];
	fixture.cases.forEach((item, index) => {
		const name = 'Case ' + item.id;
		nodes.push({
			id: 'step' + index,
			name,
			type: nodeType,
			typeVersion: 1,
			position: [300, index * 160],
			parameters: parameters(item),
			onError: 'continueRegularOutput',
		});
		links.push({ node: name, type: 'main', index: 0 });
	});
	return prepare(
		{
			name: 'Offline API coverage',
			active: false,
			nodes,
			connections: { Start: { main: [links] } },
			settings: { executionOrder: 'v1' },
		},
		'AvatcadoContract',
	);
}
function output(run, name) {
	const result = run.data.resultData.runData[name]?.[0];
	assert.equal(result?.executionStatus, 'success', 'Failed step ' + name);
	return result.data.main[0].map((row) => row.json);
}

async function verify(home, port) {
	const profile = resolve(home, '.n8n/nodes');
	const apiPort = await sparePort();
	const app = 'http://127.0.0.1:' + apiPort;
	mkdirSync(profile, { recursive: true });
	const env = {
		PATH: process.env.PATH,
		HOME: home,
		N8N_USER_FOLDER: home,
		N8N_DIAGNOSTICS_ENABLED: 'false',
		N8N_PERSONALIZATION_ENABLED: 'false',
		N8N_VERSION_NOTIFICATIONS_ENABLED: 'false',
		N8N_TEMPLATES_ENABLED: 'false',
		N8N_HIRING_BANNER_ENABLED: 'false',
		N8N_LOG_LEVEL: 'info',
		N8N_ENFORCE_SETTINGS_FILE_PERMISSIONS: 'true',
		N8N_COMMUNITY_PACKAGES_ALLOW_TOOL_USAGE: 'false',
		N8N_LISTEN_ADDRESS: '127.0.0.1',
		N8N_HOST: '127.0.0.1',
		N8N_PORT: String(apiPort),
		WEBHOOK_URL: app + '/',
		N8N_DISABLE_UI: 'true',
		N8N_BLOCK_ENV_ACCESS_IN_NODE: 'true',
		N8N_PUBLIC_API_DISABLED: 'true',
		N8N_RUNNERS_BROKER_PORT: String(await sparePort()),
		N8N_RUNNERS_BROKER_LISTEN_ADDRESS: '127.0.0.1',
		AVATCADO_BASE_URL: 'http://127.0.0.1:' + port,
	};
	execFileSync(
		'npm',
		[
			'install',
			'--prefix',
			profile,
			'--offline',
			'--ignore-scripts',
			'--legacy-peer-deps',
			'--no-fund',
			'--no-audit',
			archive,
		],
		{
			env: { ...env, NPM_CONFIG_CACHE: resolve(home, 'npm-cache') },
			stdio: 'pipe',
			timeout: 60000,
		},
	);
	writeFileSync(resolve(profile, 'contract.json'), JSON.stringify(fixture));
	const consumer = spawn(process.execPath, [resolve(root, 'scripts/consumer.cjs')], {
		cwd: profile,
		env,
		timeout: 60000,
		stdio: 'ignore',
	});
	assert.equal((await once(consumer, 'close'))[0], 0, 'Installed consumer failed');
	assert.ok(callbacksRead);
	assert.equal(unexpected.length, 0);
	for (const item of fixture.cases) assert.equal(actual.get(item.id), 1, item.id);
	actual.clear();
	console.log('Verified the isolated consumer against the local fixture server');
	const launch = (...args) =>
		spawn(process.execPath, ['--require', guard, n8n, ...args], {
			env,
			cwd: home,
			timeout: 120000,
		});
	async function cli(...args) {
		const cmd = launch(...args);
		let text = '';
		cmd.stdout.on('data', (d) => (text += String(d)));
		cmd.stderr.resume();
		const [status] = await once(cmd, 'close');
		if (status !== 0) throw new Error('Local n8n command failed at ' + args[0]);
		if (args[0] === 'execute') {
			const start = text.search(/^\{\s*"data"\s*:/m);
			assert.notEqual(start, -1, 'Missing n8n result');
			const run = JSON.parse(text.slice(start).trim());
			assert.equal(run.finished, true);
			assert.equal(run.status, 'success');
			return run;
		}
	}
	const workflows = readdirSync(resolve(root, 'workflows'))
		.filter((name) => name.endsWith('.json'))
		.sort()
		.map((file, index) => {
			const workflow = read(resolve(root, 'workflows', file));
			assertWorkflow(workflow);
			return { file, workflow: prepare(workflow, 'AvatcadoFlow' + String(index).padStart(4, '0')) };
		});
	assert.equal(workflows.length, 5);
	const cases = contract();
	writeFileSync(resolve(home, 'credentials.json'), JSON.stringify(credentials), { mode: 0o600 });
	writeFileSync(
		resolve(home, 'workflows.json'),
		JSON.stringify([cases, ...workflows.map((entry) => entry.workflow)]),
	);
	await cli('import:credentials', '--input=credentials.json');
	await cli('import:workflow', '--input=workflows.json');
	const run = await cli('execute', '--id=' + cases.id, '--rawOutput');
	assert.equal(unexpected.length, 0, 'Unexpected request from the installed node');
	for (const item of fixture.cases) {
		const [row] = output(run, 'Case ' + item.id);
		assert.equal(row.statusCode, item.response.status, item.id);
		assert.equal(actual.get(item.id), 1, item.id);
		if (item.response.body.error) assert.equal(row.code, item.response.body.error.code);
		if (typeof item.response.body.data?.valid === 'boolean' || item.response.body.data?.results) {
			assert.equal(row.simulated, item.response.body.meta.mode === 'test', item.id);
		}
		assert.doesNotMatch(
			JSON.stringify(row),
			/signing_secret|request_headers|request_payload|synthetic-webhook-key|avat_test_sdk_fixture/,
		);
	}
	console.log('Verified 53 API calls with installed credentials in n8n ' + hostVersion);
	for (const { file, workflow } of workflows) {
		if (file === 'verify-webhook.json') continue;
		const result = await cli('execute', '--id=' + workflow.id, '--rawOutput');
		switch (file) {
			case 'validate-vat.json':
				assert.equal(output(result, 'Continue checkout')[0].outcome, 'valid');
				break;
			case 'customs.json':
				assert.equal(output(result, 'Get country rates')[0].data.country_code, 'NL');
				break;
			case 'review-deliveries.json':
				assert.equal(output(result, 'Read delivery summary')[0].data.success, true);
				break;
			case 'review-batch.json':
				assert.equal(output(result, 'Continue').length, 2);
				assert.equal(output(result, 'Inspect result').length, 2);
				break;
			default:
				throw new Error('Unverified workflow');
		}
		console.log('Verified ' + file);
	}
	assert.equal(unexpected.length, 0);
	const hook = workflows.find((entry) => entry.file === 'verify-webhook.json').workflow;
	// This CLI command registers a route only in this temporary SQLite profile.
	// No remote account or service is connected to the workflow.
	await cli('publish:workflow', '--id=' + hook.id);
	const processHandle = launch('start');
	processHandle.stdout.resume();
	processHandle.stderr.resume();
	const closed = once(processHandle, 'close');
	try {
		let ready = false;
		for (let i = 0; i < 120 && !ready; i++) {
			if (processHandle.exitCode !== null) break;
			await pause(250);
			try {
				ready = (
					await fetch(app + '/healthz/readiness', {
						redirect: 'error',
						signal: AbortSignal.timeout(1000),
					})
				).ok;
			} catch {
				ready = false;
			}
		}
		assert.ok(ready, 'Local n8n listener did not become ready');
		// The database can be ready before webhook routes have been registered.
		// Test the route with an unsigned body and retry only a missing route.
		let activated = false;
		for (let i = 0; i < 80 && !activated; i++) {
			const probe = await fetch(app + '/webhook/avatcado-events', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: '{}',
				redirect: 'error',
				signal: AbortSignal.timeout(10000),
			});
			if (probe.status === 404) {
				await probe.body?.cancel();
				await pause(250);
				continue;
			}
			assert.equal(probe.status, 400, 'Unsigned input reached the verified branch');
			assert.deepEqual(await probe.json(), { received: false });
			activated = true;
		}
		assert.ok(activated, 'Local n8n did not register the test receiver');
		for (const event of callbacks) {
			const stamp = String(Math.floor(Date.now() / 1000));
			const signature = createHmac('sha256', fixture.webhook_secret)
				.update(stamp + '.' + event.body)
				.digest('hex');
			const headers = { ...event.headers };
			for (const prefix of ['x-avatcado-', 'x-vatly-']) {
				headers[prefix + 'timestamp'] = stamp;
				headers[prefix + 'signature'] = 'sha256=' + signature;
			}
			for (const valid of [true, false]) {
				const response = await fetch(app + '/webhook/avatcado-events', {
					method: 'POST',
					headers,
					body: event.body + (valid ? '' : ' '),
					redirect: 'error',
					signal: AbortSignal.timeout(10000),
				});
				assert.equal(response.status, valid ? 200 : 400, 'Unexpected webhook status');
				assert.deepEqual(await response.json(), { received: valid });
			}
		}
		console.log(
			'Verified five freshly signed callbacks and five tampered bodies in verify-webhook.json',
		);
	} finally {
		processHandle.kill('SIGTERM');
		await closed;
	}
}

const home = mkdtempSync(resolve(tmpdir(), 'avatcado-workflow-'));
try {
	const port = await listen(server);
	await verify(home, port);
} finally {
	server.closeAllConnections();
	server.close();
	rmSync(home, { recursive: true, force: true });
}
