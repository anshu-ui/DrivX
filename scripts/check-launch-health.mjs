#!/usr/bin/env node
// Read-only production launch checks. No tokens, user IDs or log payloads are printed.
import { liveAccessToken } from './lib/live-credentials.mjs';

const project = 'drivx-116de';
const region = 'asia-south1';
const hours = Number(process.argv[2] ?? 1);
if (!Number.isFinite(hours) || hours <= 0 || hours > 168) {
  console.error('Usage: node scripts/check-launch-health.mjs [hours from 1 to 168]');
  process.exit(2);
}

try {
  const headers = {
    Authorization: `Bearer ${await liveAccessToken()}`,
    'Content-Type': 'application/json',
    'x-goog-user-project': project,
  };
  async function request(url, options = {}) {
    const response = await fetch(url, { ...options, headers, signal: AbortSignal.timeout(30_000) });
    if (!response.ok) throw new Error(`Google API returned HTTP ${response.status} for ${new URL(url).hostname}`);
    return response.json();
  }
  const quota = await request(`https://cloudquotas.googleapis.com/v1/projects/505583146898/locations/global/services/run.googleapis.com/quotaInfos/CpuAllocPerProjectRegion`);
  const cpuMilli = quota.dimensionsInfos?.find((item) => item.dimensions?.region === region)?.details?.value;
  if (!cpuMilli) throw new Error('Regional CPU quota was not returned');

  const services = ['drivergateway', 'createpaymentorder', 'paymentwebhook', 'confirmarrival', 'verifytripotp', 'syncdriverphototoassignedtrips'];
  const readiness = await Promise.all(services.map(async (service) => {
    const result = await request(`https://run.googleapis.com/v2/projects/${project}/locations/${region}/services/${service}`);
    return { service, ready: result.terminalCondition?.state === 'CONDITION_SUCCEEDED', cpu: result.template?.containers?.[0]?.resources?.limits?.cpu, concurrency: result.template?.maxInstanceRequestConcurrency, maxInstances: result.template?.scaling?.maxInstanceCount };
  }));

  const since = new Date(Date.now() - hours * 3_600_000).toISOString();
  const filter = `resource.type="cloud_run_revision" AND resource.labels.location="${region}" AND timestamp >= "${since}" AND (severity >= ERROR OR httpRequest.status=429 OR httpRequest.status>=500 OR "device_delivery_failed")`;
  const counts = new Map();
  let pageToken;
  let scanned = 0;
  do {
    const result = await request('https://logging.googleapis.com/v2/entries:list', {
      method: 'POST',
      body: JSON.stringify({ resourceNames: [`projects/${project}`], filter, orderBy: 'timestamp desc', pageSize: 1000, ...(pageToken ? { pageToken } : {}) }),
    });
    for (const entry of result.entries ?? []) {
      let payload = entry.jsonPayload ?? {};
      if (entry.textPayload) {
        try { payload = JSON.parse(entry.textPayload); } catch { /* Do not print raw messages. */ }
      }
      const service = entry.resource?.labels?.service_name ?? 'unknown';
      const kind = payload.code ?? entry.httpRequest?.status ?? payload.outcome ?? 'error';
      const key = `${service} | ${kind}`;
      const previous = counts.get(key);
      counts.set(key, { count: (previous?.count ?? 0) + 1, latest: previous?.latest ?? entry.timestamp });
      scanned += 1;
    }
    pageToken = result.nextPageToken;
  } while (pageToken && scanned < 5000);

  const issues = [...counts].map(([key, value]) => ({ key, ...value })).sort((a, b) => b.count - a.count);
  console.log(JSON.stringify({ checkedAt: new Date().toISOString(), hours, region, cpuQuotaVCpu: Number(cpuMilli) / 1000, readiness, errors: scanned, truncated: Boolean(pageToken), issues }, null, 2));
  if (scanned || readiness.some((service) => !service.ready) || pageToken) process.exitCode = 1;
} catch (error) {
  console.error(`Launch health check could not complete: ${error.message}`);
  process.exitCode = 2;
}
