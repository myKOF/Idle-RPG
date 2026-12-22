"""Side-by-side comparison of the concept art and the matching-pose render (system Python + Pillow).

python tools/samurai3d/compare_sheet.py CONCEPT.png RENDER.png OUT.png
"""
import sys
from PIL import Image, ImageOps

concept, render, out = sys.argv[1:4]
a = Image.open(concept).convert('RGB')
b = Image.open(render).convert('RGB')
# crop the render to the character's bounding box (non-background), match concept framing
bg = b.getpixel((5, 5))
diff = Image.eval(ImageOps.grayscale(Image.fromarray(__import__('numpy').abs(
    __import__('numpy').asarray(b, dtype='int16') - __import__('numpy').asarray(bg, dtype='int16')).astype('uint8'))),
    lambda v: 255 if v > 18 else 0)
box = diff.getbbox()
if box:
    pad = int((box[3] - box[1]) * 0.04)
    box = (max(0, box[0] - pad), max(0, box[1] - pad), min(b.width, box[2] + pad), min(b.height, box[3] + pad))
    b = b.crop(box)
H = 1200
a = a.resize((round(a.width * H / a.height), H), Image.LANCZOS)
b = b.resize((round(b.width * H / b.height), H), Image.LANCZOS)
o = Image.new('RGB', (a.width + b.width + 30, H), (18, 17, 16))
o.paste(a, (0, 0))
o.paste(b, (a.width + 30, 0))
o.save(out)
print('compare ->', out)
