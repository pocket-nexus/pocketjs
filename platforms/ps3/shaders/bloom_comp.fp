!!FP2.0
# PlayStation 3 RSX Additive HDR Bloom Composite Fragment Program.
#var float4 uBloom  :  : c[0] : -1 : 1
#var sampler2D uSrc :  : texunit 0 : -1 : 1
MOV R0, c[0];
TEX R1, f[TEX0], texture[0], 2D;
MUL R1.xyz, R1, R0;
MOV R1.w, R0.w;
MOVR o[COLR], R1;
END
