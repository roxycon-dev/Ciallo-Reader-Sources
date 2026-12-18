"""Compile/check a bounded V3 development candidate from rules and separately reviewed ACL."""
from __future__ import annotations
import argparse, hashlib, json, os, re, tempfile
from pathlib import Path
LIMIT=256*1024
SCHEMA={'schema','channel','revision','minEngine','maxEngine','sources'}
GRANT={'id','kind','origin','license','browsePathPrefixes','mediaPathPrefixes'}
ID=re.compile(r'repo_[a-z0-9][a-z0-9_-]{0,57}')
HOST=re.compile(r'https://(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}')
PATH=re.compile(r'/(?:[A-Za-z0-9_~-]+(?:\.[A-Za-z0-9_~-]+)*(?:/|$))+')
BLOCK={'login','auth','oauth','token','cookie','private','purchase','paywall','captcha','challenge','verify','account','password','admin'}
RANGES={'updates':{'\u4eca\u65e5','\u8fd1 3 \u5929','\u672c\u5468','\u6700\u65b0'},'ranking':{'\u65b0\u4f5c','\u70ed\u95e8','\u98d9\u5347','\u5b8c\u7ed3'}}
AI_FIELDS={'discoverCardClass','editorCardClass','discoverCategoryLinkClass','discoverPageLinkClass',
           'discoverCategoryScopeClass','discoverPaginationScopeClass','catalogRowsKey'}
AI_BLOCK=('constructor','prototype','__proto__','recommend','related','promot','advert','login','redirect',
          'access_token','password','cookie','authorization')
def aimanhua_profile(row):
    if 'comicSearch' in row:
        shape(row['comicSearch'],('resultClass',))
        x=row['comicSearch']['resultClass']
        req(type(x) is str and re.fullmatch(r'(?:search|shelf|result)-[a-z0-9][a-z0-9-]{0,24}',x) and
            not any(k in x for k in ('recommend','related','popular','promo','featured')) and
            not {'ad','ads','hot','rank','ranking'}&set(x.split('-')),'Invalid AiManhua result container')
    if 'nativeComic' in row:
        m=row['nativeComic']; shape(m,(),AI_FIELDS)
        req(bool(m),'Empty AiManhua operation profile')
        for k,v in m.items():
            req(type(v) is str and re.fullmatch(r'[A-Za-z_][A-Za-z0-9_-]{0,39}' if k.endswith('Class') else r'[A-Za-z][A-Za-z0-9_]{0,39}',v) and
                not any(b in v.lower() for b in AI_BLOCK),'Unapproved AiManhua operation')
TAG=r'[A-Za-z][A-Za-z0-9-]{0,20}'
MARK=r'[.#][A-Za-z_][A-Za-z0-9_-]{0,31}'
PART=re.compile(rf'(?:{TAG}(?:{MARK}){{0,4}}|(?:{MARK}){{1,4}})(?:\[(href|src|data-src)\])?')
TAGS={'html','body','head','script','style','noscript','iframe','form','object','embed','template'}
class Rejected(ValueError): pass
def req(condition, reason):
    if not condition: raise Rejected(reason)
def shape(v,required,optional=()):
    req(type(v) is dict and set(required)<=v.keys()<=set(required)|set(optional),'Unexpected or missing fields')
def integer(v,lo,hi): req(type(v) is int and lo<=v<=hi,'Integer outside allowed range')
def txt(v,n=120):
    req(type(v) is str and 0<len(v)<=n and v==v.strip() and all(ord(x)>=32 and not 127<=ord(x)<=159 for x in v),'Bad text size or controls')
def path(v):
    txt(v,128); req(PATH.fullmatch(v) and not set(re.split('[^a-z0-9]+',v.lower()))&BLOCK,'Forbidden path')
