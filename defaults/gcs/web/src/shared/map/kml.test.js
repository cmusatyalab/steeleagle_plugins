import { describe, it, expect } from 'vitest';
import { toKml } from './kml.js';
import fixture from './testdata/kml-fixture.json';
// What tokml 0.4.0 produced for kml-fixture.json, captured before tokml was replaced.
// toKml must keep producing exactly this, so exported KML files don't change.
import tokmlOutput from './testdata/kml-tokml-output.json';

describe('toKml', () => {
    it('matches tokml for a collection of every geometry type, escaping, and dropped features', () => {
        expect(toKml(fixture)).toBe(tokmlOutput.collection);
    });

    it('matches tokml for a single feature', () => {
        expect(toKml(fixture.features[1])).toBe(tokmlOutput.feature);
    });

    it('matches tokml for a bare geometry', () => {
        expect(toKml({ type: 'Point', coordinates: [1, 2] })).toBe(tokmlOutput.geometry);
    });

    it('matches tokml for an empty collection', () => {
        expect(toKml({ type: 'FeatureCollection', features: [] })).toBe(tokmlOutput.empty);
    });
});
