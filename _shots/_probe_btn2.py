
from PIL import Image
im = Image.open(r'_shots/photo-edit-editor-mobile.png').convert('RGB')
def at(x, y): return im.getpixel((int(x*3), int(y*3)))
print('红块(90,270)   =', at(90, 270), '  素材红应为 (230,40,40)')
print('绿块(280,270)  =', at(280, 270), '  应为 (40,189,59)')
print('蓝块(90,380)   =', at(90, 380), '  应为 (50,80,226)')
print('黄块(280,380)  =', at(280, 380), '  应为 (241,220,51)')
print('把手白(16,628) =', at(16, 628), '  应接近白')
print('九宫格线(187,300) =', at(187, 300))
print('按钮(187,633)  =', at(187, 633))
