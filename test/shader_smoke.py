"""Optional Linux Mesa/EGL offscreen integration test (not browser or GPU speed).
Run python3 test/shader_smoke.py. Needs libEGL and libGLESv2, no dependencies.
Tests exact GLSL source against real ES3 rasterization, not mocked API calls.
"""
import ctypes as C
import ctypes.util
import json
import math
import os
from pathlib import Path
import subprocess

os.environ.setdefault("EGL_PLATFORM", "surfaceless")
E=C.CDLL(ctypes.util.find_library("EGL"))
G=C.CDLL(ctypes.util.find_library("GLESv2"))
P=C.c_void_p; I=C.c_int; U=C.c_uint; F=C.c_float; B=C.c_ubyte; S=C.c_char_p
def bind(lib,name,restype,*args):
    fn=getattr(lib,name);fn.restype=restype;fn.argtypes=list(args);return fn

get_display=bind(E,"eglGetDisplay",P,P)
initialize=bind(E,"eglInitialize",U,P,C.POINTER(I),C.POINTER(I))
choose=bind(E,"eglChooseConfig",U,P,C.POINTER(I),C.POINTER(P),I,C.POINTER(I))
bind_api=bind(E,"eglBindAPI",U,U)
surface=bind(E,"eglCreatePbufferSurface",P,P,P,C.POINTER(I))
context=bind(E,"eglCreateContext",P,P,P,P,C.POINTER(I))
current=bind(E,"eglMakeCurrent",U,P,P,P,P)
egl_error=bind(E,"eglGetError",U)
def ensure(ok,msg):
    if not ok: raise RuntimeError(msg+" (EGL 0x%04x)"%egl_error())
display=get_display(None);major=I();minor=I()
ensure(display and initialize(display,C.byref(major),C.byref(minor)),"Initialize EGL")
ensure(bind_api(0x30A0),"Bind OpenGL ES")
attrs=(I*13)(0x3033,1,0x3040,0x40,0x3024,8,0x3023,8,0x3022,8,0x3021,8,0x3038)
cfg=P();count=I()
ensure(choose(display,attrs,C.byref(cfg),1,C.byref(count))and count.value,"Choose ES3 alpha pbuffer config")
W=H=128
surf=surface(display,cfg,(I*5)(0x3057,W,0x3056,H,0x3038))
ctx=context(display,cfg,None,(I*3)(0x3098,3,0x3038))
ensure(surf and ctx and current(display,surf,surf,ctx),"Create current ES3 context")
def gl(name,restype,*args):return bind(G,"gl"+name,restype,*args)
string=gl("GetString",S,U);print(string(0x1F02).decode(),"/",string(0x1F01).decode())
create_shader=gl("CreateShader",U,U);shader_source=gl("ShaderSource",None,U,I,C.POINTER(S),C.POINTER(I))
compile_shader=gl("CompileShader",None,U);shader_iv=gl("GetShaderiv",None,U,U,C.POINTER(I));shader_log=gl("GetShaderInfoLog",None,U,I,C.POINTER(I),P)
create_program=gl("CreateProgram",U);attach=gl("AttachShader",None,U,U);link=gl("LinkProgram",None,U);program_iv=gl("GetProgramiv",None,U,U,C.POINTER(I));program_log=gl("GetProgramInfoLog",None,U,I,C.POINTER(I),P)
use=gl("UseProgram",None,U)
root=Path(__file__).resolve().parents[1]
sources=json.loads(subprocess.check_output(["node","--input-type=module","-e","import {shaderSources,editorShaderSources} from './web/renderer.mjs'; console.log(JSON.stringify({...shaderSources,...editorShaderSources}));"],cwd=root))
prog=create_program()
for key,kind in [("vertex",0x8B31),("fragment",0x8B30)]:
    shader=create_shader(kind);s=S(sources[key].encode())
    shader_source(shader,1,C.byref(s),None);compile_shader(shader)
    ok=I();shader_iv(shader,0x8B81,C.byref(ok));buf=C.create_string_buffer(4096);shader_log(shader,len(buf),None,buf)
    assert ok.value, f"{key} shader failed: {buf.value!r}"
    attach(prog,shader)
