// @vitest-environment jsdom
// Each map gives mapbox-gl the stored token as it creates its Map, so a map
// whose code loads after main.jsx stored the token still has it.
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { setMapboxToken } from './mapboxToken.js';
import Mapbox from '../../features/control/map/Mapbox.jsx';
import MapDraw from '../../features/plan/map/MapDraw.jsx';

const tokens = vi.hoisted(() => []);
vi.mock('mapbox-gl', async () => {
    // A map whose every method answers another such stand-in
    const stub = () =>
        new Proxy(function () {}, { get: (_, key) => (key === 'then' ? undefined : stub()), apply: () => stub() });
    const gl = { accessToken: undefined };
    gl.Map = function Map() {
        tokens.push(gl.accessToken);
        return stub();
    };
    gl.Marker = function Marker() {
        return stub();
    };
    gl.Popup = function Popup() {
        return stub();
    };
    gl.NavigationControl = function NavigationControl() {
        return stub();
    };
    gl.LngLatBounds = function LngLatBounds() {
        return stub();
    };
    return { default: gl };
});
vi.mock('@mapbox/mapbox-gl-draw', () => ({
    default: function Draw() {
        return new Proxy(function () {}, { get: () => () => ({ features: [] }) });
    },
}));
vi.mock('../toast.jsx', () => ({ useToast: () => vi.fn() }));
vi.stubGlobal(
    'ResizeObserver',
    class {
        observe() {}
        disconnect() {}
    },
);

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let root;
afterEach(async () => {
    await act(async () => root.unmount());
    tokens.length = 0;
});

const render = async (el) => {
    root = createRoot(document.createElement('div'));
    await act(async () => root.render(el));
};

it('creates the Control map with the stored token', async () => {
    setMapboxToken('pk.control');
    await render(<Mapbox vehicles={[]} tracking={false} mapPanelSize={0} />);
    expect(tokens).toEqual(['pk.control']);
});

it('creates the Plan map with the stored token', async () => {
    setMapboxToken('pk.plan');
    await render(<MapDraw features="" setFeatures={() => {}} />);
    expect(tokens).toEqual(['pk.plan']);
});
