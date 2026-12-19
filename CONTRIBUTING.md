# Contributing to Avatcado for n8n

Start with a synthetic reproduction. Keep real identifiers, credentials, workflow exports and execution data out of issues, tests and pull requests. Report vulnerabilities through [the security policy](SECURITY.md).

## Local checks

Use Node.js 24 or 26 and its bundled npm. Start with a clean checkout.

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run check
npm run verify:package -- --out ./candidate
```

`npm run check` runs TypeScript, the n8n strict linter, the build, source tests, the local community scanner and a clean, offline npm installation. The package check compares two packs under the current toolchain, runs the connector tests against the installed files and checks every contract case and signed callback. The output directory must be new. For a fast iteration run `npm run build && npm test`. Use `npm run format` for formatting.

The npm archive contains the compiled node and credentials, icon, manifest, README and license. Never include a test server, alternate API origin, host test double, lockfile, examples with credentials or a build cache in it.

## Exercise n8n locally

The test host is separate from the published package. Install Python 3, a C/C++ toolchain, make and the headers bundled with your Node distribution. Use a disposable working directory for the host. The installer expects `.build/runtime` to be absent on the first run.

```sh
npm run install:host
npm run verify:host -- --package "$PWD"/candidate/*.tgz
```

The installer uses the lockfile under `scripts/runtime` and disables dependency lifecycle scripts. It compiles the bundled SQLite sources with local Node headers. For alternate paths, pass `-- --out /new/path` to the installer and `--runtime /new/path` to the verifier. On macOS with Homebrew Node, ensure that your compiler can find the SDK's C++ headers and libuv headers.

Once installed, the host test runs offline. It imports the archive and synthetic credentials into a fresh user folder, runs the API cases and checks each workflow. It registers the receiver only inside the temporary SQLite profile, on an ephemeral IPv4 loopback listener. The test process redirects the API host to a local fixture server and blocks external connections. The receiver checks five fresh signatures and five changed payloads. The profile is removed on exit.

`scripts/consumer.cjs` also exercises the installed node with a minimal n8n host test double. A dedicated local contract server must accept all 53 concurrent requests and return the five signed events at `/__sdk/callbacks`. It requires a working directory containing `contract.json` and the archive installed in `node_modules`. Its only supported origin is `AVATCADO_BASE_URL=http://127.0.0.1:<port>`. The host test includes this consumer run. All credentials are synthetic.

## Review checklist

- Add a failing test for the intended behavior before changing code.
- Preserve the native credential boundary and exact API wire format. Keep optional flags distinct from explicit false.
- Preserve item pairing and operation names in existing workflows. Version breaking node changes according to [n8n's node versioning guidance](https://docs.n8n.io/integrations/creating-nodes/build/reference/node-versioning/).
- Verify that malformed or unavailable responses cannot become negative business decisions. Keep mutation retries disabled and avoid echoing private error fields.
- Treat the versioned contract as a reviewed input. Update it only with an approved contract change.
- Run the examples in a clean local host and update the README and changelog as appropriate.

## Releases

Read [n8n's verification requirements](https://docs.n8n.io/connect/create-nodes/build-your-node/reference/verification-guidelines.md) and [submission instructions](https://docs.n8n.io/connect/create-nodes/deploy-your-node/submit-community-nodes.md) before releasing. The connector uses the programmatic node interface for per-item decisions and raw-body verification. Its only host peer is `n8n-workflow`. Keep tests and tooling in development dependencies.

Public CI is read only. It tests and exports a digest-named candidate from Node 24. A candidate is eligible for publication only after the separate protected checks for its exact revision and digest. Keep publishing credentials outside candidate jobs. Publish through the approved GitHub Actions trusted publisher with npm provenance. The local scanner skips remote source and provenance checks. Verify those against the published package before submitting it through the n8n creator portal. Track package publication, submission and verified listing separately.
