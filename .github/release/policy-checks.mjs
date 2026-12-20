import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
	authorize,
	grant,
	parseRelease,
	checkPackage,
	checkContents,
	checkCopy,
	unclaimed,
	stageOnce,
	invocation,
	stageProof,
} from './npm.mjs';

const sha = (digit) => digit.repeat(40);
const git = 'avatcado/avatcado-n8n';
const repo = { id: 1503270474, full_name: git, owner: { id: 295582348 }, private: false };
const head = sha('a'),
	base = sha('b'),
	tested = sha('c'),
	tree = sha('d'),
	commit = sha('e');
const bytes = Buffer.from('tested package');
const digest = createHash('sha256').update(bytes).digest('hex');
const input = {
	version: '0.1.0',
	commit,
	pr: '6',
	run: '37',
	artifact: '99',
	digest,
};
const when = '2026-12-19T13:00:00Z';
const now = Date.parse(when) + 30_000;
const env = {
	GITHUB_REPOSITORY: git,
	GITHUB_RUN_ID: '119',
	GITHUB_ACTIONS: 'true',
	GITHUB_SERVER_URL: 'https://github.com',
	RUNNER_ENVIRONMENT: 'github-hosted',
	GITHUB_REPOSITORY_ID: '1503270474',
	GITHUB_REPOSITORY_OWNER_ID: '295582348',
	GITHUB_REF: 'refs/heads/main',
	GITHUB_SHA: commit,
	GITHUB_WORKFLOW_SHA: commit,
	GITHUB_REF_PROTECTED: 'true',
	GITHUB_ACTOR_ID: '371108637',
	GITHUB_RUN_ATTEMPT: '1',
	GITHUB_WORKFLOW_REF: git + '/.github/workflows/publish.yml@refs/heads/main',
	GITHUB_EVENT_NAME: 'workflow_dispatch',
	RELEASE_ACTOR_ID: '371108637',
	RELEASE_APPROVER_ID: '371061741',
	RELEASE_ENABLED: 'true',
	RELEASE_INPUTS: JSON.stringify(input),
};
const filename = 'avatcado-n8n-nodes-avatcado-0.1.0.tgz';
const statuses = [
	{
		context: 'Avatcado release / npm-stage',
		creator: { id: 371061741, login: 'avatcado-sdk-reporter[bot]', type: 'Bot' },
		id: 87,
		url: 'https://api.github.com/repos/' + git + '/statuses/' + commit,
		description: 'npm-stage ' + grant(input),
		state: 'success',
		created_at: when,
	},
];
const claim =
	'avatcado/releases/' +
	createHash('sha256')
		.update(git + '@0.1.0')
		.digest('hex') +
	'/';
