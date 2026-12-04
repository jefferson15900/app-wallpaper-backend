// Run: node scripts/check-related-discovery.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { relatedDiscoveryCategories, planRelatedDiscovery, mixRelatedDiscovery } = require('../src/utils/relatedDiscovery');
const metadata = require('../src/utils/wallpaperMetadata');

function batch(main, discovery, page, limit, seed) {
    const counts = Object.entries(discovery).map(([_id, items]) => ({ _id, count: items.length }));
    const plan = planRelatedDiscovery(main.length, counts, page, limit, seed);
    return mixRelatedDiscovery(main.slice(plan.mainSkip, plan.mainSkip + plan.mainTake),
        plan.selections.flatMap(entry => discovery[entry.category].slice(entry.skip, entry.skip + entry.take)));
}

const modes = new Set();
for (const seed of [1, 4194304, 12582910]) {
    const main = Array.from({ length: 120 }, (_, i) => `main-${i}`);
    const discovery = Object.fromEntries(['car', 'forest', 'city'].map(category => [category,
        Array.from({ length: 120 }, (_, i) => `${category}-${i}`)]));
    const seen = new Set();
    for (let page = 1; page <= 8; page++) {
        const items = batch(main, discovery, page, 12, seed);
        const alternatives = items.filter(item => !item.startsWith('main'));
        const count = alternatives.length;
        assert.ok(count === 1 || count === 2);
        modes.add(count === 1 ? 'one' : new Set(alternatives.map(item => item.split('-')[0])).size === 1 ? 'same' : 'different');
        assert.equal(items.length, 12);
        assert.ok(items.slice(0, 3).every(item => item.startsWith('main')));
        assert.deepEqual(batch(main, discovery, page, 12, seed), items);
        items.forEach(item => { assert.ok(!seen.has(item)); seen.add(item); });
    }
    assert.notDeepEqual(Array.from({ length: 8 }, (_, page) => batch(main, discovery, page + 1, 12, seed)),
        Array.from({ length: 8 }, (_, page) => batch(main, discovery, page + 1, 12, seed + 1)));
}
assert.equal(modes.size, 3, 'all three category combinations occur across batches');
// Exhausted pools and partial final batches must not skip or repeat any item.
for (const [mainCount, discoveryCount] of [[30, 1], [1, 30], [0, 9], [9, 0], [0, 0]]) {
    const main = Array.from({ length: mainCount }, (_, i) => `m-${i}`);
    const discovery = { car: Array.from({ length: discoveryCount }, (_, i) => `d-${i}`) };
    const items = Array.from({ length: 32 }, (_, page) => {
        const result = batch(main, discovery, page + 1, 12, 5);
        assert.ok(result.filter(item => item.startsWith('d-')).length <= 2);
        return result;
    }).flat();
    assert.deepEqual(new Set(items), new Set([...main, ...discovery.car]));
    assert.equal(items.length, mainCount + discoveryCount);
}
assert.equal(batch(['m-1', 'm-2'], { car: ['d-1', 'd-2'] }, 1, 1, 5)[0], 'm-1');
const singletonPools = { car: ['d-1'], city: ['d-2'], forest: ['d-3'] };
assert.equal(new Set(Array.from({ length: 4 }, (_, page) => batch([], singletonPools, page + 1, 12, 5)).flat()).size, 3);

function evaluate(expression, item) {
    if (typeof expression === 'string' && expression.startsWith('$')) return item[expression.slice(1)];
    if (Array.isArray(expression)) return expression.map(value => evaluate(value, item));
    if (!expression || typeof expression !== 'object') return expression;
    const [operator, input] = Object.entries(expression)[0];
    if (operator === '$cond') return evaluate(input[evaluate(input[0], item) ? 1 : 2], item);
    if (operator === '$switch') {
        const branch = input.branches.find(value => evaluate(value.case, item));
        return branch ? evaluate(branch.then, item) : input.default;
    }
    const args = evaluate(input, item);
    switch (operator) {
        case '$and': return args.every(Boolean);
        case '$not': return !args[0];
        case '$eq': return args[0] === args[1];
        case '$gt': return args[0] > args[1];
        case '$size': return args.length;
        case '$setIntersection': return [...new Set(args[0])].filter(value => args[1].includes(value));
        default: throw new Error(`Unexpected discovery expression: ${operator}`);
    }
}

const categoryOf = (sourceTags, tags) => evaluate(relatedDiscoveryCategories(sourceTags, []).expression, { tags });
assert.equal(categoryOf(['goku', 'anime'], ['naruto', 'anime']), null, 'another anime is not a category escape');
assert.equal(categoryOf(['anime'], ['car', 'photography']), 'car');
assert.equal(categoryOf(['anime'], ['ocean', 'photography']), 'forest', 'landscapes share a category');
assert.equal(categoryOf(['forest'], ['beach']), null, 'a second landscape stays in the main category');
assert.equal(categoryOf(['anime'], ['autos']), 'car', 'legacy aliases participate');
assert.equal(categoryOf(['anime'], ['unknown']), null, 'unknown tags are never invented into categories');

function matches(query, item) {
    if ('$expr' in query) return evaluate(query.$expr, item);
    if (query.$or) return query.$or.some(value => matches(value, item));
    return Object.entries(query).every(([field, condition]) => {
        const value = field.split('.').reduce((row, key) => row?.[key], item);
        if (condition && typeof condition === 'object') {
            if ('$ne' in condition) return value !== condition.$ne;
            if ('$in' in condition) return (Array.isArray(value) ? value : [value]).some(entry => condition.$in.includes(entry));
        }
        return value === condition;
    });
}

