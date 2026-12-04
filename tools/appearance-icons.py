"""Build only the installed icon colors from the original book artwork."""
from pathlib import Path
import sys, subprocess, tempfile
from PIL import Image
root=Path(sys.argv[1]);tile=sys.argv[2];foreground=sys.argv[3]
with tempfile.TemporaryDirectory() as work:
 for source,sizes in [('apps/web/src/assets/favicon.svg',[(16,16),(32,32)]),('wiki/static/wiki/favicon.svg',[(16,16),(32,32),(48,48)])]:
  path=root/source
  if not path.exists():continue
  png=Path(work)/'icon.png'
  subprocess.run(['rsvg-convert','-w','256','-h','256','-o',str(png),str(path)],check=True)
  Image.open(png).save(path.with_suffix('.ico'),format='ICO',sizes=sizes)
 apple=root/'wiki/static/wiki/apple-touch-icon.png'
 if apple.exists():
  im=Image.open(apple).convert('RGBA');bg=(86,84,73);fg=(255,251,244)
  newbg=tuple(bytes.fromhex(tile.lstrip('#')));newfg=tuple(bytes.fromhex(foreground.lstrip('#')))
  axis=[a-b for a,b in zip(fg,bg)];denom=sum(v*v for v in axis);pixels=[]
  for pixel in im.getdata():
   t=max(0,min(1,sum((v-b)*d for v,b,d in zip(pixel[:3],bg,axis))/denom))
   pixels.append(tuple(round(b+t*(f-b)) for b,f in zip(newbg,newfg))+(pixel[3],))
  result=Image.new('RGBA',im.size);result.putdata(pixels);result.save(apple)