const refs = 'git/matching-refs/' + claim;
const runs = 'actions/workflows/publish.yml/runs?event=workflow_dispatch&branch=main&per_page=100';
const record = 'commits/' + commit + '/statuses?per_page=100';
const archives = 'actions/runs/37/artifacts?per_page=100';
function metadata() {
	const values = structuredClone({
		[refs]: [{ ref: 'refs/' + claim + '87', object: { type: 'commit', sha: commit } }],
		[runs]: {
			total_count: 1,
			workflow_runs: [
				{
					id: 119,
					run_attempt: 1,
					event: 'workflow_dispatch',
					actor: { id: 371108637 },
					triggering_actor: { id: 371108637 },
					head_sha: commit,
					head_branch: 'main',
					created_at: when,
					path: '.github/workflows/publish.yml',
					status: 'in_progress',
					repository: repo,
					head_repository: repo,
				},
			],
		},
		'commits/main': {
			sha: commit,
			parents: [{ sha: base }],
			commit: { tree: { sha: tree } },
		},
		'pulls/6': {
			merged: true,
			merge_commit_sha: commit,
			number: 6,
			base: { ref: 'main', repo },
			head: { sha: head, repo },
		},
		'actions/runs/37': {
			workflow_id: 460384281,
			id: 37,
			run_attempt: 1,
			event: 'pull_request',
			repository: repo,
			head_repository: repo,
			path: '.github/workflows/ci.yml',
			head_sha: head,
			status: 'completed',
			conclusion: 'success',
		},
		'actions/artifacts/99': {
			id: 99,
			name: 'candidate-' + tested + '-' + digest + '-' + filename,
			expired: false,
			size_in_bytes: 1000,
			digest: 'sha256:' + 'a'.repeat(64),
			workflow_run: { id: 37, head_sha: head, repository_id: repo.id, head_repository_id: repo.id },
		},
		['git/commits/' + tested]: {
			sha: tested,
			tree: { sha: tree },
			parents: [{ sha: base }, { sha: head }],
		},
		[record]: statuses,
	});
	values[archives] = {
		total_count: 1,
		artifacts: [structuredClone(values['actions/artifacts/99'])],
	};
	return values;
}
test('a dispatch is inert unless explicitly enabled for a trusted main workflow and authorized actor', () => {
	assert.deepEqual(parseRelease(env), input);
	for (const key of Object.keys(env)) {
		assert.throws(() => parseRelease({ ...env, [key]: '' }), key);
	}
	for (const patch of [
		{ GITHUB_ACTOR_ID: '1', RELEASE_ACTOR_ID: '1' },
		{ RELEASE_APPROVER_ID: '509' },
		{ GITHUB_REF_PROTECTED: 'false' },
		{ GITHUB_WORKFLOW_SHA: head },
		{ GITHUB_SERVER_URL: 'https://example.invalid' },
		{ RUNNER_ENVIRONMENT: 'self-hosted' },
		{ GITHUB_ACTOR_ID: '502' },
		{ GITHUB_RUN_ATTEMPT: '2' },
		{ GITHUB_REF: 'refs/tags/main' },
		{ GITHUB_SHA: head },
		{ GITHUB_EVENT_NAME: 'pull_request_target' },
		{ GITHUB_REPOSITORY_ID: '1184445077' },
	]) {
		assert.throws(() => parseRelease({ ...env, ...patch }));
	}
	for (const patch of [
		{ version: '0.1.1' },
		{ run: 37 },
		{ artifact: 99 },
		{ version: '01.1.1' },
		{ version: '1.2.3-beta' },
		{ version: '9.0.0;echo' },
		{ version: 'latest' },
		{ pr: '0' },
		{ artifact: '../../' },
		{ digest: sha('a') },
		{ commit: head },
		{ run: '1e1' },
		{ extra: 'command' },
	]) {
		assert.throws(() =>
			parseRelease({
				...env,
				RELEASE_INPUTS: JSON.stringify({ ...input, ...patch }),
			}),
		);
	}
});
test('the approved tarball comes from the merged PR, matches the tested tree and needs a fresh grant', async () => {
	const check = (data, at = now) => authorize(env, async (path) => data[path], at);
	const valid = await check(metadata());
	assert.equal(valid.filename, filename);
	assert.equal(valid.digest, digest);
	const key = 'commits/' + commit + '/statuses?per_page=100';
	for (const change of [
		(m) => (m['commits/main'].sha = head),
		(m) => (m['commits/main'].commit.tree.sha = base),
		(m) => (m['pulls/6'].merged = false),
		(m) => (m['pulls/6'].head.sha = base),
		(m) => (m['pulls/6'].merge_commit_sha = base),
		(m) => m['pulls/6'].base.repo.id++,
		(m) => (m['actions/runs/37'].status = 'queued'),
		(m) => (m['actions/runs/37'].conclusion = 'skipped'),
		(m) => (m['actions/runs/37'].path = 'bad.yml'),
		(m) => m['actions/runs/37'].run_attempt++,
		(m) => (m['actions/artifacts/99'].expired = true),
		(m) => m['actions/artifacts/99'].workflow_run.id++,
		(m) => (m['actions/artifacts/99'].name += '.exe'),
		(m) => (m['actions/artifacts/99'].size_in_bytes = 999999999),
		(m) => m['git/commits/' + tested].parents.pop(),
		(m) => m[key][0].creator.id++,
		(m) => (m[key][0].state = 'failure'),
		(m) => (m[key][0].description = 'npm-stage ' + grant({ ...input, digest: 'f'.repeat(64) })),
		(m) => m[key].unshift({ ...m[key][0], state: 'failure' }),
		(m) =>
			m[key].unshift({
				...m[key][0],
				context: 'AVATCADO ReLEASE / npm',
				state: 'failure',
			}),
		(m) => (m[key][0].created_at = 'invalid'),
	]) {
		const altered = metadata();
		change(altered);
		await assert.rejects(check(altered), String(change));
	}
	await assert.rejects(check(metadata(), now + 3600000));
	await assert.rejects(check(metadata(), now - 3600000));
});
test('the package name, destination, repository and reviewed bytes are fixed', () => {
	const pkg = {
		name: '@avatcado/n8n-nodes-avatcado',
		version: '0.1.0',
		repository: { type: 'git', url: 'https://github.com/' + git + '.git' },
		publishConfig: { access: 'public', provenance: true },
	};
	checkPackage(input, bytes, pkg);
	assert.throws(() => checkPackage(input, Buffer.from('different'), pkg));
	for (const patch of [
		{ name: 'other' },
		{ version: '0.9.0' },
		{ private: true },
		{ repository: { url: 'https://example.test/' } },
		{ publishConfig: { registry: 'https://example.test/', access: 'public' } },
	]) {
		assert.throws(() => checkPackage(input, bytes, { ...pkg, ...patch }));
	}
});
test('unreleased README text, duplicate paths and absent release records stop the package review', () => {
	const text = 'Install @avatcado/n8n-nodes-avatcado. A batch can be pending.';
	const notes = '# Changelog\n\n## Unreleased\n\n## 0.1.0\n\nInitial release.\n';
	checkCopy(text, notes);
	for (const stale of [
		'source candidate',
		'The npm package is unpublished',
		'After publication',
		'package is pending',
		'release pending',
		'unreleased',
	]) {
		assert.throws(() => checkCopy(text + ' ' + stale, notes));
		assert.throws(() => checkCopy(text, notes + stale));
	}
	for (const bad of [
		notes.replace('Unreleased', 'Unreleased\n\n- New feature'),
		notes.replace('0.1.0', '0.1.1'),
		notes.split('Initial')[0],
		notes.replace('## Unreleased\n\n', ''),
	])
		assert.throws(() => checkCopy(text, bad));
	assert.throws(() =>
		checkContents([
			['package/README.md', Buffer.from(text)],
			['package/README.md', Buffer.from(text)],
		]),
	);
	assert.throws(() =>
		checkContents([
			['package/README.md', Buffer.from(text)],
			['package/.npmrc', Buffer.from('invalid')],
		]),
	);
});
test('the sole first attempt needs the matching stage-only grant, immutable claim and released tree', async () => {
	const expected = createHash('sha256')
		.update(['v1', 'npm-stage', repo.id, commit, '6', '37', '99', digest, '0.1.0'].join('\n'))
		.digest('hex');
	assert.equal(grant(input), expected);
	for (const change of [
		(d) => (d[record][0].context = 'Avatcado release / npm'),
		(d) => (d[record][0].context = 'AVATCADO RELEASE / NPM-STAGE'),
		(d) => (d[record][0].description = 'npm ' + expected),
		(d) => (d[record][0].creator.login = 'other'),
		(d) => (d[record][0].creator.type = 'User'),
		(d) => (d[record][0].url += '?source=other'),
		(d) => d[record][0].id++,
		(d) => d[record].push(d[record][0]),
		(d) => (d[record][0].created_at = '2026-12-19T13:00:01Z'),
		(d) => d[record].push(...Array(99).fill({ context: 'other' })),
		(d) => d[refs].pop(),
		(d) => d[refs].push(d[refs][0]),
		(d) => (d[refs][0].object.sha = head),
		(d) => (d[refs][0].object.type = 'tag'),
		(d) => (d[refs][0].ref += '0'),
		(d) => d[runs].total_count++,
		(d) => d[runs].workflow_runs.push(d[runs].workflow_runs[0]),
		(d) => d[runs].workflow_runs[0].actor.id++,
		(d) => d[runs].workflow_runs[0].triggering_actor.id++,
		(d) => d[runs].workflow_runs[0].run_attempt++,
		(d) => (d[runs].workflow_runs[0].status = 'completed'),
		(d) => d[runs].workflow_runs[0].id++,
		(d) => (d[runs].workflow_runs[0].head_sha = head),
		(d) => (d[runs].workflow_runs[0].head_branch = 'other'),
		(d) => (d[runs].workflow_runs[0].path = '.github/workflows/ci.yml'),
		(d) => (d[archives].artifacts[0].digest = 'sha256:' + 'b'.repeat(64)),
		(d) => d[archives].total_count++,
		(d) => d['actions/runs/37'].workflow_id++,
		(d) => d['pulls/6'].head.repo.id++,
		(d) => d['actions/runs/37'].head_repository.id++,
		(d) => d['actions/artifacts/99'].workflow_run.head_repository_id++,
		(d) => d['commits/main'].parents.push({ sha: tested }),
	]) {
		const data = metadata();
		change(data);
		await assert.rejects(
			authorize(env, async (path) => data[path], now),
			String(change),
		);
	}
});

