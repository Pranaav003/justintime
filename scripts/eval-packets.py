"""Build blind grading packets: anonymized, shuffled, mapping kept out of grader view.
usage: python3 scripts/eval-packets.py <batchName> <run1> [<run2> ...]"""
import json,glob,random,sys,os,hashlib
batch=sys.argv[1]; runs=sys.argv[2:]
keys={k['id']:k for k in json.load(open('eval/questions/keys.json'))}
packets=[]; mapping={}
for run in runs:
    for f in sorted(glob.glob(f'eval/runs/{run}/*.json')):
        d=json.load(open(f))
        if (d.get('error') or '').startswith('Codex CLI failed'): continue  # quota/infra failure, not product behavior
        pid=hashlib.sha256(f'{batch}/{run}/{d["id"]}'.encode()).hexdigest()[:8]
        mapping[pid]={'run':run,'id':d['id']}
        o=d.get('outline')
        if not o:
            text=f'(The tool failed and showed this error instead of an explanation: {d.get("error")})'
        else:
            parts=[f'Summary: {o.get("problemSummary","")}']
            for s in o.get('steps',[]):
                fo=s.get('focus') or {}
                parts.append(f'Step {s["stepNumber"]}: {s.get("title","")}\n  Location: {fo.get("file")}:{fo.get("startLine")}-{fo.get("endLine")}\n  Quoted code: {fo.get("anchor")!r}\n  Concept: {s.get("genericExplanation","")}\n  Here: {s.get("specificExplanation","")}')
            text='\n'.join(parts)
        packets.append({'packet':pid,'questionId':d['id'],'repo':d['repo'],'question':d['question'],'explanation':text})
random.seed(batch); random.shuffle(packets)
os.makedirs(f'eval/grading/{batch}',exist_ok=True)
json.dump(mapping,open(f'eval/grading/{batch}.mapping.json','w'),indent=1)   # outside the grader folder
json.dump(packets,open(f'eval/grading/{batch}/packets.json','w'),indent=1)
print(len(packets),'packets')