link(prog);ok=I();program_iv(prog,0x8B82,C.byref(ok));buf=C.create_string_buffer(4096);program_log(prog,len(buf),None,buf)
assert ok.value,f"Program failed: {buf.value!r}"
use(prog)
loc=gl("GetUniformLocation",I,U,S)
uniform1i=gl("Uniform1i",None,I,I);uniform1f=gl("Uniform1f",None,I,F);uniform2f=gl("Uniform2f",None,I,F,F);uniform_matrix=gl("UniformMatrix4fv",None,I,I,B,C.POINTER(F))
def seti(name,v):uniform1i(loc(prog,name.encode()),v)
def setf(name,v):uniform1f(loc(prog,name.encode()),v)
def setvec2(name,x,y):uniform2f(loc(prog,name.encode()),x,y)
def setmat(name,v):uniform_matrix(loc(prog,name.encode()),1,0,(F*16)(*v))
setmat("uView",[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1])
f=2.414213562;near=.04;far=160;d=1/(near-far)
setmat("uProjection",[f,0,0,0,0,f,0,0,0,0,(far+near)*d,-1,0,0,2*far*near*d,0])
setvec2("uViewport",W,H);setf("uFootprint",1);seti("uRawPoints",0)
seti("uGeometry",0);seti("uColor",1);seti("uTextureWidth",3)
gen_vaos=gl("GenVertexArrays",None,I,C.POINTER(U));bind_vao=gl("BindVertexArray",None,U)
gen_buffers=gl("GenBuffers",None,I,C.POINTER(U));bind_buffer=gl("BindBuffer",None,U,U)
buffer_data=gl("BufferData",None,U,C.c_ssize_t,P,U)
enable_attr=gl("EnableVertexAttribArray",None,U);iptr=gl("VertexAttribIPointer",None,U,I,U,I,P);divisor=gl("VertexAttribDivisor",None,U,U)
vao=U();gen_vaos(1,C.byref(vao));bind_vao(vao);index=U();gen_buffers(1,C.byref(index));bind_buffer(0x8892,index)
idx=(U*1)(0);buffer_data(0x8892,C.sizeof(idx),idx,0x88E8);enable_attr(0);iptr(0,1,0x1405,0,None);divisor(0,1)
gen_textures=gl("GenTextures",None,I,C.POINTER(U));active=gl("ActiveTexture",None,U);bind_tex=gl("BindTexture",None,U,U);tex_param=gl("TexParameteri",None,U,U,I)
tex_image=gl("TexImage2D",None,U,I,I,I,I,I,U,U,P)
textures=(U*2)();gen_textures(2,textures)
def texture(unit,internal,type_,data):
    active(0x84C0+unit);bind_tex(0x0DE1,textures[unit])
    for k,v in [(0x2801,0x2600),(0x2800,0x2600),(0x2802,0x812F),(0x2803,0x812F)]:tex_param(0x0DE1,k,v)
    tex_image(0x0DE1,0,internal,3,1,0,0x1908,type_,data)
texture(1,0x8058,0x1401,(B*12)(240,40,20,255,*([0]*8)))
viewport=gl("Viewport",None,I,I,I,I);viewport(0,0,W,H)
clear_color=gl("ClearColor",None,F,F,F,F);clear=gl("Clear",None,U);clear_color(0,0,0,0)
enable=gl("Enable",None,U);blend=gl("BlendFuncSeparate",None,U,U,U,U);enable(0x0BE2);blend(0x0302,0x0303,1,0x0303)
draw=gl("DrawArraysInstanced",None,U,I,I,I);read_pixels=gl("ReadPixels",None,I,I,I,I,U,U,P);finish=gl("Finish",None);get_error=gl("GetError",U)
def render(cov):
    texture(0,0x8814,0x1406,(F*12)(0,0,-4,0,*cov,0,0))
    clear(0x4000);draw(0x0005,0,4,1);finish()
    pixels=(B*(W*H*4))();read_pixels(0,0,W,H,0x1908,0x1401,pixels)
    assert get_error()==0,"OpenGL error after draw"
    vals=[(x,y,pixels[4*(y*W+x)+3]) for y in range(H) for x in range(W) if pixels[4*(y*W+x)+3]]
    total=sum(w for x,y,w in vals);assert total>0
    mx=sum(x*w for x,y,w in vals)/total;my=sum(y*w for x,y,w in vals)/total
    return tuple(sum(fn(x-mx,y-my)*w for x,y,w in vals)/total for fn in [lambda x,y:x*x,lambda x,y:y*y,lambda x,y:x*y])
