import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const source = fs.readFileSync(path.resolve('ui/src/pages/UploadPage.jsx'), 'utf8');

assert.ok(source.includes('requestChecklist'), 'Upload page should load request checklist metadata.');
assert.ok(source.includes('checklistItemId'), 'Upload page should pass checklistItemId during upload.');
assert.ok(source.includes('Requested item'), 'Upload page should render requested item selector.');
assert.ok(!source.includes('Reviewer note:'), 'Upload page must not render internal reviewer notes.');
assert.ok(source.includes('role="alert"'), 'Upload page must announce error messages accessibly.');
assert.ok(source.includes('htmlFor="upload-file-input"') && source.includes('id="upload-file-input"'), 'Dropzone label must connect to the file input.');
assert.ok(source.includes('accept=".pdf,.png,.jpg,.jpeg,application/pdf,image/png,image/jpeg"'), 'File picker should constrain accepted file types.');

console.log('client upload request checklist UI contract passed');
