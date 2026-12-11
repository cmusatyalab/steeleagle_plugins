// GeoJSON → KML, for the Plan page's "Export KML". It writes what tokml 0.4.0 wrote with its
// default options (kml.test.js pins the output), without tokml's stale dependency tree.
//
// Each feature becomes a Placemark with its `name`, `description` and `timestamp` properties,
// every property as ExtendedData, and its geometry. Features with no properties, no geometry,
// or an unknown geometry type are left out.

function encode(value) {
    return (value === null ? '' : value.toString())
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function tag(name, contents, attributes = []) {
    const attrs = attributes.map(([k, v]) => ` ${k}="${v}"`).join('');
    return `<${name}${attrs}>${contents}</${name}>`;
}

const coordinates = (points) => points.map((p) => p.join(',')).join(' ');

const ring = (kind, points) => tag(kind, tag('LinearRing', tag('coordinates', coordinates(points))));

const multi = (items, write) => (items.length ? tag('MultiGeometry', items.map(write).join('')) : '');

const geometries = {
    Point: (g) => tag('Point', tag('coordinates', g.coordinates.join(','))),
    LineString: (g) => tag('LineString', tag('coordinates', coordinates(g.coordinates))),
    Polygon: (g) => {
        if (!g.coordinates.length) return '';
        const [outer, ...inner] = g.coordinates;
        return tag(
            'Polygon',
            ring('outerBoundaryIs', outer) + inner.map((r) => ring('innerBoundaryIs', r)).join(''),
        );
    },
    MultiPoint: (g) => multi(g.coordinates, (c) => geometries.Point({ coordinates: c })),
    MultiLineString: (g) => multi(g.coordinates, (c) => geometries.LineString({ coordinates: c })),
    MultiPolygon: (g) => multi(g.coordinates, (c) => geometries.Polygon({ coordinates: c })),
    GeometryCollection: (g) => tag('MultiGeometry', g.geometries.map(geometry).join('')),
};

function validGeometry(g) {
    return Boolean(
        g && g.type && (g.coordinates || (g.type === 'GeometryCollection' && g.geometries?.every(validGeometry))),
    );
}

function geometry(g) {
    return geometries[g.type] ? geometries[g.type](g) : '';
}

function placemark(feature) {
    const props = feature.properties;
    if (!props || !validGeometry(feature.geometry)) return '';
    const shape = geometry(feature.geometry);
    if (!shape) return '';
    const data = Object.entries(props)
        .map(([k, v]) => tag('Data', tag('value', encode(v)), [['name', encode(k)]]))
        .join('');
    return tag(
        'Placemark',
        (props.name ? tag('name', encode(props.name)) : '') +
            (props.description ? tag('description', encode(props.description)) : '') +
            tag('ExtendedData', data) +
            (props.timestamp ? tag('TimeStamp', tag('when', encode(props.timestamp))) : '') +
            shape,
    );
}

function placemarks(geojson) {
    if (!geojson.type) return '';
    if (geojson.type === 'FeatureCollection') {
        return geojson.features ? geojson.features.map(placemark).join('') : '';
    }
    if (geojson.type === 'Feature') return placemark(geojson);
    return placemark({ type: 'Feature', geometry: geojson, properties: {} });
}

export function toKml(geojson) {
    return (
        '<?xml version="1.0" encoding="UTF-8"?>' +
        tag('kml', tag('Document', placemarks(geojson)), [['xmlns', 'http://www.opengis.net/kml/2.2']])
    );
}
