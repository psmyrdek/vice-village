"""show.py <state.json>...: the eval result of trace.js / drive.js in short."""
import json, sys
for f in sys.argv[1:]:
    d = json.load(open(f)); e = d.get('eval') or d
    print('==', f.split('/')[-1])
    for n, r in e.items():
        if not isinstance(r, dict): continue
        for l in r.get('log', []): print(n, json.dumps(l))
        h = r.get('hitches')
        if isinstance(h, dict): print(n, h['frames'], 'frames', h['frameMs'], h['over'], 'late trees', r.get('lateTrees'), 'risen', r.get('risen'), json.dumps(h['byCause'])); print('   max per section', [(x['name'], x['avgMs'], x['maxMs']) for x in h['sections'] if x['maxMs'] > 3], 'slices', {k: v['maxSliceMs'] for k, v in r['stream']['done'].items() if v['maxSliceMs'] > 3}); r = {**r, 'worst': h['worst'][:6]}
        for w in r.get('worst', []): print(n, ' -', w[:330])
