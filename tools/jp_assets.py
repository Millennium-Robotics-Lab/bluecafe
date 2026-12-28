#!/usr/bin/env python3
"""Targeted JP supplement: remote ZIP ranges, original bundles, isolated export/merge."""
import argparse,concurrent.futures,hashlib,io,json,pathlib,struct,zipfile,zlib,time
import requests
import cafe_assets as core
ROOT=core.ROOT; JP=ROOT/'.cache/jp'; E=ROOT/'evidence/asset-pipeline/jp'
class RemoteFile(io.RawIOBase):
    def __init__(self,url,size):
        self.url=url;self.size=size;self.pos=0;self.blocks=[];self.transferred=0;self.session=requests.Session()
    def readable(self):return True
    def seekable(self):return True
    def tell(self):return self.pos
    def seek(self,n,whence=0):self.pos=n if whence==0 else self.pos+n if whence==1 else self.size+n;return self.pos
    def range(self,start,end):
        end=min(end,self.size)
        for lo,hi,data in self.blocks:
            if lo<=start and end<=hi:return data[start-lo:end-lo]
        for attempt in range(4):
            try:
                r=self.session.get(self.url,headers={'User-Agent':'Mozilla/5.0','Range':f'bytes={start}-{end-1}'},timeout=90)
                r.raise_for_status()
                if r.status_code!=206 or r.headers.get('Content-Range','').split('/')[0]!=f'bytes {start}-{end-1}':raise ValueError('Server did not honor exact byte range')
                data=r.content
                if len(data)!=end-start:raise ValueError('Incomplete remote ZIP range')
                self.transferred+=len(data);self.blocks.append((start,end,data));return data
            except requests.RequestException:
                if attempt==3:raise
                time.sleep(attempt+1)
    def read(self,n=-1):
        if n<0:n=self.size-self.pos
        if n==0:return b''
        data=self.range(self.pos,self.pos+n);self.pos+=len(data);return data
class Slice(io.RawIOBase):
    def __init__(self,parent,offset,size):self.parent=parent;self.offset=offset;self.size=size;self.pos=0
    def readable(self):return True
    def seekable(self):return True
    def tell(self):return self.pos
    def seek(self,n,whence=0):self.pos=n if whence==0 else self.pos+n if whence==1 else self.size+n;return self.pos
    def read(self,n=-1):
        if n<0:n=self.size-self.pos
        data=self.parent.range(self.offset+self.pos,self.offset+self.pos+n);self.pos+=len(data);return data

def bootstrap():
    import UnityPy
    from ba_downloader.infrastructure.packages.apkpure import ApkPureReleaseClient
    from ba_downloader.infrastructure.packages.jp_server_info import JPServerInfoDecoder
    response=requests.get(ApkPureReleaseClient.API_URL,headers=ApkPureReleaseClient.HEADERS,params={'hl':'en-US','package_name':'com.YostarJP.BlueArchive'},timeout=60);response.raise_for_status()
    release=ApkPureReleaseClient.parse_releases(response.content,'com.YostarJP.BlueArchive')[-1]
    response=requests.get(release.download_url,headers={'Range':'bytes=-22','User-Agent':'Mozilla/5.0'},timeout=60)
    response.raise_for_status();size=int(response.headers['Content-Range'].split('/')[-1])
    remote=RemoteFile(release.download_url,size);outer=zipfile.ZipFile(remote);archives=[]
    for info in outer.infolist():
        if info.filename not in ('com.YostarJP.BlueArchive.apk','UnityDataAssetPack.apk'):continue
        if info.compress_type!=0:raise ValueError('Nested APK must be stored for selective extraction')
        h=remote.range(info.header_offset,info.header_offset+30);fn,extra=struct.unpack_from('<HH',h,26)
        archives.append(zipfile.ZipFile(Slice(remote,info.header_offset+30+fn+extra,info.file_size)))
    def get_member(suffix):
        for archive in archives:
            for info in archive.infolist():
                if info.filename.endswith('/'+suffix):return archive.read(info)
        raise FileNotFoundError(suffix)
    managers=get_member('globalgamemanagers');(JP/'globalgamemanagers').write_bytes(managers)
    target=None
    for obj in UnityPy.load(managers).objects:
        if obj.type.name=='ResourceManager':
            for name,ptr in obj.read_typetree()['m_Container']:
                if name.lower()=='gamemainconfig':target=pathlib.Path(obj.assets_file.externals[ptr['m_FileID']-1].path).name
    if not target:raise ValueError('No GameMainConfig resource reference')
    config=get_member(target);(JP/target).write_bytes(config)
    url=None
    for obj in UnityPy.load(config).objects:
        if obj.type.name=='TextAsset':
            value=obj.read()
            if value.m_Name=='GameMainConfig':url=JPServerInfoDecoder().decode_server_url(value.m_Script.encode('utf8','surrogateescape'))
    if not url:raise ValueError('GameMainConfig failed to resolve server URL')
    server=core.fetch(url).json();core.dump(JP/'server-info.json',server)
    roots=[g['AddressablesCatalogUrlRoot'] for c in server['ConnectionGroups'] for g in c.get('OverrideConnectionGroups',[]) if g.get('AddressablesCatalogUrlRoot')]
    core.dump(JP/'resolved.json',{'serverUrl':url,'roots':roots})
    core.dump(JP/'apk-release.json',{'version':release.version,'url':release.download_url,'size':size})
    for name in ('server-info.json','resolved.json','apk-release.json'):(E/name).write_bytes((JP/name).read_bytes())
    core.dump(E/'bootstrap.json',{'version':release.version,'packageUrl':release.download_url,'packageSize':size,'transferredBytes':remote.transferred+len(response.content),'gameMainConfigFile':target,'gameMainConfigSha256':hashlib.sha256(config).hexdigest(),'serverUrl':url,'roots':roots})
    print('JP bootstrap',release.version,remote.transferred,'bytes',flush=True)

