import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const read = (rel) => fs.readFileSync(path.join(process.cwd(), 'ui', rel), 'utf8');

const apiSource = read('src/api/precedents.api.js');
const panelSource = read('src/components/precedents/PrecedentSearchPanel.jsx');
const pageSource = read('src/pages/PrecedentSearchPage.jsx');
const routesSource = read('src/constants/routes.js');
const protectedRoutesSource = read('src/routes/ProtectedRoutes.jsx');
const navSource = read('src/constants/platformNavigation.js');

// API contract checks
for (const endpointFragment of [
  '/precedents/status',
  '/precedents/settings',
  '/precedents/ask',
  '/precedents/documents',
  '/precedents/documents/upload',
  '/precedents/sync',
  '/reindex',
]) {
  assert.ok(apiSource.includes(endpointFragment), `precedents.api.js must call ${endpointFragment}`);
}

// Accessible UI, filters, ungrounded fallback, and clickable Drive citations checks
assert.ok(panelSource.includes('Statutory Domain'), 'Panel must expose Statutory Domain filter');
assert.ok(panelSource.includes('Document Type'), 'Panel must expose Document Type filter');
assert.ok(panelSource.includes('aria-live="polite"'), 'Panel must announce search results politely');
assert.ok(panelSource.includes('role="alert"'), 'Panel must expose role="alert" for errors');
assert.ok(panelSource.includes('citation.driveWebViewLink'), 'Panel must link citations to Google Drive URL');
assert.ok(panelSource.includes('target="_blank"') && panelSource.includes('rel="noopener noreferrer"'), 'Drive citation links must open safely in new tab');
assert.ok(panelSource.includes('No Matching Precedent Found'), 'Panel must render explicit ungrounded fallback heading');

// Routing & navigation wiring checks
assert.ok(pageSource.includes('PrecedentSearchPanel'), 'PrecedentSearchPage must render PrecedentSearchPanel');
assert.ok(routesSource.includes('PRECEDENT_SEARCH:'), 'ROUTES must define PRECEDENT_SEARCH');
assert.ok(protectedRoutesSource.includes('path="precedent-search"'), 'ProtectedRoutes must mount precedent-search route');
assert.ok(navSource.includes("id: 'precedent-search'"), 'Platform navigation must link to precedent-search');

console.log('precedentSearchUi.test.mjs passed');
