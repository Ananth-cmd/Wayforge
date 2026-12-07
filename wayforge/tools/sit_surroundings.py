#!/usr/bin/env python3
"""
\\file sit_surroundings.py
\\brief Build a building's surroundings (ground, water, roads, landmarks) from OpenStreetMap

Usage:
    python tools/sit_surroundings.py [osm.json]
    python tools/sit_surroundings.py --lat LAT --lon LON --bounds X0,Y0,X1,Y1
                                     [--heading DEG] [--exclude X0,Y0,X1,Y1] [--osm osm.json] [--out FILE]

The first form is the SIT Punggol campus: location from site.json, output to
data/plans/sit-punggol/surroundings.json, which tools/build_sit_punggol.py
puts into the campus .wfb as "site" so the Navigator can draw what is around
the blocks. The second form is any building (used by the MCP server,
wayforge/mcp): --lat / --lon is where plan point (0, 0) is, --heading which
way "up" on the plan faces (degrees clockwise from north, default 0),
--bounds the box to cover in plan metres, --exclude a box in plan metres
whose OpenStreetMap buildings are left out (the building itself). It prints
the JSON to stdout unless --out is given.

Without an OpenStreetMap file the area is downloaded from the Overpass API:
each server in turn, and all of them once more after 5 s if none answered.
WF_OVERPASS (comma-separated URLs) replaces the public servers, for example
with a self-hosted one. With a file it reads a saved Overpass answer
(out body geom).

Everything is in plan coordinates: metres along the plan's x / y axes from
plan point (0, 0), which with heading 0 is metres east / north (the campus
frame of site.json, the same as the block placements and bridges). Shapes are
cut to the box and simplified to 0.5 m.

Written:
    source     the OpenStreetMap attribution
    bounds     [x0, y0, x1, y1] of the box
    areas      water, park, grass, trees and plaza outlines (kind, name, polygon)
    roads      road, path and cycle lines (kind, name, width, points)
    buildings  neighbouring buildings (name, kind, levels, polygon)
    landmarks  named points to find your way by (name, kind, pos)

Exit codes:
    0  surroundings written
    1  download failed or the answer was not usable
    2  bad usage or missing files

Data: OpenStreetMap contributors, Open Database License (ODbL).

\\author Ananthan Elangovan (ananthan.e@digipen.edu)

Contribution: Ananthan Elangovan 100%
  - Overpass query, projection to campus metres, clipping and simplifying
  - Choice of areas, roads, buildings and landmarks to keep
  - Any building: location, heading, box and a footprint to leave out from the command line; second Overpass server

AI declaration: Claude Opus was used as a support tool for debugging and build infrastructure.

\\date 2026-11-16
\\copyright 2026 DigiPen Institute of Technology Singapore. All rights reserved.
"""
import argparse
import json
import math
import os
import sys
import time
import urllib.parse
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SITE_DIR = os.path.join(ROOT, 'data', 'plans', 'sit-punggol')
SIT_BOUNDS = (-460.0, -320.0, 470.0, 260.0)   # box around the campus, metres: includes the MRT station and the reservoir shore
EARTH = 6378137.0
# tried in order; the public servers answer 429 / 502 / 504 or an HTML error page when busy
OVERPASS = tuple(os.environ.get('WF_OVERPASS', '').split(',')) if os.environ.get('WF_OVERPASS') else     ('https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter')
RETRY_AFTER = 5.0                                   # seconds before the second round

# highway value -> (kind, width in metres)
ROADS = {'secondary': ('road', 9.0), 'secondary_link': ('road', 6.0), 'tertiary': ('road', 8.0),
         'residential': ('road', 7.0), 'unclassified': ('road', 7.0), 'service': ('road', 4.5),
         'footway': ('path', 2.5), 'pedestrian': ('path', 4.0), 'path': ('path', 2.0), 'steps': ('path', 2.0),
         'track': ('path', 2.5), 'cycleway': ('cycle', 2.5)}
# building values not worth drawing; on SIT Punggol the university blocks are the campus model itself
SKIP_BUILDINGS = {'bridge', 'roof', 'construction', 'proposed'}
SIT_SKIP = SKIP_BUILDINGS | {'university'}


def to_world(x, y, heading):
    """Plan metres -> metres east / north, for a plan whose "up" faces heading degrees clockwise from north."""
    c, s = math.cos(math.radians(heading)), math.sin(math.radians(heading))
    return x * c + y * s, -x * s + y * c


