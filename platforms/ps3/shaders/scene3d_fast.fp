!!FP2.0
# PlayStation 3 RSX ThreeRT Ultra-Fast 2-Texture Matte Lightmapped Shader (~40 instructions!).
# Used automatically for non-emissive matte batches without normal maps -> 2.5x faster on NV40!
#var float4 uCamPos   :  : c[0] : -1 : 1
#var float4 uFogCol   :  : c[1] : -1 : 1
#var float4 uLmParams :  : c[2] : -1 : 1
#var float4 uK0       :  : c[3] : -1 : 1
#var float4 uK1       :  : c[4] : -1 : 1
#var float4 uK3       :  : c[5] : -1 : 1
#var float4 uHemi     :  : c[6] : -1 : 1
#var sampler2D uAlbedo   :  : texunit 0 : -1 : 1
#var sampler2D uLightmap :  : texunit 5 : -1 : 1
MOV R11, c[3];
MOV R12, c[4];
TEX R0, f[TEX0].xyxy, texture[0], 2D;
MUL R0.xyz, R0, R0;
MUL R0, R0, f[COL0];
MOV R10, c[0];
ADD R2.xyz, R10, -f[TEX1];
DP3 R2.w, R2, R2;
MOV R9, c[2];
TEX R8, f[TEX0].zwzw, texture[5], 2D;
MUL R8.xyz, R8, R8;
MUL R8.xyz, R8, R9.x;
MOV R5, c[6];
MAD R6.x, f[TEX2].y, R11.z, R11.z;
MAD R6.x, R6.x, R5.w, R11.y;
MUL R5.xyz, R5, R6.x;
ADD R8.xyz, R8, R5;
MUL R8.xyz, R0, R8;
MUL R8.xyz, R8, R10.w;
MOV R9, c[5];
MAD R5.xyz, R8, R9.x, R9.y;
MUL R5.xyz, R8, R5;
MAD R6.xyz, R8, R9.z, R9.w;
MAD R6.xyz, R8, R6, R12.w;
ADD R6.xyz, R6, R11.w;
RCP R7.x, R6.x;
RCP R7.y, R6.y;
RCP R7.z, R6.z;
MUL R8.xyz, R5, R7;
MAX R8.xyz, R8, R11.w;
MIN R8.xyz, R8, R11.y;
RSQ R7.x, R8.x;
RSQ R7.y, R8.y;
RSQ R7.z, R8.z;
MUL R8.xyz, R8, R7;
MOV R9, c[1];
MUL R7.x, R2.w, R9.w;
MUL R7.x, R7.x, -R11.y;
EX2 R7.y, R7.x;
MAX R7.y, R7.y, R11.x;
MIN R7.y, R7.y, R11.y;
LRP R8.xyz, R7.y, R8, R9;
MOV R8.w, R0.w;
MOVR o[COLR], R8;
END