const absent = async (url, opts) => {
	assert.ok(
		[
			'https://registry.npmjs.org/@avatcado%2fn8n-nodes-avatcado',
			'https://registry.npmjs.org/@avatcado%2fn8n-nodes-avatcado/0.1.0',
		].includes(url),
	);
	assert.equal(opts.method, 'GET');
	assert.equal(opts.credentials, 'omit');
	assert.equal(opts.redirect, 'error');
	assert.equal(opts.cache, 'no-store');
	assert.equal(opts.headers, undefined);
	return new Response(null, { status: 404 });
};

test('a missing version cannot authorize staging an occupied package, even a placeholder', async () => {
	const seen = [];
	await unclaimed(input, (url, o) => {
		seen.push(url);
		return absent(url, o);
	});
	assert.equal(new Set(seen).size, 2);
	for (const error of [200, 401, 403, 429, 503]) {
		for (const failVersion of [true, false]) {
			await assert.rejects(
				unclaimed(
					input,
					async (url) =>
						new Response(null, { status: url.endsWith('0.1.0') === failVersion ? error : 404 }),
				),
			);
		}
	}
});

const fixture = {
	...env,
	GITHUB_JOB: 'publish',
	ACTIONS_ID_TOKEN_REQUEST_URL: 'https://identity.invalid/',
	ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'fixture',
	NPM_STAGE_TOKEN: 'synthetic-stage-value',
	GH_TOKEN: 'read-only',
	NODE_OPTIONS: 'anything',
	npm_config_registry: 'https://example.invalid',
};
test('npm receives a closed environment and only one stage command for the exact archive', () => {
	const copy = invocation(fixture, '/scratch/' + filename, '/isolated');
	assert.deepEqual(copy.args.slice(0, 3), ['stage', 'publish', '/scratch/' + filename]);
	for (const flag of [
		'--ignore-scripts',
		'--provenance',
		'--tag=latest',
		'--access=public',
		'--registry=https://registry.npmjs.org',
		'--fetch-retries=0',
		'--logs-max=0',
		'--json',
	])
		assert.ok(copy.args.includes(flag));
	assert.equal(
		copy.args.some((x) => x.includes(fixture.NPM_STAGE_TOKEN) || x.includes('provenance-file')),
		false,
	);
	assert.equal(copy.env.NPM_STAGE_TOKEN, fixture.NPM_STAGE_TOKEN);
	assert.equal(copy.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN, fixture.ACTIONS_ID_TOKEN_REQUEST_TOKEN);
	for (const k of [
		'GH_TOKEN',
		'GITHUB_TOKEN',
		'RELEASE_INPUTS',
		'NODE_OPTIONS',
		'npm_config_registry',
		'NODE_AUTH_TOKEN',
		'NPM_TOKEN',
		'NPM_ID_TOKEN',
		'GITHUB_ENV',
		'GITHUB_OUTPUT',
	])
		assert.equal(copy.env[k], undefined);
	for (const change of [
		{ NPM_STAGE_TOKEN: '' },
		{ NPM_STAGE_TOKEN: '   ' },
		{ NPM_STAGE_TOKEN: 'x\ny' },
		{ ACTIONS_ID_TOKEN_REQUEST_TOKEN: '' },
		{ GITHUB_JOB: 'verify' },
		{ NODE_AUTH_TOKEN: 'forbidden' },
	])
		assert.throws(() => invocation({ ...fixture, ...change }, '/scratch/' + filename, '/isolated'));
});