def query(lat0, lon0, heading, bounds):
    """Overpass query for everything in the lat / lon box that covers the plan box."""
    x0, y0, x1, y1 = bounds
    corners = [to_world(x, y, heading) for x, y in ((x0, y0), (x1, y0), (x1, y1), (x0, y1))]
    k = 180.0 / math.pi / EARTH
    s, n = lat0 + min(c[1] for c in corners) * k, lat0 + max(c[1] for c in corners) * k
    kx = k / math.cos(math.radians(lat0))
    w, e = lon0 + min(c[0] for c in corners) * kx, lon0 + max(c[0] for c in corners) * kx
    box = f'{s:.6f},{w:.6f},{n:.6f},{e:.6f}'
    return ('[out:json][timeout:60];(way(' + box + ');relation(' + box + ')[natural=water];'
            'node(' + box + ')[name];);out body geom;')


def download(q):
    data = urllib.parse.urlencode({'data': q}).encode()
    errors = []
    for attempt in range(2):
        if attempt: time.sleep(RETRY_AFTER)
        for url in OVERPASS:
            req = urllib.request.Request(url, data=data, headers={'User-Agent': 'wayforge-campus-build/1.0'})
            try:
                with urllib.request.urlopen(req, timeout=120) as r:
                    body = r.read()
            except Exception as e:                      # HTTP errors, timeouts: try the next server
                errors.append(f'{url}: {e}')
                continue
            try:
                return json.loads(body)
            except ValueError:
                errors.append(f'{url}: busy (sent an error page instead of data)')
    raise RuntimeError('the Overpass servers are busy, try again in a minute (' + '; '.join(errors[-len(OVERPASS):]) + ')')


def simplify(pts, tol):
    """Douglas-Peucker on an open line."""
    if len(pts) < 3: return pts
    keep = [False] * len(pts)
    keep[0] = keep[-1] = True
    stack = [(0, len(pts) - 1)]
    while stack:
        i, j = stack.pop()
        (ax, ay), (bx, by) = pts[i], pts[j]
        ln = math.hypot(bx - ax, by - ay) or 1.0
        best, bi = -1.0, -1
        for k in range(i + 1, j):
            d = abs((bx - ax) * (ay - pts[k][1]) - (ax - pts[k][0]) * (by - ay)) / ln
            if d > best: best, bi = d, k
        if best > tol:
            keep[bi] = True
            stack += [(i, bi), (bi, j)]
    return [p for p, k in zip(pts, keep) if k]


def simplify_ring(ring, tol):
    """Douglas-Peucker on a closed ring: split at the point farthest from the start, simplify both halves."""
    pts = ring[:-1] if math.dist(ring[0], ring[-1]) < 0.01 else ring
    if len(pts) < 5: return pts
    far = max(range(len(pts)), key=lambda i: math.dist(pts[i], pts[0]))
    return simplify(pts[:far + 1], tol)[:-1] + simplify(pts[far:] + [pts[0]], tol)[:-1]


def clip_polygon(poly, bounds):
    """Sutherland-Hodgman: the part of a polygon inside bounds."""
    x0, y0, x1, y1 = bounds
    sides = [(0, x0, 1), (0, x1, -1), (1, y0, 1), (1, y1, -1)]      # axis, limit, sign of the inside
    for axis, lim, sign in sides:
        out = []
        for i, p in enumerate(poly):
            q = poly[i - 1]
            pin, qin = (p[axis] - lim) * sign >= 0, (q[axis] - lim) * sign >= 0
            if pin != qin:
                t = (lim - q[axis]) / (p[axis] - q[axis])
                out.append((q[0] + (p[0] - q[0]) * t, q[1] + (p[1] - q[1]) * t))
            if pin: out.append(p)
        poly = out
        if len(poly) < 3: return []
    return poly


def clip_line(pts, bounds):
    """Pieces of a line inside bounds (Liang-Barsky per segment)."""
    x0, y0, x1, y1 = bounds
    pieces, cur = [], []
    for a, b in zip(pts, pts[1:]):
        dx, dy = b[0] - a[0], b[1] - a[1]
        t0, t1, ok = 0.0, 1.0, True
        for p, q in ((-dx, a[0] - x0), (dx, x1 - a[0]), (-dy, a[1] - y0), (dy, y1 - a[1])):
            if p == 0:
                if q < 0: ok = False
            else:
                t = q / p
                if p < 0: t0 = max(t0, t)
                else: t1 = min(t1, t)
        if not ok or t0 > t1:
            if len(cur) > 1: pieces.append(cur)
            cur = []
            continue
        s, e = (a[0] + dx * t0, a[1] + dy * t0), (a[0] + dx * t1, a[1] + dy * t1)
        if not cur or math.dist(cur[-1], s) > 1e-6:
            if len(cur) > 1: pieces.append(cur)
            cur = [s]
        cur.append(e)
        if t1 < 1.0:
            if len(cur) > 1: pieces.append(cur)
            cur = []
    if len(cur) > 1: pieces.append(cur)
    return pieces


