import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const checklistPanelSrc = fs.readFileSync(path.join(root, 'src/components/docket/DocketChecklistPanel.jsx'), 'utf8');
const firmSettingsSrc = fs.readFileSync(path.join(root, 'src/pages/FirmSettingsPage.jsx'), 'utf8');
const attachmentsPanelSrc = fs.readFileSync(path.join(root, 'src/pages/caseDetail/CaseDetailAttachmentsPanel.jsx'), 'utf8');

// Extract pure message helper assertions via lightweight regex/check + structure verification
assert.ok(checklistPanelSrc.includes("label: 'AI Verified'"), 'Must display AI Verified label');
assert.ok(checklistPanelSrc.includes("label: 'Needs Review'"), 'Must display Needs Review label');
assert.ok(checklistPanelSrc.includes('Copy Re-upload Message'), 'Must render Copy Re-upload Message button');
assert.ok(checklistPanelSrc.includes('aria-expanded={isExpanded}'), 'Expandable issues button must expose aria-expanded');
assert.ok(checklistPanelSrc.includes('focus-visible:ring-2'), 'Interactive buttons must retain focus-visible ring');
assert.ok(firmSettingsSrc.includes('aiVerificationEnabled'), 'FirmSettingsPage must include aiVerificationEnabled toggle');
assert.ok(attachmentsPanelSrc.includes('<DocketChecklistPanel'), 'CaseDetailAttachmentsPanel must mount DocketChecklistPanel');

console.log('✓ checklistAiVerification.test.mjs passed');