const name = '@avatcado/n8n-nodes-avatcado';
const reply = {
	name,
	version: input.version,
	id: name + '@' + input.version,
	stageId: '7fd61d80-25fc-4429-8afb-96df4e9e879a',
	size: bytes.length,
	filename,
	integrity: 'sha512-' + createHash('sha512').update(bytes).digest('base64'),
};
const outcome = (override = {}) => JSON.stringify({ [name]: { ...reply, ...override } });
test('npm results must identify the exact bytes and one stage UUID', () => {
	assert.equal(
		stageProof(input, bytes, outcome()),
		createHash('sha256').update(reply.stageId).digest('hex'),
	);
	for (const patch of [
		{ stageId: null },
		{ stageId: 'anything' },
		{ name: 'another' },
		{ id: 'another' },
		{ integrity: 'other' },
		{ size: 0 },
		{ version: '0.1.1' },
		{ filename: 'different' },
	])
		assert.throws(() => stageProof(input, bytes, outcome(patch)));
	for (const raw of ['', '{}', JSON.stringify({ [name]: reply, other: reply })])
		assert.throws(() => stageProof(input, bytes, raw));
});

test('recheck the grant immediately before the single attempt and never repeat an uncertain result', async () => {
	for (const mode of ['success', 'refused', 'absent', 'revoked', 'lost', 'uncertain', 'expired']) {
		const data = metadata(),
			calls = [];
		const read = async (p) => {
			calls.push('authorization');
			return data[p];
		};
		const request = (url, o) => {
			calls.push('registry');
			if (mode === 'revoked') data[record][0].state = 'failure';
			if (mode === 'refused') throw Error('unavailable');
			if (mode === 'absent') return new Response(null, { status: 200 });
			return absent(url, o);
		};
		const submit = () => {
			calls.push('stage');
			if (mode === 'lost') throw Error('unknown outcome');
			return mode === 'uncertain' ? '{}' : outcome();
		};
		const run = () =>
			stageOnce(fixture, bytes, read, request, submit, mode === 'expired' ? now + 3600000 : now);
		if (mode === 'success') assert.equal(await run(), stageProof(input, bytes, outcome()));
		else await assert.rejects(run());
		assert.equal(
			calls.filter((s) => s === 'stage').length,
			['lost', 'uncertain', 'success'].includes(mode) ? 1 : 0,
		);
		if (mode === 'success')
			assert.ok(calls.lastIndexOf('authorization') > calls.lastIndexOf('registry'));
	}
});

