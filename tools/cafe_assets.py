#!/usr/bin/env python3
"""Reproducible Blue Archive café content acquisition and Unity-native mesh export.

Uses public release metadata, verifies CDN byte counts/MD5, exports original
geometry (not approximations) and original prefab transform/material references.
"""
from __future__ import annotations
import argparse, concurrent.futures, hashlib, json, pathlib, re, time, gc, os
import requests
from io import BytesIO

ROOT = pathlib.Path(__file__).resolve().parents[1]
CACHE = ROOT / '.cache'
CONTENT = ROOT / 'Assets/BlueCafe/Content'
EVIDENCE = ROOT / 'evidence/asset-pipeline'
UA = {'User-Agent': 'Mozilla/5.0 BlueCafe local asset importer'}

def dump(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + '.tmp')
    tmp.write_text(json.dumps(value, ensure_ascii=False, separators=(',', ':')), encoding='utf-8')
    tmp.replace(path)

def fetch(url):
    for i in range(4):
        try:
            r = requests.get(url, headers=UA, timeout=90)
            r.raise_for_status()
            return r
        except requests.RequestException:
            if i == 3: raise
            time.sleep(1 + i)

def refresh():
    from ba_downloader.infrastructure.packages.apkpure import ApkPureReleaseClient
    r=requests.get(ApkPureReleaseClient.API_URL, headers=ApkPureReleaseClient.HEADERS,
                   params={'hl':'en-US','package_name':'com.nexon.bluearchive'}, timeout=60)
    r.raise_for_status()
    version=ApkPureReleaseClient.parse_releases(r.content,'com.nexon.bluearchive')[-1].version
    r=requests.post('https://api-patch.nexon.com/patch/v1.1/version-check',
        json={'market_game_id':'com.nexon.bluearchive','market_code':'playstore',
              'curr_build_version':version,'curr_build_number':version.split('.')[-1]}, timeout=60)
    r.raise_for_status(); release=r.json()
    dump(CACHE/'release.json', release)
    dump(CACHE/'resource-data.json', fetch(release['patch']['resource_path']).json())
    dump(CACHE/'furniture.json', fetch('https://schaledb.com/data/en/furniture.json').json())
    dump(CACHE/'localization.json', fetch('https://schaledb.com/data/en/localization.json').json())
    dump(CACHE/'schale-config.json', fetch('https://schaledb.com/data/config.json').json())
    dump(EVIDENCE/'release.json',release)
    print('Resolved global',version,flush=True)

def selected_resources(scope):
    resources=json.loads((CACHE/'resource-data.json').read_text())['resources']
    bundles=[x for x in resources if x['resource_path'].endswith('.bundle') and 'cafe' in x['resource_path'].lower()]
    if scope == 'momo':
        bundles=[x for x in bundles if any(t in x['resource_path'] for t in ('cafe-momo-','cafe-defaultroom-','cafe-_mxload-','cafe-_mxcommon-'))]
    if scope == 'all' and (EVIDENCE/'closure-targeted.json').exists():
        closure=json.loads((EVIDENCE/'closure-targeted.json').read_text())
        current=json.loads((CACHE/'release.json').read_text())['latest_build_version']
        extras=closure['resources'] if closure.get('gameVersion',current)==current else []
        known={x['resource_path'] for x in bundles}
        bundles.extend(x for x in extras if x['resource_path'] not in known)
    return bundles

