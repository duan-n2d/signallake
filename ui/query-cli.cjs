// Only the Python CLI uses this stdin adapter. It is excluded from the static export.
const { readFileSync } = require('node:fs');
const { query, describe } = require('./query.js');
const { artifact, question } = JSON.parse(readFileSync(0, 'utf8'));
const result = query(artifact, question);
if (result.status === 'answered') Object.assign(result, describe(result));
process.stdout.write(JSON.stringify(result));
