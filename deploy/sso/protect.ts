// Put an existing Nginx Proxy Manager host behind PocketID.
//
//   NPM_URL=http://localhost:81 NPM_EMAIL=you@example.com NPM_PASSWORD=... \
//     bun deploy/sso/protect.ts sync.srv.ltrx.lol [--force] [--dry-run]
//
// The host must already exist and have a certificate (SSL). The same oauth2-proxy
// instance protects every host; only its advanced config changes.

import { readFileSync } from 'node:fs';

const NPM_URL = (process.env.NPM_URL ?? 'http://localhost:81').replace(/\/+$/, '');
const NPM_EMAIL = process.env.NPM_EMAIL;
const NPM_PASSWORD = process.env.NPM_PASSWORD;
const args = process.argv.slice(2);
const domain = args.find(a => !a.startsWith('--'));
const force = args.includes('--force');
const dryRun = args.includes('--dry-run');

if (!NPM_EMAIL || !NPM_PASSWORD || !domain) {
  console.error('usage: NPM_EMAIL=... NPM_PASSWORD=... bun deploy/sso/protect.ts <domain> [--force] [--dry-run]');
  process.exit(1);
}

const ADVANCED = readFileSync(new URL('./npm-advanced.conf', import.meta.url), 'utf8');

async function api<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const res = await fetch(`${NPM_URL}/api${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : undefined;
  if (!res.ok) throw new Error(`${method} ${path}: HTTP ${res.status}: ${text.slice(0, 300)}`);
  return data as T;
}

let token = '';
token = (
  await api<{ token: string }>('/tokens', 'POST', { identity: NPM_EMAIL, secret: NPM_PASSWORD })
).token;

interface Host {
  id: number;
  domain_names: string[];
  forward_scheme: string;
  forward_host: string;
  forward_port: number;
  access_list_id: number;
  certificate_id: number;
  ssl_forced: number | boolean;
  meta: Record<string, unknown>;
  advanced_config: string;
  locations: unknown[];
  block_exploits: number | boolean;
  caching_enabled: number | boolean;
  allow_websocket_upgrade: number | boolean;
  http2_support: number | boolean;
  hsts_enabled: number | boolean;
  hsts_subdomains: number | boolean;
}

const hosts = await api<Host[]>('/nginx/proxy-hosts');
const host = hosts.find(h => h.domain_names.includes(domain));
if (!host) throw new Error(`no proxy host for ${domain}`);

if (!host.certificate_id) console.warn('warning: this host has no certificate; enable SSL first');

const already = host.advanced_config.includes('auth_request /oauth2/auth');
if (already && !force) {
  console.log(`${domain} is already behind PocketID (pass --force to overwrite its advanced config)`);
  process.exit(0);
}

if (host.advanced_config.trim() && !already && !force) {
  console.error(`${domain} already has custom advanced config; merge deploy/sso/npm-advanced.conf manually or pass --force`);
  process.exit(1);
}

const payload = {
  domain_names: host.domain_names,
  forward_scheme: host.forward_scheme,
  forward_host: host.forward_host,
  forward_port: host.forward_port,
  access_list_id: host.access_list_id,
  certificate_id: host.certificate_id,
  ssl_forced: host.ssl_forced,
  meta: host.meta,
  advanced_config: ADVANCED,
  locations: host.locations,
  block_exploits: host.block_exploits,
  caching_enabled: host.caching_enabled,
  allow_websocket_upgrade: host.allow_websocket_upgrade,
  http2_support: host.http2_support,
  hsts_enabled: host.hsts_enabled,
  hsts_subdomains: host.hsts_subdomains,
};

if (dryRun) {
  console.log(`would protect ${domain} (host ${host.id})`);
  process.exit(0);
}

await api(`/nginx/proxy-hosts/${host.id}`, 'PUT', payload);
console.log(`protected ${domain} (host ${host.id}) with PocketID`);