def download():
    resolved=json.loads((JP/'resolved.json').read_text());packing=None;base=None
    for root in resolved['roots']:
        try:
            r=core.fetch(root+'/Android_PatchPack/BundlePackingInfo.json');packing=r.json();base=root;break
        except requests.RequestException:continue
    if packing is None:raise RuntimeError('No reachable official JP pack catalog')
    core.dump(JP/'packing.json',packing);core.dump(E/'packing.json',packing)
    bundlemap={}
    for pack in packing['FullPatchPacks']+packing['UpdatePacks']:
        for bundle in pack['BundleFiles']:bundlemap[bundle['Name']]=(pack,bundle)
    # Full prefab index is only ~12 MB; its filenames are hashed, so inspect it to
    # find the exact 50 requested furniture roots. Geometry/texture packs stay targeted.
    selected={name:pair for name,pair in bundlemap.items() if
      (('characters-ch0321-' in name and '-meshes-' in name) or 'effectsfreezed-mesh' in name or 'cafe-shanhaijing-' in name or 'cafe-_mxload-prefabs-' in name or
       ('cafe-' in name and any(t in name for t in ('event094','event095','event096','videopanel','pv07','_mxcommon'))))}
    groups={}
    for name,(pack,bundle) in selected.items():groups.setdefault(pack['PackName'],(pack,[]))[1].append(bundle)
    print('Selection',len(selected),'bundles',sum(x[1]['Size'] for x in selected.values()),'bytes',len(groups),'packs',flush=True)
    folder=JP/'bundles';folder.mkdir(exist_ok=True)
    def get_group(pair):
        pack,wanted=pair;url=base+'/Android_PatchPack/'+pack['PackName'];remote=RemoteFile(url,pack['PackSize']);archive=zipfile.ZipFile(remote)
        entries={pathlib.Path(i.filename).name:i for i in archive.infolist()}; todo=[];records=[]
        for b in wanted:
            info=entries[b['Name']];dest=folder/b['Name'];data=dest.read_bytes() if dest.exists() else b''
            if len(data)!=info.file_size or zlib.crc32(data)!=info.CRC:todo.append(info)
        # Coalesce near-adjacent local records; range reads never require whole ZIPs.
        ranges=[]
        for info in sorted(todo,key=lambda i:i.header_offset):
            start=info.header_offset;end=min(pack['PackSize'],start+info.compress_size+30+len(info.filename.encode())+65536)
            if ranges and start<=ranges[-1][1]+65536 and end-ranges[-1][0]<16*1024*1024:ranges[-1][1]=max(ranges[-1][1],end)
            else:ranges.append([start,end])
        for start,end in ranges:remote.range(start,end)
        for b in wanted:
            info=entries[b['Name']];dest=folder/b['Name']
            if info in todo:dest.write_bytes(archive.read(info))
            data=dest.read_bytes()
            if len(data)!=b['Size'] or zlib.crc32(data)!=info.CRC:raise ValueError('JP bundle CRC/size mismatch '+b['Name'])
            records.append({'name':b['Name'],'url':url,'member':info.filename,'bytes':len(data),'zipCrc32':info.CRC,'unityBundleCrc':b['Crc'],'sha256':hashlib.sha256(data).hexdigest(),'region':'jp','release':json.loads((JP/'apk-release.json').read_text())['version'],'milestone':packing['Milestone'],'patchVersion':packing['PatchVersion']})
        print(pack['PackName'],len(wanted),'bundles','transfer',remote.transferred,flush=True)
        return records,remote.transferred
    allrecords=[];transferred=0
    with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
        for records,count in pool.map(get_group,groups.values()):allrecords.extend(records);transferred+=count
    record={'region':'jp','release':json.loads((JP/'apk-release.json').read_text())['version'],'baseUrl':base,'milestone':packing['Milestone'],'patchVersion':packing['PatchVersion'],'bundleCount':len(allrecords),'bundleBytes':sum(x['bytes'] for x in allrecords),'transferredBytes':transferred,'resources':allrecords}
    core.dump(E/'downloads.json',record)
    core.dump(E/'runs'/('download-'+time.strftime('%Y%m%dT%H%M%SZ',time.gmtime())+'.json'),record)

