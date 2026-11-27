import json,sys,math
batch=sys.argv[1]; size=int(sys.argv[2]) if len(sys.argv)>2 else 6
P=json.load(open(f'eval/grading/{batch}/packets.json'))
K={k['id']:k for k in json.load(open('eval/questions/keys.json'))}
n=math.ceil(len(P)/size)
for i in range(n):
    sh=P[i::n]
    for p in sh:
        k=K[p['questionId']]; p['answerKey']={'premise':k['premise'],'keyClaims':[{x:c[x] for x in ('id','claim','cite')} for c in k['keyClaims']],'pitfalls':k['pitfalls']}
    json.dump(sh,open(f'eval/grading/{batch}/shard-{i+1}.json','w'),indent=1)
print(n,'shards')
