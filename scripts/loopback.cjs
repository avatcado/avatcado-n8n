// Loaded only inside the disposable n8n test process. Reject every external
// connection, including accidental requests made by the host or a dependency.
const net = require('node:net');
const http = require('node:http');
const https = require('node:https');
const dns = require('node:dns');
const origin = process.env.AVATCADO_BASE_URL;
if (
	!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin ?? '') ||
	Number(origin.split(':').at(-1)) > 65535
) {
	throw new Error('The local workflow check needs a loopback gateway');
}
const port = Number(origin.split(':').at(-1));
const local = new Set(['127.0.0.1', '::1', 'localhost']);
const blocked = () => {
	throw new Error('Only local workflow connections are allowed');
};
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
	const options = Array.isArray(args[0]) ? args[0][0] : args[0];
	const host = typeof options === 'object' ? options.host : args[1];
	if (typeof host === 'string' && !local.has(host)) blocked();
	return connect.apply(this, args);
};
const lookup = dns.lookup;
dns.lookup = function (host, ...args) {
	if (!local.has(host)) blocked();
	return lookup.call(this, host, ...args);
};
const asyncLookup = dns.promises.lookup;
dns.promises.lookup = async function (host, ...args) {
	if (!local.has(host)) blocked();
	return asyncLookup.call(this, host, ...args);
};
https.request = function (options, callback) {
	if (options?.hostname !== 'api.avatcado.com' || !options?.path?.startsWith('/v1/')) blocked();
	const headers = { ...options.headers };
	for (const key of Object.keys(headers)) if (key.toLowerCase() === 'host') delete headers[key];
	return http.request(
		{
			protocol: 'http:',
			hostname: '127.0.0.1',
			port,
			headers,
			path: options.path,
			method: options.method,
			timeout: options.timeout,
			signal: options.signal,
		},
		callback,
	);
};