def extract():
    structural=ROOT/'evidence/asset-pipeline/structural-validation.json'
    if not (E/'global-structural-baseline.json').exists() and structural.exists():(E/'global-structural-baseline.json').write_bytes(structural.read_bytes())
    catalogpath=ROOT/'Assets/BlueCafe/Content/catalog.json';catalog=json.loads(catalogpath.read_text());baseline=json.loads((E/'catalog-before-jp.json').read_text()) if (E/'catalog-before-jp.json').exists() else catalog;targets={x['id'] for x in baseline['items'] if not x['available']}
    if not targets:print('No unavailable catalog entries');return
    record=json.loads((E/'downloads.json').read_text());context=JP/'export-context';context.mkdir(exist_ok=True)
    bundlefolder=context/'bundles';bundlefolder.mkdir(exist_ok=True)
    # Global CAB resources remain available for shared pointers, but the original
    # catalog and files are never overwritten by this isolated JP export.
    for folder in [ROOT/'.cache/bundles',JP/'bundles']:
        for source in folder.glob('*.bundle'):
            dest=bundlefolder/source.name
            if not dest.exists():dest.symlink_to(source)
    meta=json.loads((ROOT/'.cache/furniture.json').read_text());core.dump(context/'furniture.json',{k:v for k,v in meta.items() if str(v['Id']) in targets})
    core.dump(context/'release.json',{'region':'jp','latest_build_version':record['release'],'patch':{'patch_version':record['patchVersion'],'resource_path':record['baseUrl']+'/Android_PatchPack/BundlePackingInfo.json'}})
    (context/'localization.json').write_bytes((ROOT/'.cache/localization.json').read_bytes())
    core.CACHE=context;core.CONTENT=ROOT/'Assets/BlueCafe/Content/JP';core.EVIDENCE=E
    core.selected_resources=lambda scope:[{'resource_path':p.name} for p in bundlefolder.glob('*.bundle')]
    core.extract('all')
    merge()

def merge():
    catalogpath=ROOT/'Assets/BlueCafe/Content/catalog.json';catalog=json.loads(catalogpath.read_text())
    record=json.loads((E/'downloads.json').read_text())
    additions=json.loads((ROOT/'Assets/BlueCafe/Content/JP/catalog.json').read_text());byid={x['id']:x for x in additions['items']};jp_sources={x['name']:x for x in record['resources']}
    original=json.loads((ROOT/'evidence/asset-pipeline/downloads-all.json').read_text());gl_sources={pathlib.Path(x['resource_path']).name:{**x,'region':'global','release':original['version']} for x in original['resources']}
    provenance=[]
    for item in catalog['items']:
        new=byid.get(item['id'])
        if new and new['available']:
            new['thumbnailPath']=item['thumbnailPath'];new['sourceRegion']='jp';new['sourceRelease']=record['release'];new['sourceCatalog']=record['baseUrl']+'/Android_PatchPack/BundlePackingInfo.json'
            # Each referenced bundle retains its exact URL/member/hash. Shared
            # original Global dependencies are explicitly identified as Global.
            sources=[jp_sources.get(n) or gl_sources.get(n) for n in new.get('sourceBundles',[])];new['provenancePath']=f'evidence/asset-pipeline/jp/items/{new["id"]}.json'
            detail={'id':new['id'],'name':new['name'],'sourceRegion':'jp','sourceRelease':record['release'],'sourcePrefab':new['sourcePrefab'],'sources':[s for s in sources if s]}
            # Non-bundle Unity built-in references have an empty bundle parent.
            # Keep their installed-resource identity explicitly, not as a CDN URL.
            if '' in new.get('sourceBundles',[]):
                builtin=json.loads((E/'extraction-all.json').read_text())['builtinResource']
                if not builtin:raise ValueError('Unidentified built-in source '+new['id'])
                new['sourceBuiltinResources']=[builtin];detail['builtinResources']=[builtin]
                new['sourceBundles']=[n for n in new['sourceBundles'] if n]
            core.dump(ROOT/new['provenancePath'],detail);provenance.append(detail);item.clear();item.update(new)
    catalog['supplements']=[{'region':'jp','release':record['release'],'milestone':record['milestone'],'patchVersion':record['patchVersion'],'sourceCatalog':record['baseUrl']+'/Android_PatchPack/BundlePackingInfo.json','added':len(provenance),'evidence':'evidence/asset-pipeline/jp/downloads.json'}]
    backup=E/'catalog-before-jp.json'
    if not backup.exists():backup.write_bytes(catalogpath.read_bytes())
    core.dump(catalogpath,catalog)
    core.dump(E/'merge-report.json',{'added':len(provenance),'remaining':[{'id':x['id'],'name':x['name']} for x in catalog['items'] if not x['available']],'originalGlobalCatalogSha256':hashlib.sha256(backup.read_bytes()).hexdigest(),'mergedCatalogSha256':hashlib.sha256(catalogpath.read_bytes()).hexdigest()})
    print('JP merged',len(provenance),'remaining',sum(not x['available'] for x in catalog['items']),flush=True)

if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('command',choices=['bootstrap','download','extract','merge']);a=p.parse_args()
    JP.mkdir(exist_ok=True,parents=True);E.mkdir(exist_ok=True,parents=True)
    globals()[a.command]()
