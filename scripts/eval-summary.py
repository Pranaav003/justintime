import json,glob,sys,os
for run in sys.argv[1:]:
    fs=sorted(glob.glob(f'eval/runs/{run}/*.json'))
    n=len(fs); err=0; steps=0; anch=0; anchok=0; fe=0; notserved=0; reads=0; ms=0; nf=0
    for f in fs:
        d=json.load(open(f)); ms+=d['ms']
        if d.get('error'): err+=1
        c=d.get('checks',[]); steps+=len(c)
        for x in c:
            if x.get('file') is not None:
                anch+=1; anchok+=bool(x.get('anchorFound')); fe+=bool(x.get('fileExists'))
        notserved+=max(0,d.get('readsRequestedNotServed',0))
        reads+=sum(1 for e in d['trace'] if e['kind']=='readFile' and e.get('found'))
        nf+=sum(1 for e in d['trace'] if e['kind']=='readFile' and not e.get('found'))
    print(f"{run:28s} n={n} err={err} steps={steps} focusFileExists={fe}/{anch} anchorFound={anchok}/{anch} readsServed={reads} readsMissing={nf} notServedByMap={notserved} avgSec={ms/max(n,1)/1000:.0f}")
