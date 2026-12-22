import cv2, numpy as np, onnxruntime as ort, json, time, sys, os, resource
M='/mnt/user-data/uploads/Documents/AutoStudioCloud/data/models/'
R='/mnt/user-data/uploads/Documents/AutoStudioCloud/data/storage/'
so=ort.SessionOptions(); so.intra_op_num_threads=2
det=ort.InferenceSession(M+'rfdetr-medium/model.onnx',so,providers=['CPUExecutionProvider'])
enc=ort.InferenceSession(M+'sam2.1-hiera-tiny/vision_encoder.onnx',so,providers=['CPUExecutionProvider'])
dec=ort.InferenceSession(M+'sam2.1-hiera-tiny/prompt_encoder_mask_decoder.onnx',so,providers=['CPUExecutionProvider'])
MEAN=np.array([0.485,0.456,0.406],np.float32); STD=np.array([0.229,0.224,0.225],np.float32)
VEH={3,6,8}
def prep(img,W,H):
    x=cv2.resize(cv2.cvtColor(img,cv2.COLOR_BGR2RGB),(W,H),interpolation=cv2.INTER_LINEAR).astype(np.float32)/255
    return ((x-MEAN)/STD).transpose(2,0,1)[None].astype(np.float32)
def detect(img,size=576):
    h,w=img.shape[:2]; t=time.time()
    b,l=det.run(None,{'pixel_values':prep(img,size,size)})
    p=1/(1+np.exp(-l[0])); out=[]
    for i in range(300):
        c=int(p[i].argmax()); s=float(p[i,c])
        if s>0.35 and c in VEH:
            cx,cy,bw,bh=b[0,i]; out.append(dict(cls=c,score=s,box=[(cx-bw/2)*w,(cy-bh/2)*h,(cx+bw/2)*w,(cy+bh/2)*h]))
    # non-max suppression
    out.sort(key=lambda d:-d['score']); keep=[]
    for d in out:
        if all(iou_box(d['box'],k['box'])<0.6 for k in keep): keep.append(d)
    return keep,time.time()-t
def iou_box(a,b):
    x1,y1=max(a[0],b[0]),max(a[1],b[1]); x2,y2=min(a[2],b[2]),min(a[3],b[3])
    i=max(0,x2-x1)*max(0,y2-y1); return i/((a[2]-a[0])*(a[3]-a[1])+(b[2]-b[0])*(b[3]-b[1])-i+1e-9)
def main_vehicle(dets,w,h):
    # the subject: large and central (independent of Photoroom)
    def sc(d):
        x1,y1,x2,y2=d['box']; a=(x2-x1)*(y2-y1)/(w*h); cx=((x1+x2)/2-w/2)/w; cy=((y1+y2)/2-h/2)/h
        return a*(1-1.2*abs(cx))*(1-0.8*abs(cy))*d['score']
    return max(dets,key=sc) if dets else None
_emb={}
def sam(img,box,key):
    h,w=img.shape[:2]; t=time.time()
    if key not in _emb: _emb[key]=enc.run(None,{'pixel_values':prep(img,1024,1024)})
    e=_emb[key]
    bx=np.array([[[box[0]*1024/w,box[1]*1024/h,box[2]*1024/w,box[3]*1024/h]]],np.float32)
    feeds={'input_points':np.zeros((1,1,0,2),np.float32),'input_labels':np.zeros((1,1,0),np.int64),'input_boxes':bx,
           'image_embeddings.0':e[0],'image_embeddings.1':e[1],'image_embeddings.2':e[2]}
    iou,masks,obj=dec.run(None,feeds)
    k=int(iou[0,0].argmax()); m=masks[0,0,k]
    m=cv2.resize(m,(w,h),interpolation=cv2.INTER_LINEAR)>0
    return m,float(iou[0,0,k]),time.time()-t
_seg=None
def rfseg(img):
    global _seg
    import torch
    from transformers import RfDetrForInstanceSegmentation, RfDetrImageProcessor
    torch.set_num_threads(2)
    if _seg is None:
        _seg=(RfDetrImageProcessor.from_pretrained(M+'rf-detr-seg-medium'),RfDetrForInstanceSegmentation.from_pretrained(M+'rf-detr-seg-medium').eval())
    pp,mdl=_seg; h,w=img.shape[:2]; t=time.time()
    from PIL import Image
    inp=pp(images=Image.fromarray(cv2.cvtColor(img,cv2.COLOR_BGR2RGB)),return_tensors='pt')
    with torch.no_grad(): out=mdl(**inp)
    r=pp.post_process_instance_segmentation(out,threshold=0.35,target_sizes=[(h,w)])[0]
    inst=[]
    seg=r['segmentation'].numpy() if hasattr(r['segmentation'],'numpy') else np.array(r['segmentation'])
    for s in r['segments_info']:
        if s['label_id'] in VEH:
            m=(seg==s['id']); ys,xs=np.nonzero(m)
            if len(xs): inst.append(dict(cls=s['label_id'],score=float(s['score']),mask=m,box=[xs.min(),ys.min(),xs.max(),ys.max()]))
    return inst,time.time()-t
_rso=None
def rfseg_onnx(img, path='/home/claude/rfseg/rfdetr-seg-medium-432.onnx', thr=0.35):
    """Same post-processing as transformers (sigmoid top-k over queries x classes, bilinear mask resize, logit > 0,
    painted in score order without overlap)."""
    global _rso
    if _rso is None: _rso=ort.InferenceSession(path,so,providers=['CPUExecutionProvider'])
    h,w=img.shape[:2]; t=time.time()
    lg,bx,mk=_rso.run(None,{'pixel_values':prep(img,432,432)})
    p=1/(1+np.exp(-lg[0])); flat=p.ravel(); order=np.argsort(-flat)
    taken=np.zeros((h,w),bool); inst=[]
    for idx in order:
        s=flat[idx]
        if s<=thr: break
        q,c=divmod(int(idx),p.shape[1])
        m=cv2.resize(mk[0,q],(w,h),interpolation=cv2.INTER_LINEAR)>0
        paint=m&~taken
        if not paint.any(): continue
        taken|=paint
        if c in VEH:
            ys,xs=np.nonzero(paint); inst.append(dict(cls=c,score=float(s),mask=paint,box=[xs.min(),ys.min(),xs.max(),ys.max()]))
    return inst,time.time()-t