a=render([.25,0,0,.0144,0,.0144])
b=render([.0144,0,0,.25,0,.0144])
c=render([.1322,.1178,0,.1322,0,.0144])
assert a[0]>8*a[1],a
assert b[1]>8*b[0],b
assert c[2]>0.7*c[0] and math.isclose(c[0],c[1],rel_tol=.02),c
seti("uRawPoints",1);raw=render([.25,0,0,.0144,0,.0144]);assert raw[0]<1 and raw[1]<1,raw
print("GLSL ES linked and rasterized oriented splats. Alpha-weighted pixel moments:",a,b,c,"raw",raw)


# Compile the exact editor variations and rasterize the ID pass at one
# pixel. Two overlapping splats exercise the same submission-order policy
# as the color renderer: the last visible fragment wins, not nearest center.
def editor_program(vertex,fragment):
    program=create_program()
    for key,kind in [(vertex,0x8B31),(fragment,0x8B30)]:
        shader=create_shader(kind);s=S(sources[key].encode())
        shader_source(shader,1,C.byref(s),None);compile_shader(shader)
        status=I();shader_iv(shader,0x8B81,C.byref(status));buf=C.create_string_buffer(4096)
        shader_log(shader,len(buf),None,buf)
        assert status.value,f"{key} shader failed: {buf.value!r}"
        attach(program,shader)
    link(program);status=I();program_iv(program,0x8B82,C.byref(status));buf=C.create_string_buffer(4096)
    program_log(program,len(buf),None,buf)
    assert status.value,f"Editor program failed: {buf.value!r}"
    use(program)
    return program
def configure_editor():
    setmat("uView",[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1])
    setmat("uProjection",[f,0,0,0,0,f,0,0,0,0,(far+near)*d,-1,0,0,2*far*near*d,0])
    setvec2("uViewport",W,H);setf("uFootprint",1);seti("uRawPoints",0)
    seti("uGeometry",0);seti("uColor",1);seti("uTextureWidth",3)
prog=editor_program("pickVertex","pickFragment")
configure_editor()
disable=gl("Disable",None,U);disable(0x0BE2);disable(0x0BD0)
# Two RGBA32F geometry rows, each of three texels.
active(0x84C0);bind_tex(0x0DE1,textures[0])
cov=[.09,0,0,.09,0,.09]
tex_image(0x0DE1,0,0x8814,3,2,0,0x1908,0x1406,(F*24)(0,0,-6,0,*cov,0,0,0,0,-4,0,*cov,0,0))
texture(1,0x8058,0x1401,(B*12)(240,40,20,255,20,40,240,255,0,0,0,0))
idx2=(U*2)(0,1);bind_buffer(0x8892,index);buffer_data(0x8892,C.sizeof(idx2),idx2,0x88E8)
viewport(0,0,1,1)
def pick(px,py):
    setvec2("uPickOffset",W-2*px-1,H-2*py-1)
    clear(0x4000);draw(0x0005,0,4,2);finish()
    pixel=(B*4)();read_pixels(0,0,1,1,0x1908,0x1401,pixel)
    assert get_error()==0,"OpenGL error after ID pick"
    return list(pixel)
assert pick(W//2,H//2)==[2,0,0,255],"Top overlapping splat was not selected"
assert pick(3,3)==[0,0,0,0],"Background encoded a false ID"
texture(1,0x8058,0x1401,(B*12)(240,40,20,255,20,40,240,0,0,0,0,0))
assert pick(W//2,H//2)==[1,0,0,255],"Invisible top splat occluded ID selection"
seti("uRawPoints",1)
assert pick(W//2,H//2)==[2,0,0,255],"Raw points should remain pickable independent of alpha"
prog=editor_program("selectionVertex","selectionFragment")
configure_editor()
viewport(0,0,W,H);enable(0x0BE2);clear(0x4000);draw(0x0005,0,4,2);finish()
pixels=(B*(W*H*4))();read_pixels(0,0,W,H,0x1908,0x1401,pixels)
assert get_error()==0,"OpenGL error after selection raster"
assert any(pixels[i+3]>70 and pixels[i+2]>pixels[i] for i in range(0,len(pixels),4)),"Selection shader did not rasterize a blue outline"
print("Editor GLSL: exact one-pixel ID projection, overlap/alpha/raw-point behavior and selection outline rasterized.")
