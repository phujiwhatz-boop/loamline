import sys
from PIL import Image
o,*n=sys.argv[1:];r=-(-len(n)//2);S=Image.new('RGB',(1520,430*r))
for i,k in enumerate(n): S.paste(Image.open(f'shots/{k}.png').convert('RGB').resize((760,428)),(i%2*760,i//2*430))
S.save(o,quality=88)
