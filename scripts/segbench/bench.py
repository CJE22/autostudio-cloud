import sys; sys.path.insert(0,'.')
from models import *
import warnings; warnings.filterwarnings('ignore')
gal=dict(l.split() for l in open('gal_ids.txt'))
POS={'Nissan_Sentra','Outback','Jeep_Wrangler','Ridgeline+Pilot','C36','Avante_15','I6','C87','C88'}
def big(m,ref):
    n,lab,st,_=cv2.connectedComponentsWithStats(m.astype(np.uint8)); return (st[1:,4].max() if n>1 else 0)/max(ref.sum(),1)
def compare(P,X):
    h,w=P.shape; r=max(1,max(w,h)//300); k=np.ones((2*r+1,)*2,np.uint8)
    extra=cv2.morphologyEx((P&~X).astype(np.uint8),cv2.MORPH_OPEN,k)>0   # in Photoroom, not in X
    miss=cv2.morphologyEx((X&~P).astype(np.uint8),cv2.MORPH_OPEN,k)>0
    e,m=big(extra,P),big(miss,P); return dict(iou=round(float((P&X).sum()/((P|X).sum()+1)),3),extra=round(e,3),missing=round(m,3),flag=bool(e>=0.03 or m>=0.03))
rows=[]
for line in open('list.txt'):
    code,orig,third=line.strip().split('|'); pid=gal.get(code) or third
    mp=R+f'masks/{pid}/photoroom.png'
    if not os.path.exists(mp): continue
    img0=cv2.imread(orig); s=1600/max(img0.shape[:2]); img=cv2.resize(img0,None,fx=s,fy=s,interpolation=cv2.INTER_AREA); h,w=img.shape[:2]
    P=cv2.resize(cv2.imread(mp,cv2.IMREAD_UNCHANGED),(w,h)); P=(P[...,-1] if P.ndim==3 else P)>127
    I=cv2.resize(cv2.imread(f'out/{code}-isnet.png',0),(w,h))>127
    dets,td=detect(img); mv=main_vehicle(dets,w,h)
    row=dict(code=code,truth=code in POS,ndet=len(dets),t_det=round(td,2))
    if mv:
        S,sc,ts=sam(img,mv['box'],code); row.update(sam=compare(P,S),t_sam=round(ts,2),sam_score=round(sc,3))
    ys,xs=np.nonzero(P); pb=[xs.min(),ys.min(),xs.max(),ys.max()]
    SP,_,_=sam(img,pb,code); row['samP']=compare(P,SP)          # SAM 2.1 prompted with Photoroom's own box
    inst,tg=rfseg(img); row['t_seg']=round(tg,2)
    g=main_vehicle(inst,w,h)
    if g: row['seg']=compare(P,g['mask'])
    row['isnet']=compare(P,I)
    # semantic check: does Photoroom's outline cover a large part of ANOTHER detected vehicle?
    other=0
    for d in dets:
        if mv and iou_box(d['box'],mv['box'])>0.5: continue
        x1,y1,x2,y2=[int(max(0,v)) for v in d['box']]; area=max(1,(x2-x1)*(y2-y1))
        cov=P[y1:y2,x1:x2].sum()/area
        if cov>0.25 and area>0.01*w*h: other=max(other,round(float(cov),2))
    row['other_vehicle_cover']=other
    rows.append(row); print(json.dumps(row),flush=True)
    for nm,X in [('sam',S if mv else None),('seg',g['mask'] if g else None)]:
        if X is None: continue
        v=(img*0.5).astype(np.uint8); v[P&X]=img[P&X]; v[P&~X]=(img[P&~X]*0.3+np.array([0,0,255])*0.7).astype(np.uint8); v[X&~P]=(img[X&~P]*0.3+np.array([255,80,0])*0.7).astype(np.uint8)
        cv2.imwrite(f'm/{code}-{nm}.jpg',cv2.resize(v,None,fx=0.5,fy=0.5))
json.dump(rows,open('m/bench.json','w'))
print('rss MB',resource.getrusage(resource.RUSAGE_SELF).ru_maxrss//1024)