test('the secret stays in the last protected step and the test job cannot use the environment', () => {
	const workflow = readFileSync(new URL('../workflows/publish.yml', import.meta.url), 'utf8');
	const ci = readFileSync(new URL('../workflows/test-publisher.yml', import.meta.url), 'utf8');
	const [pre, post] = workflow.split('\n  publish:\n');
	assert.match(pre, /on:\n  workflow_dispatch:/);
	assert.doesNotMatch(pre + ci, /secrets\.|id-token:|environment:|pull_request_target/);
	assert.equal((post.match(/secrets\./g) ?? []).length, 1);
	assert.match(post, /needs: verify\n    environment: npm/);
	assert.match(post, /id-token: write/);
	assert.match(
		post,
		/NPM_STAGE_TOKEN: \$\{\{ secrets\.NPM_STAGE_TOKEN \}\}\s+run: node \.github\/release\/npm\.mjs stage\s*$/,
	);
	assert.equal((workflow.match(/github\.run_attempt == 1/g) ?? []).length, 2);
	for (const text of [workflow, ci]) {
		assert.doesNotMatch(
			text,
			/npm (ci|install|publish|exec)\b|\bnpx\b|persist-credentials: true|actions\/upload-artifact/,
		);
		for (const match of text.matchAll(/- uses: (\S+)/g)) assert.match(match[1], /@[a-f0-9]{40}$/);
	}
});

