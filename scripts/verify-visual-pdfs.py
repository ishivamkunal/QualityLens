"""Verify downloaded PDFs against immutable captures and review expectations."""
import hashlib
import json
import re
import sys
from pathlib import Path
from pypdf import PdfReader
from PIL import Image

out = Path(sys.argv[1])
evidence = json.loads((out / 'evidence.json').read_text(encoding='utf-8'))
decisions = {item['fileName']: item for item in evidence['reviewExpected']}
report_dir = Path(evidence['reportDir'])
payload=json.loads((report_dir/'config.js').read_text(encoding='utf-8').strip()[7:-2])
pairs={test['pair']['fileName']:test['pair'] for test in payload['tests']}
result = {}

def pixels(image):
    rgba = image.convert('RGBA')
    return (rgba.size, hashlib.sha256(rgba.tobytes()).hexdigest())

for filename, bugs_only in [('execution.pdf', False), ('bugs.pdf', True)]:
    reader = PdfReader(out / filename)
    text = '\n'.join(page.extract_text() or '' for page in reader.pages)
    expected = [s for s in evidence['expectedSnapshots'] if not bugs_only or decisions.get(s['fileName'], {}).get('state') == 'bug']
    assert f'Scope: {len(expected)} of 45 snapshots' in text, 'Incorrect scope'
    assert '3 approved | 3 bugs | 39 not reviewed' in text, 'Incorrect totals'
    image_hashes = set()
    image_count = 0
    decoded = set()
    for page in reader.pages:
        used = re.findall(rb'(/[^\s/]+)\s+Do\b', page.get_contents().get_data())
        for name in used:
            image_count += 1
            key = name.decode('ascii')
            if key in decoded:
                continue
            decoded.add(key)
            image = page.images[key]
            image_hashes.add(pixels(image.image))
    for snapshot in expected:
        assert snapshot['fileName'] in text, 'Missing identity: ' + snapshot['fileName']
        metadata=next((page.extract_text() or '' for page in reader.pages if 'File: '+snapshot['fileName'] in (page.extract_text() or '')),None)
        assert metadata, 'Missing labeled evidence block'
        pair=pairs[snapshot['fileName']]
        assert f"{pair.get('browser','chromium')} {pair.get('browserVersion','')} | {pair['viewportLabel']}" in metadata, 'Wrong browser/viewport'
        assert 'Source: '+pair.get('referenceUrl','not recorded') in metadata, 'Wrong source URL'
        assert 'Compared: '+pair.get('url','not recorded') in metadata, 'Wrong comparison URL'
        state=decisions.get(snapshot['fileName'],{}).get('state','unreviewed')
        automatic='capture/comparison error' if pair.get('error') else snapshot['status']
        assert f'Review: {state} | Automated: {automatic}' in metadata, 'Review/automated state mismatch'
        decision = decisions.get(snapshot['fileName'])
        if decision:
            assert decision['notes'] in text, 'Missing notes'
        for field in ['reference', 'test', 'diffImage']:
            if snapshot.get(field):
                with Image.open(report_dir / snapshot[field]) as image:
                    assert pixels(image) in image_hashes, f'PDF image does not match {snapshot["fileName"]}: {field}'
    excluded = [s for s in evidence['expectedSnapshots'] if s not in expected]
    for snapshot in excluded:
        assert snapshot['fileName'] not in text, 'Bug report includes an unmarked snapshot'
    assert 'capture/comparison error' in text, 'Capture failure must remain explicit'
    result[filename] = {'pages': len(reader.pages), 'embeddedImages': image_count, 'snapshots': len(expected), 'pixelCorrespondence': True, 'scopeAndNotes': True, 'identitiesStatesAndURLs': True}
(out / 'pdf-verification.json').write_text(json.dumps(result, indent=2), encoding='utf-8')
if (out / 'long-screenshots.pdf').exists():
    reader=PdfReader(out / 'long-screenshots.pdf')
    target=evidence['longSnapshot']
    covered={field:[] for field in ['reference','test','diffImage']}
    for page in reader.pages:
        text=page.extract_text() or ''
        if target['fileName'] not in text:
            continue
        match=re.search(r'Pixels (\d+)-(\d+) of (\d+)',text)
        if not match:
            continue
        field=next(field for label,field in [('Baseline','reference'),('Current','test'),('Difference','diffImage')] if '| '+label in text)
        top,bottom,total=map(int,match.groups())
        used=re.findall(rb'(/[^\s/]+)\s+Do\b',page.get_contents().get_data())
        assert len(used)==1
        with Image.open(report_dir / target[field]) as source:
            expected=source.crop((0,top,source.width,bottom))
            assert pixels(page.images[used[0].decode('ascii')].image)==pixels(expected), 'Incorrect screenshot slice'
        covered[field].append((top,bottom,total))
    for field,regions in covered.items():
        assert len(regions)>1, 'Long screenshot must have readable slices: '+field
        regions.sort()
        assert regions[0][0]==0 and regions[-1][1]==regions[-1][2]
        assert all(a[1]==b[0] for a,b in zip(regions,regions[1:])), 'Missing or duplicated pixels'
    result['long-screenshots.pdf']={'pages':len(reader.pages),'slices':{key:len(value) for key,value in covered.items()},'pixelCorrespondence':True,'completeCoverage':True}
    (out / 'pdf-verification.json').write_text(json.dumps(result,indent=2),encoding='utf-8')
print(json.dumps(result, indent=2))
