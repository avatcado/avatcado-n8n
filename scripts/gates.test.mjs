import test from 'node:test';
import ts from 'typescript';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { assertArchive, assertRun, assertScan, assertWorkflow } from './gates.mjs';

const read = (file) => JSON.parse(readFileSync(file, 'utf8'));
const manifest = read('package.json');

test('the native type checker and n8n lint rules load compatible TypeScript entry points', () => {
	assert.equal(typeof ts.createProgram, 'function');
	assert.equal(typeof ts.TypeFlags?.String, 'number');
	const native = read('node_modules/@typescript/native/package.json');
	assert.equal(native.name, 'typescript');
	assert.equal(manifest.devDependencies['@typescript/native'], 'npm:typescript@' + native.version);
	assert.equal(manifest.scripts.typecheck, 'node node_modules/@typescript/native/bin/tsc --noEmit');
});

test('the self-hosted guide installs the locally verified archive', () => {
	const guide = readFileSync('README.md', 'utf8').replace(/\\\n[ \t]*/g, ' ');
	assert.ok(guide.includes(manifest.name));
	const build = guide.indexOf('npm run verify:package -- --out ./verified-package');
	const install = guide.match(/^npm install .+$/m);
	assert.ok(build >= 0 && install && install.index > build);
	assert.match(install[0], /--offline\b/);
	assert.match(install[0], /--ignore-scripts\b/);
	assert.match(install[0], /\/verified-package\/\*\.tgz$/);
});

test('packaging rejects an unexpected file or another package', () => {
	const summary = {
		name: manifest.name,
		version: manifest.version,
		filename: 'avatcado-n8n-nodes-avatcado-' + manifest.version + '.tgz',
		files: [{ path: 'package.json' }, { path: 'dist/credentials/local.key' }],
	};
	assert.throws(() => assertArchive(summary, manifest), /files/);
	assert.throws(() => assertArchive({ ...summary, name: 'other' }, manifest));
	assert.throws(() => assertArchive({ ...summary, filename: '../another.tgz' }, manifest));
});

test('missing, skipped, duplicate and failed contract cases cannot pass', () => {
	const names = ['contract valid', 'callback example'];
	const valid =
		'TAP version 13\nok 1 - contract valid\nok 2 - callback example\n# tests 2\n# pass 2\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n';
	assertRun(valid, names);
	for (const text of [
		valid.replace('valid', 'missing'),
		valid.replace('contract valid', 'callback example'),
		valid.replace('skipped 0', 'skipped 1'),
		valid.replace('pass 2', 'pass 1'),
		valid.replace('ok 2', 'not ok 2'),
		valid + 'ok 3 - contract valid\n',
		'',
	]) {
		assert.throws(() => assertRun(text, names));
	}
});

test('a scan cannot skip checks other than remote provenance and source', () => {
	const scan = {
		package: manifest.name,
		version: manifest.version,
		status: 'passed',
		warnings: [],
		findings: [],
		skippedChecks: ['source', 'provenance'],
	};
	assertScan(scan, manifest);
	for (const extra of [
		{ warnings: ['warning'] },
		{ findings: [{}] },
		{ status: 'failed' },
		{ skippedChecks: ['credentials'] },
		{ package: 'other' },
	]) {
		assert.throws(() => assertScan({ ...scan, ...extra }, manifest));
	}
});

test('examples start inactive, unbound and free of private execution data', () => {
	const example = read('workflows/validate-vat.json');
	assertWorkflow(example);
	for (const extra of [
		{ active: true },
		{ pinData: { live: [{}] } },
		{ settings: {} },
		{ nodes: [] },
		{ nodes: example.nodes.map((node) => ({ ...node, credentials: {} })) },
	]) {
		assert.throws(() => assertWorkflow({ ...example, ...extra }));
	}
});

test('the receiver cannot silently lose raw byte verification', () => {
	const receiver = read('workflows/verify-webhook.json');
	assertWorkflow(receiver);
	receiver.nodes[0].parameters.options.rawBody = false;
	assert.throws(() => assertWorkflow(receiver));
});

test('the isolated consumer accepts only an explicit loopback port', async () => {
	const { gatewayUrl } = (await import('./consumer.cjs')).default;
	assert.equal(gatewayUrl('http://127.0.0.1:8800'), 'http://127.0.0.1:8800');
	for (const bad of [
		undefined,
		'',
		'https://api.avatcado.com',
		'http://localhost:8800',
		'http://127.0.0.1:0',
		'http://127.0.0.1:65536',
		'http://127.0.0.1:8800/',
		'http://127.0.0.1:8800@other.test',
	])
		assert.throws(() => gatewayUrl(bad));
});