test('package policy rejects new hooks, unsafe contents and relaxed node metadata', () => {
	const text = Buffer.from('Sample @avatcado/n8n-nodes-avatcado');
	const notes = '# Changelog\n\n## Unreleased\n\n## 0.1.0\n\nFirst release.\n';
	const credentials = [
		'dist/credentials/AvatcadoApi.credentials.js',
		'dist/credentials/AvatcadoWebhookApi.credentials.js',
	];
	const nodes = ['dist/nodes/Avatcado/Avatcado.node.js'];
	const pkg = {
		license: 'MIT',
		scripts: { prepublishOnly: 'npm run check' },
		author: { name: 'Remco de Jongh' },
		n8n: { n8nNodesApiVersion: 1, strict: true, credentials, nodes },
		peerDependencies: { 'n8n-workflow': '*' },
		keywords: ['n8n-community-node-package'],
	};
	const names = [
		'README.md',
		'LICENSE',
		...credentials,
		...nodes,
		'dist/icons/avatcado.svg',
		...['description', 'request', 'response', 'webhook'].map(
			(key) => 'dist/nodes/Avatcado/' + key + '.js',
		),
	];
	const inspect = (p, n = names) =>
		checkContents(
			[
				...n.map((path) => ['package/' + path, text]),
				['package/package.json', Buffer.from(JSON.stringify(p))],
			],
			notes,
		);
	assert.deepEqual(inspect(pkg), pkg);
	for (const p of [
		{ scripts: { prepublishOnly: 'other' } },
		{ scripts: { install: 'forbidden' } },
		{ scripts: { publish: 'forbidden' } },
		{ scripts: { postpublish: 'forbidden' } },
		{ scripts: { prepack: 'forbidden' } },
		{ scripts: { postpack: 'forbidden' } },
		{ optionalDependencies: {} },
		{ dependencies: {} },
		{ bin: {} },
		{ tag: 'other' },
		{ author: { name: 'other' } },
		{ n8n: { ...pkg.n8n, strict: false } },
	])
		assert.throws(() => inspect({ ...pkg, ...p }));
	for (const n of [names.slice(1), [...names, '.npmrc'], [...names, 'node_modules/other/index.js']])
		assert.throws(() => inspect(pkg, n));
});

test('a successful archive check is required even if every authorization field is valid', async () => {
	for (const wrong of [Buffer.alloc(0), Buffer.from('different'), Buffer.alloc(1048577)]) {
		let issued = false;
		await assert.rejects(
			stageOnce(
				fixture,
				wrong,
				async (p) => metadata()[p],
				absent,
				() => {
					issued = true;
				},
				now,
			),
		);
		assert.equal(issued, false);
	}
});

if (process.env.GITHUB_ACTIONS === 'true') {
	test('the hosted policy job uses the same reviewed npm CLI as the stage job', async () => {
		const { hostedCli } = await import('./npm.mjs');
		assert.ok(hostedCli().endsWith('/bin/npm-cli.js'));
	});
}
