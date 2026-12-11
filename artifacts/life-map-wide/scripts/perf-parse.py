import json,re,sys,os,glob
base=sys.argv.pop(1).rstrip('/') + '/'  # usage: perf-parse.py <perf out dir> <label>...
def jblocks(path):
    t=open(path).read()
    # find last top-level JSON object/array printed
    res=[]
    dec=json.JSONDecoder(); i=0
    while i<len(t):
        if t[i] in '[{':
            try:
                o,j=dec.raw_decode(t[i:]); res.append(o); i+=j; continue
            except Exception: pass
        i+=1
    return res
for L in sys.argv[1:]:
    print('=====',L)
    for M in ['desk','mob']:
        for kind in ['prof-core','prof-zyw']:
            p=base+f'{L}/{kind}-{M}.log'
            if not os.path.exists(p): continue
            for o in jblocks(p):
                if isinstance(o,dict) and 'state' in o:
                    r=o['state'].get('render',{}); tr=o['state'].get('traffic')
                    prof=o.get('profile',[])
                    sect=[x for x in prof if re.search(r'TrafficSystem|Villagers|LakeLife|SkyTraffic|trafficNetwork',x)]
                    print(M,kind,'jsMs',r.get('jsMs'),'calls',r.get('calls'),'fps',r.get('fps'),'traffic',tr and tr.get('count'), '| ',sect[:4])
        for kind in ['drive','tp']:
            p=base+f'{L}/{kind}-{M}.log'
            if not os.path.exists(p): continue
            t=open(p).read()
            m=re.findall(r'(hitch.*|p99.*|worst.*|traffic.*ms.*|villagers.*ms.*|medal.*)',t)
            for o in jblocks(p):
                if isinstance(o,dict) and 'hitches' in o and isinstance(o['hitches'],dict):
                    h=o['hitches']; print(M,kind,'hitches',json.dumps({k:h.get(k) for k in ['count','hitches','frameMs','byCause','sections']})[:900])
                if isinstance(o,dict) and 'eval' in o and isinstance(o['eval'],list):
                    for e in o['eval']:
                        if isinstance(e,dict) and 'id' in e: print(M,kind,'run',e.get('id'),e.get('phase'),e.get('best'),e.get('medal'))
