import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const readUi = (rel) => fs.readFileSync(path.resolve(__dirname, '..', rel), 'utf8');

const motionShim = readUi('vendor/framer-motion/index.jsx');
assert.equal(
  motionShim.includes('React.Children.only(children)'),
  false,
  'AnimatePresence must not call React.Children.only(children) so false/null conditional children never crash StatusIsland or layouts',
);
assert.ok(
  motionShim.includes('React.Children.toArray'),
  'AnimatePresence should normalize children via React.Children.toArray',
);

const statusIsland = readUi('src/components/kokonutui/StatusIsland.jsx');
assert.ok(statusIsland.includes('resolveRowBadge'), 'StatusIsland should render dynamic row status pills from props');
assert.ok(statusIsland.includes("okLabel: 'Connected'"), 'StatusIsland should display Connected for healthy Drive status');
assert.ok(statusIsland.includes("warnLabel: 'Needs attention'"), 'StatusIsland should surface Needs attention for Drive errors');

const setupPage = readUi('src/pages/onboarding/WorkspaceSetupPage.jsx');
assert.ok(setupPage.includes('Coming Soon'), 'WorkspaceSetupPage should mark non-BYOS storage options as Coming Soon');
assert.ok(setupPage.includes('res?.verified === true'), 'WorkspaceSetupPage should check boundary verified flag explicitly');
assert.ok(setupPage.includes('handleRecoverStorageRoot'), 'WorkspaceSetupPage should provide Repair Root Folder action when verification fails');

console.log('animatePresenceStatusIsland.test.mjs passed');
