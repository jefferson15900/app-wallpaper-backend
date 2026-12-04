// Run: node scripts/check-collection-order.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

// Evaluate the controller's actual ordering expression without a running database.
function evaluate(value, row, variables = {}) {
    if (typeof value === 'string' && value.startsWith('$$')) return variables[value.slice(2)];
    if (typeof value === 'string' && value.startsWith('$')) return row[value.slice(1)];
    if (Array.isArray(value)) return value.map(entry => evaluate(entry, row, variables));
    if (!value || typeof value !== 'object') return value;
    const [operator, input] = Object.entries(value)[0];
    if (operator === '$reduce') return evaluate(input.input, row, variables).reduce((acc, entry) =>
        evaluate(input.in, row, { ...variables, value: acc, this: entry }), input.initialValue);
    const args = evaluate(input, row, variables);
    switch (operator) {
        case '$range': return Array.from({ length: args[1] - args[0] }, (_, i) => i + args[0]);
        case '$mod': return args[0] % args[1];
        case '$multiply': return args[0] * args[1];
        case '$add': return args[0] + args[1];
        case '$toString': return String(args);
        case '$substrBytes': return args[0].slice(args[1], args[1] + args[2]);
        case '$indexOfBytes': return args[0].indexOf(args[1]);
        default: throw new Error(`Unexpected expression ${operator}`);
    }
}
const records = Array.from({ length: 53 }, (_, i) => ({
    _id: (i + 1).toString(16).padStart(24, '0'), createdAt: i, status: 'approved', tags: ['gta'],
}));
records.push({ _id: 'f'.repeat(24), status: 'pending', tags: ['gta'] },
    { _id: 'e'.repeat(24), status: 'approved', tags: ['gta unrelated'] });
const matches = (row, filter) => row.status === filter.status && row.tags.some(tag => filter.tags.test(tag));
const sort = (rows, fields) => rows.sort((a, b) => {
    for (const [field, direction] of Object.entries(fields)) {
        if (a[field] !== b[field]) return (a[field] > b[field] ? 1 : -1) * direction;
    }
    return 0;
});
const Wallpaper = {
    aggregate: async pipeline => {
        let rows = records.map(row => ({ ...row }));
        for (const stage of pipeline) {
            if (stage.$match) rows = rows.filter(row => matches(row, stage.$match));
            if (stage.$addFields) rows = rows.map(row => ({ ...row, ...Object.fromEntries(
                Object.entries(stage.$addFields).map(([key, value]) => [key, evaluate(value, row)])) }));
            if (stage.$sort) sort(rows, stage.$sort);
            if (stage.$skip !== undefined) rows = rows.slice(stage.$skip);
            if (stage.$limit) rows = rows.slice(0, stage.$limit);
            if (stage.$project) rows.forEach(row => Object.keys(stage.$project).forEach(key => delete row[key]));
        }
        return rows;
    },
    find: filter => {
        let rows = records.filter(row => matches(row, filter));
        const query = {
            sort(fields) { sort(rows, fields); return query; },
            skip(count) { rows = rows.slice(count); return query; },
            limit(count) { return Promise.resolve(rows.slice(0, count)); },
        };
        return query;
    },
    populate: async (rows, options) => {
        assert.equal(options.select, 'username profilePic isVerified');
        return rows;
    },
};
const controller = { exports: {} };
vm.runInNewContext(fs.readFileSync(require.resolve('../src/controllers/spotlightController'), 'utf8'), {
    exports: controller.exports,
    require: name => {
        if (name === 'mongoose') return { isValidObjectId: value => /^[a-f\d]{24}$/.test(value) };
        if (name === '../models/Wallpaper') return Wallpaper;
        if (name === '../models/Spotlight') return { findOne: async () => ({ collectionTag: 'gta' }) };
        if (name === '../utils/wallpaperMetadata') return require('../src/utils/wallpaperMetadata');
        return {};
    },
});
async function request(page, seed) {
    let code = 200, body;
    const res = { status(value) { code = value; return this; }, set() {}, json(value) { body = value; } };
    await controller.exports.getCollection({ params: { id: 'a'.repeat(24) }, query: { page: String(page), seed } }, res);
    return { code, body };
}
async function check() {
    const order = [];
    for (let page = 1; page <= 3; page++) {
        const result = await request(page, '0.25');
        assert.equal(result.code, 200);
        assert.equal(result.body.hasMore, page < 3);
        assert.equal(result.body.items.length, page < 3 ? 20 : 13);
        result.body.items.forEach(item => assert.ok(!('collectionRandomOrder' in item)));
        order.push(...result.body.items.map(item => item._id));
    }
    assert.equal(new Set(order).size, 53, 'pagination neither loses nor repeats collection items');
    const first = (await request(1, '0.25')).body.items.map(item => item._id);
    assert.deepEqual(first, order.slice(0, 20), 'same visit keeps its ordering');
    assert.notDeepEqual((await request(1, '0.75')).body.items.map(item => item._id), first, 'a new visit changes ordering');
    assert.equal((await request(4, '0.25')).body.hasMore, false);
    assert.equal((await request(1)).body.items[0]._id, records[52]._id, 'older clients keep date order');
    for (const seed of ['', '-0.1', '1', 'NaN', ['0.25']]) assert.equal((await request(1, seed)).code, 400);
    for (const seed of ['0', '0.999999']) assert.equal((await request(1, seed)).code, 200);
    console.log('Collection ordering checks passed.');
}
check().catch(error => { console.error(error); process.exitCode = 1; });
