import { describe, it, expect } from 'vitest';
import { bfsLayout, coerceDefault, edgeAppearance, getNamedAreas } from './layout.js';

describe('bfsLayout', () => {
    it('places nodes in columns by distance from the start, unreachable ones last', () => {
        const edges = [
            { source: 'a', target: 'b' },
            { source: 'a', target: 'c' },
            { source: 'b', target: 'b' },
        ];
        expect(bfsLayout(['a', 'b', 'c', 'd'], 'a', edges)).toEqual({
            a: { x: 0, y: 0 },
            b: { x: 260, y: 0 },
            c: { x: 260, y: 130 },
            d: { x: 520, y: 0 },
        });
    });

    it('starts from the first node without a start', () => {
        expect(bfsLayout(['x', 'y'], null, [{ source: 'x', target: 'y' }])).toEqual({
            x: { x: 0, y: 0 },
            y: { x: 260, y: 0 },
        });
    });
});

describe('coerceDefault', () => {
    it("gives a default the field's type", () => {
        expect(coerceDefault({ type: 'number', default: '10.5' })).toBe(10.5);
        expect(coerceDefault({ type: 'integer', default: 'x' })).toBe('x');
        expect(coerceDefault({ type: 'boolean', default: 'true' })).toBe(true);
        expect(coerceDefault({ type: 'string', default: 'Mode.A' })).toBe('Mode.A');
    });
});

describe('getNamedAreas', () => {
    it('lists the named features, and none for bad JSON', () => {
        const fc = { features: [{ properties: { name: 'north' } }, { properties: {} }] };
        expect(getNamedAreas(JSON.stringify(fc))).toEqual(['north']);
        expect(getNamedAreas(fc)).toEqual(['north']);
        expect(getNamedAreas('{')).toEqual([]);
    });
});

describe('edgeAppearance', () => {
    it('animates event transitions and gives "done" an arrowhead', () => {
        expect(edgeAppearance('low_battery')).toMatchObject({ animated: true, style: { stroke: '#c47aff' } });
        expect(edgeAppearance('done')).toMatchObject({ animated: false, markerEnd: { color: '#a3e8a0' } });
    });
});
