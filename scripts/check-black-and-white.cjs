const assert = require('node:assert/strict');
const { planLegacyWallpaper: plan } = require('../src/utils/blackAndWhiteMetadata');
const { rollbackUpdate } = require('../src/utils/legacyWallpaperMetadata');
const bw = 'black and white';
for (const description of [bw, ' Black & White ', 'black-and-white.', 'balck and withe', 'black and whte']) {
    const record = { metadata: { description, visualTreatments: ['neon'] }, tags: ['cat'], searchDescriptions: [description] };
    const entry = plan(record);
    assert.deepEqual(entry.after.metadata.visualTreatments, ['neon', bw]);
    assert.equal(entry.after.metadata.description, description);
    assert.deepEqual(entry.after.tags, ['cat', bw]);
    assert.ok(!Object.hasOwn(entry.after, 'searchDescriptions'));
    assert.deepEqual(rollbackUpdate(entry).$set, { metadata: record.metadata, tags: record.tags });
    assert.equal(plan({ ...record, ...entry.after }).skip, 'already_present');
}
for (const description of ['black and white portrait', 'black', 'white', 'blanco y negro', 'monochrome', 'red, black and white']) {
    assert.equal(plan({ metadata: { description } }).skip, 'no_match');
}
const images = [{ aiMetadata: { description: bw, visualTreatments: ['blur'] } },
    { metadata: { descriptionEn: bw, descriptionEs: 'Gato', visualTreatments: [bw] } },
    { metadata: { description: 'Sunset' } }];
const { after } = plan({ images });
assert.deepEqual(after.images[0].metadata.visualTreatments, ['blur', bw]);
assert.deepEqual(after.images[1].metadata.visualTreatments, [bw]);
assert.equal(after.images[1], images[1]);
assert.equal(after.images[2], images[2]);
assert.equal(plan(after).skip, 'already_present');
assert.equal(plan({ metadata: { description: bw, visualTreatments: Array(8).fill('blur') } }).skip, 'field_limit_or_invalid_value');
assert.equal(plan({ metadata: { description: bw }, images: [{ analysis: { status: 'processing' } }] }).skip, 'ai_in_progress');
console.log('OK black and white');

