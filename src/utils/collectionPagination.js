const { randomBytes } = require('node:crypto');
const mongoose = require('mongoose');

const DAY_MS = 24 * 60 * 60 * 1000;

function collectionVisit(value, collectionId, now = Date.now()) {
    if (value === undefined) return { seed: randomBytes(16).toString('hex'), asOf: now };
    try {
        if (typeof value !== 'string' || value.length > 1024 || !/^[\w-]+$/.test(value)) throw new Error();
        const cursor = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
        if (cursor?.v !== 1 || cursor.collectionId !== collectionId ||
            typeof cursor.seed !== 'string' || !/^[a-f0-9]{32}$/.test(cursor.seed) ||
            !Number.isSafeInteger(cursor.asOf) || cursor.asOf < 0 || cursor.asOf > now ||
            ![0, 1].includes(cursor.recent) || !Number.isFinite(cursor.rank) || Math.abs(cursor.rank) > 2 ** 63 ||
            typeof cursor.id !== 'string' || !/^[a-f0-9]{24}$/.test(cursor.id)) throw new Error();
        return cursor;
    } catch {
        throw Object.assign(new Error('La continuación de la colección no es válida. Abre la colección de nuevo.'), { status: 400 });
    }
}

function collectionPipeline(filter, visit, limit) {
    return [
        { $match: { ...filter, createdAt: { $lte: new Date(visit.asOf) } } },
        // Sort only IDs and ranking fields, rather than full image documents.
        { $project: { _id: 1, recent: { $cond: [{ $gt: ['$createdAt', new Date(visit.asOf - DAY_MS)] }, 1, 0] },
            rank: { $toDouble: { $toHashedIndexKey: { $concat: [visit.seed, { $toString: '$_id' }] } } } } },
        // Freeze the 24-hour boundary and seed for the whole visit. Keyset pagination
        // also keeps removals and new uploads from shifting subsequent pages.
        ...(visit.id ? [{ $match: { $or: [
            { recent: { $lt: visit.recent } },
            { recent: visit.recent, rank: { $lt: visit.rank } },
            { recent: visit.recent, rank: visit.rank, _id: { $lt: new mongoose.Types.ObjectId(visit.id) } },
        ] } }] : []),
        { $sort: { recent: -1, rank: -1, _id: -1 } },
        { $limit: limit + 1 },
    ];
}

function nextCollectionCursor(item, visit, collectionId) {
    return Buffer.from(JSON.stringify({ v: 1, collectionId, seed: visit.seed, asOf: visit.asOf,
        recent: item.recent, rank: item.rank, id: String(item._id) })).toString('base64url');
}

module.exports = { collectionVisit, collectionPipeline, nextCollectionCursor };
