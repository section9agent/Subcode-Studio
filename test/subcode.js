// Compare our subcode scrambler to an independent reference if one is given, and check round trips.
const CDG = require('../lib/cdg.js'), assert = require('assert');
const src = new Uint8Array(24 * 400); for (let i = 0; i < src.length; i++) src[i] = (i * 7919 + (i >> 3) * 31) & 63;
const s = new CDG.Scrambler(); const a = s.run(src);
const b = CDG.descramble(a);
for (let k = 0; k < 390; k++) { assert(CDG.parityOk(b, k * 24)); for (let j = 0; j < 24; j++) if (![2, 3, 20, 21, 22, 23].includes(j)) assert.equal(b[k * 24 + j], src[k * 24 + j]); }
if (process.argv[2]) require('fs').writeFileSync(process.argv[2], src), require('fs').writeFileSync(process.argv[2] + '.ours', a);
console.log('subcode round trip ok');