def download(scope, workers):
    release=json.loads((CACHE/'release.json').read_text())
    base=release['patch']['resource_path'].rsplit('/',1)[0]+'/'
    resources=selected_resources(scope)
    total=sum(x['resource_size'] for x in resources)
    print(f'Download selection: {len(resources)} bundles, {total:,} bytes',flush=True)
    folder=CACHE/'bundles';folder.mkdir(exist_ok=True)
    def one(item):
        path=folder/pathlib.Path(item['resource_path']).name
        data=path.read_bytes() if path.exists() else b''
        expected=item['resource_hash'].lower().lstrip('0')
        if len(data)!=item['resource_size'] or hashlib.md5(data).hexdigest().lstrip('0')!=expected:
            data=fetch(base+item['resource_path']).content
            if len(data)!=item['resource_size'] or hashlib.md5(data).hexdigest().lstrip('0')!=expected:
                raise ValueError('CDN validation failed: '+item['resource_path'])
            path.write_bytes(data)
        return {**item,'url':base+item['resource_path'],'sha256':hashlib.sha256(data).hexdigest()}
    outputs=[]
    with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as pool:
        for i,result in enumerate(pool.map(one,resources)):
            outputs.append(result)
            if i%100==0:print(f'Validated {i+1}/{len(resources)}',flush=True)
    dump(EVIDENCE/f'downloads-{scope}.json',{'version':release['latest_build_version'],'bundleCount':len(outputs),'bytes':total,'resources':outputs})


def thumbnails(workers):
    from PIL import Image
    items=json.loads((CACHE/'furniture.json').read_text())
    folder=CONTENT/'Thumbnails';folder.mkdir(exist_ok=True,parents=True)
    def one(item):
        path=folder/(str(item['Id'])+'.png')
        url='https://schaledb.com/images/furniture/icon/'+item['Icon']+'.webp'
        try:
            if not path.exists():
                data=fetch(url).content
                im=Image.open(BytesIO(data));im.save(path)
            return {'id':item['Id'],'url':url,'sha256':hashlib.sha256(path.read_bytes()).hexdigest(),'bytes':path.stat().st_size}
        except Exception as exc:return {'id':item['Id'],'url':url,'error':str(exc)}
    with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as pool:
        records=list(pool.map(one,items.values()))
    dump(EVIDENCE/'thumbnails.json',records)
    print('Thumbnails',sum('error' not in x for x in records),'/',len(records),flush=True)

