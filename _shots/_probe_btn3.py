
from PIL import Image
def px(path, sx, pts):
    im = Image.open(path).convert('RGB')
    return {k: im.getpixel((int(x*sx), int(y*sx))) for k, (x, y) in pts.items()}
m = px(r'_shots/photo-edit-editor-mobile.png', 3.0, {
  '确定按钮底': (187, 633), '顶栏旋转文字': (348, 24), '×': (25, 24),
  '红块': (90, 270), '绿块': (280, 270), '蓝块': (90, 380), '黄块': (280, 380), '遮罩空白': (187, 120),
})
d = px(r'_shots/photo-edit-editor-desktop.png', 1.0, {'确定按钮底': (640, 764), '顶栏还原文字': (100, 24)})
print('=== 移动端（期望：按钮 ≈ (86,134,254)±6；顶栏白；四角与素材分毫不差）===')
for k, v in m.items(): print('  ' + k.ljust(12) + str(v))
print('=== 桌面 ===')
for k, v in d.items(): print('  ' + k.ljust(12) + str(v))
btn = m['确定按钮底']
ok_btn = all(abs(btn[i] - [86,134,254][i]) <= 8 for i in range(3))
quad_ok = (m['红块'] == (230,40,40) and m['绿块'] == (40,189,59) and m['蓝块'] == (50,80,226) and m['黄块'] == (241,220,51))
veil = m['遮罩空白'][0] < 12 and m['遮罩空白'][1] < 12
print()
print('按钮回到品牌色实心 =', ok_btn)
print('照片四角分毫不差   =', quad_ok)
print('框外仍在压暗       =', veil)
print('总判定             =', 'PASS' if (ok_btn and quad_ok and veil) else 'FAIL')
