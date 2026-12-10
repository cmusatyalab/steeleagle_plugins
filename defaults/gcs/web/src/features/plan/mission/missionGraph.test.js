import { describe, it, expect } from 'vitest';
import { missionRequestBody } from './missionGraph.js';

const node = (id, instance_id, type_name, params = {}) => ({ id, data: { instance_id, type_name, params } });

describe('missionRequestBody', () => {
    it('keys nodes, edges and the start state by instance_id', () => {
        const nodes = [node('n1', 'takeoff', 'TakeOff', { Altitude: 5 }), node('n2', 'land', 'Land')];
        const edges = [
            { source: 'n1', target: 'n2', data: { eventId: 'low' } },
            { source: 'n2', target: 'n2' },
        ];
        const events = [{ instance_id: 'low', type_name: 'Battery', params: {} }];

        expect(missionRequestBody(nodes, edges, events, 'n1')).toEqual({
            nodes: [
                { instance_id: 'takeoff', type_name: 'TakeOff', params: { Altitude: 5 } },
                { instance_id: 'land', type_name: 'Land', params: {} },
            ],
            events,
            edges: [
                { source: 'takeoff', event_id: 'low', target: 'land' },
                { source: 'land', event_id: 'done', target: 'land' },
            ],
            start_id: 'takeoff',
        });
    });

    it('leaves start_id undefined without a start node', () => {
        expect(missionRequestBody([node('n1', 'a', 'Land')], [], [], null).start_id).toBeUndefined();
    });
});
