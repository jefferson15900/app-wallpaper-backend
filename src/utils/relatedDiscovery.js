const { ALIASES } = require('./wallpaperMetadata');

// ponytail: use the catalogue's explicit vocabulary; unknown tags stay in related results.
// Order gives overlapping publications one category, so pools never repeat a publication.
const CATEGORY_TERMS = [
    ['anime'], ['cartoon'], ['gaming'], ['cyberpunk'], ['fantasy'], ['sci-fi'],
    ['abstract'], ['pixel art'], ['motivational', 'typography'],
    ['car'], ['animal', 'dog', 'cat'], ['city', 'street'],
    ['space', 'planet', 'spaceship', 'astronaut'],
    ['forest', 'ocean', 'mountain', 'desert', 'beach', 'snow', 'sunset', 'flower'],
    ['girl', 'boy', 'man', 'woman'], ['dragon'], ['robot'],
    ['minimalist'], ['photography'], ['illustration'], ['3d'],
].map(terms => ({
    category: terms[0],
    terms: terms.flatMap(term => [term, ...Object.values(ALIASES).flatMap(field => field[term] || [])]),
}));

function relatedDiscoveryCategories(originalTags, identityTags) {
    const source = CATEGORY_TERMS.find(entry => entry.terms.some(term => originalTags.includes(term)));
    const excluded = [...new Set([...(source?.terms || originalTags), ...identityTags])];
    return {
        categories: CATEGORY_TERMS,
        tags: [...new Set(CATEGORY_TERMS.flatMap(entry => entry.terms))],
        expression: { $cond: [
            { $gt: [{ $size: { $setIntersection: ['$tags', excluded] } }, 0] },
            null,
            { $switch: {
                branches: CATEGORY_TERMS.map(({ category, terms }) => ({
                    case: { $gt: [{ $size: { $setIntersection: ['$tags', terms] } }, 0] },
                    then: category,
                })),
                default: null,
            } },
        ] },
    };
}

// Replay small per-category offsets with the session seed: retries and pages stay stable.
function planRelatedDiscovery(mainCount, categoryCounts, page, limit, seed) {
    const categories = categoryCounts.filter(entry => entry.count > 0)
        .map(entry => ({ category: entry._id, count: entry.count, skip: 0 }))
        .sort((a, b) => a.category.localeCompare(b.category));
    let mainSkip = 0;
    for (let batch = 1; batch <= page; batch++) {
        let state = (seed ^ Math.imul(batch, 0x9e3779b9)) >>> 0;
        const random = length => {
            state = (state + 0x6d2b79f5) >>> 0;
            let value = Math.imul(state ^ (state >>> 15), state | 1);
            value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
            return ((value ^ (value >>> 14)) >>> 0) % length;
        };
        const mode = random(3); // One image, two from one category, or two distinct categories.
        const quota = Math.min(mode === 0 ? 1 : 2, limit - 1);
        const available = categories.filter(entry => entry.skip < entry.count);
        const selections = [];
        if (quota > 0 && available.length) {
            const sameCategory = mode === 1 && quota === 2
                ? available.filter(entry => entry.count - entry.skip >= 2) : [];
            const choices = sameCategory.length ? sameCategory : available;
            const first = choices[random(choices.length)];
            const take = sameCategory.length ? 2 : 1;
            selections.push({ category: first.category, skip: first.skip, take });
            if (quota === 2 && take === 1) {
                const others = available.filter(entry => entry !== first);
                const second = others.length ? others[random(others.length)]
                    : first.count - first.skip >= 2 ? first : null;
                if (second === first) {
                    selections[0].take++;
                } else if (second) {
                    selections.push({ category: second.category, skip: second.skip, take: 1 });
                }
            }
        }
        const discoveryTake = selections.reduce((total, entry) => total + entry.take, 0);
        const mainTake = Math.min(limit - discoveryTake, mainCount - mainSkip);
        const plan = { mainSkip, mainTake, discoveryTake, selections };
        if (batch === page || mainTake + discoveryTake === 0) {
            return plan;
        }
        mainSkip += mainTake;
        for (const selection of selections) {
            categories.find(entry => entry.category === selection.category).skip += selection.take;
        }
    }
}

function mixRelatedDiscovery(main, discovery) {
    const result = [...main];
    discovery.forEach((item, index) => result.splice(Math.min(3 + index * 4, result.length), 0, item));
    return result;
}

module.exports = { relatedDiscoveryCategories, planRelatedDiscovery, mixRelatedDiscovery };