async function checkController() {
    const wall = (_id, tags, extra = {}) => ({ _id, tags, status: 'approved', artist: { isActive: true }, ...extra });
    let source = wall('source', ['goku', 'dragon ball', 'anime'], {
        metadata: { characters: ['goku'], franchises: ['dragon ball'], styles: ['anime'] },
    });
    const records = [source,
        ...Array.from({ length: 30 }, (_, i) => wall(`goku-${i}`, source.tags)),
        ...Array.from({ length: 10 }, (_, i) => wall(`vegeta-${i}`, ['vegeta', 'dragon ball', 'anime'])),
        ...Array.from({ length: 10 }, (_, i) => wall(`naruto-${i}`, ['naruto', 'anime'])),
        ...['car', 'city', 'ocean'].flatMap(term => Array.from({ length: 12 }, (_, i) => wall(`${term}-${i}`,
            [term, 'photography'], { images: [
                { assetId: 'other', metadata: { styles: ['photography'] } },
                { assetId: 'selected', metadata: { subjects: [term], environments: [term] } },
            ] }))),
        wall('unrelated', ['landscape']), wall('pending', ['anime'], { status: 'pending' }),
        wall('inactive', ['anime'], { artist: { isActive: false } }),
        wall('pending-car', ['car'], { status: 'pending' }),
        wall('inactive-car', ['car'], { artist: { isActive: false } }),
    ];
    const Wallpaper = {
        findById: () => ({ lean: async () => source }),
        aggregate: async pipeline => {
            const group = pipeline.find(stage => stage.$group)?.$group;
            if (group?._id === '$tags') return []; // Tag frequency does not affect this pagination check.
            function run(stages, input) {
                let result = input;
                for (const stage of stages) {
                    if (stage.$match) result = result.filter(item => matches(stage.$match, item));
                    if (stage.$addFields?.relatedCategory) result = result.map(item => ({ ...item,
                        relatedCategory: evaluate(stage.$addFields.relatedCategory, item) }));
                    if (stage.$group) {
                        const counts = new Map();
                        result.forEach(item => {
                            const category = evaluate(stage.$group._id, item);
                            counts.set(category, (counts.get(category) || 0) + 1);
                        });
                        result = [...counts].map(([_id, count]) => ({ _id, count }));
                    }
                    if (stage.$facet) result = [Object.fromEntries(Object.entries(stage.$facet)
                        .map(([key, values]) => [key, run(values, result)]))];
                    if (stage.$skip !== undefined) result = result.slice(stage.$skip);
                    if (stage.$limit !== undefined) {
                        assert.ok(stage.$limit > 0);
                        result = result.slice(0, stage.$limit);
                    }
                }
                return result;
            }
            return run(pipeline, records);
        },
    };
    const filename = path.join(__dirname, '../src/controllers/wallpaperController.js');
    const code = fs.readFileSync(filename, 'utf8');
    const handler = code.slice(code.indexOf('exports.getRelatedWallpapers ='), code.indexOf('// 🆔 OBTENER UNO POR ID'));
    const exports = {};
    vm.runInNewContext(handler, { exports, Wallpaper, RelatedCache: {}, ...metadata,
        relatedDiscoveryCategories, planRelatedDiscovery, mixRelatedDiscovery, console });
    const received = [];
    const modes = new Set();
    for (let page = 1; page <= 40; page++) {
        const res = { json: data => { received.push(...data); return data; },
            status: code => { throw new Error(`Controller returned ${code}`); } };
        const before = received.length;
        await exports.getRelatedWallpapers({ params: { id: 'source' }, query: { seed: '0.25', page: String(page) } }, res);
        const alternatives = received.slice(before).filter(item => ['car', 'city', 'ocean'].includes(item.tags[0]));
        assert.ok(alternatives.length <= 2);
        if (page <= 4) {
            assert.equal(received.length - before, 12);
            assert.ok(alternatives.length > 0, 'every full batch offers a category escape');
        }
        alternatives.forEach(item => assert.equal(item.matchedAssetId, 'selected', 'open the alternative category image'));
        if (alternatives.length) modes.add(alternatives.length === 1 ? 'one'
            : new Set(alternatives.map(item => item.tags[0])).size === 1 ? 'same' : 'different');
    }
    assert.equal(received.length, 86);
    assert.equal(new Set(received.map(item => item._id)).size, 86);
    assert.equal(modes.size, 3);
    assert.ok(received.every(item => !['source', 'pending', 'inactive', 'unrelated', 'pending-car', 'inactive-car'].includes(item._id)));
    assert.ok(received.every(item => !('relatedCategory' in item)), 'internal categories stay out of the API response');
    assert.ok(received.slice(0, 3).every(item => item._id.startsWith('goku-')));
    assert.ok(received.some(item => item._id.startsWith('naruto-')));
    source = wall('source', ['rare topic']);
    const res = { json(data) {
        assert.ok(data.length > 0 && data.length <= 2, 'legacy metadata still allows discovery');
    }, status() { throw new Error('Legacy recommendation failed'); } };
    await exports.getRelatedWallpapers({ params: { id: 'source' }, query: { seed: '0.5' } }, res);
}

checkController().then(() => console.log('Related discovery checks passed.')).catch(error => {
    console.error(error);
    process.exitCode = 1;
});
