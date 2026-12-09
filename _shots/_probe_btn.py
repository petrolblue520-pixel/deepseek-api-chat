
from PIL import Image
im = Image.open(r'_shots/photo-edit-editor-mobile.png').convert('RGB')
w, h = im.size
sx = w / 375.0; sy = h / 667.0
def at(css_x, css_y):
    return im.getpixel((int(css_x * sx), int(css_y * sy)))
print('image size', w, h, 'scale', round(sx,3), round(sy,3))
print('按钮中心(187,633) =', at(187, 633))
print('按钮左侧(40,633)  =', at(40, 633))
print('按钮文字附近(150,633) =', at(150, 633))
print('顶栏"旋转"文字(330,24) =', at(330, 24))
print('遮罩空白(187,120) =', at(187, 120))
print('期望 #5686fe = (86,134,254)')
# 反解不透明度：c = a*254+ (1-a)*8 之类
for a in (1.0, 0.7, 0.6, 0.5, 0.4):
    print('  若 opacity=%s → 蓝底 ≈ (%d,%d,%d)' % (a, round(a*86+(1-a)*8), round(a*134+(1-a)*8), round(a*254+(1-a)*10)))
