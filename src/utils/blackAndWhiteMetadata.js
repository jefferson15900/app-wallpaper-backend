const { snapshotFields, SNAPSHOT_FIELDS } = require('./legacyWallpaperMetadata');
const { effectiveMetadata, normalizeTerm } = require('./wallpaperMetadata');

const treatment = 'black and white';
const fields = ['description', 'descriptionEs', 'descriptionEn'];

function matches(value) {
    if (typeof value !== 'string') return false;
    const text = normalizeTerm(value).replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').replace(/[.!]$/, '').trim();
    return /^(black|balck|blak|bleck|blcak) *(and|nad|adn|&) *(white|whte|withe|whit|whiet|wite)$/.test(text);
}

function hasDescription(metadata) {
    return fields.some(key => matches(metadata?.[key]));
}

function planLegacyWallpaper(record, runId) {
    const general = record.metadata || {};
    const images = record.images || [];
    const visible = images.map(image => effectiveMetadata(image, general));
    const targets = visible.map(hasDescription);
    if (!(images.length ? targets.some(Boolean) : hasDescription(general))) return { skip: 'no_match' };
    if (images.some(image => ['pending', 'processing'].includes(image.analysis?.status))) {
        return { skip: 'ai_in_progress' };
    }

    const assignments = { visualTreatments: [] };
    const after = {};
    let invalid = false;
    function addTreatment(metadata, existing = []) {
        if (!Array.isArray(existing) || existing.some(term => typeof term !== 'string')) {
            invalid = true;
            return metadata;
        }
        if (existing.some(term => matches(term) || normalizeTerm(term) === 'blanco y negro')) return metadata;
        if (existing.length >= 8) {
            invalid = true;
            return metadata;
        }
        assignments.visualTreatments.push(treatment);
        return { ...metadata, visualTreatments: [...existing, treatment] };
    }

    // A shared treatment would mask image-specific AI treatments or affect other images.
    const shared = hasDescription(general) && targets.every(Boolean) &&
        images.every(image => image.metadata?.visualTreatments === undefined &&
            (general.visualTreatments !== undefined || image.aiMetadata?.visualTreatments === undefined));
    if (shared) {
        const metadata = addTreatment(general, general.visualTreatments);
        if (metadata !== general) after.metadata = metadata;
    } else {
        const updated = images.map((image, index) => {
            if (!targets[index]) return image;
            const metadata = addTreatment(image.metadata, visible[index].visualTreatments);
            return metadata === image.metadata ? image : { ...image, metadata };
        });
        if (assignments.visualTreatments.length) after.images = updated;
    }
    if (invalid) return { skip: 'field_limit_or_invalid_value' };
    if (!assignments.visualTreatments.length) return { skip: 'already_present' };
    after.metadataRevision = (record.metadataRevision || 0) + 1;
    after.tags = [...new Set([...(record.tags || []), treatment])];
    return { id: record._id, runId, before: snapshotFields(record), after,
        scope: after.images ? 'image' : 'publication', assignments, reviewTags: [] };
}

module.exports = { MIGRATION_VERSION: 'copy-black-and-white-v2', SNAPSHOT_FIELDS, planLegacyWallpaper };
