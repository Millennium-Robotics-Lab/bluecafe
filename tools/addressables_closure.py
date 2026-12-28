#!/usr/bin/env python3
"""Decode the game's CCDB v1 wrapper and select café transitive bundle dependencies.

CCDB wraps standard Addressables JSON catalog arrays/blobs using .NET BinaryWriter
strings (7-bit length) and little-endian count-prefixed arrays. The standard
Addressables payload is read by AddressablesToolsPy; all buffer bounds are checked.
"""
import base64,json,pathlib,struct,hashlib
from addressablestools import parse_json
ROOT=pathlib.Path(__file__).resolve().parents[1]
def parse_ccdb(data):
    if data[:5]!=b'CCDB\x01':raise ValueError('Unsupported CCDB magic/version')
    p=5
    def take(n):
        nonlocal p
        if n<0 or p+n>len(data):raise ValueError('Invalid CCDB range')
        value=data[p:p+n];p+=n;return value
    def integer():return struct.unpack('<i',take(4))[0]
    def string():
        n=shift=0
        for _ in range(5):
            byte=take(1)[0];n|=(byte&127)<<shift;shift+=7
            if byte<128:return take(n).decode('utf-8')
        raise ValueError('Malformed .NET string length')
    def strings():
        count=integer()
        if not 0<=count<=1000000:raise ValueError('Invalid string array count')
        return [string() for _ in range(count)]
    result={'m_LocatorId':string(),'m_InstanceProviderData':json.loads(string()),'m_SceneProviderData':json.loads(string())}
    result['m_ResourceProviderData']=[json.loads(x) for x in strings()]
    result['m_ProviderIds']=strings();result['m_InternalIds']=strings()
    for name in ['m_KeyDataString','m_BucketDataString','m_EntryDataString','m_ExtraDataString']:
        result[name]=base64.b64encode(take(integer())).decode('ascii')
    result['m_resourceTypes']=[json.loads(x) for x in strings()]
    result['m_InternalIdPrefixes']=strings()
    if p!=len(data):raise ValueError('Trailing CCDB data')
    return parse_json(json.dumps(result))

if __name__=='__main__':
    from cafe_assets import fetch
    release=json.loads((ROOT/'.cache/release.json').read_text())
    resources=json.loads((ROOT/'.cache/resource-data.json').read_text())['resources']
    entry=next(x for x in resources if x['resource_path']=='Catalog/Android/catalog_Android.bytes')
    binary=ROOT/'.cache/catalog_Android.bytes'
    data=binary.read_bytes() if binary.exists() else b''
    if len(data)!=entry['resource_size'] or hashlib.md5(data).hexdigest().lstrip('0')!=entry['resource_hash'].lstrip('0'):
        data=fetch(release['patch']['resource_path'].rsplit('/',1)[0]+'/'+entry['resource_path']).content
        if len(data)!=entry['resource_size'] or hashlib.md5(data).hexdigest().lstrip('0')!=entry['resource_hash'].lstrip('0'):raise ValueError('Addressables catalog checksum mismatch')
        binary.write_bytes(data)
    catalog=parse_ccdb(data)
    (ROOT/'evidence/asset-pipeline/addressables-source.json').write_text(json.dumps({'gameVersion':release['latest_build_version'],'bytes':len(data),'sha256':hashlib.sha256(data).hexdigest(),'resourceKeys':len(catalog.resources)}))
    roots=[]
    records=json.loads((ROOT/'Assets/BlueCafe/Content/catalog.json').read_text())['items']
    needed={'cafe/'+(x.get('sourceAlias') or x['icon']).lower() for x in records if x['released'][1] and not x['available']}
    locations={k: [{'internalId':v.internal_id,'primaryKey':str(v.primary_key)} for v in ls] for k,ls in catalog.resources.items() if isinstance(k,str) and k.lower().startswith('cafe/')}
    (ROOT/'evidence/asset-pipeline/addressable-locations.json').write_text(json.dumps(locations,indent=2))
    for key,locations in catalog.resources.items():
        if isinstance(key,str) and key.lower() in needed:
            roots.extend(locations)
    visited=set();bundles=set()
    def visit(location):
        identity=(location.primary_key,location.internal_id)
        if identity in visited:return
        visited.add(identity)
        if location.internal_id.endswith('.bundle'):bundles.add(pathlib.Path(location.internal_id).name)
        if location.dependency_key is not None:
            for dep in catalog.locate(location.dependency_key):visit(dep)
    for root in roots:visit(root)
    resources=json.loads((ROOT/'.cache/resource-data.json').read_text())['resources']
    selected=[x for x in resources if pathlib.Path(x['resource_path']).name in bundles]
    extra=[x for x in selected if 'cafe' not in x['resource_path'].lower()]
    output={'gameVersion':release['latest_build_version'],'roots':len(roots),'closureBundleCount':len(selected),'closureBytes':sum(x['resource_size'] for x in selected),
            'extraBundleCount':len(extra),'extraBytes':sum(x['resource_size'] for x in extra),'resources':extra}
    if roots:(ROOT/'evidence/asset-pipeline/closure-targeted.json').write_text(json.dumps(output,indent=2))
    print(json.dumps({k:v for k,v in output.items() if k!='resources'},indent=2))
    print('\n'.join(x['resource_path'] for x in extra))
