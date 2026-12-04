// Run: node scripts/check-collection-order.cjs (no database connection).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const mongoose = require('mongoose');
const { collectionVisit, collectionPipeline, nextCollectionCursor } = require('../src/utils/collectionPagination');

const collectionId = 'a'.repeat(24);
const now = Date.now();
const visit = collectionVisit(undefined, collectionId, now);
const otherVisit = collectionVisit(undefined, collectionId, now);
assert.notEqual(visit.seed, otherVisit.seed, 'each visit gets a different shuffle');
const rows = Array.from({ length: 21 }, (_, index) => ({
    _id: new mongoose.Types.ObjectId(index.toString(16).padStart(24, '0')),
    recent: index < 20 ? 1 : 0, rank: 100 - index,
}));
const token = nextCollectionCursor(rows[19], visit, collectionId);
const cursor = collectionVisit(token, collectionId, now + 3600000);
assert.equal(cursor.seed, visit.seed);
assert.equal(cursor.asOf, now, 'crossing the 24-hour boundary must not regroup a running visit');
assert.equal(cursor.recent, 1);
assert.equal(cursor.rank, rows[19].rank);
assert.equal(cursor.id, String(rows[19]._id));

const filter = { status: 'approved', tags: /^test$/i };
const pipeline = collectionPipeline(filter, cursor, 20);
assert.equal(pipeline[0].$match.status, 'approved');
assert.equal(pipeline[0].$match.tags, filter.tags);
assert.equal(pipeline[0].$match.createdAt.$lte.getTime(), now, 'new uploads wait for the next visit');
const projection = pipeline[1].$project;
assert.equal(projection.recent.$cond[0].$gt[1].getTime(), now - 86400000);
assert.deepEqual(projection.rank.$toDouble.$toHashedIndexKey.$concat, [visit.seed, { $toString: '$_id' }]);
assert.deepEqual(pipeline.at(-2).$sort, { recent: -1, rank: -1, _id: -1 });
assert.equal(pipeline.at(-1).$limit, 21);
assert.deepEqual(pipeline[2].$match.$or.slice(0, 2), [
    { recent: { $lt: 1 } }, { recent: 1, rank: { $lt: rows[19].rank } },
]);
assert.equal(String(pipeline[2].$match.$or[2]._id.$lt), String(rows[19]._id), 'rank ties use the unique ID');
assert.equal(collectionPipeline(filter, visit, 20).length, 4, 'first page has no continuation filter');
for (const value of ['', 'bad!', [], { $ne: '' }, 'x'.repeat(1025)]) {
    assert.throws(() => collectionVisit(value, collectionId, now), error => error.status === 400);
}
assert.throws(() => collectionVisit(token, 'b'.repeat(24), now), error => error.status === 400);
const decoded = JSON.parse(Buffer.from(token, 'base64url').toString());
for (const change of [{ asOf: now + 1 }, { rank: '1' }, { rank: 1e30 }, { recent: 2 }, { seed: '$bad' }, { id: 'bad' }]) {
    const bad = Buffer.from(JSON.stringify({ ...decoded, ...change })).toString('base64url');
    assert.throws(() => collectionVisit(bad, collectionId, now), error => error.status === 400);
}

async function checkController() {
    const file = require.resolve('../src/controllers/spotlightController');
    const localRequire = createRequire(file);
    const controller = {};
    let ranked = rows, foundBanner = true, queries = 0;
    const Wallpaper = {
        aggregate: async () => { queries++; return ranked; },
        find: () => ({ populate: async () => rows.slice(0, 20).toReversed().map(item => ({
            _id: item._id, imageUrl: 'https://images.test/wallpaper.jpg', tags: ['test'],
        })) }),
    };
    vm.runInNewContext(fs.readFileSync(file, 'utf8'), { exports: controller, require: name => {
        if (name === '../models/Wallpaper') return Wallpaper;
        if (name === '../models/Spotlight') return { findOne: async () => foundBanner ? { collectionTag: 'test' } : null };
        if (name === '../services/spotlightCoverStorage') return {};
        return localRequire(name);
    } });
    const request = async query => {
        const res = { code: 200, status(code) { this.code = code; return this; },
            set() {}, json(body) { this.body = body; return this; } };
        await controller.getCollection({ params: { id: collectionId }, query: { pagination: 'cursor', ...query } }, res);
        return res;
    };
    let result = await request({});
    assert.equal(result.code, 200);
    assert.equal(result.body.items.length, 20, 'all 20 new uploads can occupy the first page');
    assert.deepEqual(Array.from(result.body.items, item => String(item._id)), rows.slice(0, 20).map(item => String(item._id)),
        'loading populated documents must preserve the ranked order');
    assert.equal(result.body.hasMore, true);
    assert.equal(collectionVisit(result.body.nextCursor, collectionId).id, String(rows[19]._id));
    ranked = [];
    result = await request({ cursor: result.body.nextCursor });
    assert.equal(result.body.items.length, 0);
    assert.equal(result.body.hasMore, false);
    assert.equal(result.body.nextCursor, null);
    const before = queries;
    assert.equal((await request({ cursor: 'bad!' })).code, 400);
    assert.equal(queries, before, 'invalid cursors never query wallpapers');
    foundBanner = false;
    assert.equal((await request({})).code, 404, 'removed banners stay unavailable');
}

checkController().then(() => console.log('Collection order checks passed.')).catch(error => {
    console.error(error); process.exitCode = 1;
});
