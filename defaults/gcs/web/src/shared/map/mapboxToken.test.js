import { describe, it, expect } from 'vitest';
import { hasMapboxToken, mapboxToken, setMapboxToken } from './mapboxToken.js';

describe('the Mapbox token', () => {
    it('is missing until main.jsx stores the GCS\'s', () => {
        expect(hasMapboxToken()).toBe(false);
        setMapboxToken('pk.x');
        expect(hasMapboxToken()).toBe(true);
        expect(mapboxToken()).toBe('pk.x');
    });

    it('is missing when the GCS has none', () => {
        setMapboxToken('');
        expect(hasMapboxToken()).toBe(false);
    });
});