def css(v,role='text'):
    txt(v); parts=re.split(r' *> *| +',v); req(1<=len(parts)<=6,'Selector too complex')
    for i,p in enumerate(parts):
        m=PART.fullmatch(p); tag=re.match(TAG,p)
        t=tag.group().lower() if tag else None
        req(m and t not in TAGS,'Unsupported selector syntax')
        at=m.group(1)
        if i!=len(parts)-1: req(at is None,'Only final selector attribute allowed')
        elif role=='scope': req(at is None and ('.' in p or '#' in p),'Missing selector scope')
        elif role=='link': req(at in (None,'href') and t in (None,'a'),'Wrong link selector')
        elif role=='image': req(at in (None,'src','data-src') and t in (None,'img'),'Wrong image selector')
        else: req(at is None,'Wrong text selector')
        if at: req(t is not None,'Selector attribute requires element')
def ingest(p):
    def dup(pairs):
        obj={}
        for k,v in pairs:
            req(k not in obj,'Duplicate JSON keys')
            obj[k]=v
        return obj
    def refuse(_): raise Rejected('Only exact integers are accepted')
    with p.open('rb') as f: b=f.read(LIMIT+1)
    req(0<len(b)<=LIMIT and not b.startswith(b'\xef\xbb\xbf'),'Invalid JSON region')
    return json.loads(b.decode(),object_pairs_hook=dup,parse_float=refuse,parse_constant=refuse)
def grants(rows):
    req(type(rows) is list and len(rows)<=12,'Approval list too large')
    result={}
    for g in rows:
        shape(g,GRANT)
        req(type(g['id']) is str and ID.fullmatch(g['id']) and g['id'] not in result and g['kind']=='comic','Bad approval identity')
        txt(g['origin'],261); req(HOST.fullmatch(g['origin']) and g['origin'].rsplit('.',1)[-1] not in
           {'localhost','local','lan','internal','test','invalid','example','onion','arpa','corp','home'},'Bad origin')
        txt(g['license'])
        for key in ('browsePathPrefixes','mediaPathPrefixes'):
            v=g[key]; req(type(v) is list and 1<=len(v)<=8,'Bad path grant count')
            for p in v: path(p); req(len(p)>=3 and p.endswith('/'),'Invalid granted prefix')
            req(len(v)==len(set(v)),'Duplicate prefix')
        result[g['id']]=g
    return result
def covered(v,g):
    path(v); req(any(v.startswith(p) for p in g['browsePathPrefixes']),'Rule outside reviewed route')
def cards(v):
    shape(v,('rows','link','title'),('author','cover'))
    for k,s in v.items(): css(s,{'rows':'scope','link':'link','cover':'image'}.get(k,'text'))
def adapter(v,g):
    shape(v,('origin','search','catalog','images','discover'),('detail',))
    req(v['origin']==g['origin'],'Source cannot replace its approved origin')
    s=v['search']; shape(s,('path','mode','rows','link','title'),('author','cover'))
    req(s['mode']=='literal-title','Only query-free publisher index permitted'); covered(s['path'],g)
    cards({k:value for k,value in s.items() if k not in {'mode','path'}})
    c=v['catalog']
    if c=={'mode':'single-document'}: pass
    else:
        shape(c,('rows','link'),('title',))
        for k,s in c.items(): css(s,{'rows':'scope','link':'link'}.get(k,'text'))
    if 'detail' in v:
        shape(v['detail'],('title',),('author','cover','description'))
        for k,s in v['detail'].items(): css(s,'image' if k=='cover' else 'text')
    shape(v['images'],('rows',)); css(v['images']['rows'],'image')
    f=v['discover']; req(type(f) is list and 1<=len(f)<=12,'Invalid Discover list')
    seen=set(); rank=set(); recommend=0
    for it in f:
        shape(it,('id','label','path','kind'),('range','pagination','entries'))
        txt(it['id'],48); req(re.fullmatch('[a-z][a-z0-9_-]{0,47}',it['id']) and it['id'] not in seen,'Invalid Discover ID')
        seen.add(it['id']); txt(it['label'],60); covered(it['path'],g)
        k=it['kind']; req(k in ('updates','ranking','category','recommend'),'Unknown Discover type')
        if k in RANGES:
            qa=(k,it.get('range')); req(qa[1] in RANGES[k] and qa not in rank,'Invalid Discover range')
            rank.add(qa)
        else: req('range' not in it,'Unexpected Discover range')
        recommend+=k=='recommend'
        if 'entries' in it: cards(it['entries'])
        if 'pagination' in it:
            p=it['pagination']; shape(p,('mode','pageSize','maxPages')); req(p['mode']=='local','Only local index slices allowed')
            integer(p['pageSize'],1,20); integer(p['maxPages'],2,8)
    req(rank and recommend<=1,'Missing or conflicting Discover feeds')
