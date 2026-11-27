"""Join blind grading results to runs and compute metrics.
usage: python3 scripts/eval-score.py <batch> [<batch> ...]   (writes eval/grading/scores.json)"""
import json,glob,sys,collections
rows=collections.defaultdict(list)
for batch in sys.argv[1:]:
    mp=json.load(open(f'eval/grading/{batch}.mapping.json'))
    for f in glob.glob(f'eval/grading/{batch}/result-*.json'):
        for r in json.load(open(f)):
            m=mp.get(r['packet'])
            if not m: print('unknown packet',r['packet']); continue
            rows[m['run']].append({**r,'id':m['id']})
out={}
def metrics(rs):
    c=w=u=0; kc=kt=0; lo=lt=0
    for r in rs:
        for cl in r.get('claims',[]):
            v=cl.get('verdict'); c+=v=='correct'; w+=v=='wrong'; u+=v=='unsupported'
        for v in r.get('keyCoverage',{}).values():
            kt+=1; kc+={'yes':1,'partial':0.5}.get(v,0)
        for l in r.get('locations',[]):
            lt+=1; lo+=l.get('status')=='ok'
    n=len(rs); tot=c+w+u
    return {'answers':n,'claims':tot,'correct':c,'wrong':w,'unsupported':u,
            'precision':round(c/tot,3) if tot else None,'wrongPerAnswer':round(w/n,2) if n else None,
            'unsupportedPerAnswer':round(u/n,2) if n else None,'keyRecall':round(kc/kt,3) if kt else None,
            'locationsOk':f'{lo}/{lt}'}
for run,rs in sorted(rows.items()):
    out[run]={'all':metrics(rs),'vscode':metrics([r for r in rs if r['id'].startswith('V')]),'splitly':metrics([r for r in rs if r['id'].startswith('S')]),
              'perQuestion':{r['id']:{'wrong':sum(c['verdict']=='wrong' for c in r.get('claims',[])),'claims':len(r.get('claims',[])),
                 'key':round(sum({'yes':1,'partial':0.5}.get(v,0) for v in r.get('keyCoverage',{}).values())/max(1,len(r.get('keyCoverage',{}))),2),'notes':r.get('notes','')} for r in rs}}
    a=out[run]['all']; v=out[run]['vscode']; s=out[run]['splitly']
    print(f"{run:22s} n={a['answers']:2d} prec={a['precision']} wrong/ans={a['wrongPerAnswer']} unsup/ans={a['unsupportedPerAnswer']} keyRecall={a['keyRecall']} loc={a['locationsOk']} | vscode prec={v['precision']} wrong/ans={v['wrongPerAnswer']} key={v['keyRecall']} | splitly prec={s['precision']} wrong/ans={s['wrongPerAnswer']} key={s['keyRecall']}")
json.dump(out,open('eval/grading/scores.json','w'),indent=1)
