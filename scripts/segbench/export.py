import torch, warnings; warnings.filterwarnings('ignore')
from transformers import RfDetrForInstanceSegmentation
M='/mnt/user-data/uploads/Documents/AutoStudioCloud/data/models/rf-detr-seg-medium'
m=RfDetrForInstanceSegmentation.from_pretrained(M).eval()
x=torch.randn(1,3,432,432)
with torch.no_grad(): o=m(pixel_values=x)
print({k:tuple(v.shape) for k,v in o.items() if hasattr(v,'shape')})
class W(torch.nn.Module):
    def __init__(s,m): super().__init__(); s.m=m
    def forward(s,pixel_values):
        o=s.m(pixel_values=pixel_values); return o.logits,o.pred_boxes,o.pred_masks
torch.onnx.export(W(m),(x,),'rf-detr-seg-medium.onnx',input_names=['pixel_values'],output_names=['logits','pred_boxes','pred_masks'],opset_version=18,dynamo=True)
print('exported')
