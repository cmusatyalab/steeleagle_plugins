// Pure helpers of the Mission Builder canvas: how a transition edge looks,
// laying out a graph loaded from DSL, a field's default, and the map's named
// areas.
import { MarkerType } from '@xyflow/react';

// Event transitions are animated; "done" is static, so it gets an arrowhead to show direction.
export function edgeAppearance(eventId) {
    const isDone = eventId === 'done';
    const color = isDone ? '#a3e8a0' : '#c47aff';
    return {
        animated: !isDone,
        style: { stroke: color },
        labelStyle: { fill: color, fontSize: 10 },
        ...(isDone && { markerEnd: { type: MarkerType.ArrowClosed, color, width: 18, height: 18 } }),
    };
}

// BFS layout: place nodes in grid columns by distance from start
export function bfsLayout(nodeIds, startId, edges) {
    const adj = {};
    nodeIds.forEach((id) => {
        adj[id] = [];
    });
    edges.forEach((e) => {
        if (e.source !== e.target && adj[e.source]) adj[e.source].push(e.target);
    });

    const visited = new Set();
    const levels = {};
    const queue = startId ? [startId] : nodeIds.slice(0, 1);
    let level = 0;
    queue.forEach((id) => {
        visited.add(id);
        levels[id] = 0;
    });

    while (queue.length) {
        const next = [];
        queue.forEach((id) => {
            (adj[id] || []).forEach((t) => {
                if (!visited.has(t)) {
                    visited.add(t);
                    levels[t] = level + 1;
                    next.push(t);
                }
            });
        });
        queue.length = 0;
        queue.push(...next);
        if (next.length) level++;
    }
    // any unreachable nodes get appended after
    nodeIds.forEach((id) => {
        if (!(id in levels)) levels[id] = level + 1;
    });

    const colCounts = {};
    const positions = {};
    nodeIds.forEach((id) => {
        const col = levels[id] ?? 0;
        const row = colCounts[col] ?? 0;
        colCounts[col] = row + 1;
        positions[id] = { x: col * 260, y: row * 130 };
    });
    return positions;
}

// Coerces a FieldSchema's raw string default (the proto's wire type,
// regardless of the field's own kind) to the JS type params actually
// need: a number for number/integer fields, a boolean for boolean
// fields, the string as-is otherwise (including enum idents and
// map_feature area names, which are genuinely strings).
export function coerceDefault(field) {
    if (field.type === 'number' || field.type === 'integer') {
        const n = Number(field.default);
        return Number.isNaN(n) ? field.default : n;
    }
    if (field.type === 'boolean') return field.default === 'true';
    return field.default;
}

// Extract named areas from GeoJSON features string
export function getNamedAreas(featuresStr) {
    try {
        const fc = typeof featuresStr === 'string' ? JSON.parse(featuresStr) : featuresStr;
        return (fc.features || []).map((f) => f.properties?.name).filter(Boolean);
    } catch {
        return [];
    }
}