def extract(scope, unity_data=None):
    import UnityPy
    from UnityPy.helpers.MeshHelper import MeshHandler
    import numpy as np
    release=json.loads((CACHE/'release.json').read_text())
    metadata=json.loads((CACHE/'furniture.json').read_text())
    selected=[CACHE/'bundles'/pathlib.Path(x['resource_path']).name for x in selected_resources(scope)]
    paths=[str(p) for p in selected if p.exists()]
    print('Loading',len(paths),'bundles',flush=True)
    if unity_data is None:
        candidates=sorted(pathlib.Path.home().glob('Unity/Hub/Editor/*/Editor/Data'))
        unity_data=candidates[-1] if candidates else pathlib.Path('')
    builtin=pathlib.Path(unity_data)/'Resources/unity default resources'
    if builtin.exists():paths.append(str(builtin))
    env=UnityPy.load(*paths)
    print('Loaded',len(env.container),'containers',flush=True)
    prefabs={}
    for path,ptr in env.container.items():
        if path.lower().endswith('.prefab'):
            key=pathlib.Path(path).stem.lower()
            # Addressable prefabs contain complete in-game visual/collider hierarchies.
            if key not in prefabs or 'addressableasset' in path.lower(): prefabs[key]=(path,ptr)
    dump(EVIDENCE/'prefab-inventory.json',sorted(prefabs))
    for raw in metadata.values():
        icon=raw['Icon'].lower()
        if icon not in prefabs and raw['IsReleased'][1]:
            candidates=[k for k in prefabs if icon.replace('_1x20','') in k]
            print('Unmatched prefab',icon,'candidates',candidates,flush=True)
    used_bundles=set()
    issues=[]; mesh_cache={}; texture_cache={}; material_cache={}; material_sources={}; stats={'meshCount':0,'textureCount':0,'vertexCount':0,'triangleCount':0}
    def key(ptr):
        resolved=ptr.deref()
        used_bundles.add(pathlib.Path(str(getattr(resolved.assets_file.parent,'name',''))).name)
        return str(resolved.assets_file.name)+':'+str(resolved.path_id)
    def assetname(obj,prefix):
        objkey=str(obj.object_reader.assets_file.name)+':'+str(obj.object_reader.path_id)
        return re.sub(r'[^a-zA-Z0-9_-]','_',getattr(obj,'m_Name',prefix))[:100]+'_'+hashlib.sha256(objkey.encode()).hexdigest()[:12]
    def rel(path): return str(path.relative_to(ROOT))
    def vector(v, n=3): return [float(getattr(v,c)) for c in 'xyzw'[:n]]
    def export_texture(ptr):
        if not ptr.path_id:return ''
        k=key(ptr)
        if k in texture_cache:return texture_cache[k]
        data=ptr.read();path=CONTENT/'Textures'/(assetname(data,'texture')+'.png')
        path.parent.mkdir(exist_ok=True,parents=True)
        data.image.save(path)
        texture_cache[k]=rel(path);stats['textureCount']+=1
        return rel(path)
    def export_material(ptr):
        if not ptr.path_id:return {'name':'Missing material','texturePath':'','color':[1,1,1,1]}
        k=key(ptr)
        if k in material_cache:
            used_bundles.update(material_sources[k])
            return material_cache[k]
        data=ptr.read(); props=data.m_SavedProperties
        texs=dict(props.m_TexEnvs);colors=dict(props.m_Colors);floats=dict(props.m_Floats)
        texture=texs.get('_MainTex') or texs.get('_BaseMap')
        color=colors.get('_Color') or colors.get('_BaseColor')
        result={'name':data.m_Name,'texturePath':export_texture(texture.m_Texture) if texture else '',
            'color':[float(getattr(color,c)) for c in 'rgba'] if color else [1,1,1,1],
            'textureScale':vector(texture.m_Scale,2) if texture else [1,1],
            'textureOffset':vector(texture.m_Offset,2) if texture else [0,0],
            'transparent':floats.get('_ZWrite',1)==0 or floats.get('_DstBlend',0)!=0,
            'cutoff':floats.get('_Cutoff',0),'cull':floats.get('_Cull',2),
            'sourceShader':str(data.m_Shader.path_id)}
        material_sources[k]={pathlib.Path(str(ptr.deref().assets_file.parent.name)).name}
        if texture and texture.m_Texture.path_id:
            material_sources[k].add(pathlib.Path(str(texture.m_Texture.deref().assets_file.parent.name)).name)
        used_bundles.update(material_sources[k])
        material_cache[k]=result
        return result
    def export_mesh(ptr):
        k=key(ptr)
        if k in mesh_cache:return mesh_cache[k]
        data=ptr.read();handler=MeshHandler(data);handler.process()
        vertices=np.array(handler.m_Vertices,dtype=float)[:,:3]
        submeshes=[{'triangles':[int(i) for tri in tris for i in tri]} for tris in handler.get_triangles()]
        path=CONTENT/'Meshes'/(assetname(data,'mesh')+'.mesh.json')
        result={'name':data.m_Name,'vertices':vertices.ravel().tolist(),
            'normals':[float(x) for row in (handler.m_Normals or []) for x in row[:3]],
            'uv':[float(x) for row in (handler.m_UV0 or []) for x in row[:2]],'submeshes':submeshes}
        dump(path,result)
        stats['meshCount']+=1;stats['vertexCount']+=len(vertices)
        stats['triangleCount']+=sum(len(x['triangles'])//3 for x in submeshes)
        mesh_cache[k]=(rel(path),vertices)
        return mesh_cache[k]
    def trs(t):
        p=vector(t.m_LocalPosition);q=np.array(vector(t.m_LocalRotation,4));s=vector(t.m_LocalScale)
        q=q/np.linalg.norm(q);x,y,z,w=q
        m=np.array([[1-2*(y*y+z*z),2*(x*y-z*w),2*(x*z+y*w),p[0]],
                    [2*(x*y+z*w),1-2*(x*x+z*z),2*(y*z-x*w),p[1]],
                    [2*(x*z-y*w),2*(y*z+x*w),1-2*(x*x+y*y),p[2]], [0,0,0,1]],dtype=float)
        m[:3,:3]=m[:3,:3]@np.diag(s);return m
    def decompose(m):
        s=np.linalg.norm(m[:3,:3],axis=0);r=m[:3,:3]/s
        # Stable rotation matrix to quaternion, including 180-degree cases.
        vals=[1+r[0,0]-r[1,1]-r[2,2],1-r[0,0]+r[1,1]-r[2,2],1-r[0,0]-r[1,1]+r[2,2],1+np.trace(r)]
        i=int(np.argmax(vals));q=np.zeros(4);q[i]=np.sqrt(max(vals[i],0))/2;t=4*q[i]
        if i==3:q[:3]=[(r[2,1]-r[1,2])/t,(r[0,2]-r[2,0])/t,(r[1,0]-r[0,1])/t]
        else:
            j=(i+1)%3;k=(i+2)%3;q[j]=(r[j,i]+r[i,j])/t;q[k]=(r[k,i]+r[i,k])/t;q[3]=(r[k,j]-r[j,k])/t
        return m[:3,3].tolist(),q.tolist(),s.tolist()
    def parts_for(ptr):
        used_bundles.clear()
        parts=[];bounds=[];seen=set();colliders=[]
        def walk(gptr,parent):
            if key(gptr) in seen:return
            seen.add(key(gptr));go=gptr.read()
            if not go.m_IsActive:return
            components={}
            for pair in go.m_Component:
                try:
                    obj=pair.component.deref();components[obj.type.name]=pair.component.read()
                except Exception:pass
            trans=components.get('Transform')
            if trans is None:return
            matrix=parent@trs(trans)
            renderer=components.get('MeshRenderer') or components.get('SkinnedMeshRenderer')
            meshptr=getattr(components.get('MeshFilter'),'m_Mesh',None) or getattr(renderer,'m_Mesh',None)
            if renderer and getattr(renderer,'m_Enabled',True) and meshptr and meshptr.path_id:
                meshpath,verts=export_mesh(meshptr)
                p,q,s=decompose(matrix)
                mats=[export_material(m) for m in renderer.m_Materials]
                parts.append({'name':go.m_Name,'modelPath':'','meshJsonPath':meshpath,'position':p,'rotation':q,'scale':s,'materials':mats,'skinned':type(renderer).__name__=='SkinnedMeshRenderer'})
                bounds.extend((verts@matrix[:3,:3].T+matrix[:3,3]).tolist())
            col=components.get('BoxCollider')
            if col:colliders.append({'name':go.m_Name,'size':vector(col.m_Size),'center':vector(col.m_Center)})
            for child in trans.m_Children:
                ct=child.read();walk(ct.m_GameObject,matrix)
        walk(ptr,np.eye(4))
        if bounds:
            b=np.array(bounds);minimum=b.min(axis=0).tolist();maximum=b.max(axis=0).tolist()
        else: minimum=maximum=[0,0,0]
        return parts,{'min':minimum,'max':maximum},colliders
    items=[]
    themes=json.loads((CACHE/'localization.json').read_text())['FurnitureSet']
    themes['0']='Default / Miscellaneous'
    for index,raw in enumerate(metadata.values()):
        icon=raw['Icon'].lower();source=prefabs.get(icon)
        alias=''
        if not source and icon=='my_event070_chair_01':
            alias='my_event070_chair';source=prefabs.get(alias)
        if not source and raw.get('SubCategory')=='Wallpaper':
            candidate=icon.replace('_1x20','_right_1x20') if icon.endswith('_1x20') else icon+'_right'
            if candidate not in prefabs and icon+'_right_1x20' in prefabs:candidate=icon+'_right_1x20'
            if candidate in prefabs:source=prefabs[candidate];alias=candidate
        sub=raw.get('SubCategory','')
        placement={'Floor':'flooring','Wallpaper':'wallpaper','WallDecoration':'wall','Background':'background'}.get(sub,'floor')
        size=raw.get('Size',[1,1]);item={'id':str(raw['Id']),'name':raw['Name'],'category':sub,'theme':themes.get(str(raw.get('SetGroupId')),str(raw.get('SetGroupId',0))),
            'themeId':raw.get('SetGroupId',0),'width':size[0],'depth':size[1], 'height':size[1] if placement in ('wall','wallpaper') else 1,
            'placement':placement,'modelPath':'','thumbnailPath':rel(CONTENT/'Thumbnails'/(str(raw['Id'])+'.png')) if (CONTENT/'Thumbnails'/(str(raw['Id'])+'.png')).exists() else '', 'icon':raw['Icon'],'available':False,'availability':'missing-source-prefab',
            'sourcePrefab':source[0] if source else '', 'sourceAlias':alias, 'parts':[], 'released':raw['IsReleased'], 'templates':raw.get('Templates',[])}
        if source:
            try:
                parts,bounds,colliders=parts_for(source[1]);item.update(parts=parts,bounds=bounds,sourceColliders=colliders,sourceBundles=sorted(used_bundles),sourceRegion=release.get('region','global'),sourceRelease=release['latest_build_version'])
                item['available']=bool(parts);item['availability']='extracted' if parts else 'no-static-geometry'
            except Exception as exc:
                item['availability']='missing-dependency';item['error']=str(exc);issues.append({'id':item['id'],'name':item['name'],'error':str(exc)})
        items.append(item)
        if index%50==0:print('Export',index,'/',len(metadata),'available',sum(x['available'] for x in items),flush=True)
    catalog={'version':1,'region':release.get('region','global'),'gameVersion':release['latest_build_version'],'patchVersion':release['patch']['patch_version'],
        'metadataSource':'https://schaledb.com/data/en/furniture.json','sourceCatalog':release['patch']['resource_path'],
        'gridUnit':0.6,'coordinates':'Original Unity units, Y-up. Prefab transforms retained; grid measured from native collider/footprint.',
        'items':items}
    dump(CONTENT/'catalog.json',catalog)
    report={**stats,'catalogEntries':len(items),'available':sum(x['available'] for x in items),'scope':scope,'loadedBundles':sum(p.endswith('.bundle') for p in paths),
        'globalReleased':sum(x['released'][1] for x in items),'globalAvailable':sum(x['released'][1] and x['available'] for x in items),
        'otherRegionAvailable':sum(not x['released'][1] and x['available'] for x in items),
        'builtinResource':{'path':str(builtin),'sha256':hashlib.sha256(builtin.read_bytes()).hexdigest()} if builtin.exists() else None,'issues':issues,
        'unavailable':[{'id':x['id'],'name':x['name'],'availability':x['availability']} for x in items if not x['available']]}
    dump(EVIDENCE/f'extraction-{scope}.json',report)
    print(json.dumps({k:v for k,v in report.items() if k not in ('issues','unavailable')}),flush=True)

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('command',choices=['refresh','download','extract','thumbnails'])
    parser.add_argument('--scope',choices=['momo','all'],default='momo')
    parser.add_argument('--workers',type=int,default=24)
    parser.add_argument('--unity-data',type=pathlib.Path,help='Installed Unity Editor/Data directory for native built-in resource references')
    args=parser.parse_args()
    CACHE.mkdir(exist_ok=True);CONTENT.mkdir(parents=True,exist_ok=True);EVIDENCE.mkdir(parents=True,exist_ok=True)
    if args.command=='refresh':refresh()
    elif args.command=='download':download(args.scope,args.workers)
    elif args.command=='thumbnails':thumbnails(args.workers)
    else:extract(args.scope,args.unity_data)