COMIC_BOUND = {
    'searchLimit':(1,24),'discoverPageLimit':(1,48),'catalogPageLimit':(50,500),
}
MANGADEX_PATHS={
    'searchPath':'/manga','searchKey':'title','detailPath':'/manga/{id}','catalogPath':'/manga/{id}/feed',
    'chapterPath':'/chapter/{id}','pagesPath':'/at-home/server/{id}','tagsPath':'/manga/tag',
    'updatesPath':'/chapter','browsePath':'/manga','rankingsPath':'/manga',
    'categoryPath':'/manga','updatesWorkPath':'/manga',
}
def checked_native_comic(id, op):
    if id=='js_vomic':
        permitted={'searchTitleKey':('name',),'discoverTitleKey':('name',),
                   'introKey':('intro','description'),'discoverIntroKey':('intro','description')}
        shape(op,(),tuple(permitted))
        req(bool(op) and all(value in permitted[key] for key,value in op.items()),'Only Vomic guest list text aliases are allowed')
    elif id=='js_xipi':
        expected={'searchRowsKey':'data','searchPageCountKey':'total_pages','catalogRowsKey':'items',
                  'discoverRowsKey':'items','discoverPageCountKey':'total_pages'}
        shape(op,(),tuple(expected))
        req(op and all(expected[key]==value for key,value in op.items()),'Only existing Xipi metadata wrappers are approved')
    elif id=='js_nineteen':
        req(op=={'discoverRequireOwnPagePath':'true'},'Only the scoped stock Nineteen discovery pagination is allowed')
    elif id=='js_bilimanga':
        shape(op,(),('searchTitleClass','catalogLinkClass','discoverCardClass'))
        req(bool(op),'Missing BiliManga metadata rules')
        excluded=('recommend','related','promot','advert','featured','sponsor','captcha','verify',
                  'constructor','prototype','__proto__','login','redirect','access_token','password','cookie','authorization')
        for v in op.values():
            req(type(v) is str and re.fullmatch('[A-Za-z_][A-Za-z0-9_-]{0,39}',v)
                and not any(part in v.lower() for part in excluded)
                and not {'ad','ads','private','premium','paywall'}&set(re.split('[-_]',v.lower())),
                'Non-metadata or unsafe BiliManga selector')
    elif id=='js_mxs':
        req(op=={'chapterTrailingSlash':'recover-known-route','detailCanonicalIdentity':'same-origin-work-id'},
            'Only the scoped chapter and work-ID checks are approved')
    elif id=='js_pufei':
        shape(op,(),('searchRowsKey','discoverRowsKey','discoverPageLimit'))
        req(op and all(k=='discoverPageLimit' or value=='data' for k,value in op.items()),'Only known owned Pufei wrappers allowed')
        limit=op.get('discoverPageLimit')
        req(limit is None or type(limit) is str and re.fullmatch('[1-9][0-9]?',limit) and 1<=int(limit)<=48,
            'Pufei page size outside the supported bound')
    elif id=='js_copy_manga':
        shape(op,('searchRowsKey',))
        req(op['searchRowsKey'] in ('list','items'),'Unexpected CopyManga search result key')
    elif id=='js_manhuaren':
        shape(op,('categoryPagination',))
        req(op['categoryPagination']=='requested-page-size','Unexpected Manhuaren chapter/Discover override')
    elif id=='mangadex':
        shape(op,(*MANGADEX_PATHS,*COMIC_BOUND,'coverSize','chapterImageQuality'))
        req(all(op[k]==v for k,v in MANGADEX_PATHS.items()),'MangaDex official API route drift')
        for k,(lo,hi) in COMIC_BOUND.items():
            req(type(op[k]) is str and re.fullmatch('[1-9][0-9]{0,2}',op[k]) and lo<=int(op[k])<=hi,
                'MangaDex request count outside verified bound')
        req(op['coverSize'] in ('256','512') and op['chapterImageQuality'] in ('original','data-saver'),
            'Invalid MangaDex rendition')
    else:
        raise Rejected('No typed owner profile')

