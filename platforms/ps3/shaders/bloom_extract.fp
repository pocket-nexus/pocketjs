!!FP2.0
# PlayStation 3 RSX 4-Tap Downsample + Soft-Knee Bright-Pass Bloom Extract.
#var float4 uParams :  : c[0] : -1 : 1
#var float4 uK0     :  : c[1] : -1 : 1
#var float4 uK1     :  : c[2] : -1 : 1
#var sampler2D uSrc :  : texunit 0 : -1 : 1
MOV R0, c[0];
MOV R8, c[1];
MOV R9, c[2];
MOV R4, f[TEX0];
ADD R5.x, R4.x, R0.x;
ADD R5.y, R4.y, R0.y;
TEX R1, R5, texture[0], 2D;
ADD R5.x, R4.x, -R0.x;
ADD R5.y, R4.y, R0.y;
TEX R2, R5, texture[0], 2D;
ADD R1.xyz, R1, R2;
ADD R5.x, R4.x, R0.x;
ADD R5.y, R4.y, -R0.y;
TEX R2, R5, texture[0], 2D;
ADD R1.xyz, R1, R2;
ADD R5.x, R4.x, -R0.x;
ADD R5.y, R4.y, -R0.y;
TEX R2, R5, texture[0], 2D;
ADD R1.xyz, R1, R2;
MUL R1.xyz, R1, R9.y;
MUL R2.xyz, R1, R1;
DP3 R3.x, R2, R8;
ADD R3.y, R3.x, -R0.z;
MAX R3.y, R3.y, R9.x;
ADD R3.z, R3.x, R8.w;
RCP R3.z, R3.z;
MUL R3.y, R3.y, R3.z;
MUL R3.y, R3.y, R0.w;
MUL R2.xyz, R2, R3.y;
MIN R2.xyz, R2, R9.z;
MOV R2.w, R9.z;
MOVR o[COLR], R2;
END