def rings_of(relation, xy):
    """Outer rings of a multipolygon relation, joined from its member ways."""
    parts = [[xy(g) for g in m['geometry']] for m in relation['members']
             if m['type'] == 'way' and m.get('role') in ('outer', '') and m.get('geometry')]
    rings = []
    while parts:
        ring = parts.pop()
        while math.dist(ring[0], ring[-1]) > 0.01:
            for i, p in enumerate(parts):
                if math.dist(p[0], ring[-1]) < 0.01: ring += p[1:]; break
                if math.dist(p[-1], ring[-1]) < 0.01: ring += p[-2::-1]; break
            else:
                break                                   # open ring: the rest lies outside the download
            parts.pop(i)
        if len(ring) >= 4: rings.append(ring)
    return rings


def rounded(pts):
    return [[round(x, 1), round(y, 1)] for x, y in pts]


def area_of(poly):
    return abs(sum(poly[i - 1][0] * p[1] - p[0] * poly[i - 1][1] for i, p in enumerate(poly))) / 2


def surroundings(osm, lat0, lon0, heading, bounds, exclude=None, skip=SKIP_BUILDINGS):
    """The "site" object from an Overpass answer, in plan metres; None when it has no areas or roads."""
    kx = math.pi / 180 * EARTH * math.cos(math.radians(lat0))
    ky = math.pi / 180 * EARTH
    c, s = math.cos(math.radians(heading)), math.sin(math.radians(heading))

    def xy(g):
        e, n = (g['lon'] - lon0) * kx, (g['lat'] - lat0) * ky
        return (e * c - n * s, e * s + n * c) if heading else (e, n)

    def in_box(p, box):
        return box[0] <= p[0] <= box[2] and box[1] <= p[1] <= box[3]

    areas, roads, buildings, landmarks = [], [], [], []

    def add_area(kind, name, ring):
        poly = clip_polygon(simplify_ring(ring, 0.5), bounds)
        if len(poly) >= 3 and area_of(poly) > 30: areas.append(dict(kind=kind, name=name, polygon=rounded(poly)))

    def add_landmark(name, kind, p):
        if not name or not in_box(p, bounds): return
        for m in landmarks:                              # one mark per name within 60 m (both platforms of a station)
            if m['name'] == name and math.dist(m['pos'], p) < 60: return
        landmarks.append(dict(name=name, kind=kind, pos=[round(p[0], 1), round(p[1], 1)]))

    for e in osm.get('elements', []):
        t = e.get('tags', {})
        name = t.get('name', '')
        if e['type'] == 'relation':
            if t.get('natural') == 'water':
                for ring in rings_of(e, xy): add_area('water', name, ring)
            continue
        if e['type'] == 'node':
            p = xy(e)
            if t.get('railway') in ('stop', 'station') or t.get('station') == 'subway': add_landmark(name + ' MRT', 'mrt', p)
            elif t.get('railway') == 'subway_entrance': add_landmark(name or 'MRT exit ' + t.get('ref', ''), 'mrt', p)
            elif t.get('highway') == 'bus_stop': add_landmark(name, 'bus', p)
            elif t.get('amenity') == 'food_court': add_landmark(name, 'food', p)
            elif t.get('shop') == 'supermarket': add_landmark(name, 'shop', p)
            continue
        pts = [xy(g) for g in e.get('geometry', [])]
        if len(pts) < 2: continue
        closed = len(pts) >= 4 and math.dist(pts[0], pts[-1]) < 0.01
        centre = (sum(p[0] for p in pts) / len(pts), sum(p[1] for p in pts) / len(pts))
        if 'building' in t:
            if t['building'] in skip or not closed: continue
            if exclude and in_box(centre, exclude): continue    # the building being modelled
            poly = clip_polygon(simplify_ring(pts, 0.5), bounds)
            if len(poly) < 3 or area_of(poly) < 40: continue
            try: levels = int(float(t.get('building:levels', 3)))
            except ValueError: levels = 3
            buildings.append(dict(name=name, kind=t['building'], levels=max(1, levels), polygon=rounded(poly)))
            if t['building'] in ('train_station', 'transportation', 'retail') and name:
                add_landmark(name, 'bus' if 'Bus' in name else 'mrt' if t['building'] == 'train_station' else 'shop', centre)
            continue
        if closed and (t.get('natural') == 'water' or t.get('waterway') == 'riverbank'):
            add_area('water', name, pts)
        elif closed and t.get('leisure') == 'park':
            add_area('park', name, pts)
            if name: add_landmark(name, 'park', centre)
        elif closed and (t.get('landuse') == 'grass' or t.get('natural') == 'grassland'):
            add_area('grass', name, pts)
        elif closed and (t.get('landuse') == 'forest' or t.get('natural') in ('scrub', 'wood')):
            add_area('trees', name, pts)
        elif closed and t.get('highway') == 'pedestrian' and t.get('area') == 'yes':
            add_area('plaza', name, pts)
        elif t.get('highway') in ROADS and t.get('tunnel') != 'yes':
            kind, width = ROADS[t['highway']]
            for piece in clip_line(simplify(pts, 0.5), bounds):
                roads.append(dict(kind=kind, name=name, width=width, bridge=t.get('bridge') == 'yes', points=rounded(piece)))
        elif t.get('waterway') == 'canal' and name:
            mid = pts[len(pts) // 2]
            near = min(pts, key=lambda p: math.dist(p, (0.0, bounds[1] + 60)))
            add_landmark(name, 'water', near if in_box(near, bounds) else mid)

    if not areas and not roads:
        return None
    order = {'water': 0, 'trees': 1, 'grass': 2, 'park': 3, 'plaza': 4}
    areas.sort(key=lambda a: (order[a['kind']], -area_of(a['polygon'])))      # draw order: by kind, larger areas first
    roads.sort(key=lambda r: (r['kind'] != 'road', -r['width']))
    return dict(source='OpenStreetMap contributors (ODbL)', bounds=list(bounds), areas=areas, roads=roads,
                buildings=buildings, landmarks=landmarks)


def box_arg(text):
    """Parse "x0,y0,x1,y1" for argparse."""
    v = [float(x) for x in text.split(',')]
    if len(v) != 4 or v[0] >= v[2] or v[1] >= v[3]: raise argparse.ArgumentTypeError('expected x0,y0,x1,y1 with x0 < x1 and y0 < y1')
    return tuple(v)


def main():
    ap = argparse.ArgumentParser(description='Surroundings from OpenStreetMap, in plan metres')
    ap.add_argument('osm', nargs='?', help='saved Overpass answer (SIT Punggol form)')
    ap.add_argument('--osm', dest='osm_file', help='saved Overpass answer')
    ap.add_argument('--lat', type=float)
    ap.add_argument('--lon', type=float)
    ap.add_argument('--heading', type=float, default=0.0)
    ap.add_argument('--bounds', type=box_arg)
    ap.add_argument('--exclude', type=box_arg)
    ap.add_argument('--out', help='output file (default: stdout; the SIT Punggol form writes surroundings.json)')
    a = ap.parse_args()

    if a.lat is None and a.lon is None:                 # SIT Punggol campus
        site = json.load(open(os.path.join(SITE_DIR, 'site.json'), encoding='utf-8'))
        lat0, lon0, bounds, out_path = site['latitude'], site['longitude'], SIT_BOUNDS, os.path.join(SITE_DIR, 'surroundings.json')
        skip = SIT_SKIP
    elif a.lat is None or a.lon is None or a.bounds is None:
        sys.stderr.write('--lat, --lon and --bounds go together\n')
        return 2
    else:
        lat0, lon0, bounds, out_path = a.lat, a.lon, a.bounds, a.out
        skip = SKIP_BUILDINGS
    osm_file = a.osm_file or a.osm
    if osm_file:
        if not os.path.exists(osm_file):
            sys.stderr.write(f'file not found: {osm_file}\n')
            return 2
        osm = json.load(open(osm_file, encoding='utf-8'))
    else:
        try:
            osm = download(query(lat0, lon0, a.heading, bounds))
        except Exception as e:                          # network errors, bad JSON
            sys.stderr.write(f'download failed: {e}\n')
            return 1

    out = surroundings(osm, lat0, lon0, a.heading, bounds, a.exclude, skip)
    if out is None:
        sys.stderr.write('nothing usable in the OpenStreetMap answer\n')
        return 1
    counts = f'areas {len(out["areas"])}, roads {len(out["roads"])}, buildings {len(out["buildings"])}, landmarks {len(out["landmarks"])}'
    if not out_path:
        json.dump(out, sys.stdout, separators=(',', ':'))      # ASCII escapes: the console code page can't encode every name
        sys.stderr.write(counts + '\n')
        return 0
    json.dump(out, open(out_path, 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'))
    print(counts)
    print(f'wrote {out_path} ({os.path.getsize(out_path) / 1e3:.0f} kB)')
    return 0


if __name__ == '__main__':
    sys.exit(main())