def verify(doc, baseline):
    shape(doc,SCHEMA|{'approvals'})
    req(doc['channel']=='development' and doc['schema']==3 and all(type(doc[k]) is int and doc[k]==4 for k in ('minEngine','maxEngine')),'Expected exact V3 development envelope')
    integer(doc['revision'],1,2**31-1)
    acl=grants(doc['approvals']); ids={}; live=set(); retired=set()
    by_id={x['id']:x['kind'] for x in baseline['sources']}
    req(len(by_id)==38 and type(doc['sources']) is list and len(doc['sources'])<=128,'Expected baseline 38')
    for row in doc['sources']:
        shape(row,('id','kind','title'),('nativeNovel','publicAdapter','availability','comicSearch','nativeComic'))
        i=row['id']; k=row['kind']; txt(i,64); txt(row['title'],96)
        req(i not in ids,'Duplicate source ID'); ids[i]=k
        if i in by_id:
            shape(row,('id','kind','title'),('nativeNovel',) if i in {'sudugu','quanben','sfacg','ihuaben','wenku8_library','copymanga_novel'} else
                  ('comicSearch','nativeComic') if i=='js_aimanhua' else
                  ('nativeComic',) if i in {'mangadex','js_copy_manga','js_manhuaren','js_bilimanga','js_mxs','js_pufei','js_vomic','js_xipi','js_nineteen'} else ())
            if i=='js_aimanhua': aimanhua_profile(row)
            elif 'nativeComic' in row: checked_native_comic(i,row['nativeComic'])
            req(k==by_id[i],'Built-in source kind cannot change')
            if 'nativeNovel' in row and i=='quanben':
                r=row['nativeNovel']
                shape(r,('searchPath','searchParam','searchCards','searchTitle','detailTitle','catalogPath','catalogContentKey','catalog','reader','discoverCatalogPath'),('discoverCategoryLinks',))
                req(r['searchPath']=='/index.php' and r['catalogPath']=='/list.html' and r['discoverCatalogPath']=='/',
                    'Unexpected Quanben route change')
                for field in ('searchParam','catalogContentKey'):
                    value=r[field]
                    txt(value,48)
                    req(re.fullmatch('[A-Za-z_][A-Za-z0-9_]{0,47}',value) and
                        (field!='searchParam' or value not in {'c','a'}), 'Unexpected Quanben form field')
                denied=set('recommend recommendations recommended related advertisement ads ad promo popular featured login premium paywall captcha hidden private restricted admin token password auth authorization session cookie encoded nonce ticket signature delete update edit create remove upload'.split())
                for name in ('searchParam','catalogContentKey','searchCards','searchTitle','detailTitle','catalog','reader','discoverCategoryLinks'):
                    if name not in r: continue
                    value=r[name]; txt(value)
                    words=re.split('[^a-z]+',re.sub('([a-z])([A-Z])',r'\1 \2',value).lower())
                    req(denied.isdisjoint(words),'Unexpected sensitive Quanben field')
                    if name in ('searchParam','catalogContentKey'): continue
                    role={'searchCards':'scope','reader':'scope','searchTitle':'link','catalog':'link','discoverCategoryLinks':'link'}.get(name,'text')
                    css(value,role)
                    if role=='link':
                        last=re.split(r' *> *| +',value)[-1]
                        req(re.fullmatch(rf'a(?:{MARK}){{0,4}}\[href\]',last),'Expected Quanben link selector')
            if 'nativeNovel' in row and i=='wenku8_library':
                r=row['nativeNovel']
                mappings=('searchListKey','titleKey','authorKey','detailSynopsisKey','discoverListKey',
                          'discoverTitleKey','discoverCategoryListKey','discoverScoreKey')
                shape(r,('searchPath','searchParam','detailPath',*mappings))
                req(r['searchPath']==r['detailPath']=='/api/books' and r['searchParam']=='q',
                    'Wenku8 Library must keep original public metadata requests')
                denied=set('recommend recommendations recommended related advertisement ads ad promo popular featured login premium paywall captcha hidden private restricted admin token password auth authorization session cookie encoded nonce ticket signature delete update edit create remove upload'.split())
                for name in mappings:
                    value=r[name]; txt(value,48)
                    req(re.fullmatch('[A-Za-z_][A-Za-z0-9_]{0,47}',value),'Invalid Wenku8 public JSON key')
                    words=re.split('[^a-z]+',re.sub('([a-z])([A-Z])',r'\1 \2',value).lower())
                    req(denied.isdisjoint(words),'Unexpected sensitive Wenku8 mapping')
            if 'nativeNovel' in row and i=='ihuaben':
                r=row['nativeNovel']
                fields={'searchCards':('.searchresult','div.searchresult','article.searchresult'),
                        'searchTitle':('h2 a[href]','h2 > a[href]','h3 a[href]','h3 > a[href]'),
                        'searchAuthor':('p.text-muted a','p.text-muted > a'),
                        'detailTitle':('h1','h1.book-title','h1.booktitle'),
                        'chapterTitleKey':('title','chapterTitle'),
                        'discoverCategoryLinks':('a[href]','nav a[href]','header a[href]','main a[href]')}
                shape(r,tuple(fields))
                req(all(value in fields[key] for key,value in r.items()),'Unexpected Ihuaben public metadata')
            if 'nativeNovel' in row and i=='copymanga_novel':
                r=row['nativeNovel']
                fields={'searchListKey':('list','books'),'titleKey':('name','display_name'),
                        'detailSynopsisKey':('brief','synopsis'),'catalogListKey':('list','volumes'),
                        'chapterTitleKey':('name','title')}
                shape(r,tuple(fields))
                req(all(value in fields[key] for key,value in r.items()),'Unexpected CopyManga novel metadata alias')
            if 'nativeNovel' in row and i=='sfacg':
                r=row['nativeNovel']
                shape(r,('searchParam','detailTitle','catalogPath','catalog','reader','discoverCatalogPath'))
                req(r['searchParam']=='Key' and r['catalogPath']=='/i' and r['discoverCatalogPath']=='/category/',
                    'SFACG origin and routes are owned by the APK')
                for field in ('detailTitle','catalog','reader'):
                    value=r[field]
                    css(value,'link' if field=='catalog' else 'text')
                    parts=re.split(r' *> *| +',value)
                    if field=='catalog':
                        req(len(parts)>=2 and parts[0]=='.mulu_list' and re.fullmatch(rf'a(?:{MARK}){{0,4}}\[href\]',parts[-1]),
                            'SF public catalog needs its original locked-chapter scan root')
                    elif field=='reader':
                        req(parts[0]=='.yuedu' and '[' not in value,'SF public chapter needs the original reader root')
                    else:
                        req(re.fullmatch(r'(?:[A-Za-z][A-Za-z0-9-]{0,20})?\.book_newtitle',parts[0]) and '[' not in value,
                            'SF original heading is required')
                    words=re.split('[^a-z]+',re.sub('([a-z])([A-Z])',r'\1 \2',value).lower())
                    req(set('recommend recommendations related advertisement ads ad promo popular featured login premium paywall captcha hidden private restricted admin token password auth authorization session cookie encoded nonce ticket signature delete update edit create remove upload'.split()).isdisjoint(words),'Unexpected sensitive SF selector')
            if 'nativeNovel' in row and i=='sudugu':
                r=row['nativeNovel']; shape(r,('origin','searchPath','searchParam','searchCards','searchTitle','searchAuthor','searchSynopsis','catalog','reader'), ('detailTitle','nextPage'))
                req(r['origin']=='https://www.sudugu.cc' and r['searchPath']=='/modules/article/search.php' and
                    re.fullmatch('[A-Za-z_][A-Za-z0-9_]{0,47}', r['searchParam']),'Unexpected Sudugu request change')
                for field in ('searchCards','searchTitle','searchAuthor','searchSynopsis','catalog','reader'):
                    css(r[field],{'searchCards':'scope','searchTitle':'link','catalog':'link','reader':'scope'}.get(field,'text'))
                for field in ('detailTitle','nextPage'):
                    if field not in r: continue
                    value=r[field]
                    css(value,'link' if field=='nextPage' else 'text')
                    parts=re.split(r' *> *| +',value)
                    words=re.split('[^a-z]+',re.sub('([a-z])([A-Z])',r'\1 \2',value).lower())
                    denied=set('recommend recommendations recommended related advertisement ads ad promo popular featured login premium paywall captcha hidden private restricted admin token password auth authorization session cookie encoded nonce ticket signature delete update edit create remove upload'.split())
                    req(denied.isdisjoint(words),'Unexpected sensitive Sudugu selector')
                    if field=='detailTitle':
                        req('[' not in value and any('.' in p or '#' in p for p in parts), 'Expected scoped Sudugu detail text')
                    else:
                        req(len(parts)>=2 and any('.' in p or '#' in p for p in parts[:-1]) and
                            re.fullmatch(rf'a(?:{MARK}){{0,4}}\[href\]',parts[-1]),'Expected scoped Sudugu next-page link')
        else:
            req(ID.fullmatch(i) and k=='comic','Unsupported preview source type')
            if 'availability' in row:
                shape(row,('id','kind','title','availability'))
                req(row['availability'] in ('paused','retired') and i not in acl,'Withdrawn source cannot authorize rules')
                if row['availability']=='retired': retired.add(i)
            else:
                shape(row,('id','kind','title','publicAdapter')); req(i in acl,'Unapproved source')
                adapter(row['publicAdapter'],acl[i]); live.add(i)
    req(by_id.keys()<=ids.keys() and live==acl.keys(),'Missing baseline or unused approval')
    return ids,retired
