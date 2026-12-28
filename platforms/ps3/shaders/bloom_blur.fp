!!FP2.0
# PlayStation 3 RSX 9-Tap Separable Gaussian Bloom Blur (Horizontal or Vertical).
#var float4 uStep   :  : c[0] : -1 : 1
#var float4 uW0     :  : c[1] : -1 : 1
#var float4 uW1     :  : c[2] : -1 : 1
#var sampler2D uSrc :  : texunit 0 : -1 : 1
MOV R0, c[0];
MOV R8, c[1];
MOV R9, c[2];
MOV R4, f[TEX0];
TEX R1, R4, texture[0], 2D;
MUL R7.xyz, R1, R8.x;
ADD R5.xy, R4, R0;
TEX R1, R5, texture[0], 2D;
MAD R7.xyz, R1, R8.y, R7;
ADD R5.xy, R4, -R0;
TEX R1, R5, texture[0], 2D;
MAD R7.xyz, R1, R8.y, R7;
MUL R6.xy, R0, R9.z;
ADD R5.xy, R4, R6;
TEX R1, R5, texture[0], 2D;
MAD R7.xyz, R1, R8.z, R7;
ADD R5.xy, R4, -R6;
TEX R1, R5, texture[0], 2D;
MAD R7.xyz, R1, R8.z, R7;
MUL R6.xy, R0, R9.w;
ADD R5.xy, R4, R6;
TEX R1, R5, texture[0], 2D;
MAD R7.xyz, R1, R8.w, R7;
ADD R5.xy, R4, -R6;
TEX R1, R5, texture[0], 2D;
MAD R7.xyz, R1, R8.w, R7;
ADD R6.xy, R0, R0;
ADD R6.xy, R6, R6;
ADD R5.xy, R4, R6;
TEX R1, R5, texture[0], 2D;
MAD R7.xyz, R1, R9.x, R7;
ADD R5.xy, R4, -R6;
TEX R1, R5, texture[0], 2D;
MAD R7.xyz, R1, R9.x, R7;
MOV R7.w, R9.y;
MOVR o[COLR], R7;
END