def wire(obj): return (json.dumps(obj,sort_keys=True,ensure_ascii=False,allow_nan=False,separators=(',',':'))+'\n').encode()
def compile_catalog(policy, permissions, baseline, previous=None):
    shape(policy,SCHEMA); obj={**policy,'approvals':permissions}; ids,ret=verify(obj,baseline); data=wire(obj)
    req(len(data)<=LIMIT,'Catalog exceeds runtime limit')
    if previous is not None:
        old_ids,old_ret=verify(previous,baseline)
        req(old_ids.items()<=ids.items() and old_ret<=ret,'A delivered ID/kind or retirement cannot disappear')
        req(obj['revision']>previous['revision'] or wire(previous)==data,'Rollback or same-revision conflict')
    return data
def main():
    ap=argparse.ArgumentParser(description=__doc__)
    for k in ('baseline','sources','approvals','out','previous'): ap.add_argument('--'+k,type=Path,required=k not in ('out','previous'))
    a=ap.parse_args()
    try:
        before=ingest(a.previous) if a.previous else None
        data=compile_catalog(ingest(a.sources),ingest(a.approvals),ingest(a.baseline),before)
        if a.out:
            req(a.out.name=='catalog-v3-development.json' and not a.out.is_symlink(),'Output only a dedicated preview candidate')
            if a.out.exists(): compile_catalog(ingest(a.sources),ingest(a.approvals),ingest(a.baseline),ingest(a.out))
            fd,tmp=tempfile.mkstemp(dir=a.out.parent,prefix='.v3-rules-')
            try:
                with os.fdopen(fd,'wb') as f: f.write(data); f.flush(); os.fsync(f.fileno())
                os.replace(tmp,a.out)
            finally:
                if os.path.exists(tmp): os.unlink(tmp)
        print(hashlib.sha256(data).hexdigest())
        return 0
    except (ValueError,OSError,TypeError,KeyError,RecursionError) as e:
        print(f'V3 rejected: {e}')
        return 2
if __name__=='__main__': raise SystemExit(main())
